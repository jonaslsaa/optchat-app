import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig, updateConfig } from 'pi-optchat/files';
import { desktopAccount, owner, until } from './remote-support.ts';
import { temporaryHome } from './support.ts';

test('a graphical login refreshes idle workers, not busy ones; failed desktop checks drain but explicit opt-out is immediate', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { remote, account, lab, login } = desktopAccount(t, home);
  const machine = { ...lab, profiles: ['work'] };
  remote.configure('home', [machine]);
  await until(() => !!work.machines.length);
  work.send('lab');
  await until(() => !!work.replies.length && remote.versions()?.lab?.desktop === 'headless');
  assert.deepEqual(work.computers.at(-1), []);
  login(true);
  const status = await remote.check(machine, false);
  assert.equal(status.desktop, 'ready', status.message);
  assert.doesNotMatch(JSON.stringify(status), /:5|authority|PRIVATE/);
  assert.equal(remote.versions()?.lab.restart, false);
  assert.ok(work.computers.every(grants => grants.length === 0));
  assert.equal(work.replies.length, 1);
  work.send('lab', 'idle');
  await until(() => work.replies.length === 2 && work.computers.at(-1)?.[0] === 'lab');
  assert.equal(readFileSync(join(account, 'worker-display'), 'utf8'), ':5');
  login(false);
  const before = work.machines.length;
  assert.equal((await remote.check(machine, false)).desktop, 'headless');
  await until(() => work.machines.length > before);
  assert.deepEqual(work.computers.at(-1), ['lab']);
  work.send('lab', 'idle');
  await until(() => work.computers.at(-1)?.length === 0);
  login(true);
  await remote.check(machine, false);
  await until(() => work.computers.at(-1)?.[0] === 'lab');
  work.send('lab', 'busy');
  remote.configure('home', [{ ...machine, computerUse: false }], remote.versions());
  await until(() => work.computers.at(-1)?.length === 0);
  assert.deepEqual(work.machines.at(-1), ['lab']);
});

test('desktop capability survives intentional SSH sleep and re-advertises without dialing', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { remote, bridges, lab, login } = desktopAccount(t, home);
  const machine = { ...lab, profiles: ['work'] };
  login(true);
  remote.configure('home', [machine]);
  await remote.check(machine, false);
  await until(() => remote.connections().lab === 'disconnected');
  assert.deepEqual(work.computers.at(-1), ['lab']);
  remote.configure('home', [{ ...machine, computerUse: false }], remote.versions());
  await until(() => work.computers.at(-1)?.length === 0);
  remote.configure('home', [machine], remote.versions());
  await until(() => work.computers.at(-1)?.[0] === 'lab');
  assert.equal(bridges.length, 1);
  login(false);
  work.send('lab');
  await until(() => work.replies.length === 1 && remote.versions()?.lab.desktop === 'headless');
  work.send('lab', 'idle');
  await until(() => work.computers.at(-1)?.length === 0);
});

test('profile edits keep a busy desktop link intact and refresh the seed on idle', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', 'seed');
  const { remote, lab, login } = desktopAccount(t, home);
  login(true);
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await remote.ready('work', 'lab');
  await until(() => work.computers.at(-1)?.[0] === 'lab');
  const first = work.links.get('lab');
  const { subagent } = loadConfig(work.directory);
  await updateConfig(work.directory, { subagent: { ...subagent, model: 'new-model' } });
  await remote.ready('work', 'lab');
  assert.equal(work.links.get('lab'), first);
  assert.equal(work.replies.length, 1);
  work.send('lab', 'idle');
  await until(() => work.replies.length === 2);
  assert.equal(work.replies[1].text, 'new-model');
  assert.equal(work.replies[1].pid, work.replies[0].pid);
});

test('a failed background restart keeps fresh versions but withdraws the desktop', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { remote, lab, login } = desktopAccount(t, home);
  login(true);
  remote.configure('home', [{ ...lab, profiles: ['work'] }], { lab: { pi: '1.5.0', desktop: 'ready' } });
  await until(() => work.computers.at(-1)?.[0] === 'lab');
  const link = await remote.destination('work', 'lab').ssh.connect();
  t.mock.method(link, 'restart', async () => { throw new Error('Worker protocol mismatch'); });
  await until(() => work.computers.at(-1)?.length === 0);
  assert.partialDeepStrictEqual(remote.versions()?.lab, { pi: '1.6.0', desktop: 'unavailable', error: 'Worker protocol mismatch' });
});

test('a late background probe cannot undo a manual check and upgrade', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { remote, lab, login } = desktopAccount(t, home);
  const machine = { ...lab, profiles: ['work'] };
  login(true);
  remote.configure('home', [machine]);
  const link = await remote.destination('work', 'lab').ssh.connect();
  // Hold the first probe's reply, not the transport. The explicit operations use the same live SSH connection.
  const probe = link.probe.bind(link), held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.mock.method(link, 'probe', async () => {
    const result = await probe();
    held.resolve();
    await release.promise;
    return result;
  }, { times: 1 });
  await held.promise;
  login(false);
  assert.equal((await remote.check(machine, false)).desktop, 'headless');
  await remote.upgrade(machine, 'pi', { pi: '1.7.0' });
  const restart = t.mock.method(link, 'restart');
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restart.mock.callCount(), 0);
  assert.partialDeepStrictEqual(remote.versions()?.lab, { desktop: 'headless', pi: '1.7.0', busy: false });
  assert.deepEqual(work.computers.at(-1), []);
});
