import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';
import type { PiRecord, Push } from '../src/protocol.ts';
import type { WindowEvents, WindowHost } from '../src/server/window-host.ts';
import { Pi } from '../src/server/pi.ts';
import { windowTool } from '../src/server/window-tools.ts';
import { Windows } from '../src/server/windows.ts';
import { createProfile, temporaryHome } from './support.ts';

const role = (id: string) => ({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'optchat.role', statusText: JSON.stringify({ profile: 'work', id }) });
const start = { type: 'agent_start' }, user = { type: 'message_end', message: { role: 'user' } }, settled = { type: 'agent_settled' };

/** A session with a switchable link. The host keeps its Pi on detach and reports an exit only on stop. */
async function hosted(replay: PiRecord[] = []) {
  const home = temporaryHome();
  createProfile(home, 'work');
  const pushes: Push[] = [], actions: string[] = [];
  const windows = new Windows({ home, app: home, grace: 2000, cwd: () => home, versions: async () => ({}),
    push: push => pushes.push(push), pi: async () => ({ command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] }),
    catalog: async () => assert.fail('local catalog') });
  const link = { online: true, failAttach: false, failDetach: false,
    async attaching(_events: WindowEvents) {}, async detaching() {}, handoff: Promise.resolve() };
  let events: WindowEvents;
  const host: WindowHost = {
    machine: 'lab', directory: () => '/only-on-lab', catalog: async () => ({ models: [] }),
    async stop(key) {
      actions.push(`stop ${key}`);
      if (!link.online) throw new Error('Offline');
    },
    async title(_, agent, { mode }) { actions.push(`${mode} ${agent}`); return 'On the host'; },
    async prepare() {
      return { start(callbacks) {
        events = callbacks;
        // Events start on the first request, after the session has been installed.
        let first = true;
        return {
          get online() { return link.online; },
          async request(command) {
            if (first) {
              first = false;
              events.replay([role('abc'), ...replay]);
              await link.attaching(events);
              if (link.failAttach) throw new Error('Attach failed');
            }
            if (command.type === 'get_state') return { model: { provider: 'test', id: 'host-model' }, thinkingLevel: 'off' };
            if (command.type === 'get_commands') return { commands: [] };
            actions.push(String(command.message));
            if (command.message === '/complete') await link.handoff;
            return { disposition: 'started' };
          },
          send: () => assert.fail(),
          async stop() { actions.push('stop'); events.exited(); },
          async detach() { actions.push('detach'); await link.detaching(); if (link.failDetach) throw new Error('Detach failed'); },
        };
      } };
    },
  };
  const open = (key = 'lab-1', target = host) => windows.open({ profile: 'work', role: 'connected' }, { host: target, key });
  const { window: state } = await open(), window = state.id;
  await windows.models({ window }); // The host catalog, before the window has a session.
  async function attach() { await windows.commands({ window }); return events; }
  return { windows, open, state, window, attach, actions, link, pushes, host };
}
async function attached(replay?: PiRecord[]) {
  const fixture = await hosted(replay);
  return { ...fixture, events: await fixture.attach() };
}

test('two servers reusing work/1 never share an empty-tab card target', async () => {
  const open = async () => {
    const { windows, state } = await attached();
    await windowTool(windows, state, { type: 'extension_ui_request', placeholder: JSON.stringify({ action: 'open', machine: '@local' }) });
    const tab = windows.list().windows.find(w => w.id === 'work/1');
    assert.ok(tab?.emptyRef);
    await windows.shutdown();
    return tab.emptyRef;
  };
  assert.notEqual(await open(), await open());
});

test('a window tool acknowledges handoff start without waiting for the summary and reports later failure', { timeout: 5000 }, async () => {
  const { windows, link, state, actions, pushes } = await attached([start, user, settled]);
  const held = Promise.withResolvers<void>();
  link.handoff = held.promise;
  const main = (await windows.open({ profile: 'work' })).window;
  const reply = await windowTool(windows, main, { type: 'extension_ui_request', placeholder: JSON.stringify({ action: 'complete', id: state.agent }) });
  assert.equal(reply, 'Handoff started.');
  assert.ok(state.completing);
  assert.deepEqual(actions, ['/complete']);
  held.reject(new Error('Link lost'));
  await setImmediate();
  assert.ok(pushes.some(p => p.push === 'window' && p.error === 'Could not hand off: Link lost'));
  await windows.shutdown();
});

test('a transport gap is not an exit, remote work does not hold the app open, and quitting detaches', async () => {
  const { windows, open, state, window, actions, events, link } = await attached();
  events.record(start);
  await windows.complete({ window });
  link.online = false;
  assert.deepEqual(windows.activity(), { owners: [], active: [] });
  assert.equal((await open()).window, state);
  assert.deepEqual(windows.list().windows.map(w => w.id), ['work/lab-1']);
  await windows.shutdown();
  assert.deepEqual(actions, ['detach']);
  assert.partialDeepStrictEqual(state, { status: 'running', completionQueued: true, cwd: '/only-on-lab' });
});

test('explicit close stops the host Pi; an unexpected exit instead leaves a stopped window', async () => {
  const closing = await attached();
  await closing.windows.close({ window: closing.window });
  assert.deepEqual(closing.actions, ['stop']);
  assert.deepEqual(closing.windows.list().windows, []);
  const { windows, events, window, state } = await attached();
  events.record(start);
  await windows.complete({ window });
  events.exited('Pi crashed');
  assert.equal(state.completionQueued, undefined);
  assert.partialDeepStrictEqual(windows.list().windows, [{ status: 'stopped', error: 'Pi crashed' }]);
});

test('replayed settlements project status and records without naming, handing off or delivering a follow-up', async () => {
  const { windows, events, window, actions, state, link, pushes } = await attached();
  events.record(start);
  await windows.complete({ window });
  events.replay([user, { type: 'extension_ui_request', method: 'input', title: 'optchat.window', placeholder: '{"action":"open","machine":"@local"}' }, settled]);
  assert.equal(windows.list().windows.length, 1, 'a replayed tool cannot open another window');
  assert.equal(state.completionQueued, undefined);
  assert.ok(pushes.some(p => p.push === 'window' && p.error?.includes('Queued Complete was cancelled')));
  events.record(start);
  await windows.prompt({ window, text: 'next', whenBusy: 'followUp' });
  events.replay([settled]);
  await setImmediate();
  assert.equal(state.status, 'idle');
  assert.deepEqual(windows.records({ window }).records.map(r => r.record.type), ['agent_start', 'agent_settled']);
  assert.deepEqual(actions, []);
  assert.equal(state.queue?.items[0]?.text, 'next');
  const id = state.queue?.items[0]?.id, client = {};
  assert.ok(id);
  link.online = false;
  windows.editQueued({ window, id }, client);
  windows.finishEdit({ window, id }, client); // Releasing an edit usually flushes an idle queue.
  await setImmediate();
  assert.deepEqual(actions, []);
  link.online = true;
  events.synced();
  await setImmediate();
  assert.deepEqual(actions, ['next']);
});

test('a retained conversation can be renamed even when its first message predates the replay', async () => {
  const { windows, events, window, actions, state } = await attached();
  const regenerate = () => windows.regenerateTitle({ window }, async () => assert.fail('local owner refresh'));
  await assert.rejects(regenerate(), /no connected conversation/);
  events.replay([start, settled], 'abc');
  await regenerate();
  assert.equal(state.title, 'On the host');
  assert.deepEqual(actions, ['regenerate abc']);
  events.record(role('def'));
  await assert.rejects(regenerate(), /no connected conversation/);
});

test('failed attach after replay resets even if detach throws; close confirms stop by host key', async () => {
  const { windows, attach, window, state, link, actions } = await hosted([start]);
  link.failAttach = link.failDetach = true;
  await assert.rejects(attach(), /Attach failed/);
  assert.partialDeepStrictEqual(state, { status: 'stopped', error: 'Attach failed' });
  assert.deepEqual(windows.records({ window }).ui, []);
  await assert.rejects(windows.command({ window, command: { type: 'get_state' } }), /no Pi running/);
  await windows.close({ window });
  assert.deepEqual(actions, ['detach', 'stop lab-1']);
  assert.deepEqual(windows.list().windows, []);
});

test('an unattached window survives an unconfirmed stop and can still take messages', async () => {
  const { windows, window, link, actions } = await hosted();
  link.online = false;
  await assert.rejects(windows.close({ window }), /Offline/);
  assert.deepEqual(windows.list().windows.map(w => w.id), [window]);
  link.online = true;
  await windows.prompt({ window, text: 'still here' });
  await windows.close({ window });
  assert.deepEqual(actions, ['stop lab-1', 'still here', 'stop']);
});

test('a failing host detach cannot strand a local profile owner', async () => {
  const { windows, link, actions } = await attached();
  link.failDetach = true;
  try {
    await windows.owned('work');
    assert.deepEqual(windows.activity().owners, ['work']);
  } finally { await windows.shutdown(); }
  assert.deepEqual(actions, ['detach']);
  assert.deepEqual(windows.activity().owners, []);
});

test('attach pushes the model even if replay already put the session in a run', async () => {
  const { pushes } = await attached([start]);
  assert.partialDeepStrictEqual(pushes.at(-1), { push: 'window', window: { machine: 'lab', status: 'running', model: { model: 'host-model' } } });
});

test('host windows require distinct lowercase keys and the same host across connections', async () => {
  const { open, host } = await hosted();
  for (const key of ['MAIN', 'main', '1', 'a/b', '', '.', '..']) await assert.rejects(open(key), /distinct connected window key/);
  await assert.rejects(open('valid', { ...host, machine: '' }), /distinct connected window key/);
  await assert.rejects(open('lab-1', { ...host }), /different host/);
});

test('missed failures pause follow-ups through sync and a later live settlement; replayed dialogs expire', async () => {
  const { windows, events, window, state, actions } = await attached();
  events.record(start);
  await windows.prompt({ window, text: 'next', whenBusy: 'followUp' });
  events.replay([{ type: 'extension_ui_request', id: 'dialog', method: 'confirm', timeout: 1 },
    { type: 'message_end', message: { role: 'assistant', stopReason: 'error' } }, settled]);
  events.synced();
  events.record(start); events.record(settled);
  await sleep(10);
  assert.equal(windows.records({ window }).ui.some(record => record.id === 'dialog'), false);
  assert.match(state.queue?.paused ?? '', /failed/);
  assert.deepEqual(actions, []);
});

test('a local Pi failing to start during the first shutdown phase is stopped before it is forgotten', async t => {
  const { windows, link } = await attached();
  const detaching = Promise.withResolvers<void>(), starting = Promise.withResolvers<Pi>(), handshake = Promise.withResolvers<never>();
  link.detaching = () => detaching.promise;
  t.mock.method(Pi.prototype, 'request', function(this: Pi) { starting.resolve(this); return handshake.promise; });
  const stop = t.mock.method(Pi.prototype, 'stop');
  const refused = assert.rejects(windows.owned('work'), /Handshake failed/);
  const pi = await starting.promise, shutdown = windows.shutdown();
  try {
    handshake.reject(new Error('Handshake failed'));
    await refused;
    assert.equal(stop.mock.callCount(), 1);
  } finally {
    detaching.resolve();
    await shutdown;
    if (!stop.mock.callCount()) await pi.stop(0);
  }
});

test('sync during get_state wakes an eligible queue once attach reaches idle', async () => {
  const { windows, window, state, link, actions, events, attach } = await attached();
  events.record(start);
  await windows.prompt({ window, text: 'next', whenBusy: 'followUp' });
  events.exited();
  link.attaching = async callbacks => {
    link.online = false;
    await windows.queueAction({ window, action: 'resume' });
    link.online = true;
    callbacks.synced();
  };
  await attach();
  await setImmediate();
  assert.equal(state.status, 'idle');
  assert.deepEqual(actions, ['next']);
});

test('a late get_state after close cannot send the prompt that started the attachment', async () => {
  const { windows, window, link, actions } = await hosted();
  const waiting = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
  link.attaching = () => { waiting.resolve(); return answer.promise; };
  const refused = assert.rejects(windows.prompt({ window, text: 'do not send' }), /closed while starting/);
  await waiting.promise;
  const closing = windows.close({ window });
  answer.resolve();
  await Promise.all([refused, closing]);
  assert.deepEqual(actions, ['stop']);
});

test('remote start reuses snapshot model via wake without redundant get_state/set_model RPCs, and falls back when snapshot omits model', async () => {
  const startWith = async (snapshotModel?: { provider: string; model: string; thinking: 'low' | 'medium' | 'high' }, pick?: { provider: string; model: string; thinking: 'low' | 'medium' | 'high' }) => {
    const home = temporaryHome();
    createProfile(home, 'work');
    const calls: string[] = [];
    const windows = new Windows({ home, app: home, grace: 2000, cwd: () => home, versions: async () => ({}),
      push: () => {}, pi: async () => assert.fail('local pi'), catalog: async () => ({ models: [] }) });
    const host: WindowHost = {
      machine: 'lab', directory: () => '/remote', catalog: async () => ({ models: [] }),
      async title() { return 'Remote'; },
      async prepare() {
        return {
          start(events) {
            let online = false;
            return {
              get online() { return online; },
              async wake() {
                if (online) return;
                events.snapshot({
                  state: { id: 'work/lab-1', profile: 'work', role: 'connected', cwd: '/remote', status: 'idle', seq: 1, ...snapshotModel && { model: snapshotModel } },
                  ui: [['status optchat.role', role('abc')]],
                  records: [],
                  dropped: 0,
                });
                online = true;
                events.synced();
              },
              async request(command) {
                calls.push(String(command.type));
                if (command.type === 'get_state') return { model: { provider: pick?.provider ?? 'openai', id: pick?.model ?? 'gpt-6' }, thinkingLevel: pick?.thinking ?? 'medium' };
                return { disposition: 'started' };
              },
              send() {},
              async stop() { events.exited(); },
              async detach() {},
            };
          },
        };
      },
    };
    const { window: state } = await windows.open({ profile: 'work', role: 'connected' }, { host, key: 'lab-1' });
    if (pick) await windows.setModel({ window: state.id, model: pick });
    await windows.prompt({ window: state.id, text: 'hello' });
    await windows.shutdown();
    return { calls, model: state.model };
  };

  const preset = { provider: 'openai', model: 'gpt-6', thinking: 'medium' as const };
  // Default start: 0 get_state / set_model / set_thinking_level RPCs before prompt.
  assert.deepEqual(await startWith(preset), { calls: ['prompt'], model: preset });
  // Pick matching snapshot model: still 0 setup RPCs before prompt.
  assert.deepEqual(await startWith(preset, preset), { calls: ['prompt'], model: preset });
  // Pick changing only thinking level: skips set_model.
  assert.deepEqual(await startWith(preset, { ...preset, thinking: 'high' }), { calls: ['set_thinking_level', 'get_state', 'prompt'], model: { ...preset, thinking: 'high' } });
  // Older daemon omitting snapshot.state.model: falls back to a single get_state (still skips the first redundant one).
  assert.deepEqual(await startWith(undefined), { calls: ['get_state', 'prompt'], model: preset });
});
