import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { MINIMUM_REMOTE, older } from '../versions.ts';
import type { MachineVersions } from '../../protocol.ts';
import { probeDesktop } from './desktop.ts';
import type { Targets } from './mux.ts';

const run = promisify(execFile);
async function ask(command: string, args: string[]) {
  try {
    const { stdout } = await run(command, args, { timeout: 10_000, maxBuffer: 256 * 1024, env: { ...process.env, PI_OFFLINE: '1' } });
    return stripVTControlCharacters(stdout).trim();
  } catch { return undefined; }
}

export function piCommand(piPath?: string) {
  const command = piPath?.replace(/^~\//, homedir() + '/') ?? 'pi';
  const candidates = command.includes('/') ? [resolve(command)] : (process.env.PATH ?? '').split(':').filter(isAbsolute).map(dir => join(dir, command));
  return candidates.find(path => {
    try {
      if (!statSync(path).isFile()) return false;
      accessSync(path, constants.X_OK);
      return true;
    } catch { return false; }
  });
}

/** As in Setup, ask Pi where it loads its packages from. A global npm install isn't necessarily in this Pi. */
async function discoverPackages(path: string) {
  const [version, list] = await Promise.all([ask(path, ['--version']), ask(path, ['list', '--no-approve'])]);
  const pi = { path, version };
  if (!version || list === undefined) return { pi: { ...pi, error: !version ? 'Pi did not report its version.' : 'Pi did not list its packages.' } };
  const lines = list.split('\n').map(s => s.trim());
  for (const [i, folder] of lines.entries()) {
    if (!isAbsolute(folder)) continue;
    try {
      const pkg: { name?: unknown; version?: unknown } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
      if (pkg.name === 'pi-optchat' && typeof pkg.version === 'string') return { pi, optchat: { path: folder, version: pkg.version }, updatable: /^npm:pi-optchat( \(filtered\))?$/.test(lines[i - 1]) };
    } catch { /* Not an installed package. */ }
  }
  return { pi };
}
type Packages = Awaited<ReturnType<typeof discoverPackages>>;
const packagesCache = new Map<string, Promise<Packages>>();
const socketCache = new Map<string, Promise<string>>();

export function invalidateProbeCache() {
  packagesCache.clear();
  socketCache.clear();
}

export async function packages(piPath?: string, fresh = false): Promise<Partial<Packages>> {
  const path = piCommand(piPath);
  if (!path) return {};
  if (!fresh) {
    const cached = packagesCache.get(path);
    if (cached) return cached;
  }
  const pending = discoverPackages(path).then(result => {
    // Cache only a complete Pi + pi-optchat resolution so missing or broken installs re-probe on retry.
    if (!result.optchat || 'error' in result.pi) {
      if (packagesCache.get(path) === pending) packagesCache.delete(path);
    }
    return result;
  }, error => {
    if (packagesCache.get(path) === pending) packagesCache.delete(path);
    throw error;
  });
  packagesCache.set(path, pending);
  return pending;
}

/** Probe in a fresh process: an upgrade can replace both files.js and the modules it re-exports while the
 * daemon is still running. Resolve the installed package's own export, not the app's bundled pi-optchat. */
export async function workerSocket(optchat: { path: string; version: string }, dir: string, protocol: number, fresh = false) {
  const key = `${optchat.path}\0${optchat.version}\0${dir}\0${protocol}`;
  if (!fresh) {
    const cached = socketCache.get(key);
    if (cached) return cached;
  }
  const code = `import * as files from 'pi-optchat/files';
    console.log(JSON.stringify({ protocol: files.REMOTE_PROTOCOL, socket: files.profileSocket?.(process.argv[1], 'remote') }));`;
  const pending = run(process.execPath, ['--input-type=module', '-e', code, dir], { cwd: optchat.path, timeout: 10_000 })
    .catch((error: { stderr?: string }) => {
      const detail = error.stderr?.trim().split('\n').at(-1);
      throw new Error(`Could not read remote pi-optchat ${optchat.version}'s protocol${detail ? `: ${detail}` : '.'}`);
    })
    .then(({ stdout }) => {
      const remote: { protocol?: number; socket?: string } = JSON.parse(stdout);
      if (remote.protocol !== protocol || !remote.socket) throw new Error(`Remote pi-optchat ${optchat.version} uses protocol ${remote.protocol ?? 'unknown'}; Home needs ${protocol}. Update pi-optchat.`);
      return remote.socket;
    })
    .catch(error => {
      // A protocol mismatch or broken export may be fixed out-of-band without restarting the daemon.
      invalidateProbeCache();
      throw error;
    });
  socketCache.set(key, pending);
  return pending;
}

async function systemd() {
  if (process.platform !== 'linux') return;
  const [user, linger] = await Promise.all([ask('systemctl', ['--user', 'show', '--property=Version']),
    ask('loginctl', ['show-user', String(process.getuid!()), '--property=Linger', '--value'])]);
  return { user: user !== undefined, linger: linger === undefined ? undefined : linger === 'yes' };
}

export async function probe(piPath?: string) {
  const [installed, linux] = await Promise.all([packages(piPath, true), systemd()]);
  return { maintenance: true, home: homedir(), hostname: hostname(), node: { path: process.execPath, version: process.versions.node }, ...installed, systemd: linux, desktop: installed.optchat && await probeDesktop(installed.optchat.path) };
}
export type Probe = Awaited<ReturnType<typeof probe>>;

export type Check = { protocol: number; cwd?: string; pi?: string; install?: 'all' | 'plugin' | 'update' };
export type Checked = { desktop?: MachineVersions['desktop']; node: string; pi?: string; optchat?: string; updatable?: boolean; need?: Check['install']; login?: boolean };

async function install(command: string, args: string[]) {
  const job = run(command, args, { timeout: 180_000 });
  job.child.stdin?.end(); // Never prompt on the daemon's stdin.
  try { await job; }
  catch (error) {
    const { killed, code } = error as { killed?: boolean; code?: string };
    if (code === 'ENOENT') throw new Error(`${command} was not found. Install it alongside Node.js and check again.`);
    throw new Error(`${command} ${args[0]} ${killed ? 'timed out' : 'failed'}. Check the connection to npm and permissions on this account, then try again.`);
  } finally { invalidateProbeCache(); }
}

const prefix = () => join(homedir(), '.optchat-remote/pi');
const installPi = () => install('npm', ['install', '--prefix', prefix(), '--ignore-scripts', '--no-audit', '--no-fund', '@earendil-works/pi-coding-agent@latest']);
function managed(path: string) {
  try { return realpathSync(path) === realpathSync(join(prefix(), 'node_modules/.bin/pi')); }
  catch { return false; }
}

async function compatible(optchat: { path: string; version: string }, protocol: number) {
  if (older(optchat.version, MINIMUM_REMOTE)) throw new Error(`Remote work requires pi-optchat ${MINIMUM_REMOTE} or newer.`);
  await workerSocket(optchat, homedir(), protocol);
}

/** Targets are minimum versions, never package specs. Re-read after each step: Pi can move, and an update can
 * return success without changing anything. Never turn an update into an install or replace a pinned package. */
export async function upgrade({ pi: command, protocol, targets }: { pi?: string; protocol: number; targets: Targets }): Promise<Checked> {
  async function inspect() {
    const { pi, optchat, updatable } = await packages(command, true);
    if (pi && 'error' in pi) throw new Error(pi.error);
    if (!pi?.version || !optchat) throw new Error('Install Pi and pi-optchat on this machine first.');
    if (targets.optchat && older(optchat.version, targets.optchat) && !updatable) throw new Error(`Update your pinned or local pi-optchat ${optchat.version} on the machine.`);
    return { pi: { ...pi, version: pi.version }, optchat, updatable };
  }
  invalidateProbeCache();
  let current = await inspect();
  if (targets.pi && older(current.pi.version, targets.pi)) {
    if (managed(current.pi.path)) await installPi();
    else await install(current.pi.path, ['update', 'self']);
    current = await inspect();
    if (older(current.pi.version, targets.pi)) throw new Error(`Pi is at ${current.pi.version}, not ${targets.pi}.`);
  }
  if (targets.optchat && older(current.optchat.version, targets.optchat)) {
    await install(current.pi.path, ['update', 'npm:pi-optchat']);
    current = await inspect();
    if (older(current.optchat.version, targets.optchat)) throw new Error(`pi-optchat is at ${current.optchat.version}, not ${targets.optchat}.`);
  }
  await compatible(current.optchat, protocol);
  const desktop = await probeDesktop(current.optchat.path);
  return { node: process.versions.node, pi: current.pi.version, optchat: current.optchat.version, updatable: current.updatable, ...(desktop && { desktop }) };
}

/** Run in the daemon: check the same package, protocol and account as a worker. Pi alone reads its credentials.
 * Never forward Pi's model list, the installer output, or the shell environment to the client. */
export async function check(spec: Check): Promise<Checked> {
  invalidateProbeCache();
  const { pi, optchat, updatable } = await packages(spec.pi, true);
  const versions = { node: process.versions.node, pi: pi?.version, optchat: optchat?.version, updatable };
  if (spec.cwd) {
    const path = resolve(homedir(), spec.cwd === '~' ? '' : spec.cwd.replace(/^~\//, ''));
    if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The folder ${path} does not exist. Choose another folder.`);
  }
  if (pi && 'error' in pi) throw new Error(`${pi.error} Check ${pi.path} on the machine.`);
  if (!pi) {
    if (spec.pi) throw new Error(`Pi not found at ${spec.pi}. Check the Pi path or leave it blank to install Pi.`);
    if (spec.install !== 'all') return { ...versions, need: 'all' };
    await installPi();
    return check({ ...spec, install: 'plugin' });
  }
  if (!optchat) {
    if (spec.install !== 'all' && spec.install !== 'plugin') return { ...versions, need: 'plugin' };
    await install(pi.path, ['install', 'npm:pi-optchat']);
    return check({ ...spec, install: undefined });
  }
  try {
    await compatible(optchat, spec.protocol);
  } catch (error) {
    if (!updatable) throw new Error(`Update your pinned or local pi-optchat ${optchat.version} on the machine. ${String(error)}`);
    if (spec.install !== 'update') return { ...versions, need: 'update' };
    await install(pi.path, ['update', 'npm:pi-optchat']);
    return check({ ...spec, install: undefined });
  }
  const models = await ask(pi.path, ['--offline', '--no-extensions', '--list-models']);
  if (models?.includes('No models available')) return { ...versions, login: true };
  if (!models?.match(/^provider\s+model\s+/m)) throw new Error('Pi could not list its models. Try pi --list-models on the machine.');
  const desktop = await probeDesktop(optchat.path);
  return desktop ? { ...versions, desktop } : versions;
}
