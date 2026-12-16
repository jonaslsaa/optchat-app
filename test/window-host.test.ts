import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { WindowEvents, WindowHost } from '../src/server/window-host.ts';
import { Windows } from '../src/server/windows.ts';
import { createProfile, temporaryHome } from './support.ts';

const role = (id: string) => ({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'optchat.role', statusText: JSON.stringify({ profile: 'work', id }) });
const start = { type: 'agent_start' }, user = { type: 'message_end', message: { role: 'user' } }, settled = { type: 'agent_settled' };

/** A session with a switchable link. The host keeps its Pi on detach and reports an exit only on stop. */
async function attached() {
  const home = temporaryHome();
  createProfile(home, 'work');
  const windows = new Windows({ home, app: home, grace: 0, cwd: () => home, versions: async () => ({}),
    push() {}, pi: async () => assert.fail('local launch'), catalog: async () => assert.fail('local catalog') });
  const actions: string[] = [], link = { online: true };
  let events: WindowEvents;
  const host: WindowHost = {
    machine: 'lab', directory: () => '/only-on-lab', catalog: async () => ({ models: [] }),
    async title(_, agent, { mode }) { actions.push(`${mode} ${agent}`); return 'On the host'; },
    async prepare() {
      return { start(callbacks) {
        events = callbacks;
        // Events start on the first request, after the session has been installed.
        let first = true;
        return {
          get online() { return link.online; },
          async request(command) {
            if (first) { first = false; events.replay([role('abc')]); }
            if (command.type === 'get_state') return {};
            if (command.type === 'get_commands') return { commands: [] };
            actions.push(String(command.message));
            return { disposition: 'started' };
          },
          send: () => assert.fail(),
          async stop() { actions.push('stop'); events.exited(); },
          async detach() { actions.push('detach'); },
        };
      } };
    },
  };
  const open = () => windows.open({ profile: 'work', role: 'connected' }, { host, key: 'lab-1' });
  const { window: state } = await open(), window = state.id;
  await windows.models({ window }); // The host catalog, before the window has a session.
  await windows.commands({ window });
  return { windows, open, state, window, events: events!, actions, link };
}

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
  const { windows, events, window, actions, state, link } = await attached();
  events.record(start);
  await windows.complete({ window });
  events.replay([user, settled]);
  assert.equal(state.completionQueued, undefined);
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
  events.record(start); events.record(settled);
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
