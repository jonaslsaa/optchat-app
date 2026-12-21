import assert from 'node:assert/strict';
import { linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { connect } from '../src/client.ts';
import type { Machine, Push } from '../src/protocol.ts';
import { Machines, workspaceKey } from '../src/server/remote/machines.ts';
import { Remote } from '../src/server/remote/remote.ts';
import { sshHosts } from '../src/server/remote/ssh-config.ts';
import { startServer } from '../src/server/server.ts';
import { createProfile, temporaryHome } from './support.ts';

const lab: Machine = { id: 'lab-1', name: 'The lab', host: 'lab', user: 'dev', port: 2222, cwd: '/work here', node: '/bin/node', pi: 'pi', profiles: ['work'] };

test('home identity survives removing the last machine but never crosses app or profile roots', () => {
  const home = temporaryHome(), other = temporaryHome(), app = join(home, 'app');
  createProfile(home, 'work');
  createProfile(other, 'work');
  const open = (root = home, dir = app) => new Machines(dir, root, () => {});
  open().add(lab);
  const id = open().homeId, long = 'a'.repeat(64), key = workspaceKey(id, long);
  assert.ok(Buffer.byteLength(`/Users/developer/.optchat-remote/${id}/${key}/windows.sock`) < 104);
  assert.notEqual(key, workspaceKey(id, 'work'));
  assert.deepEqual(open(other).list().machines, []);
  assert.notEqual(key, workspaceKey(open(other).homeId, long));
  assert.notEqual(key, workspaceKey(open(home, join(home, 'other-app')).homeId, long));
  assert.deepEqual(open().list().machines, [lab]);
  open().remove({ id: lab.id });
  assert.equal(workspaceKey(open().homeId, long), key);
});

test('last-known versions survive restart and rename, but never a change of Pi or account', () => {
  const home = temporaryHome(), app = join(home, 'app');
  createProfile(home, 'work');
  const open = () => new Machines(app, home, () => {});
  const versions = { pi: '1.7.0', optchat: '0.16.0', updatable: false, desktop: 'ready' } as const;
  open().add({ ...lab, computerUse: false });
  open().remember(lab, versions);
  open().update({ ...lab, name: 'Renamed' });
  assert.deepEqual(open().versions[lab.id], versions);
  assert.equal(open().list().machines[0].computerUse, false);
  open().update({ ...lab, pi: '/other/pi' });
  open().remember(lab, versions); // Late probe for the old Pi.
  assert.deepEqual(open().versions, {});
});

test('writes replace machines.json atomically; a damaged file never silently loses its workspace', () => {
  const home = temporaryHome(), app = join(home, 'app'), file = join(app, 'machines.json'), old = join(app, 'old');
  createProfile(home, 'work');
  const machines = new Machines(app, home, () => {});
  machines.add(lab);
  linkSync(file, old);
  const before = readFileSync(file, 'utf8');
  machines.enable({ id: lab.id, profile: 'work', enabled: false });
  assert.equal(readFileSync(old, 'utf8'), before);
  assert.deepEqual(machines.list().machines[0].profiles, []);
  const damaged = before.replace('"lab-1"', '"../lab"');
  writeFileSync(file, damaged);
  assert.throws(() => machines.add(lab), /Invalid machines file/);
  assert.equal(readFileSync(file, 'utf8'), damaged);
});

test('SSH discovery follows nested Includes from ~/.ssh once, and only suggests literal aliases', async () => {
  const home = temporaryHome(), root = join(home, '.ssh'), file = join(root, 'config');
  assert.deepEqual(await sshHosts(file, home), []);
  mkdirSync(join(root, 'conf.d'), { recursive: true });
  writeFileSync(file, `# Host ignored
    Host=lab *.example.com !never pi? 'box' -oBad # alias
      HostName actual.example.com
    Include conf.d/*.conf "~/my hosts" 'it\\'s.conf' missing.conf
    Match host noshow
    hOsT  =  other lab
  `);
  writeFileSync(join(root, 'conf.d', 'one.conf'), 'Host one\nInclude loop extra\n');
  writeFileSync(join(root, 'conf.d', 'two.conf'), 'Host two\n');
  writeFileSync(join(root, "it's.conf"), 'Host quoted');
  writeFileSync(join(root, 'my-hosts'), 'Host not-included');
  writeFileSync(join(root, 'extra'), 'Host extra\nInclude config');
  writeFileSync(join(home, 'my hosts'), 'Host more');
  symlinkSync(file, join(root, 'loop'));
  assert.deepEqual(await sshHosts(file, home), ['box', 'extra', 'lab', 'more', 'one', 'other', 'quoted', 'two']);
});

test('SSH discovery expands ~/ Includes against the given home even when config lives elsewhere', async () => {
  const home = temporaryHome(), other = temporaryHome(), dir = join(other, 'etc', 'ssh'), config = join(dir, 'ssh_config');
  mkdirSync(dir, { recursive: true });
  writeFileSync(config, 'Include ~/custom-hosts\nHost from-etc\n');
  writeFileSync(join(home, 'custom-hosts'), 'Host from-home\n');
  writeFileSync(join(other, 'etc', 'custom-hosts'), 'Host wrong-parent\n');
  assert.deepEqual(await sshHosts(config, home), ['from-etc', 'from-home']);
});

test('machine requests and pushes: opt in by profile, retain on rename, never inherit on a different SSH target', async t => {
  const home = temporaryHome(), sshConfig = join(home, 'config'), config = join(createProfile(home, 'work'), 'config.json');
  createProfile(home, 'personal');
  const before = readFileSync(config, 'utf8');
  writeFileSync(sshConfig, 'Host lab');
  const server = await startServer({ home, cwd: home, sshConfig, pi: { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] } });
  t.after(() => server.close());
  const pushed: Push[] = [], client = await connect(server.url), other = await connect(server.url, push => { if (push.push === 'machines') pushed.push(push); });
  t.after(() => { client.close(); other.close(); });
  assert.deepEqual(await client.request('sshHosts', {}), { hosts: ['lab'] });
  assert.deepEqual(await client.request('machines', {}), { machines: [], connections: {} });
  for (const host of ['-oBad', 'dev@host', 'a b', 'box\t', 'box\n', 'box\0', 'box;true', '*']) {
    await assert.rejects(client.request('addMachine', { ...lab, host }), /Invalid addMachine/);
  }
  for (const id of ['main', '42', '.', '..', '-bad', 'UPPER', 'work/lab', 'box\n']) {
    await assert.rejects(client.request('addMachine', { ...lab, id }), /Invalid addMachine/);
  }
  await assert.rejects(client.request('addMachine', { ...lab, profiles: ['nobody'] }), /No profile/);
  assert.deepEqual(await client.request('addMachine', lab), { machines: [lab] });
  assert.deepEqual((await other.request('machines', {})).connections, { [lab.id]: 'disconnected' });
  await assert.rejects(client.request('addMachine', lab), /already exists/);
  const enable = (profile: string, enabled: boolean) => client.request('enableMachine', { id: lab.id, profile, enabled });
  assert.deepEqual((await enable('personal', true)).machines[0].profiles, ['work', 'personal']);
  assert.deepEqual((await enable('work', false)).machines[0].profiles, ['personal']);
  const { profiles, ...target } = lab;
  const renamed = { ...target, name: 'My lab', cwd: '/project' };
  assert.deepEqual((await client.request('updateMachine', renamed)).machines, [{ ...renamed, profiles: ['personal'] }]);
  for (const change of [{ user: 'other' }, { host: 'other' }, { port: 22 }]) {
    assert.deepEqual((await client.request('updateMachine', { ...target, ...change })).machines[0].profiles, []);
    assert.deepEqual((await client.request('updateMachine', lab)).machines[0].profiles, profiles);
  }
  await assert.rejects(client.request('updateMachine', { ...lab, port: 65536 }), /Invalid updateMachine/);
  assert.deepEqual(await client.request('removeMachine', { id: lab.id }), { machines: [] });
  await assert.rejects(client.request('updateMachine', lab), /No machine/);
  assert.deepEqual(await other.request('machines', {}), { machines: [], connections: {} });
  assert.deepEqual(pushed[0], { push: 'machines', machines: [lab] });
  assert.deepEqual(pushed.at(-1), { push: 'machines', machines: [] });
  assert.equal(readFileSync(config, 'utf8'), before);
});

test('machine edits close only the windows losing access; removal closes before deleting with the original opt-ins', async t => {
  const home = temporaryHome(), id = lab.id;
  for (const name of ['work', 'personal']) createProfile(home, name);
  const server = await startServer({ home, cwd: home, pi: { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] } });
  const client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  const open = (profile: string) => client.request('open', { profile, role: 'connected', machine: id });
  const profiles = async () => (await client.request('windows', {})).windows.filter(w => w.machine === id).map(w => w.profile);
  const both = { ...lab, profiles: ['work', 'personal'] };
  await client.request('addMachine', both);
  await open('work'); await open('personal');
  await assert.rejects(client.request('updateMachine', { ...lab, host: 'changed', profiles: ['missing'] }), /No profile/);
  await client.request('updateMachine', { ...both, name: 'Renamed' });
  assert.deepEqual(await profiles(), both.profiles);
  await client.request('enableMachine', { id, profile: 'work', enabled: false });
  assert.deepEqual(await profiles(), ['personal']);
  await client.request('updateMachine', lab);
  assert.deepEqual(await profiles(), []);
  await open('work');
  await client.request('updateMachine', { ...both, user: 'another' });
  assert.deepEqual(await profiles(), []);
  await open('personal');
  const deleted: string[] = [];
  t.mock.method(Remote.prototype, 'deleteMachineMemory', async ({ profile }: { profile: string }) => {
    assert.deepEqual(await profiles(), []);
    deleted.push(profile);
    if (profile === 'personal') throw new Error('SSH timed out.');
    return { state: 'deleted' };
  });
  await assert.rejects(client.request('removeMachine', { id, deleteCopies: true }), /personal.*SSH timed out.*Remove only/);
  assert.deepEqual(deleted, both.profiles);
  assert.deepEqual((await client.request('machines', {})).machines[0].profiles, both.profiles);
  assert.deepEqual(await client.request('removeMachine', { id }), { machines: [] });
  assert.deepEqual(deleted, both.profiles);
});
