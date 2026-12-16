import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';
import type { Machine, PiRecord, Push } from '../src/protocol.ts';
import { queueDirectory, recovered } from '../src/server/follow-ups.ts';
import { Machines } from '../src/server/remote/machines.ts';
import { sshHosts } from '../src/server/remote/ssh-config.ts';
import type { WindowEvents, WindowHost } from '../src/server/window-host.ts';
import { Windows } from '../src/server/windows.ts';
import { fuzzFollowUps, fuzzMachines, fuzzMux, fuzzSshConfig, fuzzWindowsChaos } from './fuzz-harnesses.ts';
import { createProfile, temporaryHome } from './support.ts';

const role = (id: string, completed = false): PiRecord => ({
  type: 'extension_ui_request', method: 'setStatus', statusKey: 'optchat.role',
  statusText: JSON.stringify({ profile: 'work', id, ...completed && { completed: true } }),
});
const start: PiRecord = { type: 'agent_start' }, settled: PiRecord = { type: 'agent_settled' };

async function remoteFixture(initialRole = () => role('abc')) {
  const home = temporaryHome(), app = join(home, 'app');
  createProfile(home, 'work');
  const pushes: Push[] = [], actions: string[] = [];
  const windows = new Windows({
    home, app, grace: 500, cwd: () => home, versions: async () => ({}),
    push: push => pushes.push(push),
    pi: async () => ({ command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] }),
    catalog: async () => ({ models: [] }),
  });
  let events!: WindowEvents;
  const control = {
    online: true,
    replayRole: initialRole,
    prepareGate: undefined as PromiseWithResolvers<void> | undefined,
    stopHook: undefined as (() => Promise<void>) | undefined,
  };
  const host: WindowHost = {
    machine: 'lab',
    directory: () => '/only-on-lab',
    catalog: async () => ({ models: [] }),
    async stop(key) {
      actions.push(`host.stop:${key}`);
      if (control.stopHook) await control.stopHook();
    },
    async title(_p, agent) { return `Title:${agent}`; },
    async prepare() {
      if (control.prepareGate) await control.prepareGate.promise;
      return {
        start(callbacks) {
          events = callbacks;
          let first = true;
          return {
            get online() { return control.online; },
            async request(cmd) {
              if (first) { first = false; callbacks.replay([control.replayRole()]); }
              if (cmd.type === 'get_state') return { model: { provider: 'test', id: 'm1' }, thinkingLevel: 'off' };
              if (cmd.type === 'get_commands') return { commands: [] };
              if (cmd.type === 'set_model' || cmd.type === 'set_thinking_level') return {};
              actions.push(`prompt:${String(cmd.message)}`);
              return { disposition: 'started' };
            },
            send() {},
            async stop() { actions.push('session.stop'); callbacks.exited(); },
            async detach() { actions.push('detach'); },
          };
        },
      };
    },
  };
  const { window: state } = await windows.open({ profile: 'work', role: 'connected' }, { host, key: 'lab-1' });
  return { home, app, windows, state, host, control, pushes, actions, attach: async () => { await windows.commands({ window: state.id }); return events; } };
}

test('live and replayed role changes immediately surface destination mismatch in window.queue.paused', async () => {
  const { windows, state, attach, actions } = await remoteFixture();
  const events = await attach();
  events.record(start);
  await windows.prompt({ window: state.id, text: 'for-abc', whenBusy: 'followUp' });
  assert.equal(state.queue?.paused, undefined);

  events.record(role('def'));
  assert.match(state.queue?.paused ?? '', /conversation changed/);
  events.record(settled);
  await setImmediate();
  assert.equal(state.status, 'idle');
  assert.match(state.queue?.paused ?? '', /conversation changed/);
  assert.deepEqual(actions, []);

  // Even after a manual pause, a replayed completion takes precedence in the visible queue state.
  await windows.dequeue({ window: state.id });
  events.record(start);
  await windows.prompt({ window: state.id, text: 'for-def', whenBusy: 'followUp' });
  events.replay([role('def', true), settled]);
  assert.match(state.queue?.paused ?? '', /conversation changed/);
  await windows.shutdown();
});

test('a malformed role cannot reopen a completed conversation for queued delivery', async () => {
  const { windows, state, attach, actions } = await remoteFixture();
  const events = await attach();
  events.record(start);
  await windows.prompt({ window: state.id, text: 'for-abc', whenBusy: 'followUp' });
  events.record(role('abc', true));
  events.record({ ...role('abc'), statusText: '{malformed' });

  await assert.rejects(windows.queueAction({ window: state.id, action: 'send', id: state.queue!.items[0].id }), /conversation changed/);
  assert.deepEqual(actions, []);
  await windows.shutdown();
});

test('a snapshot after sleep publishes its queue destination and missed failure in one update', async () => {
  const { windows, state, attach, pushes } = await remoteFixture();
  const events = await attach();
  events.record(start);
  await windows.prompt({ window: state.id, text: 'for-abc', whenBusy: 'followUp' });
  // Waking a sleeping session gets a snapshot without an intervening offline event.
  const snapshot = { state: { ...state, status: 'idle' as const }, ui: [], records: [], dropped: 0 };
  events.snapshot({ ...snapshot, state: { ...snapshot.state, agent: 'def' } });
  assert.match(state.queue?.paused ?? '', /conversation changed/);
  const before = pushes.length;
  events.snapshot({ ...snapshot, failed: true });
  events.synced();
  assert.equal(pushes.length - before, 1);
  assert.match(state.queue?.paused ?? '', /failed/);
  await windows.shutdown();
});

test('resuming or sending a remote follow-up after exit aborts cleanly if the reattached conversation changed', async () => {
  const { home, app, windows, state, control, attach, actions } = await remoteFixture();
  const events = await attach();
  events.record(start);
  await windows.prompt({ window: state.id, text: 'for-abc-only', whenBusy: 'followUp' });
  const id = state.queue!.items[0].id;
  events.exited();

  // Remote host moved on to a new conversation while the window was stopped.
  control.replayRole = () => role('def');
  await windows.queueAction({ window: state.id, action: 'resume' });
  await setImmediate();
  assert.deepEqual(actions, [], 'queued prompt must never be sent to the new conversation');
  assert.match(state.queue?.paused ?? '', /conversation changed/);
  assert.doesNotMatch(state.queue?.paused ?? '', /Check the chat/, 'aborted before send must not claim uncertain delivery');

  // Explicit Send now also refuses without sending or marking uncertain.
  await assert.rejects(windows.queueAction({ window: state.id, action: 'send', id }), /conversation changed/);
  assert.deepEqual(actions, []);
  const saved = [...recovered(queueDirectory(app, home), home, 'remote')][0];
  assert.equal(saved.sending, undefined);
  assert.notEqual(saved.paused, 'uncertain');
  await windows.shutdown();
});

test('exit emits a single consistent stopped push and keeps a completed remote conversation blocked', async () => {
  const { windows, state, attach, pushes, actions } = await remoteFixture();
  const events = await attach();
  events.record(start);
  await windows.prompt({ window: state.id, text: 'for-abc', whenBusy: 'followUp' });
  events.record(role('abc', true));

  const before = pushes.length;
  events.exited('Remote Pi crashed');
  const exitPushes = pushes.slice(before).filter((p): p is Extract<Push, { push: 'window' }> => p.push === 'window' && p.window.id === state.id);
  assert.equal(exitPushes.length, 1, 'exit must emit one consistent window push');
  assert.equal(exitPushes[0].window.status, 'stopped');
  assert.equal(exitPushes[0].window.error, 'Remote Pi crashed');
  assert.match(exitPushes[0].window.queue?.paused ?? '', /conversation changed/);

  // Even though exit cleared state.completed, the completed conversation stays blocked for add/resume/deliver.
  await assert.rejects(windows.prompt({ window: state.id, text: 'extra', whenBusy: 'followUp' }), /conversation changed/);
  await assert.rejects(windows.queueAction({ window: state.id, action: 'resume' }), /conversation changed/);
  assert.deepEqual(actions, []);

  // Taking back clears the invalidated destination so the window can be used for a new conversation.
  const taken = await windows.dequeue({ window: state.id });
  assert.deepEqual(taken.followUp, ['for-abc']);
  assert.equal(state.queue, undefined);
  await windows.shutdown();
});

test('close cancels an in-flight prepare and shares concurrent close requests without leaving zombie windows', async () => {
  // Case 1: close() during prepare() when host.stop() fails must still cancel the in-flight start,
  // while leaving the surviving window able to take a new prompt once the host recovers.
  {
    const { windows, state, control, actions } = await remoteFixture();
    control.prepareGate = Promise.withResolvers();
    control.stopHook = async () => { throw new Error('Offline'); };

    const prompt = windows.prompt({ window: state.id, text: 'do not send' });
    const closing = windows.close({ window: state.id });
    control.prepareGate.resolve();
    await assert.rejects(closing, /Offline/);
    await assert.rejects(prompt, /closed before it started/);
    assert.deepEqual(actions, ['host.stop:lab-1']);
    assert.deepEqual(windows.list().windows.map(w => w.id), [state.id]);

    control.prepareGate = undefined;
    control.stopHook = undefined;
    await windows.prompt({ window: state.id, text: 'after recovery' });
    assert.deepEqual(actions, ['host.stop:lab-1', 'prompt:after recovery']);
    await windows.shutdown();
  }

  // Case 2: concurrent close() calls share one stop; a failed stop never leaves a successful close with a zombie window.
  {
    const { windows, state, control, actions } = await remoteFixture();
    const stopGate = Promise.withResolvers<void>();
    control.stopHook = () => stopGate.promise;

    const c1 = windows.close({ window: state.id });
    const c2 = windows.close({ window: state.id });
    stopGate.resolve();
    await Promise.all([c1, c2]);
    assert.deepEqual(actions, ['host.stop:lab-1'], 'concurrent close must issue one host stop');
    assert.deepEqual(windows.list().windows, []);
    await windows.shutdown();
  }
});

test('recovered skips corrupted queue files with duplicate item IDs or unsafe window numbers without breaking valid ones', async () => {
  const home = temporaryHome(), app = join(home, 'app');
  createProfile(home, 'work');
  const dir = queueDirectory(app, home);
  mkdirSync(dir, { recursive: true });

  const dupFile = join(dir, `${encodeURIComponent('work/2')}.json`);
  const dupBody = JSON.stringify({ window: 'work/2', cwd: home, items: [{ id: 'same', text: 'a' }, { id: 'same', text: 'b' }] });
  writeFileSync(dupFile, dupBody);

  const bigId = 'work/99999999999999999999';
  const bigFile = join(dir, `${encodeURIComponent(bigId)}.json`);
  const bigBody = JSON.stringify({ window: bigId, cwd: home, items: [{ id: '1', text: 'overflow' }] });
  writeFileSync(bigFile, bigBody);

  const valid = { window: 'work/3', cwd: home, items: [{ id: 'ok', text: 'keep me' }] };
  writeFileSync(join(dir, `${encodeURIComponent('work/3')}.json`), JSON.stringify(valid));

  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual([...recovered(dir, home)], [valid]);
    assert.equal(readFileSync(dupFile, 'utf8'), dupBody, 'damaged duplicate-ID file must stay untouched');
    assert.equal(readFileSync(bigFile, 'utf8'), bigBody, 'damaged unsafe-ID file must stay untouched');

    // Windows startup counter must not overflow and newly opened connected windows must get distinct IDs.
    const windows = new Windows({
      home, app, grace: 500, cwd: () => home, versions: async () => ({}), push: () => {},
      pi: async () => ({ command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] }),
      catalog: async () => ({ models: [] }),
    });
    const w1 = (await windows.open({ profile: 'work', role: 'connected' })).window;
    const w2 = (await windows.open({ profile: 'work', role: 'connected' })).window;
    assert.equal(w1.id, 'work/4');
    assert.equal(w2.id, 'work/5');
    await windows.shutdown();
  } finally { console.warn = warn; }
});

test('non-finite and overflowing dialog timeouts do not warn or immediately delete the dialog', async () => {
  const { windows, state, attach } = await remoteFixture();
  const events = await attach();
  const warnings: Error[] = [];
  const onWarning = (w: Error) => warnings.push(w);
  process.on('warning', onWarning);
  try {
    events.record({ type: 'extension_ui_request', id: 'inf', method: 'confirm', timeout: Infinity });
    events.record({ type: 'extension_ui_request', id: 'huge', method: 'confirm', timeout: 3_000_000_000 });
    events.record({ type: 'extension_ui_request', id: 'nan', method: 'confirm', timeout: Number.NaN });
    events.record({ type: 'extension_ui_request', id: 'neg', method: 'confirm', timeout: -5 });
    const ui = windows.records({ window: state.id }).ui.filter(record => record.id);
    events.snapshot({ state: { ...state }, ui: ui.map(record => [`dialog ${record.id}`, { ...record }]), records: [], dropped: 0 });
    await sleep(20);
    const ids = windows.records({ window: state.id }).ui.map(r => r.id).filter(Boolean).sort();
    assert.deepEqual(ids, ['huge', 'inf', 'nan', 'neg']);
    assert.equal(warnings.filter(w => w.name === 'TimeoutOverflowWarning').length, 0);
  } finally {
    process.off('warning', onWarning);
    await windows.shutdown();
  }
});

test('sshHosts handles hostile configs, symlinks, >1 MiB files, deep chains and FIFOs without hanging or leaking options', async () => {
  const home = temporaryHome(), ssh = join(home, '.ssh'), config = join(ssh, 'config');
  mkdirSync(ssh, { recursive: true });
  writeFileSync(join(ssh, 'huge.conf'), `Host too-big\n${'a'.repeat(1024 * 1024 + 16)}`);
  writeFileSync(join(ssh, 'bin.conf'), Buffer.from([0, 0xff, 0xfe, ...Buffer.from('Host \0bad\n')]));
  symlinkSync(join(ssh, 'missing-target'), join(ssh, 'dangling'));
  symlinkSync(join(ssh, 'cycle-b'), join(ssh, 'cycle-a'));
  symlinkSync(join(ssh, 'cycle-a'), join(ssh, 'cycle-b'));
  for (let i = 0; i <= 20; i++) writeFileSync(join(ssh, `d${i}`), `Host d${i}\n${i < 20 ? `Include d${i + 1}\n` : ''}`);

  let hasFifo = false;
  if (process.platform !== 'win32') {
    try { execFileSync('mkfifo', [join(ssh, 'pipe.conf')]); hasFifo = true; } catch { /* ignore if mkfifo absent */ }
  }
  writeFileSync(config, [
    '\uFEFFHost ok-1 "ok-2" \'ok-3\' -oProxyCommand=id *.wild !neg a?b # ok-comment',
    'Include huge.conf bin.conf dangling cycle-a d0' + (hasFifo ? ' pipe.conf' : ''),
    'Host unterminated "oops',
    'Host = eq-host',
  ].join('\r\n'));

  const hosts = await sshHosts(config, home);
  assert.ok(hosts.includes('ok-1') && hosts.includes('ok-2') && hosts.includes('ok-3') && hosts.includes('eq-host'));
  assert.ok(!hosts.includes('too-big'), 'files > 1 MiB must be ignored');
  assert.ok(!hosts.includes('ok-comment'), 'comments must be ignored');
  assert.ok(!hosts.some(h => h.startsWith('-')), 'SSH options must never be suggested');
  assert.ok(hosts.includes('d15') && !hosts.includes('d17'), 'Include depth must cap at 16');
});

test('machines.json isolates homes, writes atomically with 0600 permissions, and preserves damaged files', () => {
  const root = temporaryHome(), app = join(root, 'app'), h1 = join(root, 'h1'), h2 = join(root, 'h2');
  createProfile(h1, 'work');
  createProfile(h2, 'work');
  const m1 = new Machines(app, h1, () => {}), m2 = new Machines(app, h2, () => {});
  const box: Machine = { id: 'box', host: 'box.internal', user: 'dev', port: 2222, profiles: ['work'] };
  m1.add(box);
  m2.add({ ...box, host: 'other.internal', profiles: [] });

  const file = join(app, 'machines.json'), snap = join(app, 'snap');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  linkSync(file, snap);
  const before = readFileSync(file, 'utf8');
  m1.update({ id: 'box', host: 'changed.internal', user: 'dev', port: 2222 });
  assert.equal(readFileSync(snap, 'utf8'), before, 'update must replace atomically');
  assert.deepEqual(m1.list().machines[0].profiles, [], 'changing host without profiles clears opt-ins');
  assert.equal(m2.list().machines[0].host, 'other.internal', 'other home stays isolated');

  // Corrupted JSON never gets overwritten.
  writeFileSync(file, '{truncated');
  assert.throws(() => m1.list());
  assert.throws(() => m1.homeId);
  assert.equal(readFileSync(file, 'utf8'), '{truncated');
  assert.ok(existsSync(file));
});

test('resuming a restored local queue when Pi fails to start pauses retryably and clears activity', async () => {
  const home = temporaryHome(), app = join(home, 'app');
  createProfile(home, 'work');
  const dir = queueDirectory(app, home), queueFile = join(dir, `${encodeURIComponent('work/main')}.json`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(queueFile, JSON.stringify({
    window: 'work/main', cwd: home, paused: 'manual',
    items: [{ id: 'q1', text: 'after restart' }],
  }));

  let piAvailable = false;
  const windows = new Windows({
    home, app, grace: 500, cwd: () => home, versions: async () => ({}), push: () => {},
    pi: async () => {
      if (!piAvailable) throw new Error('Pi binary not found.');
      return { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] };
    },
    catalog: async () => ({ models: [] }),
  });

  const restored = windows.list().windows.find(w => w.id === 'work/main')!;
  assert.equal(restored.queue?.items.length, 1);
  assert.deepEqual(windows.activity().active, []);

  await windows.queueAction({ window: 'work/main', action: 'resume' });
  await sleep(20);

  const afterFailure = windows.list().windows.find(w => w.id === 'work/main')!;
  assert.equal(afterFailure.status, 'stopped');
  assert.equal(afterFailure.queue?.paused, 'Pi binary not found.');
  assert.doesNotMatch(afterFailure.queue?.paused ?? '', /Check the chat/);
  assert.deepEqual(windows.activity().active, [], 'failed pre-dispatch must not wedge activity().active');
  const saved = JSON.parse(readFileSync(queueFile, 'utf8'));
  assert.equal(saved.paused, 'manual', 'pre-dispatch failure must stay retryable, not uncertain');
  assert.equal(saved.sending, undefined);

  // Once Pi is available again, Resume retries cleanly without uncertainty warnings.
  piAvailable = true;
  await windows.queueAction({ window: 'work/main', action: 'resume' });
  for (let i = 0; i < 60 && windows.list().windows.find(w => w.id === 'work/main')?.queue; i++) await sleep(20);
  assert.equal(windows.list().windows.find(w => w.id === 'work/main')?.queue, undefined);
  await windows.shutdown();
});

test('pre-dispatch offline wait preserves auto-retry on reconnect without writing a manual pause', async () => {
  const { home, app, windows, state, actions, control, attach } = await remoteFixture();
  const events1 = await attach();
  events1.record(start);
  await windows.prompt({ window: state.id, text: 'wait-for-link', whenBusy: 'followUp' });
  events1.exited();

  // Reattach succeeds while the transport is still offline; Resume triggers prepare which sees !pi.online.
  control.online = false;
  await windows.queueAction({ window: state.id, action: 'resume' });
  await sleep(20);
  assert.equal(state.queue?.paused, undefined);
  assert.deepEqual(windows.activity().active, []);
  assert.deepEqual(actions, []);
  const saved = JSON.parse(readFileSync(join(queueDirectory(app, home), `${encodeURIComponent(state.id)}.json`), 'utf8'));
  assert.equal(saved.paused, undefined, 'offline wait must not write a manual or uncertain pause');

  // Once the transport reconnects and syncs, the queue auto-retries without another manual Resume.
  control.online = true;
  const events2 = await attach();
  events2.synced();
  await sleep(20);
  assert.deepEqual(actions, ['prompt:wait-for-link']);
  assert.equal(state.queue, undefined);
  await windows.shutdown();
});

test('a new Stop or failure pause set during preparation aborts auto-send without sending', async () => {
  const home = temporaryHome(), app = join(home, 'app');
  createProfile(home, 'work');
  const actions: string[] = [];
  const windows = new Windows({
    home, app, grace: 500, cwd: () => home, versions: async () => ({}), push: () => {},
    pi: async () => ({ command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] }),
    catalog: async () => ({ models: [] }),
  });
  let events!: WindowEvents;
  let replayFailure = false;
  const host: WindowHost = {
    machine: 'lab', directory: () => '/only-on-lab', catalog: async () => ({ models: [] }),
    async stop() {}, async title() { return 'Title'; },
    async prepare() {
      return {
        start(callbacks) {
          events = callbacks;
          let first = true;
          return {
            online: true,
            async request(cmd) {
              if (first) {
                first = false;
                callbacks.replay(replayFailure
                  ? [role('abc'), start, { type: 'message_end', message: { role: 'assistant', stopReason: 'error' } }, settled]
                  : [role('abc')]);
              }
              if (cmd.type === 'get_state') return { model: { provider: 'test', id: 'm1' }, thinkingLevel: 'off' };
              if (cmd.type === 'get_commands') return { commands: [] };
              if (cmd.type === 'set_model' || cmd.type === 'set_thinking_level') return {};
              actions.push(`prompt:${String(cmd.message)}`);
              return { disposition: 'started' };
            },
            send() {}, async stop() { callbacks.exited(); }, async detach() {},
          };
        },
      };
    },
  };
  const { window: state } = await windows.open({ profile: 'work', role: 'connected' }, { host, key: 'r1' });
  await windows.commands({ window: state.id });
  events.record(start);
  await windows.prompt({ window: state.id, text: 'do-not-auto-send', whenBusy: 'followUp' });
  events.exited();

  replayFailure = true;
  await windows.queueAction({ window: state.id, action: 'resume' });
  await sleep(20);

  assert.deepEqual(actions, [], 'replayed failure during prepare must abort auto-send');
  assert.match(state.queue?.paused ?? '', /failed/);
  assert.deepEqual(windows.activity().active, []);
  await windows.shutdown();
});

test('seeded reliability smoke checks pass across all server durability harnesses', async () => {
  await fuzzSshConfig({ seed: 101, iterations: 6 });
  fuzzMachines({ seed: 102, iterations: 4, steps: 30 });
  await fuzzFollowUps({ seed: 103, iterations: 6, steps: 30 });
  await fuzzWindowsChaos({ seed: 104, iterations: 5, steps: 30 });
  await fuzzMux({ seed: 105, iterations: 6 });
});
