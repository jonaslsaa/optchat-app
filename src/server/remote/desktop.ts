import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { ComputerStatus } from 'pi-optchat/files';
import type { MachineVersions } from '../../protocol.ts';

const run = promisify(execFile);
const keys = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS'];

/** SSH rarely inherits the desktop environment. Import only display/session coordinates,
 * never the rest of the user's environment (in particular PATH, credentials or Node flags). */
function displayVariables(output: string) {
  const session: NodeJS.ProcessEnv = {};
  for (const line of output.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0 && keys.includes(line.slice(0, at))) session[line.slice(0, at)] = line.slice(at + 1);
  }
  return session;
}

export async function desktopEnvironment() {
  if (process.platform !== 'linux') return process.env;
  const output = await run('systemctl', ['--user', 'show-environment'], { timeout: 2000 }).then(r => r.stdout, () => '');
  return { ...process.env, ...displayVariables(output) };
}

/** Keep a local fingerprint rather than writing the session values to worker.json. */
export function displayId(env: NodeJS.ProcessEnv) {
  if (process.platform !== 'linux' || !(env.DISPLAY || env.WAYLAND_DISPLAY)) return;
  return createHash('sha256').update(JSON.stringify(keys.map(key => env[key]))).digest('hex');
}

/** Resolve the same installed package as workerSocket, including after an in-place upgrade.
 * Only a short status travels over SSH, never driver output, paths or environment values. */
export async function probeDesktop(path: string): Promise<MachineVersions['desktop']> {
  const code = `import * as files from 'pi-optchat/files';
    console.log(JSON.stringify(await files.probeComputer?.() ?? null));`;
  try {
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', code], { cwd: path, env: await desktopEnvironment(), timeout: 18_000 });
    const status: ComputerStatus | null = JSON.parse(stdout);
    if (!status) return;
    if (status.ready === true) return 'ready';
    if (!status.installed) return 'missing';
    if (status.permissions) return 'permissions';
    if (status.issue?.includes('display server')) return 'headless';
    return 'unavailable';
  } catch { return 'unavailable'; }
}
