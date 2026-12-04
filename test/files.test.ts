import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { describeOwner, lockProfile } from 'pi-optchat/files';
import { connect } from '../src/client.ts';
import { inside, installed, opening, preferred, type Installed, type Launch } from '../src/server/files.ts';
import { startServer } from '../src/server/server.ts';
import { fileTarget } from '../src/ui/paths.ts';
import { createProfile, temporaryHome } from './support.ts';

const home = temporaryHome(), cwd = realpathSync(mkdtempSync(join(home, 'cwd-')));
mkdirSync(join(cwd, 'src'));
for (const file of ['src/App.tsx', 'run.command']) writeFileSync(join(cwd, file), '');
writeFileSync(join(home, 'secret.txt'), '');
symlinkSync(join(home, 'secret.txt'), join(cwd, 'src', 'out.txt'));

test('a path the chat names is one relative to the window\'s folder, with a folder or a line, and nothing that leaves it', () => {
  assert.deepEqual(fileTarget('src/ui/App.tsx:42'), { path: 'src/ui/App.tsx', line: 42 });
  assert.deepEqual(fileTarget('./src/ui/App.tsx#L7C2'), { path: 'src/ui/App.tsx', line: 7 });
  assert.deepEqual(fileTarget('App.tsx:3:9'), { path: 'App.tsx', line: 3 });
  assert.deepEqual(fileTarget('.github/workflows/release.yml'), { path: '.github/workflows/release.yml' });
  for (const text of ['package.json', '../secret.txt', 'src/../../x.ts', '/etc/hosts', '~/x.ts', 'https://example.com/a.ts', 'src/a b.ts', 'npm test', 'src/ui/', 'v1.2.3', 'src/a.ts\n'])
    assert.equal(fileTarget(text), undefined, text);
});

test('only a file that is there, under the folder the window runs in, can be opened', () => {
  assert.equal(inside(cwd, 'src/App.tsx'), join(cwd, 'src/App.tsx'));
  assert.equal(inside(cwd, './src/App.tsx'), join(cwd, 'src/App.tsx'));
  for (const path of ['src', 'src/Gone.tsx', '../secret.txt', 'src/../../secret.txt', join(home, 'secret.txt'), 'src/out.txt', '/etc/hosts', ''])
    assert.equal(inside(cwd, path), undefined, path);
});

test('an editor is found by its command or, with launchd\'s PATH, inside its app, and yours is the one used unless you picked another', () => {
  const bin = mkdtempSync(join(home, 'bin-')), apps = mkdtempSync(join(home, 'apps-'));
  const put = (file: string) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, ''); chmodSync(file, 0o755); };
  // The `zed` on the PATH is OpenZFS's event daemon, which has Zed's name: Zed's app is looked in first.
  for (const file of [join(bin, 'code'), join(bin, 'vim'), join(bin, 'zed'), join(apps, 'Zed.app/Contents/MacOS/cli'), join(apps, 'Cursor.app/Contents/Resources/app/bin/cursor')]) put(file);
  const found = installed({ env: { PATH: '/usr/bin:/bin' }, extra: [bin], apps: [apps], platform: 'darwin' });
  assert.deepEqual([...found], [['cursor', join(apps, 'Cursor.app/Contents/Resources/app/bin/cursor')], ['vscode', join(bin, 'code')], ['zed', join(apps, 'Zed.app/Contents/MacOS/cli')], ['finder', '/usr/bin/open']]);
  assert.equal(preferred(found, undefined, {}), 'vscode');
  assert.equal(preferred(found, undefined, { EDITOR: 'zed --wait' }), 'zed');
  // A terminal editor has no terminal to run in, and an editor picked that is gone since is passed over too.
  assert.equal(preferred(found, 'vscodium', { VISUAL: 'vim' }), 'vscode');
  // `open` is no editor, and Finder is never yours unless you pick it.
  assert.equal(preferred(found, undefined, { EDITOR: '/usr/bin/open -R' }), 'vscode');
  assert.equal(preferred(found, 'cursor', { EDITOR: 'zed' }), 'cursor');
  assert.equal(preferred(new Map([['finder', '/usr/bin/open']]), undefined, {}), undefined);
  // Yours, named by its whole path, is the one started, before one on the PATH.
  const own = join(mkdtempSync(join(home, 'own-')), 'code');
  put(own);
  assert.equal(installed({ env: { PATH: '/usr/bin:/bin', EDITOR: `${own} --wait` }, extra: [bin], apps: [apps], platform: 'darwin' }).get('vscode'), own);
  const all: Installed = new Map([['cursor', '/c'], ['zed', '/z'], ['idea', '/i'], ['finder', '/usr/bin/open']]);
  assert.deepEqual(opening(all, 'cursor', '/a/b.ts', 42), { command: '/c', args: ['--classic', '-g', '/a/b.ts:42'] });
  // `-g` only with a line: a name that ends in `:12` is the file's whole name.
  assert.deepEqual(opening(all, 'cursor', '/a/log:12'), { command: '/c', args: ['--classic', '/a/log:12'] });
  assert.deepEqual(opening(all, 'zed', '/a/b.ts', 42), { command: '/z', args: ['/a/b.ts:42'] });
  assert.deepEqual(opening(all, 'idea', '/a/b.ts', 42), { command: '/i', args: ['--line', '42', '/a/b.ts'] });
  assert.deepEqual(opening(all, 'finder', '/a/b.ts', 42), { command: '/usr/bin/open', args: ['-R', '/a/b.ts'] });
  // With no editor, the Mac's text editor: `open` on the file itself would run a script.
  assert.deepEqual(opening(all, undefined, '/a/run.command', undefined, 'darwin'), { command: 'open', args: ['-t', '/a/run.command'] });
});

test('on Linux an editor is found by any name it is installed under, never Finder or ZFS\'s zed, and your file manager shows a folder', () => {
  const root = mkdtempSync(join(home, 'linux-')), at = (path: string) => join(root, path);
  const put = (file: string) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, ''); chmodSync(file, 0o755); };
  // Ubuntu's PATH has its sbin folders, where OpenZFS's `zed` is; VS Code is a Flatpak, IntelliJ from JetBrains Toolbox, PyCharm a snap.
  for (const file of ['usr/sbin/zed', 'usr/bin/xdg-open', 'flatpak/com.visualstudio.code', 'toolbox/idea', 'snap/pycharm-community']) put(at(file));
  const found = installed({ env: { PATH: `${at('usr/sbin')}:${at('usr/bin')}` }, extra: [at('flatpak'), at('toolbox'), at('snap')], apps: [], platform: 'linux' });
  // Not Finder, though Ubuntu has a /usr/bin/open (openvt, which starts a program on another console).
  assert.deepEqual([...found], [['vscode', at('flatpak/com.visualstudio.code')], ['idea', at('toolbox/idea')], ['pycharm', at('snap/pycharm-community')], ['files', at('usr/bin/xdg-open')]]);
  // Zed where its install puts it is Zed.
  put(at('home/.local/bin/zed'));
  assert.equal(installed({ env: { PATH: `${at('usr/sbin')}:${at('home/.local/bin')}` }, extra: [], apps: [], platform: 'linux' }).get('zed'), at('home/.local/bin/zed'));
  // Your file manager is only ever picked, as Finder is.
  assert.equal(preferred(new Map([['files', '/usr/bin/xdg-open']]), undefined, {}), undefined);
  assert.equal(preferred(found, undefined, { EDITOR: 'pycharm-community' }), 'pycharm');
  assert.deepEqual(opening(found, 'files', '/a/b.ts', 3), { command: at('usr/bin/xdg-open'), args: ['/a'] });
  // With no editor it shows the file's folder: `xdg-open` on the file itself would start a `.desktop` file.
  assert.deepEqual(opening(new Map(), undefined, '/a/run.desktop', undefined, 'linux'), { command: 'xdg-open', args: ['/a'] });
});

test('a profile\'s instructions open in the editor of your choice, which is one of the editors found and is kept', async t => {
  const directory = createProfile(home, 'instructed'), launched: Launch[] = [];
  writeFileSync(join(directory, 'AGENTS.md'), '# instructed\n');
  const server = await startServer({ home, app: mkdtempSync(join(home, 'app-')), cwd, pi: { command: process.execPath, args: ['-e', ''] }, launcher: launch => launched.push(launch), editors: () => new Map([['zed', '/z'], ['finder', '/usr/bin/open']]) });
  const client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  assert.deepEqual(await client.request('editors', {}), { editors: [{ id: 'zed', label: 'Zed' }, { id: 'finder', label: 'Finder' }], current: 'zed' });
  await client.request('openInstructions', { profile: 'instructed' });
  assert.deepEqual(launched.pop(), { command: '/z', args: [join(directory, 'AGENTS.md')] });
  await client.request('setSettings', { editor: 'finder' });
  await client.request('openInstructions', { profile: 'instructed' });
  assert.deepEqual(launched.pop(), { command: '/usr/bin/open', args: ['-R', join(directory, 'AGENTS.md')] });
  await assert.rejects(client.request('setSettings', { editor: '/bin/sh' }), /No editor/);
  await assert.rejects(client.request('openInstructions', { profile: 'nobody' }), /No profile/);
  assert.equal(launched.length, 0);
});

test('the server opens what the chat named in the window\'s folder, and refuses what is not there', async t => {
  createProfile(home, 'work');
  const launched: Launch[] = [];
  const server = await startServer({ home, cwd, pi: { command: process.execPath, args: ['-e', ''] }, launcher: launch => launched.push(launch) });
  const client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  const { window } = await client.request('open', { profile: 'work' });
  assert.deepEqual(await client.request('isFile', { window: window.id, path: 'src/App.tsx' }), { file: true });
  assert.deepEqual(await client.request('isFile', { window: window.id, path: '../secret.txt' }), { file: false });
  await client.request('openFile', { window: window.id, path: 'run.command', line: 3 });
  assert.equal(launched.length, 1);
  assert.ok(launched[0].args.includes(join(cwd, 'run.command')) || launched[0].args.includes(`${join(cwd, 'run.command')}:3`), JSON.stringify(launched[0]));
  await assert.rejects(client.request('openFile', { window: window.id, path: 'src/out.txt' }), /not a file/);
  assert.equal(launched.length, 1);
});

test('a main chat a Pi outside the app holds names files in that Pi\'s folder, and in none when that Pi is on another machine', async t => {
  const there = realpathSync(mkdtempSync(join(home, 'there-')));
  mkdirSync(join(there, 'src'));
  writeFileSync(join(there, 'src', 'There.ts'), '');
  const server = await startServer({ home, cwd, pi: { command: process.execPath, args: ['-e', ''] }, launcher: () => {} });
  const client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  for (const [profile, host] of [['terminal', hostname()], ['remote', 'another-machine']]) {
    const unlock = await lockProfile(createProfile(home, profile), describeOwner({ profile, pid: process.pid, host, cwd: there }));
    t.after(() => unlock().catch(() => {}));
  }
  const terminal = (await client.request('open', { profile: 'terminal' })).window.id, remote = (await client.request('open', { profile: 'remote' })).window.id;
  assert.deepEqual(await client.request('isFile', { window: terminal, path: 'src/There.ts' }), { file: true });
  assert.deepEqual(await client.request('isFile', { window: terminal, path: 'src/App.tsx' }), { file: false });
  assert.deepEqual(await client.request('isFile', { window: remote, path: 'src/There.ts' }), { file: false });
  await assert.rejects(client.request('openFile', { window: remote, path: 'src/There.ts' }), /not a file/);
});

test('a picture a reply names by its absolute path is served to the page alone, and nothing that is not one', async t => {
  const shot = join(home, 'shot.png'), data = Buffer.from('a picture');
  writeFileSync(shot, data);
  symlinkSync(join(home, 'secret.txt'), join(home, 'secret.png'));
  const token = 'the-token', server = await startServer({ home, cwd, token });
  t.after(() => server.close());
  const fetched = (path: string, given = token) => fetch(`http://127.0.0.1:${server.port}/file?${new URLSearchParams({ path, token: given })}`);
  const served = await fetched(shot);
  assert.deepEqual([served.status, served.headers.get('content-type'), Buffer.from(await served.arrayBuffer())], [200, 'image/png', data]);
  // Not without the token, nor by a relative or a network path, nor a file of another kind, nor one only its name says is a picture.
  for (const [path, given] of [[shot, 'wrong'], ['shot.png', token], [join(home, 'secret.txt'), token], [join(home, 'secret.png'), token], [join(home, 'gone.png'), token], [`/${shot}`, token], ['\\\\host\\share\\shot.png', token]])
    assert.equal((await fetched(path, given)).status, 404, `${path} ${given}`);
});
