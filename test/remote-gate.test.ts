import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { describeOwner, loadConfig, lockProfile, memoryDirectory, memoryManifest, profileOwner, profileSocket, readMemory, saveInstructions, updateConfig } from 'pi-optchat/files';
import { Machines, workspaceKey } from '../src/server/remote/machines.ts';
import { RELEASE } from '../src/server/remote/mux.ts';
import { Remote } from '../src/server/remote/remote.ts';
import { queueDirectory } from '../src/server/follow-ups.ts';
import { savedWindows, saveWindow } from '../src/server/remote/window-files.ts';
import { Windows } from '../src/server/windows.ts';
import { startServer } from '../src/server/server.ts';
import { createProfile, temporaryHome, writeMemory } from './support.ts';

async function until(check: () => boolean) {
  for (let i = 0; i < 1000; i++) { if (check()) return; await wait(10); }
  assert.fail(`Timed out: ${check}`);
}

/** A stand-in Home: keep the catalog open, send one message down each new link and collect the worker's answer. */
async function owner(t: TestContext, home: string, name: string, mode?: 'retry' | 'drain' | 'seed', ready = 'busy') {
  const directory = createProfile(home, name);
  let catalog: Socket | undefined;
  const attempts: number[] = [], machines: string[][] = [], computers: string[][] = [], links = new Map<string, Socket>();
  const replies: { machine: string; pid: number; cwd: string; text: string }[] = [];
  const server = createServer(socket => {
    let machine: string;
    socket.on('close', () => {
      if (links.get(machine) !== socket) return;
      links.delete(machine);
      if (mode === 'retry' && !replies.length && catalog?.writable) catalog.write(JSON.stringify({ machine, kind: 'connect' }) + '\n');
    });
    createInterface({ input: socket }).on('line', line => {
      const frame = JSON.parse(line);
      if (frame.kind === 'machines') {
        catalog = socket; machines.push(frame.machines); computers.push(frame.computers);
        // Home rechecks overnight work on each announcement. No pending RPC is polling for a connection.
        if (mode === 'drain' && !replies.length && frame.machines.includes('lab')) socket.write('{"kind":"connect","machine":"lab"}\n');
      } else if (frame.kind === 'link') {
        machine = frame.machine; links.set(machine, socket); attempts.push(Date.now());
        socket.write(JSON.stringify({ text: mode === 'seed' ? loadConfig(directory).subagent.model : `from ${name} 🌍` }) + '\n');
      } else {
        catalog!.write(JSON.stringify({ machine, kind: ready }) + '\n');
        replies.push({ machine, ...frame });
      }
    });
  });
  server.listen(profileSocket(directory, 'remote'));
  await once(server, 'listening');
  t.after(() => { server.close(); });
  return { directory, machines, computers, links, attempts, replies, send(machine: string, kind = 'connect', useMemory?: boolean) {
    catalog!.write(JSON.stringify({ machine, kind, useMemory }) + '\n');
  } };
}

function accountFor(t: TestContext, home: string, idleMs = 300, hooks?: { desktop?: boolean; upgrade?: boolean; owned?: (profile: string) => Promise<void>; unfinished?: (machine: string) => string[] }) {
  const account = temporaryHome(), pi = join(account, 'pi');
  const plugin = fileURLToPath(import.meta.resolve('pi-optchat/package.json'));
  mkdirSync(join(account, 'project'));
  // A Linux SSH account, even on a Mac with Cua Driver in /Applications. Never probe the test host’s desktop.
  writeFileSync(join(account, 'linux.cjs'), "Object.defineProperty(process, 'platform', { value: 'linux' })");
  writeFileSync(pi, `#!${process.execPath}
    const fs = require('node:fs'), path = require('node:path');
    if (process.argv[2] === '--offline') return console.log('provider model context');
    const version = path.join(process.env.HOME, 'version');
    if (process.argv[2] === '--version') return console.log(fs.existsSync(version) ? fs.readFileSync(version, 'utf8') : '1.6.0');
    if (process.argv[2] === 'update' && process.argv[3] === 'self') return fs.writeFileSync(version, '1.7.0');
    if (process.argv[2] === 'list') return console.log(path.dirname(${JSON.stringify(plugin)}));
    if (process.argv.includes('--optchat-worker-window') || process.argv.includes('--no-extensions')) {
      const session = process.argv[process.argv.indexOf('--session') + 1];
      const send = frame => console.log(JSON.stringify(frame));
      let agent = 'first', completed = false;
      let model = {provider:'fixture', id:'remote'}, thinkingLevel = 'off';
      const role = () => send({type:'extension_ui_request', method:'setStatus', statusKey:'optchat.role', statusText:JSON.stringify({profile:'work', id:agent, completed})});
      if (process.argv.includes('--optchat-worker-window')) {
        if (process.argv.includes('--no-session') || !session.endsWith('.jsonl')) process.exit(2);
        setInterval(() => { if (!fs.existsSync(process.env.HOME)) process.exit(); }, 250);
        fs.appendFileSync(path.join(process.env.HOME,'pids'), process.pid+'\\n');
        role();
      }
      const messages = [];
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const {type, message, id, provider, modelId, level, value} = JSON.parse(line);
        const answer = data => send({type:'response',success:true,id,data});
        if (type === 'set_model') { model = {provider, id:modelId}; answer(); }
        if (type === 'set_thinking_level') { thinkingLevel = level; answer(); }
        if (type === 'get_state') answer({thinkingLevel, model});
        if (type === 'get_available_models') answer({models:[]});
        if (type === 'get_commands') answer({commands:[]});
        if (type === 'get_messages') answer({messages,pid:process.pid,cwd:process.cwd(),session});
        if (type === 'prompt') {
          if (message === '/complete') {completed = true; role(); return answer({disposition:'handled'});}
          if (completed) {agent = 'second';completed = false;role();}
          messages.push(message); send({type:'agent_start'});
          send({type:'message_update', text:'streamed'});
          if (message === 'hold') {const done = setInterval(() => {if (fs.existsSync(path.join(process.env.HOME,'finish'))) {clearInterval(done); send({type:'agent_settled'});}}, 20);}
          else if (message.startsWith('window:')) send({type:'extension_ui_request',method:'input',id:'tool',title:'optchat.window',placeholder:message.slice(7)});
          else if (message === 'dialog') send({type:'extension_ui_request',method:'confirm',id:'question'});
          else send({type:'agent_settled'});
          answer({disposition:'started'});
        }
        if (type === 'extension_ui_response') { messages.push(value ?? id);send({type:'agent_settled'}); }
      }).on('close', () => process.exit());
      return;
    }
    require('node:assert/strict').deepEqual(process.argv.slice(2,6), ['--mode','rpc','--no-session','--optchat-worker']);
    const dir = process.argv[6];
    if (process.env.DISPLAY && !process.env.PRIVATE) fs.writeFileSync(path.join(process.env.HOME, 'worker-display'), process.env.DISPLAY);
    setInterval(() => { if (!fs.existsSync(dir)) process.exit(); }, 250);
    process.stdin.on('end', () => { fs.rmSync(path.join(dir, 'remote.sock'), { force: true }); process.exit(); }).resume();
    require('node:net').createServer(socket => {
      require('node:readline').createInterface({input: socket}).on('line', line => {
        if (fs.existsSync(path.join(process.env.HOME, 'refuse'))) return socket.destroy();
        socket.write(JSON.stringify({pid: process.pid, cwd: process.cwd(), text: JSON.parse(line).text}) + '\\n');
      });
    }).listen(path.join(dir,'remote.sock'));
  `, { mode: 0o700 });
  const bridges: ChildProcess[] = [], errors: string[] = [];
  const remote = new Remote({ home, owned: hooks?.owned ?? (async () => {}), unfinished: hooks?.unfinished, warn: (_, message) => errors.push(message), transport: {
    // On the second bridge, act as the next app release. Its replacement daemon and
    // subsequent bridges again agree on the same bundled release.
    release: () => hooks?.upgrade && bridges.length === 1 ? '99.0.0' : RELEASE,
    idleMs, backoffMs: 10, launch(args) {
      const command = existsSync(join(account, 'offline')) ? 'exit 255' : existsSync(join(account, 'deny')) ? 'echo Permission denied >&2; exit 255' : args.at(-1)!;
      const child = spawn('/bin/sh', ['-c', command], { cwd: account, env: { HOME: account, PATH: '/usr/bin:/bin',
        NODE_OPTIONS: `--require=${account}/linux.cjs`,
        ...(hooks?.desktop && { PATH: `${account}:/usr/bin:/bin`, XAUTHORITY: '/private/authority' }),
        OPTCHAT_HOME: join(account, 'profiles'), OPTCHAT_APP_HOME: join(account, 'app'), PI_CODING_AGENT_DIR: join(account, 'agent'), OPTCHAT_DAEMON_IDLE_MS: '100' } });
      bridges.push(child); return child;
    },
  } });
  t.after(() => remote.close());
  const lab = { id: 'lab', host: 'lab', node: process.execPath, pi, cwd: '~/project', profiles: ['work', 'personal'] };
  return { account, remote, lab, bridges, errors };
}

for (const failure of ['SSH login', 'worker setup']) test(`failed ${failure} waits for new demand and recovers without restarting`, async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { account, remote, lab, bridges, errors } = accountFor(t, home);
  const deny = join(account, 'deny'), missing = join(account, 'missing');
  if (failure === 'SSH login') writeFileSync(deny, ''); else renameSync(lab.pi, missing);
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await until(() => !!work.machines.length);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  work.send('lab');
  await until(() => !!errors.length);
  assert.match(errors[0], failure === 'SSH login' ? /Permission denied/ : /Install Pi/);
  if (failure === 'SSH login') unlinkSync(deny); else renameSync(missing, lab.pi);
  work.send('lab'); // Home polls while the original call is pending.
  await wait(30);
  assert.equal(bridges.length, 1);
  t.mock.timers.tick(31_000); // Cooldown and, for a failed worker start, SSH's idle timeout.
  await wait(30);
  assert.equal(bridges.length, 1, 'no automatic retries');
  work.send('lab');
  await until(() => !!work.replies.length);
  assert.equal(bridges.length, 2);
});

test('a removed project folder does not strand a one-shot overnight drain', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', 'drain');
  const { account, remote, lab } = accountFor(t, home);
  rmdirSync(join(account, 'project'));
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await until(() => !!work.replies.length);
  assert.equal(work.replies[0].cwd, account);
});

test('a successful manual check revives a one-shot overnight drain after SSH login failed', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', 'drain');
  const { account, remote, lab, bridges, errors } = accountFor(t, home);
  const deny = join(account, 'deny');
  writeFileSync(deny, '');
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await until(() => !!errors.length);
  const failure = await remote.check(lab, false);
  assert.equal(failure.command, 'ssh -- lab');
  unlinkSync(deny);
  const checked = await remote.check(lab, false);
  assert.equal(checked.status, 'ready', checked.message);
  await until(() => !!work.replies.length);
  assert.deepEqual(work.machines, [['lab'], ['lab']]);
  assert.equal(bridges.length, 3, 'reused the successful check');
});

test('destination lookup respects each profile’s current access without starting SSH', () => {
  const home = temporaryHome();
  createProfile(home, 'work'); createProfile(home, 'personal');
  const remote = new Remote({ home, owned: async () => {}, warn: assert.fail });
  const lab = { id: 'lab', host: 'lab', profiles: ['work'] };
  try {
    remote.configure('home', [lab]);
    const { ssh, identity } = remote.destination('work', 'lab');
    assert.throws(() => remote.destination('personal', 'lab'), /not enabled/);
    assert.throws(() => remote.destination('work', 'missing'), /not enabled/);
    remote.configure('home', [{ ...lab, profiles: ['personal'] }]);
    assert.throws(() => remote.destination('work', 'lab'), /not enabled/);
    const destination = remote.destination('personal', 'lab');
    assert.equal(destination.ssh, ssh);
    assert.equal(destination.identity, identity);
    assert.equal(ssh.status.status, 'disconnected');
  } finally { remote.close(); }
});

test('a stopped Home does not trigger a warning banner', async t => {
  const home = temporaryHome(), { remote, lab, errors } = accountFor(t, home);
  createProfile(home, 'work');
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await remote.announce('work');
  assert.deepEqual(errors, []);
});

test('a worker dropping hello is reported and repeated Home requests wait for a retry', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', 'retry');
  const { account, remote, lab, errors } = accountFor(t, home);
  const marker = join(account, 'refuse');
  writeFileSync(marker, '');
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await until(() => !!work.machines.length);
  work.send('lab');
  await until(() => !!errors.length || work.attempts.length > 10);
  assert.equal(work.attempts.length, 1);
  assert.match(errors[0], /lab: .*before .*ready/i);
  unlinkSync(marker);
  await until(() => !!work.replies.length);
  assert.equal(work.attempts.length, 2);
  assert.ok(work.attempts[1] - work.attempts[0] >= 900);
});

test('two profiles share SSH, two aliases on that same account keep separate workers, a dropped bridge reuses Pi', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work'), personal = await owner(t, home, 'personal');
  const { account, remote, lab, bridges, errors } = accountFor(t, home);
  remote.configure('home', [lab, { ...lab, id: 'other', profiles: ['work'] }]);
  await until(() => !!work.machines.length && !!personal.machines.length);
  assert.deepEqual(work.machines, [['lab', 'other']]);
  assert.deepEqual(personal.machines, [['lab']]);
  assert.equal(bridges.length, 0);
  work.send('lab'); work.send('lab'); personal.send('lab');
  await until(() => work.replies.length === 1 && personal.replies.length === 1);
  assert.equal(bridges.length, 1);
  work.send('other');
  await until(() => work.replies.length === 2);
  assert.equal(bridges.length, 2);
  assert.equal(new Set([...work.replies, ...personal.replies].map(r => r.pid)).size, 3);
  assert.equal(work.replies[0].text, 'from work 🌍');
  assert.equal(work.replies[0].cwd, join(account, 'project'));
  assert.equal(personal.replies[0].text, 'from personal 🌍');
  bridges[0].kill();
  await until(() => !work.links.has('lab') && !personal.links.size);
  work.send('lab');
  await until(() => work.replies.length === 3);
  assert.deepEqual(work.replies[2], work.replies[0]);
  work.send('lab', 'idle');
  await until(() => !work.links.has('lab'));
  assert.ok(work.links.has('other'), 'the busy link stayed awake');
  work.send('lab');
  await until(() => work.replies.length === 4);
  assert.deepEqual(work.replies[3], work.replies[0]);
  remote.configure('home', [{ ...lab, profiles: ['personal'] }]);
  await until(() => !work.links.size);
  assert.deepEqual(errors, []);
});

test('server startup announces to an outside owner, starts only opted-in profiles and reaps a Pi still starting at quit', async t => {
  const home = temporaryHome(), app = join(home, 'app'), stopped = join(home, 'stopped');
  const work = await owner(t, home, 'work'), mute = createProfile(home, 'mute');
  createProfile(home, 'other');
  const unlock = await lockProfile(work.directory, describeOwner({ profile: 'work', pid: process.pid, host: 'terminal', cwd: home }));
  t.after(unlock);
  process.env.FAKE_PI_STOPPED = stopped;
  t.after(() => { delete process.env.FAKE_PI_STOPPED; });
  new Machines(app, home, () => {}).add({ id: 'lab', host: 'lab', profiles: ['work', 'mute'] });
  const server = await startServer({ home, app, cwd: home, pi: { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] } });
  try {
    await until(() => !!work.machines.length && existsSync(profileSocket(mute, 'windows')));
    assert.deepEqual(work.machines, [['lab']]);
  } finally { await server.close(); }
  assert.equal(readFileSync(stopped, 'utf8'), 'mute owner\n');
  assert.equal(await profileOwner(mute), undefined);
  assert.equal((await profileOwner(work.directory))?.pid, process.pid);
});

test('memory follows a ready but idle link; Delete leaves the worker intact and an idle reconnect cannot undo it', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', undefined, 'idle');
  const { account, remote, lab, bridges } = accountFor(t, home);
  const target = { id: 'lab', profile: 'work' }, state = () => remote.machineMemory(target).state;
  const workspace = join(account, '.optchat-remote', workspaceKey('home:lab', 'work')), dir = join(workspace, 'replica');
  writeMemory(work.directory, 2);
  mkdirSync(join(work.directory, 'runs'));
  for (const file of ['usage.jsonl', 'runs/log.jsonl']) writeFileSync(join(work.directory, file), 'private');
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  assert.equal(state(), 'idle');
  assert.throws(() => remote.deleteMachineMemory({ ...target, profile: 'personal' }), /not enabled/);
  assert.equal(bridges.length, 0);
  await until(() => !!work.machines.length);
  work.send('lab');
  await until(() => state() === 'complete');
  assert.equal((await readMemory(dir)).text(1), 'message 1');
  for (const file of ['usage.jsonl', 'runs']) assert.equal(existsSync(join(dir, file)), false);
  await until(() => !work.links.size); // Polling didn't prevent idle sleep.
  const session = join(workspace, 'session.jsonl');
  writeFileSync(session, 'still here');
  assert.deepEqual(await remote.deleteMachineMemory(target), { state: 'deleted' });
  assert.equal(readFileSync(session, 'utf8'), 'still here');
  assert.equal(existsSync(join(workspace, 'remote.sock')), true);
  assert.equal(existsSync(dir), false);
  // Simulate a helper stopped after persisting deletion intent but before removing the previous copy.
  writeMemory(dir, 1, () => 'not deleted yet');
  remote.configure('home', []);
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await until(() => work.machines.length >= 2);
  work.send('lab');
  await until(() => state() === 'deleted');
  assert.equal(work.replies[1].pid, work.replies[0].pid);
  assert.equal(existsSync(dir), false);
  work.send('lab', 'busy'); // A background overnight report, not a new task.
  work.send('lab', 'idle');
  await until(() => !work.links.size);
  assert.equal(existsSync(dir), false);
  assert.equal(state(), 'deleted');
  work.send('lab');
  await until(() => work.replies.length === 3);
  // Make the first attempt to clear the marker fail. The retry must still know this is new work.
  const marker = join(workspace, 'replica-deleted');
  unlinkSync(marker);
  mkdirSync(marker);
  work.send('lab', 'busy', true);
  await until(() => state() === 'failed');
  rmdirSync(marker);
  writeFileSync(marker, '');
  await until(() => state() === 'complete');
  assert.equal((await readMemory(dir)).text(1), 'message 1');
});

test('a worker answers before sync; reconnect resumes a partial copy, then appends, settings and rebuilds publish independently', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { account, remote, lab, bridges } = accountFor(t, home);
  const target = { id: 'lab', profile: 'work' }, state = () => remote.machineMemory(target).state;
  const dir = join(account, '.optchat-remote', workspaceKey('home:lab', 'work'), 'replica');
  const image = 'images/abc.png', payload = Buffer.alloc(8 * 1024 * 1024, 23);
  mkdirSync(join(work.directory, 'images'));
  writeFileSync(join(work.directory, image), payload);
  writeMemory(work.directory, 2);
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await until(() => !!work.machines.length);
  work.send('lab');
  await until(() => (statSync(join(dir, image + '.part'), { throwIfNoEntry: false })?.size ?? 0) >= 1024 * 1024);
  assert.equal(work.replies[0].text, 'from work 🌍');
  assert.equal(state(), 'syncing');
  bridges[0].kill();
  await until(() => !work.links.size);
  assert.deepEqual(remote.machineMemory(target), { state: 'offline' });
  await until(() => JSON.parse(readFileSync(join(dir, 'sync.json'), 'utf8')).state === 'offline');
  const offset = memoryManifest(dir).staged?.[image] ?? 0;
  assert.ok(offset >= 1024 * 1024 && offset < payload.length);
  assert.equal(existsSync(join(dir, image)), false);
  work.send('lab');
  await until(() => state() === 'complete');
  assert.deepEqual(readFileSync(join(dir, image)), payload);
  const pipe = bridges[1].stdin;
  assert.ok(pipe instanceof Socket);
  assert.ok(pipe.bytesWritten < (payload.length - offset) * 1.34 + 128 * 1024);
  const before = pipe.bytesWritten;
  writeMemory(work.directory, 3);
  const log = 'main/2026-01-01.jsonl';
  await until(() => statSync(join(dir, log)).size === statSync(join(work.directory, log)).size);
  assert.equal((await readMemory(dir)).text(2), 'message 2');
  writeFileSync(join(work.directory, 'AGENTS.md'), 'Revised 🌍');
  await until(() => readFileSync(join(dir, 'AGENTS.md'), 'utf8') === 'Revised 🌍');
  assert.ok(pipe.bytesWritten - before < 16 * 1024, 'no second full copy');
  const generation = 'memories/00000000-0000-0000-0000-000000000123';
  writeMemory(join(work.directory, generation), 1, () => 'replacement');
  writeFileSync(join(work.directory, 'active-memory.json'), JSON.stringify(generation));
  await until(() => memoryDirectory(dir) === join(dir, generation));
  assert.equal((await readMemory(memoryDirectory(dir))).text(0), 'replacement');
});

test('a staging error reaches Home during a large transfer; Delete cancels the retry without stopping the worker', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { account, remote, lab } = accountFor(t, home);
  const target = { id: 'lab', profile: 'work' };
  const dir = join(account, '.optchat-remote', workspaceKey('home:lab', 'work'), 'replica');
  writeMemory(work.directory, 2);
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await until(() => !!work.machines.length);
  work.send('lab');
  await until(() => remote.machineMemory(target).state === 'complete');
  const image = 'images/abc.png', stage = join(dir, image + '.part');
  mkdirSync(join(work.directory, 'images'));
  writeFileSync(join(work.directory, image), Buffer.alloc(8 * 1024 * 1024));
  mkdirSync(stage, { recursive: true }); // Cannot open a directory for writing.
  writeMemory(work.directory, 3);
  await until(() => remote.machineMemory(target).state === 'failed');
  assert.match(remote.machineMemory(target).error ?? '', /EISDIR/);
  assert.equal((await readMemory(dir)).root.length, 2, 'the last good memory is still readable');
  rmdirSync(stage);
  await until(() => !!statSync(stage, { throwIfNoEntry: false })?.size);
  await remote.deleteMachineMemory(target);
  work.links.get('lab')!.write(JSON.stringify({ text: 'same link' }) + '\n');
  await until(() => work.replies.length === 2);
  assert.equal(work.replies[1].text, 'same link');
  assert.equal(remote.machineMemory(target).state, 'deleted');
  assert.equal(existsSync(dir), false);
});

test('an idle window retries a failed copy on a later Home edit without reconnecting', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', undefined, 'idle');
  const { account, remote, lab, bridges } = accountFor(t, home, 15_000);
  const target = { id: 'lab', profile: 'work' };
  const dir = join(account, '.optchat-remote', workspaceKey('home:lab', 'work'), 'replica');
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  await until(() => !!work.machines.length);
  work.send('lab');
  await until(() => remote.machineMemory(target).state === 'complete');
  const deleting = remote.deleteMachineMemory(target);
  remote.useMemory('work', 'lab'); // New window demand while Delete is still in flight.
  await deleting;
  await until(() => remote.machineMemory(target).state === 'complete');
  const stage = join(dir, 'AGENTS.md.part');
  mkdirSync(stage);
  writeFileSync(join(work.directory, 'AGENTS.md'), 'first update');
  await until(() => remote.machineMemory(target).state === 'failed');
  rmdirSync(stage);
  writeFileSync(join(work.directory, 'AGENTS.md'), 'second update');
  await until(() => readFileSync(join(dir, 'AGENTS.md'), 'utf8') === 'second update');
  assert.equal(bridges.length, 1);
});
function startWindows(home: string, remote: Remote, lab: ReturnType<typeof accountFor>['lab']) {
  remote.configure('home', [{ ...lab, profiles: ['work'] }]);
  const windows = new Windows({ home, app: join(home, 'app'), remote, grace: 3000, push() {}, cwd: () => home,
    pi: async () => assert.fail('local Pi'), versions: async () => ({}), catalog: async () => assert.fail('local catalog') });
  windows.restoreRemote();
  return windows;
}

test('a new helper waits for Home to drain all profiles and a completed window no longer pins it', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', undefined, 'idle'), personal = await owner(t, home, 'personal');
  const { remote, lab, bridges, errors } = accountFor(t, home, 15_000, { upgrade: true });
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  remote.configure('home', [lab]);
  const { window: state } = await windows.open({ profile: 'work', role: 'connected', machine: lab.id });
  const window = state.id, ssh = remote.destination('work', lab.id).ssh;
  await windows.prompt({ window, text: 'first' });
  const before = ssh.status;
  await until(() => !!personal.machines.length);
  personal.send('lab');
  await until(() => !!personal.replies.length);
  ssh.disconnect();
  await ssh.connect();
  await until(() => !state.offline && work.replies.length === 2 && !!remote.versions()?.lab?.helperPending);
  assert.deepEqual(ssh.status, before);
  await windows.prompt({ window, text: '/complete' });
  await until(() => personal.replies.length === 2);
  assert.equal(personal.replies[0].pid, personal.replies[1].pid);
  assert.deepEqual(ssh.status, before);
  personal.send('lab', 'idle');
  await until(() => ssh.status.status === 'online' && bridges.length === 3);
  assert.notDeepEqual(ssh.status, before);
  assert.ok(!remote.versions()?.lab?.helperPending);
  assert.equal(state.completed, true);
  assert.deepEqual(errors, []);
  work.send('lab');
  await until(() => work.replies.length === 3);
  assert.notEqual(work.replies[2].pid, work.replies[0].pid);
});

test('force restarting a current helper wakes Home, stops unfinished windows and replaces the daemon', async t => {
  const home = temporaryHome(), woken: string[] = [];
  await owner(t, home, 'work');
  const { remote, lab } = accountFor(t, home, 15_000, { owned: async name => { woken.push(name); }, unfinished: () => ['work'] });
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: state } = await windows.open({ profile: 'work', role: 'connected', machine: lab.id });
  await windows.prompt({ window: state.id, text: 'hold' });
  const ssh = remote.destination('work', lab.id).ssh, before = ssh.status;
  woken.length = 0;
  await remote.upgrade(lab, 'helper', {});
  assert.equal(remote.versions()?.lab?.error, undefined);
  assert.deepEqual(woken, ['work']);
  assert.equal(state.status, 'stopped');
  assert.notDeepEqual(ssh.status, before);
  assert.equal(await (await ssh.connect()).ping(), 'pong');
});

/** Run the actual Linux branch of pi-optchat's doctor probe, including on a Mac test host. */
function desktopAccount(t: TestContext, home: string) {
  const fixture = accountFor(t, home, 600, { desktop: true });
  const { account } = fixture;
  const script = (name: string, body: string) => writeFileSync(join(account, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  script('systemctl', 'test "$*" = "--user show-environment" && /bin/cat "$HOME/session"');
  script('cua-driver', `test "$CUA_DRIVER_RS_TELEMETRY_ENABLED" = false || exit 1
    test -z "$PRIVATE" && test "$DISPLAY" = :5 && test "$XAUTHORITY" = /private/authority && result=ok || result=warn
    echo '{"ok":true,"probes":[{"label":"display server","status":"'"$result"'"}]}'`);
  const login = (on: boolean) => writeFileSync(join(account, 'session'), on ? 'DISPLAY=:5\nPRIVATE=ignore\nPATH=/bad\n' : '');
  return { ...fixture, login };
}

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
  await until(() => work.computers.at(-1)?.[0] === 'lab');
  assert.equal(remote.versions()?.lab.restart, true);
  assert.equal(work.replies.length, 1);
  work.send('lab', 'idle');
  await until(() => work.replies.length === 2);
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

test('an update replaces only idle workers; a busy worker catches up as soon as Home reports idle', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work'), personal = await owner(t, home, 'personal', undefined, 'idle');
  const { remote, lab, bridges } = accountFor(t, home, 15_000);
  remote.configure('home', [lab]);
  await until(() => !!work.machines.length && !!personal.machines.length);
  work.send('lab'); personal.send('lab');
  await until(() => !!work.replies.length && !!personal.replies.length && !!remote.versions()?.lab?.pi);
  assert.equal(remote.versions()?.lab.pi, '1.6.0');
  await remote.upgrade(lab, 'pi', { pi: '1.7.0' });
  assert.partialDeepStrictEqual(remote.versions()?.lab, { pi: '1.7.0', restart: true });
  await until(() => personal.replies.length === 2);
  assert.notEqual(personal.replies[1].pid, personal.replies[0].pid);
  assert.equal(work.replies.length, 1);
  work.send('lab', 'idle');
  await until(() => work.replies.length === 2 && !remote.versions()?.lab.restart);
  assert.notEqual(work.replies[1].pid, work.replies[0].pid);
  assert.equal(bridges.length, 1);
});

test('explicit Restart now replaces a busy worker', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { remote, lab } = accountFor(t, home, 15_000);
  remote.configure('home', [lab]);
  await until(() => !!work.machines.length);
  work.send('lab');
  await until(() => !!work.replies.length && !!remote.versions()?.lab?.pi);
  await remote.upgrade(lab, 'pi', { pi: '1.7.0' });
  assert.equal(remote.versions()?.lab.restart, true);
  assert.equal(work.replies.length, 1);
  await remote.upgrade(lab, 'restart', {});
  await until(() => work.replies.length === 2 && !remote.versions()?.lab.restart);
  assert.notEqual(work.replies[1].pid, work.replies[0].pid);
});

test('an idle unfinished remote window waits for explicit restart and wakes Home before stopping', async t => {
  const home = temporaryHome(), woken: string[] = [];
  await owner(t, home, 'work', undefined, 'idle');
  let windows: Windows;
  const { remote, lab } = accountFor(t, home, 15_000, {
    owned: async profile => { woken.push(profile); },
    unfinished: id => windows.list().windows.filter(w => w.machine === id && !w.completed && w.status !== 'stopped').map(w => w.profile),
  });
  windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: state } = await windows.open({ profile: 'work', role: 'connected', machine: lab.id });
  const window = state.id;
  await windows.prompt({ window, text: 'first' });
  const messages = async () => (await windows.command({ window, command: { type: 'get_messages' } })).data;
  const before = await messages();
  await until(() => !!remote.versions()?.lab?.pi); // The background desktop probe can outlive window setup.
  await remote.upgrade(lab, 'pi', { pi: '1.7.0' });
  assert.equal(remote.versions()?.lab.restart, true);
  assert.deepEqual(await messages(), before);
  woken.length = 0;
  await remote.upgrade(lab, 'restart', {});
  assert.deepEqual(woken, ['work']);
  assert.equal(remote.versions()?.lab.restart, false);
  assert.equal(state.status, 'stopped');
});

test('an older v14 helper is marked oldHelper, skips restart, and records a clear error on upgrade', async t => {
  const home = temporaryHome(), ops: string[] = [];
  const legacyDaemon = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const marker = process.argv[1];
    process.stdout.write(marker + ' ready\\n');
    rl.on('line', line => {
      const f = JSON.parse(line);
      if (f.type === 'hello') return process.stdout.write(JSON.stringify({ type: 'welcome', v: f.v, boot: 'old', gen: f.gen }) + '\\n');
      if (f.type !== 'req') return;
      process.stderr.write('OP:' + f.op + '\\n');
      if (f.op === 'probe') return process.stdout.write(JSON.stringify({ type: 'res', id: f.id, value: { home: '/tmp', hostname: 'old', node: { path: 'node', version: '22.0.0' }, pi: { path: 'pi', version: '1.6.0' }, optchat: { path: '/p', version: '0.15.2' }, updatable: true } }) + '\\n');
      if (f.op === 'check') return process.stdout.write(JSON.stringify({ type: 'res', id: f.id, value: { node: '22.0.0', pi: '1.6.0', optchat: '0.15.2' } }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'res', id: f.id, error: 'Unknown operation' }) + '\\n');
    });
  `;
  const remote = new Remote({ home, owned: async () => {}, warn() {}, transport: {
    idleMs: 15_000, backoffMs: 10, launch(args) {
      const marker = /OPTCHAT-[0-9a-f-]+/.exec(args.at(-1)!)![0];
      const child = spawn(process.execPath, ['-e', legacyDaemon, marker]);
      child.stderr.setEncoding('utf8').on('data', chunk => {
        for (const match of chunk.matchAll(/OP:(\w+)/g)) ops.push(match[1]);
      });
      return child;
    },
  } });
  t.after(() => remote.close());
  const old = { id: 'old', host: 'old', profiles: [] };
  remote.configure('home', [old], { old: { desktop: 'ready' } });
  const checked = await remote.check(old, false);
  assert.equal(checked.status, 'ready');
  assert.equal(remote.versions()?.old.desktop, undefined);
  assert.partialDeepStrictEqual(remote.versions()?.old, { pi: '1.6.0', optchat: '0.15.2', updatable: true, oldHelper: true, helperLegacy: true });
  assert.ok(!ops.includes('restart'));
  await remote.upgrade(old, 'pi', { pi: '1.7.0' });
  assert.match(remote.versions()?.old.error ?? '', /older OptChat helper/);
  assert.equal(remote.versions()?.old.oldHelper, true);
  assert.ok(!ops.includes('restart'));
});

test('a v14 helper without a release in welcome is marked helperLegacy without blocking package updates', async t => {
  const home = temporaryHome();
  const daemon164 = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const marker = process.argv[1];
    process.stdout.write(marker + ' ready\\n');
    rl.on('line', line => {
      const f = JSON.parse(line);
      if (f.type === 'hello') return process.stdout.write(JSON.stringify({ type: 'welcome', v: f.v, boot: 'old164', gen: f.gen }) + '\\n');
      if (f.type !== 'req') return;
      if (f.op === 'probe') return process.stdout.write(JSON.stringify({ type: 'res', id: f.id, value: { home: '/tmp', hostname: 'h', node: { path: 'node', version: '22.0.0' }, pi: { path: 'pi', version: '1.6.0' }, optchat: { path: '/p', version: '0.15.2' }, updatable: true, maintenance: true } }) + '\\n');
      if (f.op === 'check') return process.stdout.write(JSON.stringify({ type: 'res', id: f.id, value: { node: '22.0.0', pi: '1.6.0', optchat: '0.15.2', updatable: true } }) + '\\n');
      if (f.op === 'restart') return process.stdout.write(JSON.stringify({ type: 'res', id: f.id, value: { windows: false, workers: [], stopped: [] } }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'res', id: f.id, error: 'Unknown operation' }) + '\\n');
    });
  `;
  const remote = new Remote({ home, owned: async () => {}, warn() {}, transport: {
    idleMs: 15_000, backoffMs: 10, launch(args) {
      const marker = /OPTCHAT-[0-9a-f-]+/.exec(args.at(-1)!)![0];
      return spawn(process.execPath, ['-e', daemon164, marker]);
    },
  } });
  t.after(() => remote.close());
  const old = { id: 'old164', host: 'old164', profiles: [] };
  remote.configure('home', [old]);
  const checked = await remote.check(old, false);
  assert.equal(checked.status, 'ready');
  assert.equal(remote.versions()?.old164.oldHelper, undefined);
  assert.equal(remote.versions()?.old164.helperLegacy, true);
  assert.equal(remote.versions()?.old164.helperPending, undefined);
});

test('an open remote window waits for a fresh Home seed on profile edits, not ordinary memory appends', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', 'seed');
  const { remote, lab, bridges } = accountFor(t, home, 15_000);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: { id: window } } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  const prompt = (text: string) => windows.prompt({ window, text });
  await prompt('first');
  const { subagent } = loadConfig(work.directory);
  await updateConfig(work.directory, { subagent: { ...subagent, model: 'new-model' } });
  await prompt('delegate');
  assert.deepEqual(work.replies.map(r => r.text), [subagent.model, 'new-model']);
  writeMemory(work.directory, 1);
  await prompt('continue');
  assert.equal(work.replies.length, 2);
  saveInstructions(work.directory, 'New instructions');
  await prompt('read instructions');
  assert.equal(work.replies.length, 3);
  const generation = 'memories/00000000-0000-0000-0000-000000000123';
  writeMemory(join(work.directory, generation), 1);
  writeFileSync(join(work.directory, 'active-memory.json'), JSON.stringify(generation));
  await prompt('read replacement');
  assert.equal(work.replies.length, 4);
  assert.equal(bridges.length, 1);
  assert.equal(new Set(work.replies.map(r => r.pid)).size, 1);
  assert.partialDeepStrictEqual((await windows.command({ window, command: { type: 'get_messages' } })).data,
    { messages: ['first', 'delegate', 'continue', 'read instructions', 'read replacement'] });
});

test('changing an unused destination replaces its binding, not an active conversation', async t => {
  const home = temporaryHome();
  await owner(t, home, 'work');
  const { account, remote, lab, bridges } = accountFor(t, home);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const open = async (replace?: string, machine?: string, cwd?: string) =>
    (await windows.open({ profile: 'work', role: 'connected', replace, machine, cwd })).window;
  const local = await open();
  windows.rename({ window: local.id, name: 'Review' });
  await assert.rejects(open(local.id, 'other'), /not enabled/);
  const first = await open(local.id, lab.id);
  assert.equal(bridges.length, 0);
  assert.equal(first.name, 'Review');
  const back = await open(first.id, undefined, join(home, 'profiles'));
  assert.equal(back.cwd, join(home, 'profiles'));
  assert.deepEqual([...savedWindows(queueDirectory(join(home, 'app'), home))], []);
  const last = await open(back.id, lab.id, '~');
  await windows.commands({ window: last.id }); // Looking up a skill is not the first prompt.
  const changed = await open(last.id, lab.id, '~/project');
  const window = changed.id;
  await windows.prompt({ window, text: 'first' });
  await until(() => changed.status === 'idle');
  await assert.rejects(open(window), /unused/);
  assert.deepEqual(windows.list().windows.map(w => w.id), [window]);
  assert.partialDeepStrictEqual((await windows.command({ window, command: { type: 'get_messages' } })).data,
    { cwd: join(account, 'project'), messages: ['first'] });
});

test('a remote window opens a sibling on the same machine and queues its own handoff', async t => {
  const home = temporaryHome();
  await owner(t, home, 'work');
  const { remote, lab, account } = accountFor(t, home);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: first } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  const send = (args: object) => windows.prompt({ window: first.id, text: `window:${JSON.stringify(args)}` });
  await send({ action: 'open', title: 'Remote sibling', model: 'fixture/other', thinking: 'high', prompt: 'A separate discussion' });
  await until(() => first.status === 'idle');
  const sibling = windows.list().windows.find(w => w.name === 'Remote sibling');
  assert.ok(sibling);
  assert.partialDeepStrictEqual(sibling, { machine: 'lab', profile: 'work', cwd: join(account, 'project'),
    model: { provider: 'fixture', model: 'other', thinking: 'high' } });
  const messages = async (window: string) => (await windows.command({ window, command: { type: 'get_messages' } })).data;
  assert.partialDeepStrictEqual(await messages(sibling.id), { messages: ['[Opened by connected window first agent, not the user]\n\nA separate discussion'] });
  await send({ action: 'open', machine: '@local', title: 'Local tab' });
  await until(() => first.status === 'idle');
  const local = windows.list().windows.find(w => w.name === 'Local tab');
  assert.ok(local && !local.machine && !local.model, 'let the other machine choose its own default');
  await send({ action: 'complete' });
  await until(() => first.completed === true);
  assert.match(JSON.stringify(await messages(first.id)), /Complete queued/);
  assert.ok(!sibling.completed);
  assert.ok(!JSON.stringify(windows.records({ window: first.id })).includes('optchat.window'));
});

test('remote windows wait for Home, survive bridge and app restarts, retain dialogs and reuse Pi across Complete', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { account, remote, lab, bridges } = accountFor(t, home);
  const start = () => startWindows(home, remote, lab);
  let windows = start();
  t.after(async () => { await windows.shutdown(); });
  await assert.rejects(windows.open({ profile: 'work', machine: 'lab' }), /connected/);
  await assert.rejects(windows.open({ profile: 'work', role: 'connected', machine: 'other' }), /not enabled/);
  const { window: first } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  const window = first.id;
  assert.throws(() => remote.checkWindows([], [first]), /Close the connected windows/);
  assert.throws(() => remote.checkWindows([{ ...lab, host: 'elsewhere' }], [first]), /Close the connected windows/);
  remote.checkWindows([{ ...lab, node: '/different/node' }], [first]);
  assert.equal(bridges.length, 0);
  assert.equal((await windows.models({ window })).preset?.model, 'remote');
  assert.equal(first.status, 'stopped');
  assert.equal(work.replies.length, 1);
  await windows.prompt({ window, text: 'dialog' });
  assert.equal(first.status, 'running');
  assert.equal(first.cwd, join(account, 'project'));
  assert.equal(first.agent, 'first');
  const messages = async () => (await windows.command({ window, command: { type: 'get_messages' } })).data;
  const before = await messages();
  assert.partialDeepStrictEqual(before, { cwd: first.cwd, messages: ['dialog'] });
  bridges[0].kill();
  await until(() => bridges.length === 2 && !first.offline);
  assert.deepEqual(await messages(), before);
  assert.equal([...savedWindows(queueDirectory(join(home, 'app'), home))][0].offline, undefined);
  windows.rename({ window, name: 'Testing' });
  await windows.shutdown(); remote.close();
  windows = start();
  const restored = windows.list().windows[0];
  await until(() => !restored.offline && restored.status === 'running');
  assert.partialDeepStrictEqual(restored, { id: window, name: 'Testing', agent: 'first', machine: 'lab' });
  assert.deepEqual(await messages(), before);
  assert.ok(windows.records({ window }).ui.some(record => record.id === 'question'));
  assert.ok(windows.records({ window }).records.some(({ record }) => record.text === 'streamed'));
  windows.answer({ window, id: 'question', confirmed: true });
  await until(() => restored.status === 'idle');
  await windows.complete({ window });
  assert.equal(restored.completed, true);
  await windows.prompt({ window, text: 'next' });
  assert.equal(restored.agent, 'second');
  assert.equal(restored.completed, undefined);
  assert.equal(readFileSync(join(account, 'pids'), 'utf8').trim().split('\n').length, 1);
  await windows.close({ window });
  windows.restoreRemote();
  assert.deepEqual(windows.list().windows, []);
});

test('machine changes preflight every conversation, then close completed windows without waking the worker', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work', undefined, 'idle');
  const { account, remote, lab, bridges } = accountFor(t, home, 150);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const open = async () => (await windows.open({ profile: 'work', role: 'connected', machine: lab.id })).window;
  const release = () => windows.release(lab.id, ['work']);
  await open();
  await release();
  assert.equal(bridges.length, 0, 'never opened SSH for an unused window');
  const done = await open(), active = await open();
  await windows.prompt({ window: done.id, text: 'first' });
  await windows.complete({ window: done.id });
  windows.rename({ window: active.id, name: 'Still reviewing' });
  await windows.prompt({ window: active.id, text: 'hold' });
  await assert.rejects(release(), /Still reviewing/);
  writeFileSync(join(account, 'finish'), '');
  await until(() => active.status === 'idle');
  await assert.rejects(release(), /Still reviewing/);
  assert.deepEqual(windows.list().windows, [done, active]);
  await windows.complete({ window: active.id });
  await until(() => remote.destination('work', lab.id).ssh.status.status === 'disconnected');
  const links = work.attempts.length;
  await release();
  assert.equal(work.attempts.length, links);
  for (const pid of readFileSync(join(account, 'pids'), 'utf8').trim().split('\n')) assert.throws(() => process.kill(Number(pid), 0), /ESRCH/);
  windows.restoreRemote();
  assert.deepEqual(windows.list().windows, []);
});

test('a completed window on an unreachable machine can be removed locally but not with delete copies', async t => {
  const home = temporaryHome();
  await owner(t, home, 'work', undefined, 'idle');
  const { account, remote, lab, bridges } = accountFor(t, home, 150);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: state } = await windows.open({ profile: 'work', role: 'connected', machine: lab.id });
  await windows.prompt({ window: state.id, text: 'first' });
  await windows.complete({ window: state.id });
  await until(() => remote.destination('work', lab.id).ssh.status.status === 'disconnected');
  writeFileSync(join(account, 'deny'), '');
  await assert.rejects(windows.release(lab.id, ['work'], true), /Remove only/);
  assert.ok(state.offline);
  await assert.rejects(windows.release(lab.id, ['work'], true), /Remove only/);
  const attempts = bridges.length;
  await windows.release(lab.id, ['work']);
  assert.equal(bridges.length, attempts);
  assert.deepEqual(windows.list().windows, []);
});

test('forget releases an offline window after a failed close, but only once the queue is empty', async t => {
  const home = temporaryHome();
  await owner(t, home, 'work', undefined, 'idle');
  const { account, remote, lab, bridges } = accountFor(t, home, 150);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: state } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  const window = state.id;
  await windows.prompt({ window, text: 'done' });
  await until(() => state.status === 'idle' && remote.destination('work', 'lab').ssh.status.status === 'disconnected');
  await assert.rejects(windows.close({ window, forget: true }), /offline/);
  writeFileSync(join(account, 'deny'), '');
  await assert.rejects(windows.close({ window }), /Permission denied/);
  assert.equal(state.offline, true);
  await assert.rejects(windows.release(lab.id, ['work']), /Close.*first/);
  await windows.prompt({ window, text: 'keep this' });
  await assert.rejects(windows.close({ window, forget: true }), /queued messages/);
  const [queued] = state.queue!.items;
  assert.equal(queued.text, 'keep this');
  await windows.queueAction({ window, action: 'remove', id: queued.id });
  const attempts = bridges.length;
  await windows.close({ window, forget: true });
  assert.equal(bridges.length, attempts, 'forget does not contact the machine');
  windows.restoreRemote();
  assert.deepEqual(windows.list().windows, []);
  remote.checkWindows([], windows.list().windows);
});

for (const action of ['forget', 'release']) test(`${action} removes a stopped window when the old machine is unreachable`, async t => {
  const home = temporaryHome();
  await owner(t, home, 'work');
  const { account, remote, lab, bridges } = accountFor(t, home);
  const window = `work/w-${crypto.randomUUID()}`;
  saveWindow(queueDirectory(join(home, 'app'), home), { id: window, profile: 'work', role: 'connected', machine: lab.id, cwd: lab.cwd, agent: 'first', status: 'stopped', seq: 0 });
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  writeFileSync(join(account, 'deny'), '');
  if (action === 'release') await windows.release(lab.id, ['work']);
  else {
    await assert.rejects(windows.close({ window }), /Permission denied/);
    await windows.close({ window, forget: true });
  }
  assert.equal(bridges.length, 1);
  remote.checkWindows([], windows.list().windows);
});

test('a failed first start retries with the picked model after SSH recovers', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { account, remote, lab } = accountFor(t, home), offline = join(account, 'offline');
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: state } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  const window = state.id;
  await windows.setModel({ window, model: { provider: 'other', model: 'chosen', thinking: 'high' } });
  writeFileSync(offline, '');
  await assert.rejects(windows.prompt({ window, text: 'first' }), /SSH disconnected/);
  unlinkSync(offline);
  await until(() => !!work.replies.length && !state.offline);
  await windows.prompt({ window, text: 'retry' });
  const { data } = await windows.command({ window, command: { type: 'get_state' } });
  assert.deepEqual(data, { model: { provider: 'other', id: 'chosen' }, thinkingLevel: 'high' });
  await windows.close({ window });
});

test('closing a window whose first SSH login failed needs no connection', async t => {
  const home = temporaryHome();
  await owner(t, home, 'work');
  const { account, remote, lab, bridges } = accountFor(t, home);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: { id: window } } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  writeFileSync(join(account, 'deny'), '');
  await assert.rejects(windows.prompt({ window, text: 'first' }), /Permission denied/);
  await windows.close({ window });
  assert.equal(bridges.length, 1);
  assert.deepEqual(windows.list().windows, []);
});

test('restoring while SSH is down keeps the attachment and sends queued work once after recovery', async t => {
  const home = temporaryHome(), work = await owner(t, home, 'work');
  const { account, remote, lab, bridges } = accountFor(t, home), offline = join(account, 'offline');
  const start = () => startWindows(home, remote, lab);
  let windows = start();
  t.after(async () => { await windows.shutdown(); });
  const { window: first } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  const window = first.id;
  await windows.prompt({ window, text: 'hold' });
  writeFileSync(offline, '');
  bridges[0].kill();
  await until(() => !!first.offline);
  assert.equal([...savedWindows(queueDirectory(join(home, 'app'), home))][0].offline, true);
  assert.deepEqual(await windows.prompt({ window, text: 'later', images: [{ type: 'image', mimeType: 'image/png', data: 'eA==' }] }), { disposition: 'queued' });
  assert.equal(first.queue?.items[0].images, 1);
  await assert.rejects(windows.prompt({ window, text: '/complete' }), /offline/);
  await assert.rejects(windows.complete({ window }), /offline/);
  await assert.rejects(windows.abort({ window }), /offline/);
  await assert.rejects(windows.close({ window }), /offline/);
  await assert.rejects(windows.command({ window, command: { type: 'abort' } }), /offline/);
  await assert.rejects(windows.queueAction({ window, action: 'send', id: first.queue!.items[0].id }), /offline/);
  writeFileSync(join(account, 'finish'), '');
  await windows.shutdown(); remote.close();
  await until(() => !work.links.size);
  const attempts = bridges.length;
  windows = start();
  const restored = windows.list().windows[0];
  await until(() => bridges.length >= attempts + 2);
  assert.equal(restored.queue?.paused, undefined);
  unlinkSync(offline);
  await until(() => work.replies.length > 1);
  await until(() => restored.status === 'idle' && !restored.offline && !restored.queue);
  const { data } = await windows.command({ window, command: { type: 'get_messages' } });
  assert.partialDeepStrictEqual(data, { messages: ['hold', 'later'] });
  await windows.close({ window });
});

test('a confirmed Pi exit while restoring a missing folder is not a network outage', async t => {
  const home = temporaryHome();
  await owner(t, home, 'work');
  const { account, remote, lab } = accountFor(t, home);
  let windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: { id: window } } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  await windows.prompt({ window, text: 'hold' });
  await windows.prompt({ window, text: 'later', whenBusy: 'followUp' });
  await windows.shutdown(); remote.close();
  // This is the PID written by our throwaway worker-window fixture, not the worker itself.
  const pid = Number(readFileSync(join(account, 'pids'), 'utf8').trim());
  process.kill(pid, 'SIGTERM');
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
  rmdirSync(join(account, 'project'));
  windows = startWindows(home, remote, lab);
  const restored = windows.list().windows[0];
  await until(() => !!restored.error);
  assert.match(restored.error!, /ENOENT/);
  assert.equal(restored.offline, undefined);
  const [binding] = savedWindows(queueDirectory(join(home, 'app'), home));
  assert.equal(binding.status, 'stopped');
  assert.equal(binding.offline, undefined);
  await assert.rejects(windows.prompt({ window, text: 'retry' }), /ENOENT/);
  assert.ok(restored.queue?.paused);
  await assert.rejects(windows.release(lab.id, ['work']), /Close/);
  mkdirSync(join(account, 'project'));
  // A Linux SSH account, even on a Mac with Cua Driver in /Applications. Never probe the test host’s desktop.
  writeFileSync(join(account, 'linux.cjs'), "Object.defineProperty(process, 'platform', { value: 'linux' })");
  await windows.queueAction({ window, action: 'resume' });
  await until(() => !restored.queue);
  const { data } = await windows.command({ window, command: { type: 'get_messages' } });
  assert.partialDeepStrictEqual(data, { messages: ['later'] });
  await windows.close({ window });
});

for (const action of ['finish', 'send'] as const) test(`${action} wakes an intentionally sleeping SSH window before queued delivery`, async t => {
  const home = temporaryHome();
  await owner(t, home, 'work', undefined, 'idle');
  const { account, remote, lab } = accountFor(t, home, 150);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const { window: state } = await windows.open({ profile: 'work', role: 'connected', machine: 'lab' });
  const window = state.id, editor = {};
  await windows.prompt({ window, text: 'hold' });
  await windows.prompt({ window, text: 'later', whenBusy: 'followUp' });
  const id = state.queue!.items[0].id;
  windows.editQueued({ window, id }, editor);
  writeFileSync(join(account, 'finish'), '');
  await until(() => state.status === 'idle' && remote.destination('work', 'lab').ssh.status.status === 'disconnected');
  assert.equal(state.offline, undefined);
  if (action === 'finish') windows.finishEdit({ window, id, message: { text: 'edited' } }, editor);
  else {
    windows.disconnected(editor);
    await windows.queueAction({ window, id, action: 'send' });
  }
  await until(() => !state.queue);
  const { data } = await windows.command({ window, command: { type: 'get_messages' } });
  assert.partialDeepStrictEqual(data, { messages: ['hold', action === 'finish' ? 'edited' : 'later'] });
  await windows.close({ window });
});

test('Check again reattaches an offline window after repairing Pi while SSH stayed online', async t => {
  const home = temporaryHome();
  await owner(t, home, 'work');
  const { account, remote, lab, bridges } = accountFor(t, home, 30_000);
  const window = `work/w-${crypto.randomUUID()}`;
  saveWindow(queueDirectory(join(home, 'app'), home), { id: window, profile: 'work', role: 'connected', machine: lab.id, cwd: lab.cwd, status: 'idle', seq: 0 });
  const missing = join(account, 'missing');
  renameSync(lab.pi, missing);
  const windows = startWindows(home, remote, lab);
  t.after(() => windows.shutdown());
  const restored = windows.list().windows[0];
  await until(() => !!restored.error);
  assert.ok(restored.offline);
  renameSync(missing, lab.pi);
  const count = bridges.length;
  const check = await remote.check(lab, false);
  assert.equal(check.status, 'ready', check.message);
  await until(() => !restored.offline && restored.status === 'idle');
  assert.equal(bridges.length, count);
  await windows.close({ window });
});
