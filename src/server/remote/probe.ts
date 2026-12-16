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
