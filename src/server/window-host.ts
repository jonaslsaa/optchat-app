import type { Snapshot } from './window-records.ts';
import { PERSIST_WINDOWS, older } from './versions.ts';
import { existsSync } from 'node:fs';
import { generateWindowTitle, type WindowTitleOptions } from 'pi-optchat/files';
import type { PiRecord, Result, WindowState } from '../protocol.ts';
import { Pi, type PiRpc } from './pi.ts';
import { hungUp, profileDirectory } from './profiles.ts';

export interface Versions { pi?: string; optchat?: string }
export interface LocalOptions {
  home: string;
  /** Where a window's Pi runs unless `open` names a directory. */
  cwd(): string;
  /** The Pi to run, and arguments to give it before `--optchat-profile <name> --mode rpc`. It fails when there is none. */
  pi(): Promise<{ command: string; args: readonly string[] }>;
  /** The versions of Pi and pi-optchat a Pi started now runs, where they are known. */
  versions(): Promise<Versions>;
  /** The models Pi can use and what it runs on by itself, for a window that has no Pi to ask. */
  catalog(): Promise<Result<'models'>>;
  /** How long a Pi asked to stop may take before it is killed, in milliseconds. */
  grace: number;
}

/** A session outlives a gap in its transport. Only an actual Pi exit calls `exited`.
 * Both stop and detach must settle promptly, respecting the server's shutdown grace period. */
export interface WindowSession extends Pick<PiRpc, 'request' | 'send'> {
  readonly online: boolean;
  /** Reattach after idle sleep, before deciding whether to queue a prompt. */
  wake?(): Promise<void>;
  /** Explicit close. */
  stop(): Promise<void>;
  /** The server is going away. Only a Pi owned by this server stops with it. */
  detach(): Promise<void>;
}
export interface WindowEvents {
  record(record: PiRecord): void;
  snapshot(view: Snapshot): void;
  offline(): void;
  completing(active: boolean): void;
  /** Missed records in order, before live ones. `conversation` identifies an existing conversation with user
   * messages, even if the retained records start later. A command lookup alone does not count. */
  replay(records: readonly PiRecord[], conversation?: string): void;
  /** Once the link is online and all replay batches have been applied, even if nothing was missed. */
  synced(): void;
  exited(error?: string): void;
}
/** An existing window on its host. The key survives a new conversation or server restart. */
export interface Target { host: WindowHost; key: string }
/** Keep the same host across transport reconnections. A failed attach does not mean its Pi stopped. */
export interface WindowHost {
  /** Undefined only for the local host. */
  readonly machine: string | undefined;
  /** For a host with independent Pis: confirm stop by key even without an attachment. Idempotent, bounded by grace. */
  stop?(key: string, grace: number, agent?: string): Promise<void>;
  directory(cwd?: string, recovering?: boolean): string;
  catalog(): Promise<Result<'models'>>;
  title(profile: string, agent: string, options: WindowTitleOptions): Promise<string | undefined>;
  /** Discover first, then start synchronously if the window still wants a Pi. Events begin after start returns. */
  prepare(window: Readonly<WindowState>, sessionFile?: string, fork?: boolean): Promise<{ loaded?: Versions; persistent?: boolean; start(events: WindowEvents): WindowSession }>;
}

/** What the app asks of an agent it starts, on top of what pi-optchat tells it: handed to Pi with its own
 * `--append-system-prompt`, which puts it in the prompt as an `<addendum>`, and pi-optchat leaves that section alone. It
 * reaches the agent of a window the app started, not the agents those start, and not a chat that runs in a terminal.
 * The GitHub list finds an issue or pull request by its address, and an agent left to itself writes "#12". A reply draws a picture
 * on this machine by its path (`safe.ts`), and an agent that is not told so describes it instead. */
export const PROMPT = 'OptChat desktop: window tools v1. When you first mention a GitHub pull request or issue, give its full link. To show the user an image file (PNG, JPEG, GIF or WebP), write it as a Markdown image with its absolute path, like ![chart](/tmp/chart.png). If the path has spaces, wrap it in angle brackets: ![shot](</Users/me/Desktop/Screen Shot.png>). Images from the web show only as links.';

export function localHost(options: LocalOptions): WindowHost {
  return {
    machine: undefined,
    directory(cwd = options.cwd(), recovering = false) {
      if (existsSync(cwd)) return cwd;
      // A deleted working folder must not strand a local queue. Keep the messages available for take-back.
      if (recovering) return options.cwd();
      throw new Error(`No such directory: ${cwd}`);
    },
    catalog: () => options.catalog(),
    title: (profile, agent, request) => generateWindowTitle(profileDirectory(options.home, profile), agent, request).catch(hungUp()),
    async prepare({ profile, role, cwd }, sessionFile, fork) {
      const [{ command, args }, loaded] = await Promise.all([options.pi(), options.versions()]);
      // An owner never joins a profile that a Pi outside the app just took, nor can a joiner take ownership.
      const flags = [...args, '--append-system-prompt', PROMPT, '--optchat-profile', profile, '--optchat-connect', role === 'connected' ? 'join' : 'off'];
      const persistent = role === 'connected' && !!loaded.optchat && !older(loaded.optchat, PERSIST_WINDOWS);
      if (persistent) flags.push('--optchat-persist-window');
      if (sessionFile) {
        if (!persistent) throw new Error(`Restoring this window needs pi-optchat ${PERSIST_WINDOWS} or later.`);
        if (!existsSync(sessionFile)) throw new Error('This window’s saved Pi session is missing.');
        // RPC refuses --session if its recorded cwd is gone. Let Pi copy the branch into the fallback folder.
        flags.push(fork ? '--fork' : '--session', sessionFile);
      }
      return { loaded, persistent, start({ record, exited }) {
        const pi = new Pi({ command, args: flags, cwd, env: { OPTCHAT_COMPUTER_USE_DEFAULT: '1', ...process.env, OPTCHAT_HOME: options.home } }, record, exited);
        const stop = () => pi.stop(options.grace);
        return { online: true, request: command => pi.request(command), send: record => pi.send(record), stop, detach: stop };
      } };
    },
  };
}
