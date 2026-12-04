import { spawn } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** A file the agent named, opened in your editor. The name is the model's, so it is only ever a file that is there, under the
 * folder the window runs in: resolved with its links followed, and not a folder or anything else. Nothing of it is run: the
 * editor is started with the path as one argument, whole, and never through a shell. */
export function inside(cwd: string, path: string): string | undefined {
  try {
    const root = realpathSync(cwd), file = realpathSync(resolve(root, path)), from = relative(root, file);
    return from && from.split(sep)[0] !== '..' && !isAbsolute(from) && statSync(file).isFile() ? file : undefined;
  } catch { return undefined; }
}

const PICTURES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
/** A picture a reply shows by its path (`safe.ts`), as the page is sent it: an absolute path, resolved with its links followed,
 * to a file of one of these kinds by its name, of 10 MB at most. Not SVG, which can carry script. The path is the model's, and
 * the agent can read any file anyway: this only lets you see it, and nothing leaves the machine. */
export function picture(path: string) {
  try {
    // Not `//host/share` nor `\\host\share`: on Windows that is a network path, which signs in to its host to be looked up.
    if (!isAbsolute(path) || /^[\\/]{2}/.test(path)) return undefined;
    const file = realpathSync(path), type = PICTURES[extname(file).toLowerCase()], stat = statSync(file);
    return type && stat.isFile() && stat.size <= 10 * 1024 * 1024 ? { type, data: readFileSync(file) } : undefined;
  } catch { return undefined; }
}

type Line = (file: string, line?: number) => string[];
// `-g` only with a line: with it, a file whose name ends in `:12` would be read as line 12 of another.
const goto: Line = (file, line) => line ? ['-g', `${file}:${line}`] : [file];
const jetbrains: Line = (file, line) => line ? ['--line', String(line), file] : [file];
/** An editor the list knows: its name, the command it puts on your PATH, and `also` the other names it has on Linux (a snap's,
 * a Flatpak's, a distribution's). `app`: the command inside its macOS app, since most never put VS Code's `code` on the PATH.
 * `only`: the one system it is on. */
interface Editor { label: string; command: string; also?: readonly string[]; app?: string; appFirst?: true; only?: NodeJS.Platform; args: Line }
/** The editors a file opens in, as T3 Code lists them (its `contracts/src/editor.ts`): how each is told the line, the command it
 * puts on your PATH, and the one inside its app. Finder shows the file in its folder on macOS, and your file manager its
 * folder on Linux (`xdg-open`). */
export const EDITORS = {
  cursor: { label: 'Cursor', command: 'cursor', app: 'Cursor.app/Contents/Resources/app/bin/cursor', args: (file, line) => ['--classic', ...goto(file, line)] },
  vscode: { label: 'VS Code', command: 'code', also: ['com.visualstudio.code'], app: 'Visual Studio Code.app/Contents/Resources/app/bin/code', args: goto },
  'vscode-insiders': { label: 'VS Code Insiders', command: 'code-insiders', app: 'Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders', args: goto },
  vscodium: { label: 'VSCodium', command: 'codium', also: ['com.vscodium.codium'], app: 'VSCodium.app/Contents/Resources/app/bin/codium', args: goto },
  // Its app first, as T3 Code does: a `zed` on the PATH can be OpenZFS's event daemon (which is in an sbin, `runs` below).
  zed: { label: 'Zed', command: 'zed', also: ['zeditor', 'dev.zed.Zed'], app: 'Zed.app/Contents/MacOS/cli', appFirst: true, args: (file, line) => [line ? `${file}:${line}` : file] },
  idea: { label: 'IntelliJ IDEA', command: 'idea', also: ['intellij-idea-ultimate', 'intellij-idea-community', 'idea.sh'], app: 'IntelliJ IDEA.app/Contents/MacOS/idea', args: jetbrains },
  webstorm: { label: 'WebStorm', command: 'webstorm', also: ['webstorm.sh'], app: 'WebStorm.app/Contents/MacOS/webstorm', args: jetbrains },
  pycharm: { label: 'PyCharm', command: 'pycharm', also: ['pycharm-professional', 'pycharm-community', 'pycharm.sh'], app: 'PyCharm.app/Contents/MacOS/pycharm', args: jetbrains },
  // Not `open` on Linux, where /usr/bin/open is openvt, which starts a program on another console.
  finder: { label: 'Finder', command: '/usr/bin/open', only: 'darwin', args: file => ['-R', file] },
  files: { label: 'Files', command: 'xdg-open', only: 'linux', args: file => [dirname(file)] },
} satisfies Record<string, Editor>;
export type EditorId = keyof typeof EDITORS;
export const isEditor = (id: string): id is EditorId => Object.hasOwn(EDITORS, id);
const IDS = Object.keys(EDITORS).filter(isEditor);
/** What shows a file in its folder, which is only ever picked: never the editor a file opens in by itself. */
const SHOWS: readonly EditorId[] = ['finder', 'files'];
export interface Launch { command: string; args: string[] }
/** Where editors are looked for. The app opened from the Finder has your shell's PATH (`src/desktop/environment.ts`) unless
 * your shell did not answer; then `extra` is where editors put their commands that a desktop's PATH may not have: Homebrew's
 * on macOS; on Linux snaps', Flatpak's, JetBrains Toolbox's and your own. `apps` hold the macOS apps themselves. */
export interface Places { env: NodeJS.ProcessEnv; extra: string[]; apps: string[]; platform?: NodeJS.Platform }
const home = homedir();
const PLACES: Places = process.platform === 'darwin'
  ? { env: process.env, extra: ['/opt/homebrew/bin', '/usr/local/bin'], apps: ['/Applications', join(home, 'Applications')], platform: 'darwin' }
  : { env: process.env, extra: ['/usr/local/bin', '/snap/bin', join(home, '.local/bin'), '/var/lib/flatpak/exports/bin', join(home, '.local/share/flatpak/exports/bin'), join(home, '.local/share/JetBrains/Toolbox/scripts')], apps: [], platform: process.platform };
/** A command line's command: `zed` of `zed --wait`. */
const first = (line?: string) => line?.trim().split(/\s+/)[0] ?? '';
/** A program that runs, and is no system daemon: no editor is in an `sbin` (Ubuntu's /usr/sbin/zed is OpenZFS's). */
const runs = (file: string) => { try { accessSync(file, constants.X_OK); return statSync(file).isFile() && !/(^|\/)sbin$/.test(dirname(file)); } catch { return false; } };
/** The names an editor goes by. */
const names = ({ command, also = [] }: Editor) => [command, ...also];

/** The editors on this machine, in the list's order, each with what starts it: the one your `$VISUAL` or `$EDITOR` names by its
 * whole path, else its command, else the one in its app. */
export function installed({ env, extra, apps, platform = process.platform }: Places = PLACES): Installed {
  const folders = [...(env.PATH ?? '').split(delimiter).filter(isAbsolute), ...extra], yours = [env.VISUAL, env.EDITOR].map(first).filter(isAbsolute);
  return new Map(IDS.flatMap(id => {
    const editor: Editor = EDITORS[id], { command, app, appFirst, only } = editor;
    if (only && only !== platform) return [];
    const onPath = names(editor).flatMap(name => folders.map(folder => join(folder, name))), inApp = app ? apps.map(folder => join(folder, app)) : [];
    const at = isAbsolute(command) ? [command] : [...yours.filter(path => names(editor).includes(basename(path))), ...appFirst ? [...inApp, ...onPath] : [...onPath, ...inApp]];
    const found = at.find(runs);
    return found ? [[id, found] as const] : [];
  }));
}
export type Installed = Map<EditorId, string>;

/** The editor a file opens in: the one you picked while it is there, else your `$VISUAL` or `$EDITOR` when it is one of these
 * (a terminal editor, vim or nano, has no terminal to run in), else VS Code, else the first there is. Finder (and Files) is
 * only ever picked. */
export function preferred(found: Installed, choice?: string, env: NodeJS.ProcessEnv = process.env): EditorId | undefined {
  const named = [env.VISUAL, env.EDITOR].map(command => basename(first(command))).map(name => IDS.find(id => !SHOWS.includes(id) && names(EDITORS[id]).includes(name)));
  return [choice, ...named, 'vscode', ...IDS.filter(id => !SHOWS.includes(id))].find((id): id is EditorId => id !== undefined && isEditor(id) && found.has(id));
}
/** How `id`, started as `found` has it, opens `file` at `line`; with none, the Mac's text editor does (`open -t`): `open` on
 * the file itself would run a script or an app that has a handler for it. Elsewhere your file manager shows its folder, for
 * the same reason: `xdg-open` on the file would start a `.desktop` file. */
export function opening(found: Installed, id: EditorId | undefined, file: string, line?: number, platform: NodeJS.Platform = process.platform): Launch {
  const command = id && found.get(id);
  if (command && id) return { command, args: EDITORS[id].args(file, line) };
  return platform === 'darwin' ? { command: 'open', args: ['-t', file] } : { command: 'xdg-open', args: [dirname(file)] };
}

/** Starts it on its own: the server neither waits for it nor keeps it. */
export function launch({ command, args }: Launch) {
  spawn(command, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}
