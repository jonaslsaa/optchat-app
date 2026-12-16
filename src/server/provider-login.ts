import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Machine, Params, Push, Result } from '../protocol.ts';
import { Pi } from './pi.ts';
import { batch, quote } from './remote/bootstrap.ts';
import { remotePi, signInCommand } from './remote/onboarding.ts';
import { localSignIn, type Launch } from './setup.ts';

type Login = Params<'providerLogin'>;
type Provider = NonNullable<Login['provider']>;
type Challenge = Extract<Push, { push: 'challenge' }>;
type Status = Result<'providerLogin'>['status'];

/** Pi resolves its public extension import and owns the whole OAuth flow, including saving the result.
 * Launch after session_start returns: RPC cannot answer a dialog until startup has finished. */
function extension(provider: Provider, remote: boolean) {
  const method = !remote ? 'browser' : provider === 'anthropic' ? 'copy_code' : 'device_code';
  return `import { ModelRuntime } from '@earendil-works/pi-coding-agent';
export default function (pi) {
  pi.on('session_start', (_, ctx) => { void login(ctx); });
}
async function login(ctx) {
  const signal = AbortSignal.timeout(300000);
  try {
    const runtime = await ModelRuntime.create({ refreshOnCreate: false });
    const provider = '${provider}';
    let url;
    await runtime.login(provider, 'oauth', {
      signal,
      notify(event) {
        if (event.type === 'auth_url') url = event.url;
        if (event.type === 'device_code') ctx.ui.notify(JSON.stringify([event.verificationUri, event.userCode]));
      },
      async prompt(event) {
        if (event.type === 'select' && event.options.some(o => o.id === '${method}')) return '${method}';
        if (event.type === 'text' && provider === 'github-copilot') return '';
        if (event.type === 'manual_code' && url) return ctx.ui.input(url, undefined, { signal: event.signal });
        throw Error('Unsupported prompt');
      }
    });
    // Pi's CLI also refreshes dynamic catalogs (notably Copilot) after saving the login.
    try { await runtime.refresh({ providers: [provider], allowNetwork: true, signal: AbortSignal.timeout(15000) }); } catch {}
    ctx.ui.notify('signed-in');
  } catch { ctx.ui.notify(signal.aborted ? 'timeout' : 'failed'); }
}`;
}

const endpoints = {
  anthropic: ['https://claude.ai/oauth/authorize'],
  'openai-codex': ['https://auth.openai.com/oauth/authorize', 'https://auth.openai.com/codex/device'],
  'github-copilot': ['https://github.com/login/device'],
};

/** One attempt per socket, never a chat window or part of the broadcast setup state. */
export class ProviderLogin {
  private readonly ended = Promise.withResolvers<Status>();
  private cancelled = false;
  private answer?: (code: string) => void;
  readonly attempt: string;
  constructor(attempt: string) { this.attempt = attempt; }
  reply(code?: string) {
    if (code === undefined) { this.cancelled = true; this.ended.resolve('cancelled'); }
    else this.answer?.(code);
    this.answer = undefined;
  }
  async run(provider: Login['provider'], target: Launch | Machine, cwd: string, challenge: (value: Challenge) => void) {
    const remote = 'host' in target;
    const command = remote ? signInCommand(target, provider) : localSignIn(target, provider, process.env.PI_CODING_AGENT_DIR);
    if (this.cancelled) return { status: 'cancelled' as const, command };
    if (!provider) return { status: 'terminal' as const, command };
    let temp: string | undefined, pi: Pi | undefined;
    const finish = this.ended.resolve;
    let late: NodeJS.Timeout | undefined = setTimeout(() => finish('timeout'), 30_000);
    try {
      const source = extension(provider, remote), flags = ['--no-session', '--offline', '-ne', '-e'];
      let launch: Launch;
      if (remote) {
        // No upload to the daemon, no TTY. Pass Pi's --mode rpc through sh's positional arguments.
        const line = `set -eu; dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT; printf '%b' ${quote(source.replaceAll('\n', '\\n'))} > "$dir/login.mjs"; `
          + `${remotePi(target)} ${flags.join(' ')} "$dir/login.mjs" "$@"`;
        launch = { command: 'ssh', args: batch(target, `/bin/sh -c ${quote(line)} sh`) };
      } else {
        temp = mkdtempSync(join(tmpdir(), 'optchat-login-'));
        const file = join(temp, 'login.mjs');
        writeFileSync(file, source);
        launch = { command: target.command, args: [...target.args, ...flags, file] };
      }
      pi = new Pi({ ...launch, cwd, env: process.env }, record => {
        // A Pi still starting can emit its first challenge after cancellation, while stop drains stdout.
        if (!late || record.type !== 'extension_ui_request') return;
        const { method, message, id } = record;
        if (method === 'notify' && message === 'signed-in') return finish('done');
        if (method === 'notify' && (message === 'failed' || message === 'timeout')) return finish(message);
        try {
          let url = record.title, code: unknown;
          if (method === 'input' && typeof id === 'string') {
            this.answer = value => pi?.send({ type: 'extension_ui_response', id, value });
          } else if (method === 'notify' && typeof message === 'string') {
            [url, code] = JSON.parse(message);
            if (typeof code !== 'string' || !/^[A-Za-z0-9-]{4,32}$/.test(code)) return finish('failed');
          } else return;
          if (typeof url !== 'string') return finish('failed');
          const link = new URL(url);
          if (link.username || link.password || !endpoints[provider].includes(link.origin + link.pathname)) return finish('failed');
          clearTimeout(late);
          late = setTimeout(() => finish('timeout'), 320_000); // Login plus Pi's best-effort catalog refresh.
          challenge({ push: 'challenge', attempt: this.attempt, url: link.href, ...typeof code === 'string' && { code } });
        } catch { finish('failed'); }
      }, () => finish('failed'));
      return { status: await this.ended.promise, command };
    } catch { return { status: 'failed' as const, command }; }
    finally {
      clearTimeout(late);
      late = undefined;
      await pi?.stop(1000);
      if (temp) rmSync(temp, { recursive: true, force: true });
    }
  }
}
