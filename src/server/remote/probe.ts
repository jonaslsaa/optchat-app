import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';

const run = promisify(execFile);
async function ask(command: string, args: string[]) {
  try {
    const { stdout } = await run(command, args, { timeout: 10_000, maxBuffer: 256 * 1024, env: { ...process.env, PI_OFFLINE: '1' } });
    return stripVTControlCharacters(stdout).trim();
  } catch { return undefined; }
}

/** As in Setup, ask Pi where it loads its packages from. A global npm install isn't necessarily in this Pi. */
export async function packages(piPath?: string) {
  const command = piPath?.replace(/^~\//, homedir() + '/') ?? 'pi';
  const candidates = command.includes('/') ? [resolve(command)] : (process.env.PATH ?? '').split(':').filter(isAbsolute).map(dir => join(dir, command));
  const path = candidates.find(path => {
    try {
      if (!statSync(path).isFile()) return false;
      accessSync(path, constants.X_OK);
      return true;
    } catch { return false; }
  });
  if (!path) return {};
  const [version, list] = await Promise.all([ask(path, ['--version']), ask(path, ['list', '--no-approve'])]);
  const pi = { path, version };
  if (!version || list === undefined) return { pi: { ...pi, error: !version ? 'Pi did not report its version.' : 'Pi did not list its packages.' } };
  for (const folder of list.split('\n').map(s => s.trim()).filter(isAbsolute)) {
    try {
      const pkg: { name?: unknown; version?: unknown } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
      if (pkg.name === 'pi-optchat' && typeof pkg.version === 'string') return { pi, optchat: { path: folder, version: pkg.version } };
    } catch { /* Not an installed package. */ }
  }
  return { pi };
}

/** Probe in a fresh process: an upgrade can replace both files.js and the modules it re-exports while the
 * daemon is still running. Resolve the installed package's own export, not the app's bundled pi-optchat. */
export async function workerSocket(optchat: { path: string; version: string }, dir: string, protocol: number) {
  const code = `import * as files from 'pi-optchat/files';
    console.log(JSON.stringify({ protocol: files.REMOTE_PROTOCOL, socket: files.profileSocket?.(process.argv[1], 'remote') }));`;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', code, dir], { cwd: optchat.path, timeout: 10_000 })
    .catch((error: { stderr?: string }) => {
      const detail = error.stderr?.trim().split('\n').at(-1);
      throw new Error(`Could not read remote pi-optchat ${optchat.version}'s protocol${detail ? `: ${detail}` : '.'}`);
    });
  const remote: { protocol?: number; socket?: string } = JSON.parse(stdout);
  if (remote.protocol !== protocol || !remote.socket) throw new Error(`Remote pi-optchat ${optchat.version} uses protocol ${remote.protocol ?? 'unknown'}; Home needs ${protocol}. Update pi-optchat.`);
  return remote.socket;
}

async function systemd() {
  if (process.platform !== 'linux') return;
  const [user, linger] = await Promise.all([ask('systemctl', ['--user', 'show', '--property=Version']),
    ask('loginctl', ['show-user', String(process.getuid!()), '--property=Linger', '--value'])]);
  return { user: user !== undefined, linger: linger === undefined ? undefined : linger === 'yes' };
}

export async function probe(piPath?: string) {
  const [installed, linux] = await Promise.all([packages(piPath), systemd()]);
  return { home: homedir(), hostname: hostname(), node: { path: process.execPath, version: process.versions.node }, ...installed, systemd: linux };
}
export type Probe = Awaited<ReturnType<typeof probe>>;
