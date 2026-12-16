import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { profileOwner } from 'pi-optchat/files';
import { connect } from '../src/client.ts';
import { startServer } from '../src/server/server.ts';
import { createProfile, temporaryHome, writeRun } from './support.ts';

const home = temporaryHome();
const fake = [join(import.meta.dirname, 'fake-pi.ts')], pi = { command: process.execPath, args: fake };

/** A server whose Pi loads pi-optchat from a checkout of yours, as `version` until `pull` changes it, and a profile with an
 * agent a restart cut off. A Pi of the app's keeps the pi-optchat it started on: the fake one's owner (`fake-owner.ts`) does. */
async function setup(t: TestContext, profile: string, version: string, source?: string) {
  const folder = process.env.FAKE_PI_HOME = mkdtempSync(join(home, 'pi-')), checkout = join(folder, 'pi-optchat');
  const pull = (version: string) => writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'pi-optchat', version }));
  mkdirSync(checkout);
  pull(version);
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: '1.5.2', providers: [], packages: { [source ?? checkout]: checkout } }));
  const directory = createProfile(home, profile);
  writeRun(directory, { id: 'aaaaaaaa', state: 'interrupted', started: 2000, ended: 2500, cutOff: true });
  const server = await startServer({ home, cwd: folder, pi }), { request, close } = await connect(server.url);
  t.after(async () => { close(); await server.close(); });
  const main = `${profile}/main`;
  /** The process of the profile's Pi, which a restart changes. */
  const pid = async () => {
    const { data } = await request('command', { window: main, command: { type: 'get_state' } });
    assert(typeof data === 'object' && data !== null && 'pid' in data);
    return data.pid;
  };
  /** Once nothing is at work in the main chat. */
  const idle = async () => { while ((await window())?.status !== 'idle') await sleep(20); };
  const window = async () => (await request('windows', {})).windows.find(window => window.id === main);
  const agent = async () => (await request('agents', { profile })).agents.find(agent => agent.id === 'aaaaaaaa')?.state;
  await request('open', { profile });
  return { server, directory, folder, pull, request, main, pid, window, agent, idle };
}

test('an idle Pi of the app\'s on an older pi-optchat is started again on the new one, and Resume then works', async t => {
  const { pull, request, pid, agent } = await setup(t, 'pulled', '0.12.1');
  // Its pi-optchat is older than resuming needs, and the Pi hangs up on it: what to do is said.
  await assert.rejects(request('resumeAgents', { profile: 'pulled' }), /older than 0\.12\.2, update it .* and start that Pi again/);
  const before = await pid();
  pull('0.12.2');
  assert.deepEqual(await request('resumeAgents', { profile: 'pulled' }), {});
  assert.notEqual(await pid(), before);
  assert.equal(await agent(), 'running');
});

test('regenerating a window title uses the newly installed pi-optchat when the owner is idle', async t => {
  const { directory, pull, request, pid } = await setup(t, 'titles', '0.12.2');
  const { window: { id: window } } = await request('open', { profile: 'titles', role: 'connected' });
  await request('rename', { window, name: 'Draft' });
  await request('prompt', { window, text: 'hello' });
  const before = await pid();
  pull('0.13.0');
  writeFileSync(join(directory, 'window-title'), 'Release notes');
  await request('regenerateTitle', { window });
  assert.notEqual(await pid(), before);
  assert.equal((await request('windows', {})).windows.find(w => w.id === window)?.title, 'Release notes');
});

test('an update of pi-optchat in the app starts an idle Pi of the app\'s again on it', async t => {
  const { request, main, pid, idle } = await setup(t, 'updated', '0.12.1', 'npm:pi-optchat');
  await request('prompt', { window: main, text: 'hello' });
  await idle();
  const before = await pid();
  await request('install', { what: 'optchat' }); // The fake Pi's update installs 0.12.2.
  let after = before;
  for (let tries = 0; after === before && tries < 200; tries++) { await sleep(50); after = await pid().catch(() => before); }
  assert.notEqual(after, before);
});

test('a Pi at work on an older pi-optchat is not stopped: it is marked, and started again when asked', async t => {
  const { pull, request, main, pid, window } = await setup(t, 'working', '0.12.1');
  await request('prompt', { window: main, text: 'wait for me' });
  const before = await pid();
  pull('0.12.2');
  await request('setup', { fresh: true }); // The setup's "Check again".
  assert.partialDeepStrictEqual(await window(), { status: 'running', stale: 'pi-optchat 0.12.2' });
  assert.equal(await pid(), before);

  // A message sent while it starts again reaches the new Pi.
  assert.deepEqual(await Promise.all([request('restart', { profile: 'working' }), request('prompt', { window: main, text: 'hello' })]), [{}, { disposition: 'started' }]);
  assert.equal((await window())?.stale, undefined);
  assert.notEqual(await pid(), before);
});

test('an update of the app\'s own Pi asked for while its chat is at work leaves that chat running, marked, until it is restarted', async t => {
  // The app's own Pi, 1.5.2, with pi-optchat from a checkout; 1.5.3 is out on npm.
  const app = mkdtempSync(join(home, 'app-')), checkout = join(app, 'pi-optchat'), npm = { command: process.execPath, args: [join(import.meta.dirname, 'fake-npm.ts')] };
  execFileSync(npm.command, [...npm.args, 'install', '--prefix', join(app, 'pi'), 'pi@latest']);
  mkdirSync(checkout);
  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
  writeFileSync(join(app, 'pi', 'home', 'state.json'), JSON.stringify({ version: '1.5.2', providers: [], packages: { [checkout]: checkout } }));
  process.env.FAKE_NPM_PUBLISHED = '1.5.2,1.5.3';
  t.after(() => { delete process.env.FAKE_NPM_PUBLISHED; });
  createProfile(home, 'patched');
  const server = await startServer({ home, app, cwd: app, pi: { command: join(home, 'no-such-pi'), args: [] }, npm, latest: async what => what === 'pi' ? '1.5.3' : undefined }), { request, close } = await connect(server.url);
  t.after(async () => { close(); await server.close(); });
  const main = 'patched/main', window = async () => (await request('windows', {})).windows.find(window => window.id === main);
  const pid = async () => { const { data } = await request('command', { window: main, command: { type: 'get_state' } }); assert(typeof data === 'object' && data !== null && 'pid' in data); return data.pid; };
  await request('open', { profile: 'patched' });
  await request('prompt', { window: main, text: 'wait for me' });
  const before = await pid();
  await request('install', { what: 'pi' });
  for (let tries = 0; (await window())?.stale === undefined && tries < 250; tries++) await sleep(20);
  assert.partialDeepStrictEqual(await window(), { status: 'running', stale: 'Pi 1.5.3' });
  assert.equal(await pid(), before);
  assert.partialDeepStrictEqual((await request('setup', {})).pi, { version: '1.5.3' });
});

test('an agent at work keeps its Pi from being started again too, while one on the pi-optchat installed is left alone', async t => {
  const { server, directory, pull, request, main, pid, window, agent, idle } = await setup(t, 'agents', '0.12.2');
  await request('prompt', { window: main, text: 'hello' });
  const before = await pid();
  assert.deepEqual(await request('resumeAgents', { profile: 'agents' }), {});
  assert.equal(await pid(), before, 'nothing newer is installed');
  assert.equal(await agent(), 'running');
  pull('0.12.1'); // A checkout moved back is no reason either.
  await request('setup', { fresh: true });
  assert.equal(await pid(), before);
  assert.equal((await window())?.stale, undefined);

  await idle();
  writeRun(directory, { id: 'aaaaaaaa', state: 'paused', started: 3000 });
  assert.equal(await server.working(), 0);
  assert.equal(await server.keepAwake(), false, 'a paused agent does not keep the computer awake but still prevents an automatic restart');
  pull('0.12.3');
  await request('setup', { fresh: true });
  assert.partialDeepStrictEqual(await window(), { status: 'idle', stale: 'pi-optchat 0.12.3' });
  assert.equal(await pid(), before);
});

test('remote agents and handoffs neither keep this computer awake nor block a local restart', async t => {
  const profile = 'remote';
  const { server, directory, pull, request, main, pid, idle } = await setup(t, profile, '0.13.1');
  writeRun(directory, { id: 'worker', state: 'running', started: 1000, machine: 'lab' });
  writeRun(directory, { id: 'window', state: 'completed', started: 2000, machine: 'lab', connected: true, handoff: { reason: 'complete' } });
  await request('prompt', { window: main, text: 'hello' });
  await idle();
  const before = await pid();
  assert.equal((await request('agents', { profile })).handing, undefined);
  assert.equal(await server.working(), 0);
  assert.equal(await server.keepAwake(), false);
  pull('0.14.0');
  await request('setup', { fresh: true });
  assert.notEqual(await pid(), before);
});

test('an idle Main writing a background handoff counts as work and defers a restart until delivery', async t => {
  const { server, directory, pull, request, main, pid, window, idle } = await setup(t, 'handing', '0.12.2');
  const handoff = (delivered: boolean) => writeRun(directory, { id: 'bbbbbbbb', state: 'interrupted', started: 1000, ended: 2000, connected: true, handoff: { reason: 'owner-stopped', delivered } });
  handoff(false);
  assert.equal(await server.working(), 0, 'no owner yet');
  await request('prompt', { window: main, text: 'hello' });
  await idle();
  const before = await pid();
  assert.equal(await server.working(), 1);
  assert.equal(await server.keepAwake(), true);
  pull('0.12.3');
  await request('setup', { fresh: true });
  assert.partialDeepStrictEqual(await window(), { status: 'idle', stale: 'pi-optchat 0.12.3' });
  assert.equal(await pid(), before);

  handoff(true);
  assert.equal(await server.working(), 0);
  assert.equal(await server.keepAwake(), false);
  await request('setup', { fresh: true });
  assert.notEqual(await pid(), before);
});

test('a connected window completing a handoff blocks a restart and counts once, even with a pending handoff record', async t => {
  const { server, directory, pull, request, pid, window } = await setup(t, 'completing', '0.12.2');
  const { window: { id } } = await request('open', { profile: 'completing', role: 'connected' });
  const connected = async () => (await request('windows', {})).windows.find(w => w.id === id);
  await request('prompt', { window: id, text: 'hello, and hold Complete' });
  while ((await connected())?.status !== 'idle') await sleep(10);
  const before = await pid(), done = request('complete', { window: id });
  while (!(await connected())?.completing) await sleep(10);
  pull('0.12.3');
  await request('setup', { fresh: true });
  assert.partialDeepStrictEqual(await window(), { status: 'idle', stale: 'pi-optchat 0.12.3' });
  assert.equal(await pid(), before);
  const agent = (await connected())?.agent;
  assert.ok(agent);
  writeRun(directory, { id: agent, state: 'completed', connected: true, started: 1000, ended: 2000, handoff: { reason: 'complete' } });
  assert.equal(await server.working(), 1);
  await request('close', { window: id });
  await done;
  assert.equal(await server.working(), 1, 'the handoff outlives the window');
});

test('a Pi outside the app on an older pi-optchat is left to you, and Resume says what to do', async t => {
  const { folder, directory, pull, request } = await setup(t, 'terminal', '0.12.1');
  // A Pi in a terminal: started here, not by the server.
  const terminal = spawn(process.execPath, [...fake, '--optchat-profile', 'terminal', '--optchat-connect', 'off', '--mode', 'rpc'], { cwd: folder, env: { ...process.env, OPTCHAT_HOME: home }, stdio: ['pipe', 'ignore', 'inherit'] });
  t.after(() => { terminal.stdin.end(); });
  while (!await profileOwner(directory)) await sleep(20);
  pull('0.12.2');
  await assert.rejects(request('resumeAgents', { profile: 'terminal' }), /older than 0\.12\.2, update it .* and start that Pi again/);
  await assert.rejects(request('restart', { profile: 'terminal' }), /running outside the app/);
});
