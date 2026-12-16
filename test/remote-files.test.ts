import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { WindowState } from '../src/protocol.ts';
import { chatFiles } from '../src/server/chat-files.ts';
import { Machines } from '../src/server/remote/machines.ts';
import { Remote } from '../src/server/remote/remote.ts';
import { shown } from '../src/ui/safe.ts';
import { createProfile, temporaryHome, writeRun } from './support.ts';

test('a remote window and its report at Home use the other machine’s files, even at an identical path', async t => {
  const home = temporaryHome(), there = temporaryHome(), profile = 'work', machine = 'lab';
  const root = createProfile(home, profile), cwd = join(home, 'project'), project = join(there, 'project');
  writeRun(root, { id: 'ab12', machine, cwd, started: 1, state: 'completed' });
  mkdirSync(cwd); mkdirSync(project);
  const local = Buffer.from('local'), foreign = Buffer.alloc(500_000, 128); // Larger than a mux credit window.
  writeFileSync(join(cwd, 'chart.png'), local);
  writeFileSync(join(cwd, 'missing.png'), local);
  writeFileSync(join(cwd, 'local.ts'), '');
  writeFileSync(join(project, 'chart.png'), foreign);
  writeFileSync(join(project, 'remote.ts'), '');
  for (const child of ['.hidden', 'one', 'two words']) mkdirSync(join(project, child));

  // Run the actual helper as SSH would, in a throwaway account. Only that process sees a different filesystem
  // at cwd. No git on its PATH: @ uses the directory walk, not a git checkout in the test environment.
  const map = join(there, 'mount.mjs');
  writeFileSync(map, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const local = ${JSON.stringify(cwd)}, remote = ${JSON.stringify(project)};
    const mapped = path => typeof path === 'string' && path.startsWith(local) ? remote + path.slice(local.length) : path;
    const { realpathSync, promises: { opendir } } = fs;
    fs.realpathSync = (path, ...args) => realpathSync(mapped(path), ...args);
    fs.promises.opendir = (path, ...args) => opendir(mapped(path), ...args);
    syncBuiltinESMExports();`);
  symlinkSync(process.execPath, join(there, 'node'));
  let launches = 0;
  const remote = new Remote({ home, owned: async () => { throw new Error('No Pi needed'); }, warn() {}, transport: { launch(args) {
    launches++;
    return spawn('/bin/sh', ['-c', args.at(-1)!], { cwd: there, env: { HOME: there, PATH: there, OPTCHAT_HOME: join(there, 'optchat'),
      OPTCHAT_APP_HOME: join(there, 'app'), PI_CODING_AGENT_DIR: join(there, 'pi'), OPTCHAT_DAEMON_IDLE_MS: '100', NODE_OPTIONS: `--import=${map}` } });
  } } });
  t.after(() => remote.close());
  remote.configure('home', [{ id: machine, host: 'test', profiles: [profile], cwd: '~/project' }]);
  const main: WindowState = { profile, cwd, id: 'work/main', role: 'main', status: 'idle', seq: 0 };
  const window = 'work/w-1';
  const machines = new Machines(join(home, 'app'), home, () => {});
  const legacy = chatFiles(home, () => [main], remote, machines);
  assert.equal(legacy.local({ window: main.id, path: 'local.ts', run: 'deleted' }), join(cwd, 'local.ts'));
  machines.add({ id: machine, host: 'test', profiles: [profile] });
  const files = chatFiles(home, () => [main, { ...main, role: 'connected', machine, id: window }], remote, machines);
  assert.throws(() => files.folders({ machine, profile: 'other' }), /not enabled/);
  assert.equal(launches, 0);
  assert.deepEqual(await files.folders({ profile, machine }), { cwd: project, parent: there, folders: ['one', 'two words'] });
  await assert.rejects(files.folders({ profile, machine, cwd: '~/absent' }), /ENOENT/);
  assert.deepEqual(await files.mentions({ window, query: '.ts' }), { mentions: [{ path: 'remote.ts', dir: false }] });
  await assert.rejects(files.mentions({ window, query: '../' }), /Only a file/);
  assert.equal(files.local({ window, path: 'local.ts' }), undefined);
  assert.equal(files.local({ window: main.id, run: 'ab12', path: 'local.ts' }), undefined);
  assert.equal(files.local({ window: main.id, path: 'local.ts' }), join(cwd, 'local.ts'));
  const image = async (window: string, run?: string, name = 'chart.png') => {
    const url = new URL(shown(join(cwd, name), window, run)!, 'http://localhost');
    return (await files.image(url.searchParams))?.data;
  };
  assert.deepEqual(await image(main.id), local);
  assert.deepEqual(await image(window), foreign);
  assert.deepEqual(await image(main.id, 'ab12'), foreign);
  machines.remove({ id: machine });
  assert.equal(await image(main.id, 'deleted'), undefined); // Ambiguous even after removal.
  assert.equal(await image(window, undefined, 'missing.png'), undefined);
  assert.equal(launches, 1);
  remote.configure('home', []);
  await assert.rejects(image(window), /not enabled/);
  await assert.rejects(files.mentions({ window, query: '' }), /not enabled/);
});
