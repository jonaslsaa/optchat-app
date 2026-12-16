import { ArrowUpRightIcon, CheckIcon, PlusIcon, RefreshCwIcon, TerminalIcon } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Machine, Params, Result } from '../protocol.ts';
import { Diagnostics } from './Diagnostics.tsx';
import { loginDiagnostic } from './diagnostics.ts';
import { escapes } from './keys.ts';
import { Mark } from './Mark.tsx';
import { app, type Challenge, type State } from './store.ts';
import { Button, CopyButton, Spinner } from './ui.tsx';

type Provider = Params<'signedIn'>['provider'];
const names = { anthropic: 'Claude', 'openai-codex': 'ChatGPT', 'github-copilot': 'GitHub Copilot' } satisfies Record<Provider, string>;
type Terminal = Exclude<Awaited<ReturnType<typeof app.terminalLogin>>, 'done' | undefined> | 'copied' | 'polling';
const terminalErrors: Partial<Record<Terminal, string>> = {
  failed: 'Couldn’t open a terminal.', unchecked: 'Pi couldn’t confirm sign-in.',
  timeout: 'Still not signed in. Check again when you finish in Terminal.',
};
type Attempt = { id: string; provider?: Provider; challenge?: Challenge; result?: Result<'providerLogin'> };

export function ConnectedProvider({ state, machine }: { state: State; machine?: string }) {
  const connected = state.connectedProvider;
  if (!connected || connected.machine !== machine) return null;
  const active = state.windows.some(w => w.machine === machine && (w.status === 'running' || w.status === 'idle'));
  return <p role="status" className="mt-1 flex flex-wrap items-center gap-1 text-xs">
    <CheckIcon className="size-3.5 text-success-foreground" />Connected to {names[connected.provider]}.
    {active && <span className="text-muted-foreground">If models are missing, restart Pi when idle.</span>}
  </p>;
}

/** A code or callback URL belongs to the current challenge only. Submit directly from the field. */
function Approval({ challenge: { attempt, url, code }, remote }: { challenge: Challenge; remote: boolean }) {
  const [sent, setSent] = useState(false);
  if (sent) return <p className="text-muted-foreground">Checking with Pi…</p>;
  const open = <a className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline" href={url} target="_blank" rel="noopener noreferrer">Open in browser<ArrowUpRightIcon className="size-3.5" /></a>;
  if (code) return <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <span className="flex items-center gap-1.5 rounded-md border bg-popover py-0.5 ps-3 pe-1"><code className="font-mono font-semibold tracking-wider">{code}</code><CopyButton label="Copy code" text={code} /></span>
    <span className="text-muted-foreground">{open} and enter this code.</span>
  </div>;
  const field = <form className="mt-1.5 flex gap-2" onSubmit={event => {
    event.preventDefault();
    const input = event.currentTarget.querySelector('input');
    if (!input?.value.trim()) return;
    app.providerReply(attempt, input.value.trim());
    input.value = '';
    setSent(true);
  }}>
    <input type="password" maxLength={8192} autoComplete="off" spellCheck={false} aria-label="Sign-in code" placeholder={remote ? 'Paste the code from Claude' : 'Paste the final URL or code'} className="h-7 min-w-0 flex-1 rounded-[var(--control-radius)] border border-input bg-popover px-2 outline-none focus:ring-2 focus:ring-ring" />
    <Button type="submit">Continue</Button>
  </form>;
  if (remote) return <><p className="text-muted-foreground">{open}, then copy the code back here.</p>{field}</>;
  return <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">{open}<details className="min-w-0 grow"><summary className="cursor-pointer text-muted-foreground text-xs hover:text-foreground">Browser didn’t return?</summary>{field}</details></div>;
}

/** The same sign-in here and over SSH. Leaving the panel ends the attempt, including Pi's callback listener. */
export function ProviderLogin({ machine, ready, onOpen }: { machine?: Machine; ready?: boolean; onOpen?: () => void }) {
  const [expanded, expand] = useState(false), [login, set] = useState<Attempt>();
  const [terminal, launched] = useState<Terminal>();
  const fallback = useRef(false);
  const current = useRef<string | undefined>(undefined);
  const stop = () => {
    if (current.current) app.providerReply(current.current);
    current.current = undefined;
    if (!machine) app.cancelSignIn();
  };
  useEffect(() => stop, []);
  const cancel = () => { stop(); set(undefined); launched(undefined); expand(false); };
  const { result, challenge, provider } = login ?? {}, label = provider ? names[provider] : 'Pi';
  const check = useEffectEvent(() => { if (!document.hidden) { cancel(); void app.refreshProviders(machine?.id); } });
  useEffect(() => {
    if (terminal !== 'open' && terminal !== 'copied' && !(result?.status === 'terminal' && !terminal)) return;
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [result, terminal]);
  const openTerminal = async () => {
    const id = current.current;
    launched(!machine && provider ? 'polling' : 'open');
    const status = await app.terminalLogin(machine?.id, provider);
    if (id !== current.current || !status) return;
    if (status === 'done') cancel();
    else launched(status);
  };
  const begin = async (provider?: Provider) => {
    if (!machine) app.cancelSignIn();
    fallback.current = false;
    const id = current.current = crypto.randomUUID();
    launched(undefined);
    set({ id, provider });
    const result = await app.providerLogin({ provider, attempt: id, machine: machine?.id }, challenge => {
      if (id !== current.current) return;
      set({ id, provider, challenge });
      if (!challenge.code) window.open(challenge.url, '_blank', 'noopener,noreferrer');
    });
    if (id !== current.current) return;
    if (result.status === 'done' || (result.status === 'cancelled' && !fallback.current)) return cancel();
    set({ id, provider, result });
    if (result.status === 'terminal' && result.terminal) void openTerminal();
  };
  if (ready && !expanded) return <Button variant="ghost-muted" size="xs" className="-ms-2" onClick={() => expand(true)}><PlusIcon />Add provider…</Button>;
  const problem = terminal ? terminalErrors[terminal] : result?.status === 'timeout' ? 'Sign-in timed out.'
    : result?.status === 'failed' ? `Pi couldn’t finish signing in to ${label}.` : undefined;
  const back = <Button size="xs" variant="ghost-muted" onClick={cancel}>Cancel</Button>;
  return <div data-keys="panel" className="mt-2 space-y-2" onKeyDown={event => { if (login || ready) escapes(event, cancel); }}>
    {!login ? <div className="flex flex-wrap items-center gap-2">
      {(Object.keys(names) as Provider[]).map(provider => <Button key={provider} variant="outline" onClick={() => void begin(provider)}><Mark provider={provider} />{names[provider]}</Button>)}
      <Button variant="ghost-muted" onClick={() => void begin()}><TerminalIcon />Other…</Button>
      {ready && back}
    </div> : result ? <>
      {problem && <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-error-foreground">{problem}</p><Button size="xs" variant="outline" onClick={() => void begin(provider)}><RefreshCwIcon />Retry</Button></div>}
      {result.command && <>
        <p className="text-muted-foreground">{terminal === 'polling' ? 'Finish signing in at the terminal. OptChat is checking automatically.' : <>{terminal === 'open' ? 'Finish signing in at the terminal.' : 'Run this command in a terminal.'} {!provider && 'Use /login in Pi. '}OptChat will check when you return.</>}</p>
        <div className="flex items-start gap-2 rounded-md border bg-muted/50 py-1 pe-1 ps-2"><code className="min-w-0 grow py-1 text-xs break-all">{result.command}</code><CopyButton label="Copy command" text={result.command} onCopied={() => { if (terminal !== 'polling') launched('copied'); }} /></div>
      </>}
      <div className="flex flex-wrap items-end gap-2">
        {problem && <Diagnostics snapshot={loginDiagnostic(label, machine, problem)} onOpen={onOpen} />}
        {result.terminal && terminal !== 'polling' && <Button variant="outline" size="xs" onClick={() => void openTerminal()}><TerminalIcon />Open Terminal</Button>}
        {back}
      </div>
    </> : <>
      <div className="flex items-center gap-2"><Spinner /><span className="grow font-medium">{challenge ? `Finish signing in to ${label}` : `Connecting to ${label}…`}</span>{back}</div>
      {challenge && <Approval challenge={challenge} remote={!!machine} />}
      <Button className="-ms-2" size="xs" variant="ghost-muted" onClick={() => { fallback.current = true; app.providerReply(login.id); }}><TerminalIcon />Use terminal instead</Button>
    </>}
  </div>;
}
