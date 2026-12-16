import { spawn } from 'node:child_process';
import { accessSync, constants, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { methods, type Params, type Result, type Setup as State } from '../protocol.ts';
import { packages } from './packages.ts';
import { catalog } from './models.ts';
import { older } from './versions.ts';
import { killTree } from './pi.ts';

export { older };

/** What a chat needs before it can run, and getting it: Pi, pi-optchat installed in that Pi, and a model provider that is logged
 * in. The shape follows T3 Code's provider checks (its `provider-pi/src/server/status.ts` and `providerMaintenanceRunner.ts`):
 * one state per thing with one message that names the exact command, and installs that push their latest line as they run. */

/** The Pi and pi-optchat this app is tested with; older ones are told to update. pi-optchat's Pi has to take what the app asks
 * of it through the profile's socket: a word to an agent (0.11.11) and a change of settings (0.11.12). An older one drops the
 * connection instead, as does one before 0.12.2 asked to resume the agents a restart cut off. */
export const MINIMUM_PI = '1.5.2', MINIMUM_OPTCHAT = '0.12.2';
/** The Node.js Pi runs on (its `engines`), which is what npm installs it with. */
export const MINIMUM_NODE = '22.19.0';
const PI_PACKAGE = '@earendil-works/pi-coding-agent', OPTCHAT = 'npm:pi-optchat';
/** What the app installs and updates. */
type What = Exclude<Params<'install'>['what'], 'all'>;
/** A command, and the arguments that are part of it (a script's path, for a Pi that is run through Node). */
export interface Launch { command: string; args: readonly string[] }
export interface SetupOptions {
  /** The app's own folder. The Pi the app installs goes in `pi` under it, and never anywhere else. */
  app: string;
  /** Where a Pi that is only asked something runs (its version, its packages, its models): the folder the server's windows
   * run in while the settings name none. */
  cwd: string;
  /** The Pi to look for first: yours, on the PATH. */
  pi?: Launch;
  /** The npm that installs Pi into the app's folder. */
  npm?: Launch;
  /** What opens a file in a terminal of its own, for Pi's sign-in (`terminal()`). Without it the app opens none. */
  opener?: Launch;
  push: (setup: State) => void;
  /** Called once an install or update has put what it was for in place. */
  installed?: () => void;
  /** The newest Pi or pi-optchat that is out (`newest`), asked as the server starts, once a day, and on "Check again". Without
   * it the app tells of no newer one, so no test asks the network. It is asked once `watch` is called. */
  latest?: (what: What) => Promise<string | undefined>;
  /** The pi-optchat the app is built with (`BUILT`): what is out is never less than it, even before anything was heard. */
  built?: string;
}

/** A Pi that runs. `managed`: it is the one the app installed, so the app's to update. `listed`: it was found on your PATH. */
interface Found extends Launch { path: string; managed: boolean; listed: boolean; version: string }
/** Where Pi has pi-optchat from, by the line `pi list` prints over its folder: npm (`npm:pi-optchat`, or with ` (filtered)`
 * after it when Pi loads only some of it), the app's to update; a version pinned in Pi's settings (`npm:pi-optchat@0.12.2`),
 * which `pi update` keeps; or a folder of yours. */
type Source = 'npm' | 'pinned' | 'folder';
const source = (line = ''): Source => /^npm:pi-optchat( \(filtered\))?$/.test(line) ? 'npm' : line.startsWith('npm:pi-optchat@') ? 'pinned' : 'folder';
/** What the app leaves alone, in a few words: for a pi-optchat it cannot update. */
const ALONE: Record<Exclude<Source, 'npm'>, string> = { pinned: 'Pinned to its version in Pi\'s settings: change it there.', folder: 'A folder of yours: update it there.' };
/** What one look found: the Pi, if there is one, where its pi-optchat came from, and what the page is told. Everything that
 * asks reads the same look. */
interface Checked { found?: Found; source?: Source; state: Omit<State, 'job'> }
/** How much of what an install printed is kept to explain its failure, and how much of one line. */
const TAIL = 4000, LINE = 1000;
const Manifest = Type.Object({ name: Type.Literal('pi-optchat'), version: Type.String() });
/** pi-optchat's `package.json` in `path`, if that is where it is. */
const manifest = (path: string) => {
  try { const read: unknown = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')); return Value.Check(Manifest, read) ? read : undefined; } catch { return undefined; }
};
const LATEST = Type.Object({ version: Type.String({ pattern: '^\\d+\\.\\d+\\.\\d+' }) });
/** Where the newest of each is asked: Pi where Pi itself asks (its terminal's "Update Available", and `pi update`), so the app
 * says what Pi says and `pi update self` installs what the app saw; pi-optchat where `pi update npm:pi-optchat` gets it. */
const FEEDS = { pi: 'https://pi.dev/api/latest-version', optchat: 'https://registry.npmjs.org/pi-optchat/latest' } satisfies Record<What, string>;
declare const __BUILT_OPTCHAT__: string | undefined;
/** The pi-optchat the app is built with: written into the desktop app's bundle as it is built (`vite.desktop.config.ts`),
 * which has no node_modules, and read from the app's own node_modules where it runs as it is. */
export const BUILT = typeof __BUILT_OPTCHAT__ === 'string' ? __BUILT_OPTCHAT__ : (() => {
  try { return manifest(dirname(dirname(fileURLToPath(import.meta.resolve('pi-optchat/files')))))?.version; } catch { return undefined; }
})();
/** The newest Pi or pi-optchat that is out, as its feed says. Nothing when that is not answered in five seconds, and nothing
 * asked while Pi is told to stay offline (`PI_OFFLINE`, as Pi does). */
export async function newest(what: What): Promise<string | undefined> {
  if (process.env.PI_OFFLINE) return undefined;
  try {
    const response = await fetch(FEEDS[what], { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) }), read: unknown = await response.json();
    return response.ok && Value.Check(LATEST, read) ? read.version : undefined;
  } catch { return undefined; }
}
const same = (a: string, b: string) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
const runs = (file: string) => { try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } };
/** The file a command is, as a whole path, so that it is the same file wherever it is run from: a window runs in its own
 * folder. A name is looked up on the PATH as a shell does, less the entries that are not whole paths, since those mean
 * another folder in each place. */
const where = (command: string) => command.includes(sep) ? resolve(command)
  : (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(directory => join(directory, command)).find(runs);
/** A word as a shell reads it, whole and as it is: in single quotes when it has more in it than a plain path does. */
const word = (text: string) => /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
/** A command as a line for a terminal. */
export const shown = ({ command, args }: Launch, more: readonly string[] = []) => [command, ...args, ...more].map(word).join(' ');

export function missingLogin(pi: Launch, terminal: boolean): State['login'] {
  const instructions = terminal ? 'Log in with your account here, or in a terminal (anthropic, openai-codex, github-copilot or another), then check again:'
    : 'Run this in a terminal, replacing anthropic with your provider if needed. OptChat will check when you return.';
  return { state: 'missing', providers: [], terminal, message: `No model provider is logged in. ${instructions}`, command: shown(pi, ['auth', 'login', 'anthropic']) };
}

/** Runs a command to its end, without a terminal: in its own session it cannot ask one a question, and is killed with what it
 * started when its time is up, or when `signal` says so. `missing`: there is no such command. `output` is everything it
 * printed, or with `tail` only that much of its end, for a command that may print without end. `onLine` gets each line as it
 * is printed. */
function run({ command, args }: Launch, more: readonly string[], { cwd, timeout, signal, tail, onLine }: { cwd: string; timeout: number; signal: AbortSignal; tail?: number; onLine?: (line: string) => void }) {
  return new Promise<{ code: number | null; missing: boolean; output: string }>(resolve => {
    const child = spawn(command, [...args, ...more], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let output = '', rest = '';
    const say = (text: string) => { const line = stripVTControlCharacters(text).replace(/\s+/g, ' ').trim(); if (line) onLine?.(line); };
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      if (tail !== undefined) output = output.slice(-tail);
      // A progress bar redraws its line with a carriage return: each redraw is a line here.
      const lines = (rest + chunk.toString()).split(/\r\n|\r|\n/);
      rest = (lines.pop() ?? '').slice(-LINE); // A line that never ends is not kept whole.
      for (const line of lines) say(line);
    };
    child.stdout.on('data', read); child.stderr.on('data', read);
    // Its output is let go of as well: something it started and left behind may hold that open after it is gone itself.
    const end = () => { killTree(child); child.stdout.destroy(); child.stderr.destroy(); }, kill = setTimeout(end, timeout);
    if (signal.aborted) end(); else signal.addEventListener('abort', end);
    const done = (code: number | null, missing = false) => { clearTimeout(kill); signal.removeEventListener('abort', end); say(rest); resolve({ code, missing, output: stripVTControlCharacters(output).trim() }); };
    child.once('error', error => done(null, 'code' in error && error.code === 'ENOENT'));
    child.once('close', code => done(code));
  });
}
/** Why Pi cannot be installed here, if it cannot: there is no npm, or the Node.js on the PATH is older than Pi runs on (`node`,
 * its version, if there is one), as the one a Linux distribution installs often is. Said with what to do instead. */
export function unrunnable(npm: boolean, node: string | undefined): string | undefined {
  // The app reads your shell's PATH as it starts, so a Node.js installed or picked since is seen once it is started again.
  const get = 'Install it from nodejs.org or with nvm, then quit and open OptChat again.';
  if (!npm || !node) return `Not installed. Pi needs Node.js ${MINIMUM_NODE.replace(/\.0$/, '')} or newer with npm, and none was found on this machine. ${get}`;
  if (older(node, MINIMUM_NODE)) return `Not installed. Pi needs Node.js ${MINIMUM_NODE.replace(/\.0$/, '')} or newer, and this machine has ${node}. ${get.replace('it', 'a newer one')}`;
}
/** What opens a `.command` file in a terminal of its own on this system: macOS's `open`. Elsewhere there is none yet, and the
 * page shows the command to run. */
export const terminal = (): Launch | undefined => process.platform === 'darwin' ? { command: '/usr/bin/open', args: [] } : undefined;

/** Whether an install reached what it was for (`target`, the version that was out when it was asked for; with none, one that
 * the app can run), and if not, why, in a few words. */
function short(what: What, need: State[What], target: string | undefined): string | undefined {
  const name = what === 'pi' ? 'Pi' : 'pi-optchat';
  if (need.state === 'ok') return target === undefined || need.version === undefined || !older(need.version, target) ? undefined : `${name} is at ${need.version}, not ${target}.`;
  if (need.state === 'missing') return `${name} is not there.`;
  if (need.state === 'old') return `${name} ${need.version} is still older than ${what === 'pi' ? MINIMUM_PI : MINIMUM_OPTCHAT}.`;
  return need.message ?? `${name} could not be read.`;
}

export class Setup {
  private readonly options: Required<Omit<SetupOptions, 'opener' | 'installed' | 'latest' | 'built'>> & Pick<SetupOptions, 'opener' | 'installed' | 'latest' | 'built'>;
  /** The Pi the app installed, if it has. */
  private readonly managed: Launch;
  private checked?: Promise<Checked>;
  private job?: NonNullable<State['job']> & { target?: string };
  /** Installs that are running, one after another, with one of Pi among them: until they end, its files may be half swapped. */
  private installing?: Promise<boolean>;
  /** An install is asked for or running. */
  private busy = false;
  private pushing?: ReturnType<typeof setTimeout>;
  private readonly closing = new AbortController();
  /** The newest Pi and pi-optchat that are out, as last heard (none until a feed answered); `daily` asks again. */
  private readonly newest: Partial<Record<What, string>> = {};
  private daily?: ReturnType<typeof setInterval>;
  constructor({ app, cwd, push, opener, installed, latest, built, pi = { command: 'pi', args: [] }, npm = { command: 'npm', args: [] } }: SetupOptions) {
    this.options = { app, cwd, push, pi, npm, opener, installed, latest, built };
    this.managed = { command: join(app, 'pi', 'node_modules', '.bin', 'pi'), args: [] };
  }
  /** Asks what the newest Pi and pi-optchat are now and once a day after, if the setup was told how, and tells the page. What
   * is out is only told of: nothing is installed until you ask. */
  watch() {
    if (!this.options.latest || this.daily || this.closing.signal.aborted) return;
    const ask = () => void this.learn().then(() => this.push());
    ask();
    this.daily = setInterval(ask, 24 * 60 * 60_000);
    this.daily.unref();
  }
  /** The Pi a window runs: yours if you have one, else the one the app installed. A window waits for an install of Pi that is
   * running, so it starts on the Pi that is there afterwards. */
  async launch(): Promise<Launch> {
    await this.installing;
    let { found } = await this.look();
    // It may have been installed since, in a terminal: the page hears of what a second look finds.
    if (!found) { ({ found } = await this.look(true)); void this.push(); }
    if (!found) throw new Error('Pi is not installed. Open the settings to install it.');
    return found;
  }
  async packages(change: Params<'packages'>['change']) {
    if (this.busy) throw new Error('An install is already running.');
    if (change) this.busy = true;
    try { return await packages(await this.launch(), this.options.cwd, change); }
    finally { if (change) this.busy = false; }
  }
  /** The versions of Pi and pi-optchat a Pi started now runs: Pi's as last checked, which an install here checks again. */
  async versions() {
    const [{ found }, optchat] = await Promise.all([this.look(), this.optchatVersion()]);
    return { pi: found?.version, optchat };
  }
  /** The version of pi-optchat a Pi started now loads: read from its folder as it is now, since a pull in a checkout changes it
   * with nothing to say so. Which folder that is, is as last checked; a version other than the one found then is a reason to
   * look again, and the page hears of what that finds. */
  async optchatVersion() {
    const { path, version: found } = (await this.look()).state.optchat, version = path === undefined ? undefined : manifest(path)?.version;
    if (version !== found) void this.look(true).then(() => this.push()).catch(() => {});
    return version;
  }
  /** What is there, as last checked; `fresh` checks again. */
  async state({ fresh = false }: Params<'setup'> = {}): Promise<State> {
    if (fresh) await Promise.all([this.learn(), this.look(true)]);
    const { state } = await this.current();
    if (!this.job) return state;
    // A terminal might have fixed a failed install. Judge it by the version asked for, not the newest one today.
    const { target, ...job } = this.job;
    if (job.state === 'failed' && short(job.what, state[job.what], target) === undefined) {
      this.job = undefined;
      return state;
    }
    return { ...state, job };
  }
  /** Starts an install, or an update of what is too old or has a newer one out; `all` updates each that can be, Pi first, and
   * stops at one that fails. One runs at a time, and only of what is the app's to change: a Pi goes into the app's own folder
   * with npm, running no package's scripts, a Pi of yours updates itself (`pi update self`), and pi-optchat is installed by the
   * Pi that has it. `ended` says, once all of it has ended, whether all of it worked. */
  async install({ what }: Params<'install'>): Promise<{ ended: Promise<boolean> }> {
    // Taken at once, before anything is looked at: a second click meanwhile is refused, not run beside the first.
    if (this.busy) throw new Error('An install is already running.');
    this.busy = true;
    let each: What[], starts: string;
    // What each is to reach: the version that is out now, also for one that is not there or too old to run (where none is
    // known, one that runs). Not what is out by the time it runs, nor whatever it is updated to.
    const targets = new Map<What, string | undefined>();
    try {
      const { state } = await this.current();
      each = what === 'all' ? (['pi', 'optchat'] as const).filter(what => state[what].installable) : [what];
      if (!each.length) throw new Error('Everything is up to date.');
      for (const what of each) targets.set(what, this.out(what));
      const [[launch, args]] = await Promise.all(each.map(what => this.plan(what))); // Refused before anything runs.
      starts = `Running: ${shown(launch, args)}`;
      mkdirSync(this.options.app, { recursive: true });
    } catch (error) { this.busy = false; throw error; }
    // Said before the answer, which comes after it: by then the page shows it under way, and has no Update to click again.
    this.job = { what: each[0], state: 'running', line: starts };
    await this.push().catch(() => {});
    const ended = (async () => {
      let done = false, failed = false;
      for (const [what, target] of targets) {
        // Each is planned on what is there by then: pi-optchat is updated by the Pi that the update before put there. One
        // that has reached what it is for by then is passed over; one that has not and cannot be done any more fails, and
        // says where it is and why.
        const shortfall = short(what, (await this.current()).state[what], target);
        if (shortfall === undefined) continue;
        const plan = await this.plan(what).catch((error: unknown) => error instanceof Error ? error : new Error(String(error)));
        if (plan instanceof Error) {
          this.job = { what, target, state: 'failed', line: (plan.message === shortfall ? shortfall : `${shortfall} ${plan.message}`).slice(0, 300) };
          void this.push();
          failed = true;
          break;
        }
        if (!await this.work(what, plan[0], plan[1], target)) { failed = true; break; }
        done = true;
      }
      if (done) this.options.installed?.();
      return !failed && !this.closing.signal.aborted;
    })().finally(() => { this.busy = false; if (this.installing === ended) this.installing = undefined; });
    if (each.includes('pi')) this.installing = ended;
    return { ended };
  }
  /** How one thing is installed or updated: which command, with what. */
  private async plan(what: What): Promise<[Launch, readonly string[]]> {
    const { found, state } = await this.current(), need = state[what];
    if (need.state === 'ok' && !need.installable) throw new Error(need.message ?? 'It is installed already, and up to date.');
    if (!need.installable) throw new Error(need.message ?? 'Install Pi first.');
    // A Pi of yours updates itself, in the way you installed it; the app's own, and a first Pi, go into the app's folder.
    if (what === 'pi') return found && !found.managed ? [found, ['update', 'self']] : [this.npm(), this.into('latest')];
    if (!found) throw new Error('Install Pi first.');
    return [found, [need.state === 'missing' ? 'install' : 'update', OPTCHAT]];
  }
  /** The Node.js npm and Pi run on: the PATH's, which both ask for (`#!/usr/bin/env node`), whatever is beside npm; or npm's
   * command itself where that is Node running npm's script (`args`). */
  private node() { const { command, args } = this.options.npm; return where(args.length ? command : 'node'); }
  /** The npm that installs Pi into the app's folder, by its whole path, and what it is told to install there. */
  private npm() { const { npm } = this.options; return { ...npm, command: where(npm.command) ?? npm.command }; }
  private into(range: string) { return ['install', '--prefix', join(this.options.app, 'pi'), '--ignore-scripts', '--no-audit', '--no-fund', `${PI_PACKAGE}@${range}`]; }
  /** Asks what the newest Pi and pi-optchat are. One that is not answered leaves what was last heard: the app may be offline a while. */
  private async learn() {
    const { latest } = this.options;
    if (latest) await Promise.all((['pi', 'optchat'] as const).map(async what => { this.newest[what] = await latest(what) ?? this.newest[what]; }));
  }
  /** Runs an install, which worked if what it was for is there afterwards (`short`): the version that was out (`target`). */
  private async work(what: What, launch: Launch, args: readonly string[], target: string | undefined) {
    this.job = { what, state: 'running', line: `Running: ${shown(launch, args)}` };
    void this.push();
    let failed: string | undefined, last = '';
    const { code, missing, output } = await run(launch, args, {
      cwd: this.options.app, timeout: 30 * 60_000, signal: this.closing.signal, tail: TAIL,
      onLine: line => {
        last = line;
        if (/error|fail/i.test(line)) failed ??= line;
        // An install prints faster than anyone reads: the latest line goes out once a second.
        this.job = { what, state: 'running', line: line.slice(0, 200) };
        this.pushing ??= setTimeout(() => void this.push(), 1000);
      },
    });
    if (this.closing.signal.aborted) return false;
    // It worked if what it was for is there now, whatever the command said of itself.
    await this.look(true);
    const name = basename(launch.command), shortfall = short(what, (await this.current()).state[what], target);
    const why = missing ? `${launch.command} was not found on this machine.` : code === 0 ? `${name} ran to its end, but ${shortfall}` : `${name} ended with code ${code}: ${failed ?? last}`;
    this.job = shortfall === undefined ? { what, state: 'done', line: 'Done.' } : { what, target, state: 'failed', command: shown(launch, args), output, line: why.slice(0, 300) };
    void this.push();
    return this.job.state === 'done';
  }
  /** Opens a terminal of your own in which Pi signs you in to `provider`: `pi auth login`, which needs a terminal, and opens
   * your browser itself. The line is written to a file in the app's folder and that file is opened. Nothing from the page is
   * in it but the provider, which is one of the few the protocol names. What is asked, typed and stored there is between you
   * and Pi: the app reads none of it. */
  async signIn(params: Params<'signIn'>) {
    if (!Value.Check(methods.signIn.params, params)) throw new Error('Not a provider the app signs in to.');
    const folder = process.env.PI_CODING_AGENT_DIR;
    return this.openTerminal(params.provider, shown(await this.launch(), ['auth', 'login', params.provider]), folder);
  }
  /** Open a fixed sign-in command assembled on the server. Only a local Pi inherits our Pi folder. */
  async openTerminal(name: string, command: string, folder?: string) {
    const { opener, app } = this.options;
    const file = join(app, `sign-in-${name}.command`);
    if (!opener) throw new Error(`The app cannot open a terminal on this system. Run this in one: ${command}`);
    const lines = ['#!/bin/sh', ...folder ? [`export PI_CODING_AGENT_DIR=${word(folder)}`] : [], command, 'echo', `echo 'You can close this window and go back to OptChat.'`];
    mkdirSync(app, { recursive: true });
    rmSync(file, { force: true }); // Written anew, so that it is this server's file with this mode, whatever was there.
    writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o700, flag: 'wx' });
    const { code, output } = await run(opener, [file], { cwd: app, timeout: 20_000, signal: this.closing.signal });
    if (code !== 0) throw new Error(`Could not open a terminal: ${output || basename(opener.command)}`);
  }
  /** Whether Pi can use `provider` now. Pi is asked for its word only: it refreshes nothing, and prints no credential. */
  async signedIn({ provider }: Params<'signedIn'>): Promise<Result<'signedIn'>> {
    const pi = await this.launch(), check = ['auth', 'check', '--provider', provider];
    const { output } = await this.ask(pi, [...check, '--json', '--no-refresh'], 20_000);
    let answer: unknown;
    try { answer = JSON.parse(output.split('\n').findLast(line => line.startsWith('{')) ?? ''); } catch {} // Its answer, past any warning.
    if (Value.Check(methods.signedIn.result, answer)) return { status: answer.status };
    // Pi's third word is `invalid`: it cannot read its own logins. Asking again would not change that; asking in a terminal shows it.
    const folder = process.env.PI_CODING_AGENT_DIR; // Asked where this Pi keeps its files, as the sign-in is.
    throw new Error(`Pi could not say whether it is signed in. Try in a terminal: ${folder ? `PI_CODING_AGENT_DIR=${word(folder)} ` : ''}${shown(pi, check)}`);
  }
  /** Ends what is running: the server is closing. What an install left half done, the next one puts right. */
  close() { this.closing.abort(); clearTimeout(this.pushing); clearInterval(this.daily); }
  private async push() {
    clearTimeout(this.pushing);
    this.pushing = undefined;
    this.options.push(await this.state());
  }

  /** The newest Pi or pi-optchat the app knows is out: what its feed last said, and for pi-optchat never less than the one the
   * app is built with, which is no answer from npm (`checked` is only said of what a feed answered). */
  private out(what: What) {
    const heard = this.newest[what], floor = what === 'optchat' ? this.options.built : undefined;
    return heard && floor ? older(heard, floor) ? floor : heard : heard ?? floor;
  }
  /** The last look, and a newer Pi or pi-optchat that is out beside one that is otherwise fine (`latest`): it has an Update and
   * the command that does it in a terminal, but for a pi-optchat that is a folder of yours, which is only told of. Its version
   * stays as fine as it was. */
  private async current(): Promise<Checked> {
    const checked = await this.look(), { found, source, state } = checked, { pi: heardPi, optchat: heardOptchat } = this.newest;
    if (!found) return checked;
    const optchatOut = this.out('optchat');
    const named = this.named(found), behind = (need: State['optchat'], out?: string): out is string => need.state === 'ok' && need.version !== undefined && out !== undefined && older(need.version, out);
    const piNeed: State['pi'] = { ...state.pi, ...heardPi && { checked: true } }, optchatNeed: State['optchat'] = { ...state.optchat, ...heardOptchat && { checked: true } };
    const pi: State['pi'] = behind(state.pi, heardPi) ? { ...piNeed, latest: heardPi, installable: true, ...found.managed
      ? { message: `${heardPi} is available.` }
      : { message: `${heardPi} is available. Update it here, or in a terminal:`, command: shown(named, ['update', 'self']) } } : piNeed;
    const optchat: State['optchat'] = behind(state.optchat, optchatOut) ? { ...optchatNeed, latest: optchatOut, ...source === 'npm'
      ? { installable: true, message: `${optchatOut} is available. Update it here, or in a terminal:`, command: shown(named, ['update', OPTCHAT]) }
      : { message: ALONE[source ?? 'folder'] } } : optchatNeed;
    return { ...checked, state: { ...state, pi, optchat } };
  }
  /** In a terminal, a Pi on your PATH goes by its name; the app's own, while it is not on it, by where it is. */
  private named({ listed, path, args }: Found): Launch { return { command: listed ? this.options.pi.command : path, args }; }
  /** What is there: as last looked, or looked for again. One look at a time, each after the one before it, so what the page
   * is told last is what was found last. */
  private look(fresh = false) {
    const before = this.checked;
    return fresh || !before ? this.checked = (async () => { await before; return this.check(); })() : before;
  }
  /** One of Pi's commands that ends by itself, and everything it printed. */
  private ask(launch: Launch, args: string[], timeout: number) { return run(launch, args, { cwd: this.options.cwd, timeout, signal: this.closing.signal }); }
  private async find(): Promise<Found | undefined> {
    for (const [{ command, args }, listed] of [[this.options.pi, true], [this.managed, false]] as const) {
      const path = where(command);
      if (!path) continue;
      const launch = { command: path, args }, { code, output } = await this.ask(launch, ['--version'], 10_000);
      // Only a Pi that ran to its end and said its version is one. A `pi` that did not is passed over for the next: the app
      // neither runs a chat through it nor changes it.
      const version = code === 0 ? /\bv?(\d+\.\d+\.\d+)\b/.exec(output)?.[1] : undefined;
      // The app's own Pi is the app's wherever it was found: its folder may be on your PATH by now.
      if (version) return { ...launch, listed, managed: same(path, this.managed.command), path, version };
    }
  }
  private async check(): Promise<Checked> {
    const found = await this.find(), unknown = { state: 'unknown' as const };
    if (!found) {
      // The app installs Pi with npm: with no npm, or a Node.js too old for Pi, it says so in place of an Install that fails.
      const npm = where(this.options.npm.command), node = npm && this.node();
      // A Node.js that does not run to its end (a version manager's shim with no version picked) is none.
      const said = node ? await this.ask({ command: node, args: [] }, ['--version'], 10_000) : undefined;
      const version = said?.code === 0 ? /v?(\d+\.\d+\.\d+)/.exec(said.output)?.[1] : undefined;
      const why = unrunnable(npm !== undefined, version);
      return { state: { pi: { state: 'missing', ...why ? { message: why } : { installable: true, message: 'Not installed. The app can install it into its own folder, where it changes nothing else on this machine.' } }, optchat: unknown, login: { ...unknown, providers: [] } } };
    }
    const { path, managed, listed, version } = found, named = this.named(found);
    const pi: State['pi'] = {
      version, path,
      // Its folder as it is, whatever is in its name, then the PATH there was.
      ...!listed && { shell: `export PATH=${word(dirname(path))}:"$PATH"` },
      ...!older(version, MINIMUM_PI) ? { state: 'ok' }
        : managed ? { state: 'old', installable: true, message: `Older than ${MINIMUM_PI}, which this app is tested with.` }
        : { state: 'old', installable: true, message: `Older than ${MINIMUM_PI}, which this app is tested with. Update it here, or in a terminal:`, command: shown(named, ['update', 'self']) },
    };
    const [{ source, ...optchat }, offered] = await Promise.all([this.optchat(found, named), this.models(found)]), terminal = this.options.opener !== undefined;
    const providers = [...new Set(offered?.map(model => model.provider))].sort();
    const login: State['login'] = !offered ? { state: 'unknown', providers, message: 'Pi did not say which models it can use.' }
      : providers.length ? { state: 'ok', providers, terminal }
      : missingLogin(named, terminal);
    return { found, source, state: { pi, optchat, login } };
  }
  /** pi-optchat as this Pi has it: `pi list` prints each package's source and under it the folder it is in. A package from npm
   * is the app's to install and update; one pinned to a version, or a folder of yours (a checkout), is not (`source`). */
  private async optchat(pi: Found, named: Launch): Promise<State['optchat'] & { source?: Source }> {
    const { code, output } = await this.ask(pi, ['list', '--no-approve'], 20_000);
    if (code !== 0) return { state: 'unknown', message: 'Pi did not list its packages.', command: shown(named, ['list']) };
    const lines = output.split('\n').map(line => line.trim());
    for (const [at, path] of lines.entries()) {
      if (!isAbsolute(path)) continue;
      const version = manifest(path)?.version;
      if (version === undefined) continue;
      const from = source(lines[at - 1]);
      if (!older(version, MINIMUM_OPTCHAT)) return { state: 'ok', version, path, source: from };
      return { state: 'old', version, path, source: from, ...from === 'npm'
        ? { installable: true, message: `Older than ${MINIMUM_OPTCHAT}, which this app needs. Update it here, or in a terminal:`, command: shown(named, ['update', OPTCHAT]) }
        : { message: `Older than ${MINIMUM_OPTCHAT}, which this app needs. ${ALONE[from]}` } };
    }
    return { state: 'missing', installable: true, message: 'Not installed in this Pi. Install it here, or in a terminal:', command: shown(named, ['install', OPTCHAT]) };
  }
  /** The models Pi can use and what it runs on by itself, asked of a Pi started for the question (`catalog`). */
  async catalog() { return catalog(await this.launch(), this.options.cwd, this.closing.signal); }
  private models(launch: Launch) { return catalog(launch, this.options.cwd, this.closing.signal).then(({ models }) => models, () => undefined); }
}
