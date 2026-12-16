import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { WindowState } from '../src/protocol.ts';
import { FollowUps, recovered } from '../src/server/follow-ups.ts';
import { createProfile, temporaryHome } from './support.ts';

const home = process.env.OPTCHAT_HOME = temporaryHome();
createProfile(home, 'work');
function remote() {
  const directory = mkdtempSync(join(home, 'queue-'));
  const state: WindowState & { machine: string } = {
    id: 'work/lab-abc123', profile: 'work', role: 'connected', cwd: '/only/on/lab', status: 'idle', seq: 0,
    machine: 'lab', agent: 'abc123',
  };
  const queue = new FollowUps(directory, state, () => {});
  const read = () => [...recovered(directory, home, 'remote')][0];
  const restore = () => new FollowUps(directory, state, () => {}, read());
  return { directory, state, queue, read, restore };
}

test('unsent prompts wait for their remote conversation, not local recovery or a new conversation in the same window', async () => {
  const { queue, directory, state, read, restore } = remote();
  queue.pauseForReconnect();
  queue.add({ text: '/skill:review this' });
  assert.equal(queue.next, undefined);
  assert.equal(queue.active, false);
  assert.deepEqual([...recovered(directory, home)], []);
  assert.deepEqual([...recovered(directory, home, 'all')], [read()]);
  assert.partialDeepStrictEqual(read(), { window: state.id, machine: 'lab', conversation: 'abc123', cwd: '/only/on/lab' });
  const restored = restore();
  const id = state.queue!.items[0].id;
  await assert.rejects(restored.deliver(id, async () => assert.fail()), /reconnect/);
  state.agent = 'new';
  restored.onReconnected();
  assert.equal(restored.active, false);
  await assert.rejects(restored.deliver(id, async () => assert.fail()), /conversation changed/);
  assert.throws(() => restored.add({ text: 'a different conversation' }), /conversation changed/);
  state.agent = 'abc123';
  restored.onReconnected();
  assert.equal(restored.next?.id, id);
  await restored.deliver(id, async message => { assert.equal(message.text, '/skill:review this'); });
  assert.equal(read(), undefined);
});

test('a lost acknowledgement clears the in-flight marker on disk but never retries on reconnect or restart', async () => {
  const { queue, state, read, restore } = remote();
  queue.add({ text: 'first' });
  const id = queue.next!.id;
  await assert.rejects(queue.deliver(id, async () => {
    queue.pauseForReconnect();
    queue.add({ text: 'second' });
    assert.equal(read().sending, id);
    throw new Error('connection lost');
  }), /connection lost/);
  assert.equal(read().sending, undefined);
  assert.equal(state.queue?.sending, undefined);
  for (const pending of [queue, restore()]) {
    pending.onReconnected();
    pending.onNewPrompt()();
    assert.equal(pending.next, undefined);
    assert.match(state.queue!.paused!, /Check the chat/);
  }
  const pending = restore();
  pending.onReconnected();
  pending.resume();
  assert.equal(pending.next?.id, id);
  await pending.deliver(id, async () => {});
  assert.equal(pending.next?.text, 'second');
});

test('manual pause survives reconnect and restart; Resume does not bypass a disconnected transport', () => {
  const { queue, restore } = remote();
  queue.add({ text: 'later' });
  queue.pause('Stopped.');
  queue.pauseForReconnect();
  queue.onReconnected();
  assert.equal(queue.next, undefined);
  const restored = restore();
  restored.onReconnected();
  assert.equal(restored.active, false);
  restored.pauseForReconnect();
  restored.resume();
  assert.equal(restored.active, false);
  restored.onReconnected();
  assert.equal(restored.next?.text, 'later');
});

test('remote queues require a distinct window key and a conversation, and take prompts only', () => {
  const { queue, state } = remote();
  assert.throws(() => queue.add({ text: ' /complete ' }), /commands/);
  for (const key of ['main', '1', '02', '0']) {
    state.id = `work/${key}`;
    assert.throws(() => queue.add({ text: 'later' }), /destination/);
  }
  state.id = 'work/lab-abc123';
  delete state.agent;
  assert.throws(() => queue.add({ text: 'later' }), /destination/);
});
