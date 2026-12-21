import { CheckCircle2Icon, MonitorIcon } from 'lucide-react';
import { useState } from 'react';
import { COMPUTER_MODES, type Config, type Offered, type Params, type Result } from '../protocol.ts';
import { asked, LEVELS, named, offered, THINKING } from './config.ts';
import { app, reason } from './store.ts';
import { Button, CopyButton, Select, Switch } from './ui.tsx';

type Status = Result<'probeComputer'>;

function Command({ text }: { text: string }) {
  return (
    <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md border bg-background py-1 ps-2.5 pe-1">
      <code className="select-text text-foreground [overflow-wrap:anywhere]">{text}</code>
      <CopyButton text={text} label="Copy command" />
    </div>
  );
}

type Check = { state: 'idle' | 'checking' | 'starting' } | { state: 'failed'; error: string } | { state: 'done'; result: Status };

function driverTitle(result?: Status) {
  if (!result) return 'Cua Driver';
  if (result.ready) return 'Cua Driver is ready';
  if (!result.installed) return 'Cua Driver not found';
  return result.permissions ? 'Permissions needed' : 'Check Cua Driver';
}

function SignedInChrome({ result, enable }: { result: Status; enable: () => void }) {
  const [confirm, ask] = useState(false);
  const { daemon } = result;
  if (daemon?.existingProfileGrant || daemon?.mode === 'unrestricted') return <p>Cua allows signed-in Chrome. Chrome may still ask you to allow remote debugging.</p>;
  if (daemon?.launchAgent) return <p>A Cua launch agent is configured. Manage signed-in Chrome access there.</p>;
  if (daemon?.mode === 'bounded') return <p>The driver’s capability manifest controls browser access.</p>;
  if (!result.canEnableChrome) return <p>Couldn’t verify access to signed-in Chrome. Check your Cua Driver setup.</p>;
  if (!confirm) return <Button variant="outline" size="xs" onClick={() => ask(true)}>Enable signed-in Chrome…</Button>;
  const action = daemon?.running ? 'Restart' : 'Start';
  return <div className="space-y-2 border-t pt-2">
    <p className="font-medium text-foreground">{action} Cua Driver on this Mac?</p>
    <p>{daemon?.running && 'This interrupts desktop tasks for all apps and profiles. '}Until the driver stops, any app using it can ask to read and control your signed-in Chrome tabs. Chrome may still ask you to approve.</p>
    <div className="flex justify-end gap-2">
      <Button autoFocus variant="ghost-muted" size="xs" onClick={() => ask(false)}>Cancel</Button>
      <Button size="xs" onClick={enable}>{action} and enable</Button>
    </div>
  </div>;
}

/** A check only when asked. The driver belongs to the machine, not to any one profile. */
function Driver() {
  const [status, setStatus] = useState<Check>({ state: 'idle' });
  const check = async (enable?: Status) => {
    setStatus({ state: enable ? 'starting' : 'checking' });
    try { setStatus({ state: 'done', result: enable ? await app.enableChrome(enable.daemon?.pid) : await app.probeComputer() }); }
    catch (error) { setStatus({ state: 'failed', error: reason(error) }); }
  };
  const checking = status.state === 'checking' || status.state === 'starting', result = status.state === 'done' ? status.result : undefined;
  const daemon = result?.daemon, mode = daemon && !daemon.running ? 'Starts on demand' : daemon?.mode ?? 'Unknown';
  const binary = result?.binary ? `'${result.binary.replaceAll("'", "'\\''")}'` : 'cua-driver';
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 px-3 py-2 text-muted-foreground text-xs">
      <div className="flex items-center justify-between gap-2">
        <span role="status" className="flex items-center gap-2 font-medium text-foreground">
          {result?.ready ? <CheckCircle2Icon className="size-4 text-success-foreground" /> : <MonitorIcon className="size-4 text-muted-foreground" />}{driverTitle(result)}
        </span>
        <Button variant="outline" size="xs" disabled={checking} onClick={() => void check()}>{status.state === 'starting' ? 'Starting…' : checking ? 'Checking…' : status.state === 'idle' ? 'Check setup' : 'Recheck'}</Button>
      </div>
      {status.state === 'failed' && <p role="alert">{status.error}</p>}
      {result && !result.installed && <div>
        Install Cua Driver in {result.os === 'win32' ? 'PowerShell' : 'a terminal'}. This won’t change other agents’ settings.
        <Command text={result.os === 'win32' ? '$env:CUA_DRIVER_NO_CONNECT=1; irm https://cua.ai/driver/install.ps1 | iex' : 'curl -fsSL https://cua.ai/driver/install.sh | bash -s -- --no-connect'} />
        {result.os === 'linux' && <p className="mt-2">Run OptChat in a graphical session with X11 or Wayland.</p>}
      </div>}
      {result?.installed && !result.ready && (result.permissions ? <div>
        Allow Cua Driver in System Settings → Privacy &amp; Security → {[
          !result.permissions.accessibility && 'Accessibility', !result.permissions.screenRecording && 'Screen Recording',
        ].filter(Boolean).join(' and ')}. To open the permission guide:
        <Command text={`${binary} permissions grant`} />
      </div> : <p className="[overflow-wrap:anywhere]">{result.issue || 'Cua Driver isn’t ready. Check that the desktop is available and try again.'}</p>)}
      {result?.os === 'darwin' && result.installed && <>
        <p>Shared driver on this Mac · <span className="font-medium text-foreground">{mode.charAt(0).toUpperCase() + mode.slice(1)}</span></p>
        {result.ready && <SignedInChrome result={result} enable={() => void check(result)} />}
      </>}
    </div>
  );
}

export function ComputerUse({ profile, config, models, remote }: { profile: string; remote?: boolean; config: Config; models: readonly Offered[] }) {
  const [error, setError] = useState<string>();
  const save = async (key: 'computerUse' | 'computerLocal' | 'computer' | 'computerPermissionMode', value: Params<'configure'>['value']) => setError(await app.configure(profile, key, value));
  const enabled = config.settings.find(s => s.key === 'computerUse')?.value === true;
  const local = config.settings.find(s => s.key === 'computerLocal')?.value === true;
  const localMode = local && config.os !== 'darwin', modeLabel = localMode ? 'Permission mode' : 'Remote permission mode';
  const { computer, subagent } = config, choices = models.map(({ provider, id }) => named({ provider, model: id }));
  if (computer && !choices.includes(named(computer))) choices.unshift(named(computer));
  return (
    <section className="space-y-3 border-b py-5 text-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-medium">Computer Use</h2>
          <p className="mt-0.5 text-muted-foreground text-xs">Let agents see and control apps on enabled desktops. Screenshots can reach the model and appear in the agent’s chat.</p>
        </div>
        <Switch label="Computer Use" checked={enabled} onChange={on => void save('computerUse', on)} />
      </div>
      {enabled && <>
        <div className="flex items-center justify-between gap-4">
          <div>This computer<p className="text-muted-foreground text-xs">Turn off to use only remote desktops enabled in Machines.</p></div>
          <Switch label="This computer" checked={local} onChange={on => void save('computerLocal', on)} />
        </div>
        {local && <Driver />}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>Desktop model</span>
          <div className="flex min-w-0 max-w-full gap-2">
            <Select aria-label="Desktop model" className="h-7 max-w-72" value={computer ? named(computer) : ''} onChange={({ target }) => {
              const choice = asked(models, target.value, (computer ?? subagent).thinking);
              void save('computer', choice ?? null);
            }}>
              <option value="">Use subagent model</option>
              {choices.map(name => <option key={name}>{name}</option>)}
            </Select>
            {computer && <Select aria-label="Desktop thinking" className="h-7" value={computer.thinking} onChange={({ target }) => {
              const thinking = LEVELS.find(level => level === target.value);
              if (thinking) void save('computer', { ...computer, thinking });
            }}>
              {offered(models, computer).map(level => <option key={level} value={level}>{THINKING[level]}</option>)}
            </Select>}
          </div>
        </div>
        {(localMode || remote) && <div className="flex flex-wrap items-center justify-between gap-2">
          <div>{modeLabel}<p className="text-muted-foreground text-xs">Windows and Linux desktops only.</p>
            {config.computerPermissionMode === 'unrestricted' && <p className="text-muted-foreground text-xs">Bypasses Cua approval prompts on those desktops.</p>}
            {config.computerPermissionMode === 'bounded' && <p className="text-muted-foreground text-xs">Bounded mode requires a Cua capability manifest.</p>}
          </div>
          <Select aria-label={modeLabel} className="h-7" value={config.computerPermissionMode ?? ''} onChange={({ target }) =>
            void save('computerPermissionMode', COMPUTER_MODES.find(mode => mode === target.value) ?? null)}>
            <option value="">Driver default</option>
            {COMPUTER_MODES.map(mode => <option key={mode} value={mode}>{mode[0]?.toUpperCase()}{mode.slice(1)}</option>)}
          </Select>
        </div>}
      </>}
      {(!enabled || !local) && <p className="text-muted-foreground text-xs">To end a local task already in progress, choose Stop in Agents.</p>}
      {error && <p role="alert" className="text-error-foreground text-xs">{error}</p>}
    </section>
  );
}
