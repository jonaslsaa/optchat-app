import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { connect } from '../src/client.ts';
import { Machines, workspaceKey } from '../src/server/remote/machines.ts';
import { Mux } from '../src/server/remote/mux.ts';
import { readReply } from '../src/server/remote/reply.ts';
import { startServer } from '../src/server/server.ts';
import { createProfile, temporaryHome, writeRun } from './support.ts';

const pi = { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] };

test('an agent read rejects a lost channel but keeps the entire reply if EOF arrived first', { timeout: 2000 }, async () => {
  const input = new PassThrough(), mux = new Mux(input, new PassThrough(), () => assert.fail(), assert.fail);
  let holds = 0;
  const link = { open: mux.open.bind(mux), hold() { holds++; return () => { holds--; }; } };
  const read = () => readReply(link, { kind: 'agent', id: 'abcd1234', key: 'lab', after: 0 });
  const complete = read(), partial = read();
  const chunk = Buffer.alloc(48 * 1024, 65);
  for (const ch of [1, 1, 2]) input.write(JSON.stringify({ type: 'data', ch, bytes: chunk.toString('base64') }) + '\n');
  input.write(JSON.stringify({ type: 'close', ch: 1 }) + '\n');
  mux.close();
  await assert.rejects(partial, { code: 'ERR_STREAM_PREMATURE_CLOSE' });
  assert.deepEqual(await complete, Buffer.concat([chunk, chunk]));
  assert.equal(holds, 0);
});

test('the agent panel reads live pages and tool images on their machine, then the downloaded finish offline', { timeout: 30_000 }, async t => {
  const home = temporaryHome(), app = join(home, 'app'), account = temporaryHome(), profile = 'work', dir = createProfile(home, profile);
  // Both aliases lead to the same SSH account. The real helper must pick the right worker's files.
  const machines = new Machines(app, home, () => {});
  const worker = (machine: string) => join(account, '.optchat-remote', workspaceKey(`${machines.homeId}:${machine}`, profile));
  for (const id of ['lab', 'dev']) machines.add({ id, host: id, node: process.execPath, profiles: [profile] });
  const path = process.env.PATH;
  writeFileSync(join(home, 'ssh'), `#!/bin/sh
    cd '${account}'
    export HOME="$PWD" OPTCHAT_HOME=$PWD/profiles OPTCHAT_APP_HOME=$PWD/app PI_CODING_AGENT_DIR=$PWD/agent OPTCHAT_DAEMON_IDLE_MS=100
    echo connected >> count
    for command; do :; done
    exec /bin/sh -c "$command"
  `, { mode: 0o700 });
  process.env.PATH = `${home}:${path}`;
  const server = await startServer({ home, app, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); process.env.PATH = path; });
  const run = { id: 'abcd1234', started: 10, state: 'running' } as const, child = { ...run, id: 'child', parentId: run.id };
  writeRun(dir, { ...run, machine: 'lab', sessionFile: undefined });
  writeRun(dir, { ...child, machine: 'lab', sessionFile: undefined });
  writeRun(dir, { ...run, id: 'other', machine: 'dev', sessionFile: undefined });
  const picture = Buffer.alloc(256 * 1024, 0xff);
  const chat = [{ role: 'user', content: 'Long memory view' }, { role: 'toolResult', content: [{ type: 'image', mimeType: 'image/png', data: picture.toString('base64') }] } ];
  writeRun(worker('lab'), { ...run, task: 'Read the chart' }, chat);
  writeRun(worker('lab'), child, [{ role: 'assistant', content: 'In progress' }]);
  writeRun(worker('dev'), { ...run, id: 'other' }, [{ role: 'assistant', content: 'Dev' }]);
  const agent = { profile, id: run.id }, read = () => client.request('agent', agent);
  const image = () => fetch(new URL(`/images/${profile}/${run.id}/0?token=${new URL(server.page).hash.slice(1)}`, server.page));
  // No transport exists yet. A sleeping machine is not evidence of an outage.
  assert.equal((await client.request('agents', { profile })).agents.find(a => a.id === run.id)?.offline, false);
  const first = await read();
  assert.deepEqual(first.messages, [{ role: 'user', content: 'Read the chart' }, { role: 'toolResult', content: [{ type: 'image', ref: `${run.id}/0` }] }]);
  const result = await image();
  assert.equal(result.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), picture);
  const message = { role: 'assistant', content: '📈'.repeat(50_000) };
  appendFileSync(join(worker('lab'), 'runs', `${run.id}.jsonl`), JSON.stringify({ type: 'message', message }) + '\n');
  assert.deepEqual(await client.request('agent', { ...agent, after: first.total }), { total: 3, messages: [message] });
  assert.deepEqual((await client.request('agent', { profile, id: child.id })).messages, [{ role: 'assistant', content: 'In progress' }]);
  assert.deepEqual((await client.request('agent', { profile, id: 'other' })).messages, [{ role: 'assistant', content: 'Dev' }]);
  assert.deepEqual((await client.request('agents', { profile, under: run.id })).agents.map(a => [a.id, a.machine, a.offline]), [['child', 'lab', false]]);

  writeRun(dir, { ...run, state: 'completed', task: 'Read the chart', machine: 'lab' }, [...chat, message]);
  await client.request('enableMachine', { id: 'lab', profile, enabled: false });
  assert.equal((await read()).total, 3);
  assert.deepEqual(Buffer.from(await (await image()).arrayBuffer()), picture);
  writeRun(dir, { ...child, machine: 'lab', sessionFile: undefined, state: 'completed', report: 'Done' });
  assert.deepEqual(await client.request('agent', { profile, id: child.id, after: 1 }), { total: 1, messages: [], report: 'Done' });
  assert.equal((await client.request('agents', { profile })).agents.find(a => a.id === child.id)?.offline, true);
  await assert.rejects(client.request('stopAgent', agent), /not enabled/);
  assert.equal(readFileSync(join(account, 'count'), 'utf8'), 'connected\nconnected\n');
});

test('Home handles remote agent controls even after the local Pi closes', async t => {
  const home = temporaryHome(), profile = 'work', dir = createProfile(home, profile), app = join(home, 'app');
  const server = await startServer({ home, app, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  const id = 'worker', agent = { profile, id };
  writeRun(dir, { id, machine: 'lab', state: 'running', started: 10 });
  await client.request('addMachine', { id: 'lab', host: 'lab', profiles: [profile] });
  const state = async () => (await client.request('agents', { profile })).agents.map(a => a.state);
  const window = `${profile}/main`;
  await client.request('commands', { window });
  await client.request('close', { window });
  await client.request('interruptAgent', agent);
  assert.deepEqual(await state(), ['paused']);
  assert.deepEqual(await client.request('tellAgent', { ...agent, text: 'Follow the logs.' }), { resumed: false });
  assert.deepEqual((await client.request('agent', agent)).queued, ['Follow the logs.']);
  await client.request('stopAgent', agent);
  assert.deepEqual(await state(), ['stopped']);
  assert.deepEqual(await client.request('tellAgent', { ...agent, text: 'Another run.' }), { resumed: true });
  assert.deepEqual(await state(), ['running']);
});
