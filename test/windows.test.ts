import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { connect } from '../src/client.ts';
import type { Push, WindowState } from '../src/protocol.ts';
import { savedWindows, saveWindow } from '../src/server/window-files.ts';
import { queueDirectory } from '../src/server/follow-ups.ts';
import { Agents } from '../src/server/agents.ts';
import { Imports } from '../src/server/imports.ts';
import { localWork } from '../src/server/lifecycle.ts';
import { startServer, type ServerOptions } from '../src/server/server.ts';
import { Windows } from '../src/server/windows.ts';
import { isMessage, isObject } from '../src/ui/transcript.ts';
import { canComplete, current } from '../src/window.ts';
import { createProfile, temporaryHome, writeRun } from './support.ts';

const home = temporaryHome();
for (const name of ['work', 'busy', 'stuck', 'mute', 'bare', 'old', 'noisy']) createProfile(home, name);
const fake = { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] };

/** A server over the fake Pi, and a client that remembers what it was pushed. */
async function setup(t: TestContext, options: Partial<ServerOptions> = {}) {
  const cwd = mkdtempSync(join(home, 'cwd-'));
  const server = await startServer({ home, cwd, pi: fake, ...options });
  t.after(() => server.close());
  return { server, cwd, ...await client(t, server.url) };
}
async function client(t: TestContext, url: string) {
  const pushes: Push[] = [], waiting = new Set<() => void>();
  const connection = await connect(url, push => { pushes.push(push); for (const check of waiting) check(); });
  t.after(() => connection.close());
  /** Resolves once a push matches. */
  const pushed = <P extends Push>(match: (push: Push) => push is P) => new Promise<P>(resolve => {
    const check = () => { const found = pushes.find(match); if (found) { waiting.delete(check); resolve(found); } };
    waiting.add(check); check();
  });
  const types = () => pushes.flatMap(push => push.push === 'record' ? [push.record.type] : []);
  /** The statuses a window went through; a push that changed something else repeats none. */
  const statuses = (id: string) => pushes.flatMap(push => push.push === 'window' && push.window.id === id ? [push.window.status] : []).filter((status, k, all) => status !== all[k - 1]);
  const record = (type: string, from = 0) => pushed((push): push is Extract<Push, { push: 'record' }> => push.push === 'record' && push.record.type === type && push.seq > from);
  const status = (status: WindowState['status']) => pushed((push): push is Extract<Push, { push: 'window' }> => push.push === 'window' && push.window.status === status);
  /** The window as it is once it pushed record `seq`. A record that changes the window's status is pushed first and the
   * window after it, in a message of its own, so the record alone does not say the status has come. */
  const since = (seq: number) => pushed((push): push is Extract<Push, { push: 'window' }> => push.push === 'window' && push.window.seq >= seq);
  return { request: connection.request, pushes, types, statuses, record, status, since };
}

test('a window starts its Pi on the first prompt, and what Pi writes reaches the client in order', async t => {
  const { request, cwd, pushes, types, statuses, record, since } = await setup(t);
  const { window } = await request('open', { profile: 'work' });
  assert.deepEqual(window, { id: 'work/main', profile: 'work', role: 'main', cwd, status: 'stopped', seq: 0 });
  await assert.rejects(request('command', { window: window.id, command: { type: 'get_state' } }), /no Pi running/);

  assert.deepEqual(await request('prompt', { window: window.id, text: 'hello' }), { disposition: 'started' });
  await since((await record('agent_settled')).seq);
  assert.deepEqual(statuses(window.id), ['stopped', 'starting', 'idle', 'running', 'idle']);
  assert.deepEqual(types(), ['extension_ui_request', 'extension_ui_request', 'agent_start', 'message_start', 'message_end', 'message_start', 'message_update', 'message_update', 'message_update', 'message_update', 'message_end', 'agent_end', 'agent_settled']);
  const numbers = pushes.flatMap(push => push.push === 'record' ? [push.seq] : []);
  assert.deepEqual(numbers, numbers.map((_, k) => k + 1));

  // Pi got the profile, the app's OPTCHAT_HOME and the window's directory. A second open is the same window, and the same Pi.
  const { data } = await request('command', { window: window.id, command: { type: 'get_state' } });
  assert.partialDeepStrictEqual(data, { args: ['--optchat-profile', 'work', '--optchat-connect', 'off', '--mode', 'rpc'], home, cwd });
  assert.equal((await request('open', { profile: 'work' })).window.id, window.id);
  assert.equal((await request('windows', {})).windows.length, 1);
});

test('a client that connects in the middle of a run catches up from the records the window kept', async t => {
  const { server, request, record } = await setup(t);
  const { window } = await request('open', { profile: 'work' });
  await request('prompt', { window: window.id, text: 'wait for me' });
  const streaming = await record('message_update');

  const late = await client(t, server.url);
  assert.partialDeepStrictEqual((await late.request('windows', {})).windows[0], { id: window.id, status: 'running' });
  const kept = await late.request('records', { window: window.id });
  assert.deepEqual(kept.records.map(r => r.record.type), ['agent_start', 'message_start', 'message_end', 'message_start', 'message_update', 'message_update']);
  assert.equal(kept.records.at(-1)?.seq, streaming.seq + 1);

  // The finished message says all its updates did, so they are dropped; a client asks only for what it has not seen.
  await request('command', { window: window.id, command: { type: 'release' } });
  await late.record('agent_settled');
  const after = await late.request('records', { window: window.id, after: streaming.seq + 1 });
  assert.equal(after.complete, true);
  assert.deepEqual(after.records.map(r => r.record.type), ['message_end', 'agent_end', 'agent_settled']);
  assert.equal((await late.request('records', { window: window.id })).records.some(r => r.record.type === 'message_update'), false);

  // The next run starts the kept records over: the settled run is in the profile's history now.
  const settled = (await request('windows', {})).windows[0].seq;
  await request('prompt', { window: window.id, text: 'again' });
  await record('agent_settled', settled);
  const next = await late.request('records', { window: window.id, after: streaming.seq });
  assert.equal(next.complete, false);
  assert.equal(next.records[0].record.type, 'agent_start');
  assert.equal(next.records[0].seq, settled + 1);
});

test('what Pi shows stands for a client that connects late: a status from before the run, and a dialog until it is answered', async t => {
  const { server, request, record } = await setup(t);
  const { window } = await request('open', { profile: 'work' });
  await request('prompt', { window: window.id, text: 'ask me' });
  await record('agent_start');

  const late = await client(t, server.url), shown = async () => (await late.request('records', { window: window.id })).ui.map(r => r.method);
  assert.equal((await late.request('records', { window: window.id })).records.some(r => r.record.method === 'setStatus'), false);
  assert.deepEqual(await shown(), ['setStatus', 'setStatus', 'confirm']);
  await late.request('answer', { window: window.id, id: 'dialog-1', confirmed: true });
  assert.match(JSON.stringify((await record('message_end', (await record('agent_start')).seq + 2)).record), /confirmed: true/);
  assert.deepEqual(await shown(), ['setStatus', 'setStatus']);
});

test('two prompts to a stopped window share one start', async t => {
  const { request, types } = await setup(t);
  const { window } = await request('open', { profile: 'work' });
  const answers = await Promise.all(['wait for me', 'and then this'].map(text => request('prompt', { window: window.id, text })));
  assert.deepEqual(answers.map(answer => answer.disposition), ['started', 'queued']);
  assert.equal(types().filter(type => type === 'extension_ui_request').length, 2, 'one Pi showed its status and its role');
});

test('a Pi that dies in a run leaves its window stopped with the reason, and the prompt it had not answered fails', async t => {
  const { request } = await setup(t);
  const { window } = await request('open', { profile: 'work' });
  await request('prompt', { window: window.id, text: 'wait for me' });
  await assert.rejects(request('prompt', { window: window.id, text: 'crash' }), /Pi exited \(code 3\)/);
  const [stopped] = (await request('windows', {})).windows;
  assert.partialDeepStrictEqual(stopped, { status: 'stopped' });
  assert.match(stopped.error ?? '', /Pi exited \(code 3\)/);
  assert.deepEqual(await request('prompt', { window: window.id, text: 'hello' }), { disposition: 'started' });
});

/** The windows themselves, with a Pi that is found when the test says: a start is held where it looks for its Pi, so what the
 * test does meanwhile comes in the middle of it whatever else the machine is doing. `again` holds the next start the same way. */
function held(t: TestContext) {
  const pushes: Push[] = [], cwd = mkdtempSync(join(home, 'cwd-'));
  let looking = Promise.withResolvers<void>(), found = Promise.withResolvers<typeof fake>();
  const windows = new Windows({ home, app: cwd, grace: 2000, cwd: () => cwd, push: push => pushes.push(push), catalog: async () => ({ models: [] }), versions: async () => ({}), pi: () => { looking.resolve(); return found.promise; } });
  t.after(() => windows.shutdown());
  const statuses = (id: string) => pushes.flatMap(push => push.push === 'window' && push.window.id === id ? [push.window.status] : []).filter((status, k, all) => status !== all[k - 1]);
  return { windows, statuses, looking: () => looking.promise, find: () => found.resolve(fake), again: () => { looking = Promise.withResolvers(); found = Promise.withResolvers(); } };
}

test('a follow-up entered while Pi is starting stays editable and waits for the first answer', async t => {
  const { windows, looking, find } = held(t);
  const { window } = await windows.open({ profile: 'work' });
  const first = windows.prompt({ window: window.id, text: 'wait' });
  await looking();
  const later = windows.prompt({ window: window.id, text: 'later', whenBusy: 'followUp' });
  const id = window.queue?.items[0]?.id;
  const taken = await windows.dequeue({ window: window.id });
  const next = windows.prompt({ window: window.id, text: 'next', whenBusy: 'followUp' });
  find();
  await Promise.all([first, later, next]);
  assert.ok(id);
  assert.deepEqual(taken, { steering: [], followUp: ['later'] });
  assert.equal(window.queue?.items[0].text, 'next');
  assert.deepEqual(await windows.dequeue({ window: window.id }), { steering: [], followUp: ['next'] });
  assert.ok(!windows.records({ window: window.id }).records.some(({ record }) => record.type === 'queue_update'));
});

test('a main window closed while its start is still finding its Pi starts none, and starts on the next prompt', async t => {
  const { windows, statuses, looking, find } = held(t);
  const { window } = await windows.open({ profile: 'work' });
  const refused = assert.rejects(windows.prompt({ window: window.id, text: 'hello' }), /was closed before it started/);
  await looking();
  const work = localWork(windows, new Agents(home), new Imports({ home, app: home, owned: profile => windows.owned(profile) }));
  try {
    assert.equal(window.status, 'stopped', 'there is no process yet');
    assert.equal(await work.working(), 1, 'quitting would still drop the prompt');
    assert.equal(await work.keepAwake(), true);
  } finally {
    const closing = windows.close({ window: window.id });
    find();
    await Promise.all([closing, refused]);
  }
  assert.deepEqual(statuses(window.id), ['stopped']);
  assert.deepEqual(await windows.prompt({ window: window.id, text: 'hello' }), { disposition: 'started' });
});

test('a connected window closed before a Pi was spawned for it starts none, not the main window\'s either unless that is wanted too', async t => {
  const { windows, statuses, looking, find, again } = held(t);
  /** A connected window that is sent a message and closed while the main window's start, which it waits for, looks for its
   * Pi. `refused`: its message was. */
  const closed = async () => {
    const { window } = await windows.open({ profile: 'work', role: 'connected' });
    const refused = assert.rejects(windows.prompt({ window: window.id, text: 'hello' }), new RegExp(`${window.id} was closed before it started`));
    await looking();
    await windows.close({ window: window.id });
    return { refused };
  };
  const first = await closed();
  find();
  await first.refused;
  assert.deepEqual(statuses('work/main'), ['stopped']);
  assert.deepEqual(windows.list().windows.map(({ id, status }) => [id, status]), [['work/main', 'stopped']]);

  // A message to the main chat meanwhile waits for the same start, and gets its Pi: one that still wants it is enough.
  again();
  const second = await closed(), wanted = windows.prompt({ window: 'work/main', text: 'hello' });
  find();
  await second.refused;
  assert.deepEqual(await wanted, { disposition: 'started' });
  assert.deepEqual(statuses('work/main').slice(0, 3), ['stopped', 'starting', 'idle']);
});

test('shutdown waits for a start still looking for Pi, and takes no more windows or owners', async t => {
  const { windows, looking, find, statuses } = held(t);
  const refused = assert.rejects(windows.owned('work'), /was closed before it started/);
  await looking();
  let stopped = false;
  const closing = windows.shutdown().then(() => { stopped = true; });
  await setImmediate(); // Drain the shutdown promises without releasing the lookup.
  const early = stopped;
  find();
  await Promise.all([closing, refused]);
  assert.equal(early, false);
  await assert.rejects(windows.owned('busy'), /server is closing/);
  await assert.rejects(windows.open({ profile: 'work', role: 'connected' }), /server is closing/);
  assert.deepEqual(statuses('busy/main'), []);
  assert.deepEqual(windows.list().windows.map(w => w.id), ['work/main']);
});

test('shutdown can stop a silent owner even when a connected window is waiting for it to start', async t => {
  const { request, status, server } = await setup(t);
  const { window } = await request('open', { profile: 'mute', role: 'connected' });
  const refused = assert.rejects(request('prompt', { window: window.id, text: 'hello' }), /closed/);
  assert.equal((await status('starting')).window.id, 'mute/main');
  await server.close();
  await refused;
});

test('a Pi that never answers its start can still be closed', async t => {
  const { request, status, server } = await setup(t);
  const { window } = await request('open', { profile: 'mute' });
  const prompt = assert.rejects(request('prompt', { window: window.id, text: 'hello' }), /Pi exited/);
  await status('starting');
  assert.equal(await server.working(), 1);
  assert.equal(await server.keepAwake(), true);
  await request('close', { window: window.id });
  await prompt;
  assert.equal((await request('windows', {})).windows[0].status, 'stopped');
});

test('a Pi that could not open the profile is stopped, and the prompt fails with its reason', async t => {
  const { request, status } = await setup(t);
  const { window } = await request('open', { profile: 'busy' });
  await assert.rejects(request('prompt', { window: window.id, text: 'hello' }), /Profile already running: busy/);
  assert.partialDeepStrictEqual((await status('stopped')).window, { id: 'busy/main' });
  assert.partialDeepStrictEqual((await request('windows', {})).windows[0], { status: 'stopped', error: 'Profile already running: busy · PID 1 · a-terminal · /somewhere' });

  // A Pi without pi-optchat opens no profile either, and nor does one whose pi-optchat shows its status line but names no role.
  // Another extension's failure is not pi-optchat's.
  for (const profile of ['bare', 'old']) await assert.rejects(request('prompt', { window: (await request('open', { profile })).window.id, text: 'hello' }), /pi-optchat did not open the profile. Is pi-optchat 0.12.2 or newer installed/);
  assert.deepEqual(await request('prompt', { window: (await request('open', { profile: 'noisy' })).window.id, text: 'hello' }), { disposition: 'started' });
});

test('abort returns native steering and holds editable messages until Resume', async t => {
  const { request, record } = await setup(t);
  const { window } = await request('open', { profile: 'work' });
  await request('prompt', { window: window.id, text: 'wait for me' });
  // One for after the run, then one that steers: each waits in the queue it was sent to.
  assert.deepEqual(await request('prompt', { window: window.id, text: 'later', whenBusy: 'followUp' }), { disposition: 'queued' });
  assert.deepEqual(await request('prompt', { window: window.id, text: 'and then this' }), { disposition: 'queued' });
  assert.deepEqual((await record('queue_update')).record, { type: 'queue_update', steering: ['and then this'], followUp: [] });
  assert.deepEqual(await request('abort', { window: window.id }), { steering: ['and then this'], followUp: [] });
  const stopped = await record('agent_settled');
  assert.equal(stopped.record.aborted, true);
  assert.partialDeepStrictEqual((await request('windows', {})).windows[0], { status: 'idle', queue: { paused: 'Stopped.', items: [{ text: 'later' }] } });
  await request('queueAction', { window: window.id, action: 'resume' });
  await record('agent_settled', stopped.seq);
  assert.equal((await request('windows', {})).windows[0].queue, undefined);
});

test('a new turn resumes a stopped queue after its own answer', async t => {
  const { request, record } = await setup(t);
  const { id: window } = (await request('open', { profile: 'work' })).window;
  await request('prompt', { window, text: 'wait' });
  await request('prompt', { window, text: 'later', whenBusy: 'followUp' });
  await request('abort', { window });
  const stopped = await record('agent_settled');
  await request('prompt', { window, text: 'new question' });
  const answer = await record('agent_settled', stopped.seq);
  assert.partialDeepStrictEqual((await record('message_end', answer.seq)).record.message, { role: 'user', content: [{ text: 'later' }] });
  await record('agent_settled', answer.seq);
});

test('editing holds the next turn, not the agent; Send now steers only the selected message', async t => {
  const { request, record, pushes } = await setup(t);
  const { id: window } = (await request('open', { profile: 'work' })).window;
  await request('prompt', { window, text: 'wait' });
  const images = [{ type: 'image' as const, data: 'cG5n', mimeType: 'image/png' }];
  for (const text of ['same', 'same', 'steer this', 'last']) await request('prompt', { window, text, images, whenBusy: 'followUp' });
  const queue = async () => (await request('windows', {})).windows[0].queue;
  const [first, second, third] = (await queue())!.items;
  await request('queueAction', { window, id: second.id, action: 'remove' });
  await assert.rejects(request('queueAction', { window, id: second.id, action: 'send' }), /no longer queued/);
  await request('queueAction', { window, id: third.id, action: 'send' });
  assert.deepEqual((await record('queue_update')).record.steering, ['steer this']);
  const draft = await request('editQueued', { window, id: first.id });
  assert.deepEqual(draft, { text: 'same', images });
  await request('command', { window, command: { type: 'release' } });
  const end = await record('agent_settled');
  assert.equal((await queue())?.editing, first.id);
  await request('finishEdit', { window, id: first.id, message: { ...draft, text: 'edited' } });
  const edited = await record('agent_settled', end.seq);
  await record('agent_settled', edited.seq);
  const messages = pushes.flatMap(p => p.push === 'record' && p.record.type === 'message_end' && isMessage(p.record.message) && p.record.message.role === 'user' ? [p.record.message.content] : []);
  assert.deepEqual(messages, ['wait', 'steer this', 'edited', 'last'].map((text, i) => [{ type: 'text', text }, ...i >= 2 ? images : []]));
  assert.equal(await queue(), undefined);
});

test('an interrupted edit pauses the original, and a handoff cannot carry it into the next conversation', async t => {
  const { server, request, record, since } = await setup(t);
  const { id: window } = (await request('open', { profile: 'work', role: 'connected' })).window;
  await request('prompt', { window, text: 'wait' });
  await request('prompt', { window, text: 'unfinished', whenBusy: 'followUp' });
  const queue = async () => (await request('windows', {})).windows.find(w => w.id === window)?.queue;
  const { id } = (await queue())!.items[0];
  const editor = await connect(server.url);
  await editor.request('editQueued', { window, id });
  await assert.rejects(request('finishEdit', { window, id }), /no longer open/);
  editor.close();
  while ((await queue())?.editing) await sleep(10);
  assert.ok((await queue())?.paused);
  await assert.rejects(request('complete', { window }), /queued messages/);
  await assert.rejects(request('prompt', { window, text: '/complete', whenBusy: 'followUp' }), /queued messages/);
  await request('command', { window, command: { type: 'release' } });
  await since((await record('agent_settled')).seq);
  assert.deepEqual(await request('dequeue', { window }), { steering: [], followUp: ['unfinished'] });
  await request('complete', { window });
});

function persisted(t: TestContext, version = '0.16.1') {
  const home = temporaryHome(), app = join(home, 'app'), profile = 'work', directory = createProfile(home, profile);
  const bindings = queueDirectory(app, home);
  const save = (number: number, agent: string, cwd = home, queued?: string) => {
    const id = `${profile}/${number}`, session = join(directory, `${number}.jsonl`);
    writeFileSync(session, '[]');
    saveWindow(bindings, { id, profile, role: 'connected', cwd, seq: 0, status: 'idle', agent }, session);
    if (queued) writeFileSync(join(bindings, `${encodeURIComponent(id)}.json`), JSON.stringify({ window: id, cwd, items: [{ id: 'queued', text: queued }] }));
    return id;
  };
  const start = () => {
    const windows = new Windows({ home, app, grace: 1000, cwd: () => home, versions: async () => ({ optchat: version }),
      pi: async () => fake, catalog: async () => assert.fail(), push() {} });
    t.after(() => windows.shutdown());
    windows.restoreLocal();
    return windows;
  };
  return { home, directory, bindings, save, start };
}

test('a deleted worktree forks into the default folder and keeps the recovered queue paused', async t => {
  const { home, save, start } = persisted(t);
  const window = save(1, 'w1', join(home, 'gone'), 'follow up'), windows = start();
  await windows.commands({ window });
  const { data } = await windows.command({ window, command: { type: 'get_state' } });
  assert.ok(isObject(data) && Array.isArray(data.args) && data.args.includes('--fork'));
  const state = windows.list().windows.find(w => w.id === window)!;
  assert.equal(state.cwd, home);
  assert.match(state.queue?.paused ?? '', /Original folder unavailable/);
  assert.deepEqual((await windows.dequeue({ window })).followUp, ['follow up']);
});

test('Pi returning a fresh ID retires a handed-off session, never its queued messages or a sibling', async t => {
  const { home, bindings, save, start } = persisted(t);
  // The fake Pi publishes w1, just as a Pi that found a handoff marker issues a new ID.
  const ended = save(1, 'earlier'), queued = save(2, 'older', home, 'unsent'), sibling = save(3, 'w1');
  const windows = start();
  await Promise.all([ended, queued].map(window => assert.rejects(windows.commands({ window }), /conversation ended/)));
  await windows.commands({ window: sibling });
  assert.deepEqual([...savedWindows(bindings)].map(w => w.id), [sibling]);
  assert.ok(!windows.list().windows.some(w => w.id === ended));
  assert.match(windows.list().windows.find(w => w.id === queued)?.queue?.paused ?? '', /new conversation/);
  assert.deepEqual((await windows.dequeue({ window: queued })).followUp, ['unsent']);
});

test('Remove after a downgrade does not require an end-window RPC from the old owner', async t => {
  const { directory, bindings, save, start } = persisted(t, '0.16.0');
  const window = save(1, 'offline'), windows = start();
  await assert.rejects(windows.commands({ window }), /needs pi-optchat/);
  await windows.close({ window });
  assert.ok(!existsSync(join(directory, 'ended')));
  assert.deepEqual([...savedWindows(bindings)], []);
});

test('a stale owner and an interrupted handoff cannot resurrect a retired window, while an offline join still reopens', async t => {
  const home = temporaryHome(), profile = 'work', directory = createProfile(home, profile);
  const app = join(home, 'app'), bindings = queueDirectory(app, home);
  for (const [number, agent] of ['legacy', 'completing', 'ended', 'offline'].entries()) {
    saveWindow(bindings, { id: `${profile}/${number + 1}`, agent, profile, cwd: home, seq: 0, role: 'connected', status: 'idle' }, join(home, `${agent}.jsonl`));
    if (agent !== 'offline') writeRun(directory, { id: agent, connected: true, started: 1, state: agent === 'ended' ? 'completed' : 'running',
      window: { pid: 1, persistent: agent !== 'legacy', completing: agent === 'completing' } });
  }
  const windows = new Windows({ home, app, grace: 500, cwd: () => home, versions: async () => ({ optchat: '0.16.1' }),
    pi: async () => fake, catalog: async () => assert.fail(), push() {} });
  t.after(() => windows.shutdown());
  assert.deepEqual(windows.list().windows.map(w => w.agent), ['offline']);
  // Removal works even before reconnection. The owner, not the client, resolves the pending registration.
  await windows.close({ window: 'work/4' });
  assert.equal(readFileSync(join(directory, 'ended'), 'utf8'), 'offline\n');
});

test('a restart restores the right connected queue paused, with attachments, never in a new window', async t => {
  const app = mkdtempSync(join(home, 'app-'));
  const server = await startServer({ home, app, cwd: home, pi: fake });
  const old = await client(t, server.url);
  const { id: window } = (await old.request('open', { profile: 'work', role: 'connected' })).window;
  const images = [{ type: 'image' as const, data: 'b25l', mimeType: 'image/png' }];
  await old.request('prompt', { window, text: 'wait' });
  await old.request('prompt', { window, text: '', images, whenBusy: 'followUp' });
  await server.close();
  // A broken queue beside this one must not keep the whole app from starting.
  writeFileSync(join(queueDirectory(app, home), 'another.json'), '{');
  const { request } = await setup(t, { app });
  const recovered = (await request('windows', {})).windows.find(w => w.id === window);
  assert.equal(recovered?.status, 'stopped');
  assert.ok(recovered?.queue?.paused);
  assert.notEqual((await request('open', { profile: 'work', role: 'connected' })).window.id, window);
  assert.deepEqual(await request('dequeue', { window }), { steering: [], followUp: [''], images });
});

test('a delivery interrupted by a Pi crash is retained and does not run the rest, even after a new prompt', async t => {
  const { request, record } = await setup(t, { app: mkdtempSync(join(home, 'app-')) });
  const { id: window } = (await request('open', { profile: 'work' })).window;
  await request('prompt', { window, text: 'wait' });
  for (const text of ['crash', 'later']) await request('prompt', { window, text, whenBusy: 'followUp' });
  await request('command', { window, command: { type: 'release' } });
  const end = await record('agent_settled');
  const queue = async () => (await request('windows', {})).windows[0].queue;
  while (!(await queue())?.paused || (await queue())?.sending) await sleep(10);
  await request('prompt', { window, text: 'question' });
  await record('agent_settled', end.seq);
  assert.deepEqual((await queue())?.items.map(item => item.text), ['crash', 'later']);
});

test('queued completion waits for a successful settlement, even across clients, and does not interrupt a reply', async t => {
  const { server, request, record, since, pushes } = await setup(t);
  const { id: window } = (await request('open', { profile: 'work', role: 'connected' })).window;
  await request('prompt', { window, text: 'wait' });
  const other = await connect(server.url);
  await other.request('complete', { window });
  other.close();
  await request('complete', { window }); // Another client also clicked once, not a force action.
  const state = async () => (await request('windows', {})).windows.find(w => w.id === window)!;
  assert.partialDeepStrictEqual(await state(), { completionQueued: true, status: 'running' });
  await request('command', { window, command: { type: 'release' } });
  const settled = await record('agent_settled');
  assert.equal(settled.record.aborted, false);
  const handoff = (await since(settled.seq)).window;
  assert.ok(handoff.completing && !handoff.completionQueued);
  const finished = await record('agent_settled', settled.seq);
  assert.equal(finished.record.aborted, false);
  await since((await record('extension_ui_request', finished.seq)).seq);
  assert.ok((await state()).completed);
  assert.equal(pushes.filter(p => p.push === 'record' && p.record.type === 'agent_start').length, 2);
});

test('Stop and new messages cancel queued completion; a late force click cannot interrupt after cancellation', async t => {
  const { request, record, since } = await setup(t);
  const { id: window } = (await request('open', { profile: 'work', role: 'connected' })).window;
  const state = async () => (await request('windows', {})).windows.find(w => w.id === window)!;
  await request('prompt', { window, text: 'wait' });
  await request('complete', { window });
  await request('prompt', { window, text: 'one more thing' });
  await request('complete', { window, action: 'force' });
  assert.equal((await state()).completionQueued, undefined);
  assert.equal((await state()).status, 'running');
  await request('complete', { window });
  await request('abort', { window });
  await since((await record('agent_settled')).seq);
  const stopped = await state();
  assert.ok(canComplete(stopped) && !stopped.completionQueued);
});

test('a Complete under way is said in the window until its Pi answers, and asked again, by button or typed, it is no error', async t => {
  const { request, server, record } = await setup(t);
  const { window } = await request('open', { profile: 'work', role: 'connected' });
  await request('prompt', { window: window.id, text: 'hello, and hold Complete' });
  await record('agent_settled');
  const completing = async () => (await request('windows', {})).windows.find(({ id }) => id === window.id)?.completing;
  const first = request('prompt', { window: window.id, text: '/complete' });
  while (!await completing()) await sleep(10);
  assert.equal(await server.working(), 1);
  assert.equal(await server.keepAwake(), true);
  assert.deepEqual(await request('complete', { window: window.id }), {});
  assert.deepEqual(await request('prompt', { window: window.id, text: '/complete' }), { disposition: 'handled' });
  // Closed while it waits, the window ends the Complete with no error of its own (the UI test closes one its button began).
  await request('close', { window: window.id });
  assert.deepEqual(await first, { disposition: 'handled' });
});

test('a connected window starts the profile\'s owner first, joins it, and Complete hands it off', async t => {
  const { request, status, record } = await setup(t);
  const { window } = await request('open', { profile: 'work', role: 'connected' });
  const windows = async () => (await request('windows', {})).windows.map(({ id, role, status, completed }) => ({ id, role, status, completed }));
  assert.deepEqual(await windows(), [{ id: 'work/1', role: 'connected', status: 'stopped', completed: undefined }]);
  await assert.rejects(request('complete', { window: window.id }), /none to hand off/); // It has said nothing yet.
  await request('prompt', { window: window.id, text: 'hello' });
  const state = async (id: string) => (await request('command', { window: id, command: { type: 'get_state' } })).data;
  assert.partialDeepStrictEqual(await state('work/main'), { args: ['--optchat-profile', 'work', '--optchat-connect', 'off', '--mode', 'rpc'] });
  assert.partialDeepStrictEqual(await state(window.id), { args: ['--optchat-profile', 'work', '--optchat-connect', 'join', '--mode', 'rpc'] });
  assert.partialDeepStrictEqual(await windows(), [{ id: 'work/1', role: 'connected', status: 'idle' }, { id: 'work/main', role: 'main', status: 'idle' }]);
  // The window knows its conversation by pi-optchat's id for it, which heads what the main chat is told of it.
  assert.deepEqual((await request('windows', {})).windows.map(w => w.agent), ['w1', undefined]);

  // Complete is for a connected conversation that is not handed off yet: not the main chat, and not twice.
  await assert.rejects(request('complete', { window: 'work/main' }), /none to hand off/);
  // Nor does a message get in while the conversation is being handed off: it would belong to neither conversation.
  const [done, during] = await Promise.allSettled([request('complete', { window: window.id }), request('prompt', { window: window.id, text: 'one more thing' })]);
  assert.equal(done.status, 'fulfilled');
  assert.match(String(during.status === 'rejected' && during.reason), /being handed to the main chat/);
  await assert.rejects(request('command', { window: window.id, command: { type: 'prompt', message: 'around the back' } }), /Send a message with `prompt`/);
  assert.partialDeepStrictEqual((await windows())[0], { id: window.id, completed: true });
  await assert.rejects(request('complete', { window: window.id }), /none to hand off/);

  // The next message begins a new conversation in the same Pi, which still has the one that was handed off. The window says
  // when the new one began, and that is all of it: your message and the reply.
  const before = (await request('windows', {})).windows[0];
  assert.equal(before.since, undefined);
  await request('prompt', { window: window.id, text: 'hello again' });
  await record('agent_settled', before.seq);
  const [after] = (await request('windows', {})).windows, said = (await request('command', { window: window.id, command: { type: 'get_messages' } })).data;
  assert.deepEqual([after.completed, after.status], [undefined, 'idle']);
  assert.ok(isObject(said) && Array.isArray(said.messages) && said.messages.every(isMessage));
  assert.equal(said.messages.length, 6); // The first conversation, the request for its handoff and the handoff, then this one.
  assert.deepEqual(current(after, said.messages).map(message => message.role), ['user', 'assistant']);
  // The cut is pi-optchat's own, as its Pi said it: after the handoff, and not after what came next.
  assert.ok(after.since !== undefined && said.messages[3].timestamp < after.since && after.since <= said.messages[4].timestamp);
  assert.ok(canComplete(after), 'and it can be completed in its turn');
  // As pi-optchat cuts what its agent reads: a message of that very millisecond is the new conversation's.
  assert.deepEqual(current({ since: 5 }, [{ timestamp: 4 }, { timestamp: 5 }, { timestamp: 6 }]), [{ timestamp: 5 }, { timestamp: 6 }]);
  // Its Pi gone, the page still has what that Pi said: the cut stays with it.
  await assert.rejects(request('prompt', { window: window.id, text: 'crash' }));
  let gone = (await request('windows', {})).windows[0];
  while (gone.status !== 'stopped') { await sleep(10); gone = (await request('windows', {})).windows[0]; }
  assert.deepEqual([gone.since, gone.agent], [after.since, 'w2']); // The new conversation is a run of its own.
  await request('close', { window: window.id });
  assert.equal((await status('closed')).window.id, window.id);
  assert.deepEqual((await windows()).map(w => w.id), ['work/main']);
});

test('the first assistant start triggers a title without waiting; after Complete a fresh conversation can get one even without a reply', async t => {
  const directory = createProfile(home, 'titles'), file = join(directory, 'window-title');
  writeFileSync(file, 'First title');
  const { request, pushes } = await setup(t);
  const { window: { id: window } } = await request('open', { profile: 'titles', role: 'connected' });
  const state = async () => (await request('windows', {})).windows[0];
  await assert.rejects(request('regenerateTitle', { window }), /no connected conversation/);
  await request('commands', { window });
  assert.ok((await state()).agent, 'typing / started Pi and assigned an id');
  await assert.rejects(request('regenerateTitle', { window }), /no connected conversation/);
  await request('prompt', { window, text: 'ask, then wait' }); // A dialog before the assistant starts.
  assert.equal((await state()).titling, undefined);
  assert.equal(existsSync(join(directory, 'title-requests')), false);
  await request('answer', { window, id: 'dialog-1', confirmed: true });
  while (!(await state()).title) await sleep(10);
  assert.partialDeepStrictEqual(await state(), { status: 'running', title: 'First title' });
  const start = pushes.findIndex(p => p.push === 'record' && p.record.type === 'message_start' && isObject(p.record.message) && p.record.message.role === 'assistant');
  assert.ok(start >= 0 && pushes.findIndex(p => p.push === 'window' && p.window.titling) > start);
  await request('command', { window, command: { type: 'release' } });
  await request('prompt', { window, text: 'another turn' });
  await request('complete', { window });
  assert.partialDeepStrictEqual(await state(), { completed: true, title: 'First title' });
  writeFileSync(file, 'Second title');
  await request('prompt', { window, text: 'ask me' });
  assert.equal((await state()).title, undefined);
  await request('abort', { window }); // No assistant message before agent_settled.
  while (!(await state()).title) await sleep(10);
  assert.equal((await state()).title, 'Second title');
  assert.deepEqual(readFileSync(join(directory, 'title-requests'), 'utf8').trim().split('\n').map(line => JSON.parse(line)), [
    { id: 'w1', mode: 'initial' }, { id: 'w2', mode: 'initial' },
  ]);
});

test('overlapping regeneration is refused without cancelling the first title', async t => {
  const directory = createProfile(home, 'overlap'), file = join(directory, 'window-title');
  writeFileSync(file, '');
  const { request } = await setup(t);
  const { window: { id: window } } = await request('open', { profile: 'overlap', role: 'connected' });
  await request('rename', { window, name: 'Before' });
  await request('prompt', { window, text: 'hello' });
  const first = request('regenerateTitle', { window });
  while (!existsSync(join(directory, 'title-requests'))) await sleep(10);
  await assert.rejects(request('regenerateTitle', { window }), /Already generating a title/);
  assert.equal((await request('windows', {})).windows[0].titling, true);
  writeFileSync(file, 'First result');
  await first;
  const [done] = (await request('windows', {})).windows;
  assert.deepEqual([done.title, done.name, done.titling], ['First result', undefined, undefined]);
});

test('a late title cannot replace a newer rename; regenerate can replace it intentionally, even after both Pis stop', async t => {
  const directory = createProfile(home, 'retitle'), file = join(directory, 'window-title'), requests = join(directory, 'title-requests');
  writeFileSync(file, '');
  const { request } = await setup(t);
  const { window: { id: window } } = await request('open', { profile: 'retitle', role: 'connected' });
  const state = async () => (await request('windows', {})).windows[0];
  await request('rename', { window, name: 'My notes' });
  await request('prompt', { window, text: 'hello' });
  assert.equal((await state()).titling, undefined, 'a named window skips its automatic title');
  const late = request('regenerateTitle', { window });
  while (!existsSync(requests)) await sleep(10);
  assert.partialDeepStrictEqual(await state(), { titling: true, name: 'My notes' });
  await request('rename', { window, name: 'Keep this' });
  writeFileSync(file, 'Stale');
  await late;
  const kept = await state();
  assert.deepEqual([kept.name, kept.title, kept.titling], ['Keep this', undefined, undefined]);
  await request('complete', { window });
  await assert.rejects(request('command', { window, command: { type: 'exit' } }), /Pi exited/);
  await request('close', { window: 'retitle/main' });
  writeFileSync(file, 'Review release notes');
  await request('regenerateTitle', { window });
  const done = await state();
  assert.deepEqual([done.status, done.name, done.title], ['stopped', undefined, 'Review release notes']);
  assert.deepEqual(readFileSync(requests, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [
    { id: 'w1', mode: 'regenerate', previousTitle: 'My notes' }, { id: 'w1', mode: 'regenerate', previousTitle: 'Keep this' },
  ]);
});

test('older owners silently skip automatic titles; explicit regeneration explains the update and keeps the manual name', async t => {
  const { request, pushes } = await setup(t);
  const { window: { id: window } } = await request('open', { profile: 'work', role: 'connected' });
  const state = async () => (await request('windows', {})).windows[0];
  await request('prompt', { window, text: 'hello' });
  while ((await state()).titling) await sleep(10);
  assert.ok(pushes.some(p => p.push === 'window' && p.window.titling));
  assert.equal((await state()).error, undefined);
  await request('rename', { window, name: 'Keep me' });
  await assert.rejects(request('regenerateTitle', { window }), /older pi-optchat.*update.*start that Pi again/);
  const kept = await state();
  assert.deepEqual([kept.name, kept.titling], ['Keep me', undefined]);
});

test('closing the server takes no more requests, stops connected windows before their owner, and kills a Pi that will not stop', async t => {
  const { server, cwd, request } = await setup(t, { grace: 300 });
  const pids: number[] = [], stopped = process.env.FAKE_PI_STOPPED = join(home, 'stopped-in-order');
  t.after(() => { delete process.env.FAKE_PI_STOPPED; });
  for (const params of [{ profile: 'work', role: 'connected' }, { profile: 'stuck' }] as const) {
    const { window } = await request('open', params);
    await request('prompt', { window: window.id, text: 'wait for me' });
    const { data } = await request('command', { window: window.id, command: { type: 'get_state' } });
    assert(typeof data === 'object' && data !== null && 'pid' in data && typeof data.pid === 'number');
    pids.push(data.pid);
  }
  const closed = server.close();
  await assert.rejects(request('open', { profile: 'work' }), /server is closing/);
  await closed;
  assert.equal(readFileSync(stopped, 'utf8'), 'work window\nwork owner\n');
  assert.deepEqual(readdirSync(cwd), [], 'the fake Pi writes nothing where it runs');
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await assert.rejects(request('windows', {}), /connection to the server closed/);
});

test('only this machine\'s pages connect, and a request the server cannot serve is answered with why', async t => {
  const { server, request } = await setup(t, { origins: ['optchat://app'] });
  /** Whether a socket at `url` is answered, with what a client may send as it likes: an Origin, a Host. */
  const answered = (origin?: string, host?: string, url = server.url) => new Promise<boolean>(resolve => {
    const socket = new WebSocket(url, { origin, headers: host ? { host } : {} });
    socket.on('open', () => socket.send(JSON.stringify({ id: 1, method: 'profiles', params: {} })))
      .on('message', () => { socket.close(); resolve(true); }).on('close', () => resolve(false)).on('error', () => resolve(false));
  });
  // Its own page and the shell's may connect. Another program's page on this machine may not, nor a name pointed at 127.0.0.1.
  const own = `http://127.0.0.1:${server.port}`;
  assert.deepEqual(await Promise.all([own, 'optchat://app', `http://localhost:${server.port}`, 'https://example.com', 'http://localhost:9999', 'http://127.0.0.1:9999'].map(origin => answered(origin))), [true, true, false, false, false, false]);
  assert.equal(await answered(own, 'rebound.example'), false);
  // A program that is not a browser sends any Origin, or none: only the token in the address the server gave keeps it out.
  const { origin, pathname } = new URL(server.url);
  for (const url of [`${origin}${pathname}`, `${origin}${pathname}?token=guess`]) assert.deepEqual([await answered(undefined, undefined, url), await answered(own, undefined, url)], [false, false], url);
  /** How long the server keeps a socket that asks for `target` by hand, and sends `frame` once it is answered. */
  const held = (target: string, frame = '') => new Promise<number>(resolve => {
    const started = Date.now(), raw = createConnection(server.port, '127.0.0.1', () => raw.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    raw.once('data', () => raw.write(frame, 'latin1')).on('error', () => {}).on('close', () => resolve(Date.now() - started));
  });
  // Nor does a client without the token stop the server for everyone: with a request that is not even an address, or a frame
  // it may not send (unmasked). Nor is the start of a long frame waited for, which would keep what it sends.
  for (const [target, frame] of [['//[', ''], ['/ws', '\x81\x02hi'], ['/ws', '\x82\xfe\xff\xff\0\0\0\0partly']]) assert.ok(await held(target, frame) < 2000, `${target} ${frame}`);
  assert.equal(await answered(), true);

  // @ts-expect-error: the compiler refuses it too.
  await assert.rejects(request('history', { profile: 'work', limit: 'all' }), /Invalid history request/);
  await assert.rejects(request('open', { profile: '../etc' }), /Profile names:/);
  await assert.rejects(request('open', { profile: 'nobody' }), /No profile named nobody/);
  const { window } = await request('open', { profile: 'work' });
  await request('prompt', { window: window.id, text: 'hello' });
  await assert.rejects(request('command', { window: window.id, command: { type: 'extension_ui_response', id: 'dialog-1' } }), /Send it with `answer`/);
  const socket = new WebSocket(server.url);
  t.after(() => socket.close());
  const answer = new Promise(resolve => socket.on('message', data => resolve(JSON.parse(String(data)))));
  socket.on('open', () => socket.send(JSON.stringify({ id: 7, method: 'teleport', params: {} })));
  assert.deepEqual(await answer, { id: 7, error: 'Unknown method: teleport.' });
});

test('the built UI is the page, served to this machine only and never from outside its directory', async t => {
  const ui = mkdtempSync(join(home, 'ui-'));
  mkdirSync(join(ui, 'assets'));
  writeFileSync(join(ui, 'index.html'), '<title>OptChat</title>');
  writeFileSync(join(ui, 'assets', 'app-1a2b.js'), 'app()');
  writeFileSync(join(home, 'secret.txt'), 'secret');
  const { server } = await setup(t, { ui });
  const get = (path: string, host?: string) => new Promise<[number | undefined, string | undefined, string]>(resolve => request({ port: server.port, path, headers: host ? { host } : {} }, response => {
    let body = '';
    response.on('data', chunk => { body += chunk; }).on('end', () => resolve([response.statusCode, response.headers['content-type'], body]));
  }).end());
  assert.deepEqual(await get('/'), [200, 'text/html; charset=utf-8', '<title>OptChat</title>']);
  // Any program on this machine may ask for the page, so what it is sent never holds the socket's token.
  const token = new URL(server.page).hash.slice(1);
  assert.ok(token.length >= 40 && !(await get('/'))[2].includes(token));
  // No other page may frame it, and it may load nothing from elsewhere.
  const { headers } = await fetch(server.page);
  assert.equal(headers.get('x-frame-options'), 'DENY');
  assert.deepEqual([headers.get('cross-origin-resource-policy'), headers.get('x-content-type-options')], ['same-origin', 'nosniff']);
  assert.match(headers.get('content-security-policy') ?? '', /default-src 'self'.*img-src 'self' data:.*frame-ancestors 'none'/);
  assert.deepEqual(await get('/assets/app-1a2b.js'), [200, 'text/javascript', 'app()']);
  assert.deepEqual((await get('/../secret.txt'))[0], 404);
  assert.deepEqual((await get('/%2e%2e/secret.txt'))[0], 404);
  assert.deepEqual((await get('/', 'rebound.example'))[0], 404);

  const unbuilt = await setup(t, { ui: join(ui, 'missing') });
  const response = await fetch(unbuilt.server.page);
  assert.deepEqual([response.status, await response.text()], [503, 'The UI is not built yet. Run: npm run build\n']);
});
