import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

const MARK = '__OPTCHAT_APP_ENVIRONMENT__';
/** What the shell says of itself and not of you: where it stands, how deep it is, what it last ran. */
const ITS_OWN = new Set(['_', 'SHLVL', 'PWD', 'OLDPWD']);
/** What the desktop session the app was opened in says of itself: its screen, its message bus, where its sockets are. A login
 * shell started without a terminal can have other values for these, or none, and the window and what it opens need the
 * session's own. */
const SESSION = ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'XAUTHORITY'];

/** The environment a shell printed between two marks with `env -0`: a name and its value, parted by NUL, so a value may have
 * line breaks. What the shell's startup files print around the marks is not read. Without both marks there is none. */
export function parseEnvironment(output: string): Record<string, string> | undefined {
  const parts = output.split(MARK);
  if (parts.length < 3) return undefined;
  return Object.fromEntries(parts[1].split('\0').flatMap((entry): [string, string][] => {
    const at = entry.indexOf('='), name = entry.slice(0, at);
    return at > 0 && !ITS_OWN.has(name) ? [[name, entry.slice(at + 1)]] : [];
  }));
}
const runs = (file: string) => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } };
/** Your login shell: the one `$SHELL` names, else the one your account has, else bash, else sh. A desktop session on Linux may
 * set no `$SHELL`, and a machine may have no zsh. */
export function loginShell(env: NodeJS.ProcessEnv = process.env, account = () => userInfo().shell): string {
  let yours: string | null | undefined;
  try { yours = account(); } catch { /* No such account in /etc/passwd, as in a container. */ }
  return [env.SHELL, yours, '/bin/bash'].find((shell): shell is string => !!shell && isAbsolute(shell) && runs(shell)) ?? '/bin/sh';
}
/** The environment a new terminal of yours has, asked of your login shell as T3 Code does (`-ilc`, so the files that set your
 * PATH are read). An app opened from the Finder has only launchd's, in which neither `pi` nor `npm` nor `gh` is found, and one
 * opened from a Linux desktop often lacks what your shell's startup files add (nvm, a `~/.bashrc`). A shell that fails, or has
 * not answered after `timeout`, gives none: the app then runs with what it has. */
export function loginEnvironment(shell = loginShell(), timeout = 5000): Promise<Record<string, string> | undefined> {
  return new Promise(resolve => {
    // No terminal and a session of its own, so a shell that wants one cannot stop the app; nothing is typed to it.
    const child = spawn(shell, ['-ilc', `printf %s ${MARK}; /usr/bin/env -0; printf %s ${MARK}`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    let output = '';
    // The answer is whole once both marks are read. Not waited for: the shell's end, or the end of what it printed to, which
    // something a startup file left running may hold open for good.
    const done = () => { clearTimeout(late); child.stdout.destroy(); resolve(parseEnvironment(output)); };
    // A shell that hangs is killed with what it started (its session is its process group).
    const late = setTimeout(() => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* It is gone already. */ } done(); }, timeout);
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; if (output.split(MARK).length > 2) done(); });
    child.on('error', done);
    // A shell that ended without both marks has said all it will: what it printed is read once its output ends, or a moment
    // after, as something it left running may hold that open.
    child.on('exit', code => { if (code !== 0) done(); else { child.stdout.once('end', done); setTimeout(done, 200).unref(); } });
  });
}

/** Where the commands of tools that install for you alone are, which a desktop session's PATH often has none of: pip's and
 * pipx's, Volta's, mise's, npm's with a prefix of your own, and snaps. Only those that are there are added. */
export const USER_BINS = (home: string) => [join(home, '.local/bin'), join(home, '.volta/bin'), join(home, '.local/share/mise/shims'), join(home, '.npm-global/bin'), '/snap/bin'];
/** What the app's environment becomes: the login shell's (`shell`), over what the app was started with (`current`), but for
 * the desktop session's own (`SESSION`). The PATH is the shell's, then what else the app's had, then `USER_BINS`, each folder
 * once. A session that names no message bus is given the usual one when it is there (`/run/user/<uid>/bus`), so what the app
 * opens (a browser, your editor) can reach the desktop. Changes nothing of `current`. */
export function merged(current: NodeJS.ProcessEnv, shell: Record<string, string> | undefined, { home = homedir(), uid = process.getuid?.(), exists = existsSync }: { home?: string; uid?: number; exists?: (path: string) => boolean } = {}): Record<string, string> {
  const next: Record<string, string> = { ...shell };
  for (const name of SESSION) { const kept = current[name]; if (kept) next[name] = kept; }
  const folders = [shell?.PATH, current.PATH].flatMap(path => path?.split(delimiter) ?? []).filter(Boolean);
  next.PATH = [...new Set([...folders, ...USER_BINS(home).filter(folder => !folders.includes(folder) && exists(folder))])].join(delimiter);
  const bus = uid === undefined ? undefined : `/run/user/${uid}/bus`;
  if (!next.DBUS_SESSION_BUS_ADDRESS && bus && exists(bus)) next.DBUS_SESSION_BUS_ADDRESS = `unix:path=${bus}`;
  return next;
}
