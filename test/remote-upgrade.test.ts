import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { REMOTE_PROTOCOL as protocol } from 'pi-optchat/files';
import { check, packages, upgrade } from '../src/server/remote/probe.ts';
import { temporaryHome } from './support.ts';

/** Only these two executables are on the daemon's PATH. The package and protocol probes are real. */
function account(t: TestContext, managed = false) {
  const home = temporaryHome(), bin = join(home, 'bin'), privateBin = join(home, '.optchat-remote/pi/node_modules/.bin');
  const env = { HOME: home, PATH: `${bin}:${privateBin}`, PI_CODING_AGENT_DIR: join(home, 'pi'), OPTCHAT_HOME: join(home, 'profiles') };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  for (const dir of [bin, privateBin, join(home, 'plugin')]) mkdirSync(dir, { recursive: true });
  const write = (file: string, text: string) => writeFileSync(join(home, file), text + '\n', { mode: 0o700 });
  const manifest = (version: string) => JSON.stringify({ name: 'pi-optchat', version, type: 'module', exports: { './files': './files.js' } });
  write('version', '1.6.0');
  write('source', 'npm:pi-optchat (filtered)');
  writeFileSync(join(home, 'actions'), '');
  write('plugin/package.json', manifest('0.16.1'));
  write('plugin/files.js', `export const REMOTE_PROTOCOL=${protocol}, profileSocket=()=>'/tmp/not-opened';`);
  write('bin/npm', `#!/bin/sh
set -eu
test "$*" = "install --prefix $HOME/.optchat-remote/pi --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent@latest"
echo managed >> "$HOME/actions"
echo 1.7.0 > "$HOME/version"`);
  write(managed ? '.optchat-remote/pi/node_modules/.bin/pi' : 'bin/pi', `#!/bin/sh
set -eu
case "$*" in
  --version) /bin/cat "$HOME/version" ;;
  'list --no-approve') /bin/cat "$HOME/source"; echo "  $HOME/plugin" ;;
  --offline*) echo 'provider model context' ;;
  'update self') echo self >> "$HOME/actions"; echo 1.7.0 > "$HOME/version" ;;
  'update npm:pi-optchat') echo plugin >> "$HOME/actions"; echo '${manifest('0.16.2')}' > "$HOME/plugin/package.json" ;;
  *) exit 1 ;;
esac`);
  return { write, actions: () => readFileSync(join(home, 'actions'), 'utf8') };
}

const targets = { pi: '1.7.0', optchat: '0.16.2' };

test('update Pi first, then the plugin; a repeated request sees the new versions and does nothing', async t => {
  const { actions } = account(t);
  assert.equal((await check({ protocol })).updatable, true);
  assert.deepEqual(await upgrade({ protocol, targets }), { node: process.versions.node, ...targets, updatable: true });
  assert.equal((await packages()).optchat?.version, targets.optchat);
  await upgrade({ protocol, targets });
  assert.equal(actions(), 'self\nplugin\n');
});

test('re-check the source before making any change; updating managed Pi alone leaves a pinned plugin alone', async t => {
  const { actions, write } = account(t, true);
  await check({ protocol });
  write('source', 'npm:pi-optchat@0.16.1');
  await assert.rejects(upgrade({ protocol, targets }), /pinned or local/);
  assert.equal(actions(), '');
  const updated = await upgrade({ protocol, targets: { pi: targets.pi } });
  assert.equal(updated.updatable, false);
  assert.equal(updated.optchat, '0.16.1');
  assert.equal(actions(), 'managed\n');
});

test('a successful installer exit is not enough: verify the version and re-probe the worker protocol', async t => {
  const { actions, write } = account(t);
  await assert.rejects(upgrade({ protocol, targets: { optchat: '0.17.0' } }), /0\.16\.2, not 0\.17\.0/);
  await check({ protocol });
  write('plugin/files.js', `export const REMOTE_PROTOCOL=${protocol + 1}, profileSocket=()=>'/tmp/not-opened';`);
  await assert.rejects(upgrade({ protocol, targets: { optchat: targets.optchat } }), /uses protocol/);
  assert.equal(actions(), 'plugin\n');
});
