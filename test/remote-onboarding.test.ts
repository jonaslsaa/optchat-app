import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { REMOTE_PROTOCOL } from 'pi-optchat/files';
import { connect } from '../src/client.ts';
import type { Machine } from '../src/protocol.ts';
import { Remote } from '../src/server/remote/remote.ts';
import { startServer } from '../src/server/server.ts';
import { temporaryHome } from './support.ts';

const lab: Machine = { id: 'lab', host: 'lab-host', user: 'alice', port: 2222, profiles: [] };
const script = (path: string, contents: string) => writeFileSync(path, '#!/bin/sh\nset -eu\n' + contents, { mode: 0o700 });

/** A bare SSH login (not a profile opt-in). Fake the downloads, never the helper, plugin probe or SSH command. */
function account(t: TestContext) {
  const home = temporaryHome(), bin = join(home, 'bin'), root = join(home, '.optchat-remote');
  mkdirSync(bin);
  // process.execPath follows our symlink to the test runner's Node. Keep its real npm off the daemon's PATH.
  writeFileSync(join(home, 'path.cjs'), `process.env.PATH = process.env.HOME + '/bin'`);
  const env = { HOME: home, PATH: bin, NODE_OPTIONS: `--require=${home}/path.cjs`, PI_CODING_AGENT_DIR: join(home, 'pi'), OPTCHAT_HOME: join(home, 'profiles'),
    OPTCHAT_APP_HOME: join(home, 'app'), OPTCHAT_DAEMON_IDLE_MS: '500', NODE_EXE: process.execPath };
  script(join(bin, 'ssh'), `for command do :; done
exec /bin/sh -c "$command"`);
  script(join(bin, 'npm'), `test "$1 $2 $3" = "install --prefix $HOME/.optchat-remote/pi"
echo npm >> "$HOME/actions"
/bin/mkdir -p "$3/node_modules/.bin"
/bin/cp "$HOME/fake-pi" "$3/node_modules/.bin/pi"`);
  script(join(home, 'fake-pi'), `case "$1" in
  --version) echo 1.10.0 ;;
  list) if [ -f "$HOME/source" ]; then /bin/cat "$HOME/source"; echo "  $HOME/plugin"; fi ;;
  install|update) echo "$*" >> "$HOME/actions"; echo "$2" > "$HOME/source"; /bin/cp "$HOME/latest.json" "$HOME/plugin/package.json"; /bin/cp "$HOME/latest.js" "$HOME/plugin/files.js" ;;
  --offline) test "$(command -v pi)" = "$0"; if [ -e "$HOME/signed-in" ]; then echo 'provider model context'; echo 'private stuff'; else echo 'No models available.'; fi ;;
  auth) echo "$*" > "$HOME/signed-in" ;;
  *) exit 1 ;;
esac`);
  mkdirSync(join(home, 'plugin'));
  writeFileSync(join(home, 'plugin/package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.16.1', type: 'module', exports: { './files': './files.js' } }));
  writeFileSync(join(home, 'latest.json'), readFileSync(join(home, 'plugin/package.json')));
  writeFileSync(join(home, 'latest.js'), `export const REMOTE_PROTOCOL=${REMOTE_PROTOCOL}, profileSocket=()=>'/tmp/not-opened';`);
  const launch = (args: string[]) => spawn(join(bin, 'ssh'), args, { cwd: home, env });
  const remote = new Remote({ home, owned: async () => assert.fail(), warn: assert.fail, transport: { launch } });
  t.after(() => remote.close());
  return { home, root, bin, env, remote, check: (plan?: string, target = lab, terminal = true) => remote.check(target, terminal, plan) };
}

test('bare machine: consent covers only this destination, private Node and Pi survive reconnect, login stays in Terminal', async t => {
  const { check, home, root, bin, env } = account(t);
  const offer = await check();
  assert.equal(offer.status, 'install', offer.message);
  assert.ok(offer.plan);
  assert.match(offer.message, /Node/);
  assert.equal((await check(offer.plan, { ...lab, user: 'other' })).status, 'install');
  assert.ok(!existsSync(root));
  // Stub the Linux distribution and download tools on macOS too. Node is absent on the login PATH throughout.
  for (const name of ['mkdir', 'mktemp', 'grep', 'awk', 'rm']) symlinkSync(execFileSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim(), join(bin, name));
  script(join(bin, 'uname'), `echo 'Linux x86_64'`);
  script(join(bin, 'curl'), `echo '123  node-v24.0.0-linux-x64.tar.gz' > "$6"`);
  script(join(bin, 'sha256sum'), `test -f node-v24.0.0-linux-x64.tar.gz`);
  script(join(bin, 'tar'), `mkdir -p node-v24.0.0-linux-x64/bin; /bin/ln -s "$NODE_EXE" node-v24.0.0-linux-x64/bin/node`);
  script(join(bin, 'mv'), `test "$1" = -T; /bin/mv "$2" "$3"`);
  const installed = await check(offer.plan);
  assert.equal(installed.status, 'login', installed.message);
  assert.equal(installed.terminal, true);
  const manual = await check(undefined, lab, false);
  assert.ok(manual.signIns);
  assert.match(manual.command ?? '', /--no-session --no-extensions/);
  execFileSync('/bin/sh', ['-c', manual.signIns['github-copilot']], { cwd: home, env });
  assert.equal(readFileSync(join(home, 'signed-in'), 'utf8'), 'auth login github-copilot --no-browser\n');
  assert.deepEqual(await check(offer.plan), { status: 'ready', message: 'Connected. Pi is ready.', updatable: true, node: process.versions.node, pi: '1.10.0', optchat: '0.16.1' });
  assert.equal(readFileSync(join(home, 'actions'), 'utf8'), 'npm\ninstall npm:pi-optchat\n');
});

test('uses existing Pi and never replaces a pinned plugin; upgrading an unpinned one needs new consent', async t => {
  const { check, home, bin } = account(t);
  symlinkSync(process.execPath, join(bin, 'node'));
  symlinkSync(join(home, 'fake-pi'), join(bin, 'pi'));
  const missing = await check();
  assert.ok(missing.plan);
  // 0.16.0 speaks the same wire protocol but does not suspend windows.
  const manifest = join(home, 'plugin/package.json'), current = readFileSync(manifest, 'utf8');
  writeFileSync(manifest, current.replace('0.16.1', '0.16.0'));
  writeFileSync(join(home, 'plugin/files.js'), readFileSync(join(home, 'latest.js')));
  writeFileSync(join(home, 'source'), 'npm:pi-optchat@0.16.0\n');
  const pinned = await check(missing.plan);
  assert.equal(pinned.status, 'error');
  assert.match(pinned.message, /pinned/);
  writeFileSync(join(home, 'source'), 'npm:pi-optchat (filtered)\n');
  const update = await check(missing.plan);
  assert.match(update.message, /pi update/);
  assert.ok(update.plan && !existsSync(join(home, 'actions')));
  const updated = await check(update.plan);
  assert.equal(updated.status, 'login');
  assert.equal(updated.optchat, '0.16.1');
  assert.equal(readFileSync(join(home, 'actions'), 'utf8'), 'update npm:pi-optchat\n');
  assert.match((await check(undefined, { ...lab, cwd: '~/missing' })).message, /folder/);
});

test('signInMachine opens the saved destination in the local terminal, never a command supplied by the page', async t => {
  const home = temporaryHome(), app = join(home, 'app');
  const server = await startServer({ home, cwd: home, app, pi: { command: join(home, 'no-pi'), args: [] }, opener: { command: '/usr/bin/true', args: [] } });
  const client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  await client.request('addMachine', lab);
  assert.match((await client.request('checkMachine', { id: lab.id })).message, /on this computer/);
  await client.request('signInMachine', { id: lab.id, provider: 'anthropic' });
  const lines = readFileSync(join(app, 'sign-in-remote-lab-anthropic.command'), 'utf8');
  assert.match(lines, /ssh -t -l alice -p 2222 -- lab-host .*auth login anthropic --no-browser/);
  assert.doesNotMatch(lines, /PI_CODING_AGENT_DIR/);
});

test('reopening Packages shares a pending read even before a profile is enabled, then refreshes', async t => {
  const { remote, home, bin } = account(t);
  symlinkSync(process.execPath, join(bin, 'node'));
  script(join(bin, 'pi'), `echo list >> "$HOME/actions"; echo 'No packages installed.'`);
  const read = () => remote.packages(lab, undefined);
  assert.deepEqual(await Promise.all([read(), read()]), [{ packages: [] }, { packages: [] }]);
  await read();
  assert.equal(readFileSync(join(home, 'actions'), 'utf8'), 'list\nlist\n');
});
