import assert from 'node:assert/strict';
import { appendFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { connect } from '../src/client.ts';
import { startServer } from '../src/server/server.ts';
// pi-optchat's own lock, which only Pi takes: here it stands for a Pi that has the profile open.
import { describeOwner, lockProfile } from 'pi-optchat/files';
import { createProfile, temporaryHome, writeRun } from './support.ts';

const home = temporaryHome();
const pi = { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] };
const user = (text: string, timestamp: number) => ({ role: 'user', content: [{ type: 'text', text }], timestamp });
const calls = (timestamp: number, ...commands: string[]) => ({ role: 'assistant', timestamp, stopReason: 'toolUse',
  content: [{ type: 'text', text: 'On it.' }, ...commands.map(command => ({ type: 'toolCall', id: command, name: 'bash', arguments: { command } }))] });
const result = (command: string, timestamp: number, content: object[] = [{ type: 'text', text: 'ok' }]) => ({ role: 'toolResult', toolCallId: command, toolName: 'bash', content, timestamp });

test('a profile\'s agents are read from its files: who works on what now, and what the others reported', { timeout: 30_000 }, async t => {
  const directory = createProfile(home, 'work');
  const server = await startServer({ home, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  assert.deepEqual(await client.request('agents', { profile: 'work' }), { agents: [], more: 0 });

  const view = '<chat>\n0+1|user: a long view of the profile\'s memory\n</chat>\n\nYour task:\nRun the tests.';
  writeRun(directory, { id: 'aaaaaaaa', state: 'running', started: 3000, title: 'Run the tests', task: 'Run the tests.' },
    [{ role: 'system', content: '', timestamp: 3000 }, user(view, 3000), calls(3001, 'npm test', 'npm run check'), result('npm test', 3002)]);
  writeRun(directory, { id: 'bbbbbbbb', state: 'completed', started: 2000, ended: 2500, parentId: 'aaaaaaaa', report: '\nAll green.\n\nNothing else to say.' });
  writeRun(directory, { id: 'cccccccc', state: 'failed', started: 1000, ended: 1500, report: 'Launch failed: no such model' });
  // A connected window is a run to pi-optchat, and a window here.
  writeRun(directory, { id: 'dddddddd', state: 'running', started: 4000, connected: true, window: { pid: process.pid } });

  // No Pi has the profile: an agent saved as working was cut off with its Pi.
  const cut = await client.request('agents', { profile: 'work' });
  assert.deepEqual(cut.agents.map(agent => [agent.id, agent.state, agent.doing]), [['aaaaaaaa', 'interrupted', []], ['bbbbbbbb', 'completed', []], ['cccccccc', 'failed', []]]);

  // With a Pi on the profile, the app's or one in a terminal, it is at work: on the call that has no result yet.
  const unlock = await lockProfile(directory, describeOwner({ profile: 'work', pid: 4242, host: 'a-terminal', cwd: '/somewhere' }));
  t.after(() => unlock().catch(() => {}));
  assert.deepEqual(await client.request('agents', { profile: 'work', limit: 1 }), {
    agents: [
      { id: 'aaaaaaaa', title: 'Run the tests', task: 'Run the tests.', model: 'anthropic/claude-haiku-5-5', state: 'running', started: 3000, doing: [{ name: 'bash', args: { command: 'npm run check' } }] },
      { id: 'bbbbbbbb', task: 'Look into it.', model: 'anthropic/claude-haiku-5-5', state: 'completed', started: 2000, ended: 2500, parent: 'aaaaaaaa', doing: [], headline: 'All green.' },
    ],
    more: 1,
  });

  // Its chat: the task without the view it was sent under, no system prompt, and an image named but not carried.
  const chat = await client.request('agent', { profile: 'work', id: 'aaaaaaaa' });
  assert.deepEqual(chat, { total: 3, messages: [{ role: 'user', content: 'Run the tests.', timestamp: 3000 }, calls(3001, 'npm test', 'npm run check'), result('npm test', 3002)] });
  // Pi appends as each message ends, a line that is still being written among them: what is whole is read, from where the page is.
  const file = join(directory, 'runs', 'aaaaaaaa.jsonl'), picture = [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }];
  appendFileSync(file, `${JSON.stringify({ type: 'message', message: result('npm run check', 3003, picture) })}\n{"type":"message","message":{"role":"assis`);
  assert.deepEqual(await client.request('agent', { profile: 'work', id: 'aaaaaaaa', after: chat.total }), { total: 4, messages: [result('npm run check', 3003, [{ type: 'image', ref: 'aaaaaaaa/0' }])] });
  assert.deepEqual((await client.request('agents', { profile: 'work' })).agents[0].doing, []);

  assert.deepEqual(await client.request('agent', { profile: 'work', id: 'cccccccc' }), { total: 0, messages: [], report: 'Launch failed: no such model', ended: 1500 });
  // A connected window is no agent, and one whose record is gone has no chat: a report in the chat can still name it.
  for (const id of ['dddddddd', 'eeeeeeee']) assert.deepEqual(await client.request('agent', { profile: 'work', id }), { total: 0, messages: [] });
  await assert.rejects(client.request('agents', { profile: 'nobody' }), /No profile named nobody\./);
});

test('closing the local Pi interrupts only local agents and offers only those for Resume', async t => {
  const home = temporaryHome(), profile = 'mixed', directory = createProfile(home, profile);
  writeRun(directory, { id: 'local', state: 'running', started: 3000 });
  writeRun(directory, { id: 'remote', state: 'running', started: 2000, machine: 'lab' });
  writeRun(directory, { id: 'parent', state: 'waiting', started: 1000, machine: 'lab' });
  const server = await startServer({ home, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });

  const { agents } = await client.request('agents', { profile });
  assert.deepEqual(agents.map(({ id, state, machine }) => [id, state, machine]), [
    ['remote', 'running', 'lab'], ['parent', 'waiting', 'lab'], ['local', 'interrupted', undefined],
  ]);
  assert.deepEqual(await client.request('cutOff', {}), { profiles: [{ profile, agents: [{ id: 'local', started: 3000 }] }] });
});

test('a tool result carries references; opening one reads only that picture from the saved session', async t => {
  const directory = createProfile(home, 'pictures'), id = 'abcd1234';
  const first = Buffer.alloc(1024 * 1024, 0xff), second = Buffer.from('second');
  const image = (bytes: Buffer, mimeType: string) => ({ type: 'image', data: bytes.toString('base64'), mimeType });
  writeRun(directory, { id, state: 'completed', started: 1 }, [user('View and task', 1), calls(2, 'capture'), result('capture', 3, [
    { type: 'text', text: '📷 Før' }, image(first, 'image/png'), { type: 'text', text: 'Etter' }, image(second, 'image/webp'),
  ])]);
  const server = await startServer({ home, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  const chat = await client.request('agent', { profile: 'pictures', id });
  assert.ok(JSON.stringify(chat).length < 1024);
  const get = (index: number, token = new URL(server.page).hash.slice(1)) => fetch(new URL(`/images/pictures/${id}/${index}?token=${token}`, server.page));
  assert.equal((await get(0, '')).status, 404);
  assert.equal((await get(2)).status, 404);
  const file = join(directory, 'runs', `${id}.jsonl`);
  appendFileSync(file, '{"type":"message"'); // A later message is still being written.
  const picture = await get(1);
  assert.equal(picture.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()), second);
  assert.deepEqual(Buffer.from(await (await get(0)).arrayBuffer()), first);
  unlinkSync(file);
  assert.equal((await get(1)).status, 404);
});

test('a connected window whose handoff the main chat\'s Pi is writing is said to be handing off, while a Pi has the profile', { timeout: 30_000 }, async t => {
  const directory = createProfile(home, 'handing');
  const server = await startServer({ home, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  // Its conversation ended and the handoff is not in the main chat yet; another's is, and one window is still open.
  writeRun(directory, { id: 'aaaaaaaa', state: 'interrupted', started: 1000, ended: 2000, task: 'Fix the badge', connected: true, handoff: { reason: 'owner-stopped' } });
  writeRun(directory, { id: 'bbbbbbbb', state: 'completed', started: 1000, ended: 1500, connected: true, handoff: { reason: 'complete', delivered: true } });
  writeRun(directory, { id: 'cccccccc', state: 'running', started: 3000, connected: true, window: { pid: process.pid } });
  // No Pi has the profile: none is writing it, and a spinner would never end.
  assert.deepEqual(await client.request('agents', { profile: 'handing' }), { agents: [], more: 0 });
  const unlock = await lockProfile(directory, describeOwner({ profile: 'handing', pid: 4242, host: 'a-terminal', cwd: '/somewhere' }));
  t.after(() => unlock().catch(() => {}));
  assert.deepEqual(await client.request('agents', { profile: 'handing' }), { agents: [], more: 0, handing: [{ id: 'aaaaaaaa', task: 'Fix the badge' }] });
});

test('a connected window\'s agents are those its conversation started, and theirs, counted apart from the main chat\'s', { timeout: 30_000 }, async t => {
  const directory = createProfile(home, 'windowed');
  const server = await startServer({ home, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  // The window's conversation, its agent, that one's own agent, an agent of the main chat, and another window's handoff.
  writeRun(directory, { id: 'wwwwwwww', state: 'running', started: 1000, connected: true, window: { pid: process.pid } });
  writeRun(directory, { id: 'aaaaaaaa', state: 'completed', started: 2000, ended: 2500, parentId: 'wwwwwwww' });
  writeRun(directory, { id: 'bbbbbbbb', state: 'completed', started: 2100, ended: 2400, parentId: 'aaaaaaaa' });
  writeRun(directory, { id: 'cccccccc', state: 'completed', started: 3000, ended: 3500 });
  writeRun(directory, { id: 'dddddddd', state: 'interrupted', started: 1000, ended: 2000, connected: true, handoff: { reason: 'owner-stopped' } });
  const unlock = await lockProfile(directory, describeOwner({ profile: 'windowed', pid: 4242, host: 'a-terminal', cwd: '/somewhere' }));
  t.after(() => unlock().catch(() => {}));
  const ids = (list: { agents: { id: string }[] }) => list.agents.map(agent => agent.id);
  const window = await client.request('agents', { profile: 'windowed', under: 'wwwwwwww', limit: 1 });
  // What a window's list leaves out is its own: the main chat's agents are not among them, and the handoffs are the profile's list's.
  assert.deepEqual([ids(window), window.more, window.handing], [['bbbbbbbb'], 1, undefined]);
  assert.deepEqual(ids(await client.request('agents', { profile: 'windowed', under: 'wwwwwwww' })), ['bbbbbbbb', 'aaaaaaaa']);
  assert.deepEqual(ids(await client.request('agents', { profile: 'windowed', under: 'nobody' })), []);
  // The profile's list has them all.
  const all = await client.request('agents', { profile: 'windowed' });
  assert.deepEqual([ids(all), all.handing], [['cccccccc', 'bbbbbbbb', 'aaaaaaaa'], [{ id: 'dddddddd', task: 'Look into it.' }]]);
});

test('an agent is told, interrupted, stopped and resumed through the Pi that has its profile open', { timeout: 30_000 }, async t => {
  const directory = createProfile(home, 'crew');
  const server = await startServer({ home, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  writeRun(directory, { id: 'aaaaaaaa', state: 'running', started: 3000, computer: true });
  writeRun(directory, { id: 'bbbbbbbb', state: 'completed', started: 2000, ended: 2500, report: 'Done.' });
  writeRun(directory, { id: 'cccccccc', state: 'completed', started: 2100, ended: 2400, parentId: 'bbbbbbbb' });
  const agent = (id: string) => ({ profile: 'crew', id });
  const states = async () => Object.fromEntries((await client.request('agents', { profile: 'crew' })).agents.map(({ id, state }) => [id, state]));

  // No Pi has the profile, so there is no agent to reach: pi-optchat says so, and nothing is started to interrupt or stop one.
  await assert.rejects(client.request('stopAgent', agent('aaaaaaaa')), /No running OptChat session on this profile accepts connections/);
  assert.deepEqual((await client.request('windows', {})).windows, []);
  assert.equal(await server.working(), 0, 'a run saved as working, in a profile no Pi has open: stopping the server stops nothing');
  // A message is worth a Pi: the main window's is started. An agent that has ended is resumed with it, and one at work is
  // told, which it keeps until it reads it: you do not choose between the two.
  assert.deepEqual(await client.request('tellAgent', { ...agent('bbbbbbbb'), text: 'And the Windows run?' }), { resumed: true });
  assert.partialDeepStrictEqual((await client.request('windows', {})).windows, [{ id: 'crew/main', status: 'idle' }]);
  assert.deepEqual(await client.request('tellAgent', { ...agent('aaaaaaaa'), text: 'Skip the slow test.' }), { resumed: false });
  assert.deepEqual(await states(), { aaaaaaaa: 'running', bbbbbbbb: 'running', cccccccc: 'completed' });
  // The main chat is not in a run, but its two agents are: that is what a quit would cut short.
  assert.equal(await server.working(), 2);
  assert.equal(await server.keepAwake(), 'display');
  assert.equal((await client.request('agents', { profile: 'crew' })).agents.find(agent => agent.id === 'aaaaaaaa')?.computer, true);
  assert.deepEqual((await client.request('agent', agent('aaaaaaaa'))).queued, ['Skip the slow test.']);

  // pi-optchat refuses in its own words, which are the answer: an agent's own agent is resumed by that agent alone.
  await assert.rejects(client.request('tellAgent', { ...agent('cccccccc'), text: 'Go on.' }), /^Error: Only cccccccc's parent bbbbbbbb can resume it, and that parent is no longer running\./);
  await assert.rejects(client.request('stopAgent', agent('eeeeeeee')), /^Error: No subagent eeeeeeee in this profile$/);

  // Interrupted, it goes on with what it was told, which it has read by then; with nothing to go on with, it waits.
  assert.deepEqual(await client.request('interruptAgent', agent('aaaaaaaa')), {});
  assert.deepEqual([(await states()).aaaaaaaa, (await client.request('agent', agent('aaaaaaaa'))).queued], ['running', undefined]);
  assert.deepEqual(await client.request('interruptAgent', agent('aaaaaaaa')), {});
  assert.deepEqual(await client.request('stopAgent', agent('bbbbbbbb')), {});
  assert.deepEqual(await states(), { aaaaaaaa: 'paused', bbbbbbbb: 'stopped', cccccccc: 'completed' });
  writeRun(directory, { id: 'dddddddd', machine: 'lab', state: 'running', started: 4000, computer: true });
  assert.equal(await server.keepAwake(), false, 'neither the paused local agent nor a running remote desktop holds the display');
  assert.equal(await server.working(), 0, 'an agent that is paused is not at work');
  assert.equal((await client.request('agent', agent('bbbbbbbb'))).report, 'Stopped by the user.');
});

test('the agents a close or crash of their Pi cut off are found in every profile, and resumed in one through its Pi when asked', { timeout: 30_000 }, async t => {
  const home = temporaryHome();
  // Pi crashed: its records still say working, and no Pi has the profile. Its paused agent and an agent's own agent are not counted.
  const crashed = createProfile(home, 'crashed');
  writeRun(crashed, { id: 'aaaaaaaa', state: 'running', started: 3000 });
  writeRun(crashed, { id: 'aaaaaaab', state: 'waiting', started: 3100 });
  writeRun(crashed, { id: 'aaaaaaac', state: 'running', started: 3200, parentId: 'aaaaaaaa', depth: 2 });
  writeRun(crashed, { id: 'aaaaaaad', state: 'paused', started: 3300 });
  // Desktop work needs an explicit message, whether still marked running or already recovered.
  writeRun(crashed, { id: 'aaaaaaae', state: 'running', started: 3400, computer: true });
  writeRun(createProfile(home, 'desktop'), { id: 'dddddddd', state: 'interrupted', started: 1000, cutOff: true, computer: true });
  // Pi closed, or opened the profile again since: pi-optchat marked them.
  const quit = createProfile(home, 'quit');
  writeRun(quit, { id: 'bbbbbbbb', state: 'interrupted', started: 2000, ended: 2500, cutOff: true });
  writeRun(quit, { id: 'bbbbbbbc', state: 'interrupted', started: 1000, ended: 1500 });
  writeRun(createProfile(home, 'calm'), { id: 'cccccccc', state: 'completed', started: 1000, ended: 1500 });
  const server = await startServer({ home, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });

  assert.deepEqual(await client.request('cutOff', {}), { profiles: [
    { profile: 'crashed', agents: [{ id: 'aaaaaaaa', started: 3000 }, { id: 'aaaaaaab', started: 3100 }] },
    { profile: 'quit', agents: [{ id: 'bbbbbbbb', started: 2000 }] },
  ] });
  assert.deepEqual((await client.request('windows', {})).windows, [], 'finding them starts no Pi');

  // Resuming them is worth a Pi: the profile's is started, and the agent goes on. The other profile is left as it was.
  assert.deepEqual(await client.request('resumeAgents', { profile: 'quit' }), {});
  assert.partialDeepStrictEqual((await client.request('windows', {})).windows, [{ id: 'quit/main', status: 'idle' }]);
  assert.deepEqual((await client.request('agents', { profile: 'quit' })).agents.map(({ id, state }) => [id, state]), [['bbbbbbbb', 'running'], ['bbbbbbbc', 'interrupted']]);
  assert.deepEqual((await client.request('cutOff', {})).profiles.map(cut => cut.profile), ['crashed']);

  // With a Pi on the profile, one saved as working is at work: nothing was cut off.
  const unlock = await lockProfile(crashed, describeOwner({ profile: 'crashed', pid: 4242, host: 'a-terminal', cwd: '/somewhere' }));
  t.after(() => unlock().catch(() => {}));
  assert.deepEqual(await client.request('cutOff', {}), { profiles: [] });
});

test('AgentSessions tails appended bytes across partial lines and resets cleanly when a session file shrinks or is replaced', async t => {
  const home = temporaryHome(), directory = createProfile(home, 'tail'), id = 'tail1234';
  const server = await startServer({ home, cwd: home, pi }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  const first = Buffer.from('first-picture'), second = Buffer.from('second-picture');
  writeRun(directory, { id, state: 'running', started: 1, task: 'Tail task' }, [user('long view', 1)]);
  const file = join(directory, 'runs', `${id}.jsonl`);
  assert.deepEqual((await client.request('agent', { profile: 'tail', id })).messages, [{ role: 'user', content: 'Tail task', timestamp: 1 }]);

  // Partial JSON line with no LF yet, then completed together with a toolResult carrying a picture.
  const part = JSON.stringify({ type: 'message', message: calls(2, 'snap') });
  appendFileSync(file, part.slice(0, 20));
  assert.deepEqual(await client.request('agent', { profile: 'tail', id, after: 1 }), { total: 1, messages: [] });
  appendFileSync(file, part.slice(20) + '\n' + JSON.stringify({ type: 'message', message: result('snap', 3, [{ type: 'image', data: first.toString('base64'), mimeType: 'image/png' }]) }) + '\n');
  const appended = await client.request('agent', { profile: 'tail', id, after: 1 });
  assert.equal(appended.total, 3);
  assert.deepEqual(appended.messages[1], result('snap', 3, [{ type: 'image', ref: `${id}/0` }]));
  const token = new URL(server.page).hash.slice(1);
  const img = (index: number) => fetch(new URL(`/images/tail/${id}/${index}?token=${token}`, server.page));
  assert.deepEqual(Buffer.from(await (await img(0)).arrayBuffer()), first);

  // Truncating/rewriting the session file resets cached messages and image offsets.
  writeFileSync(file, [
    JSON.stringify({ type: 'message', message: user('view 2', 10) }),
    JSON.stringify({ type: 'message', message: result('snap', 11, [{ type: 'image', data: second.toString('base64'), mimeType: 'image/webp' }]) }),
  ].join('\n') + '\n');
  const reset = await client.request('agent', { profile: 'tail', id });
  assert.equal(reset.total, 2);
  assert.deepEqual(Buffer.from(await (await img(0)).arrayBuffer()), second);

  // Same-inode in-place rewrite that grows larger than the previous size must also reset, never retaining old messages.
  const before = statSync(file);
  const third = Buffer.from('third-picture-after-growing-rewrite');
  const header = JSON.stringify({ type: 'session', version: 3, id, cwd: '/workspace/project/with/a/long/identical/prefix' });
  writeFileSync(file, [
    header,
    JSON.stringify({ type: 'message', message: user('view 3 with a much longer rewritten first line to exceed previous size', 20) }),
    JSON.stringify({ type: 'message', message: { role: 'assistant', content: 'Rewritten reply ' + 'z'.repeat(200), timestamp: 21 } }),
    JSON.stringify({ type: 'message', message: result('snap', 22, [{ type: 'image', data: third.toString('base64'), mimeType: 'image/png' }]) }),
  ].join('\n') + '\n');
  const after = statSync(file);
  assert.equal(after.ino, before.ino);
  assert.ok(after.size > before.size);
  const rewritten = await client.request('agent', { profile: 'tail', id });
  assert.equal(rewritten.total, 3);
  assert.equal((rewritten.messages[1] as { content: string }).content.startsWith('Rewritten reply '), true);
  assert.deepEqual(Buffer.from(await (await img(0)).arrayBuffer()), third);

  // Same-inode growing rewrite keeping the exact same >64-byte header prefix (catches tail-anchor mismatch).
  const beforeTail = statSync(file);
  const fourth = Buffer.from('fourth-picture-same-header-prefix');
  writeFileSync(file, [
    header,
    JSON.stringify({ type: 'message', message: user('view 4 same prefix', 30) }),
    JSON.stringify({ type: 'message', message: { role: 'assistant', content: 'Updated reply ' + 'w'.repeat(400), timestamp: 31 } }),
    JSON.stringify({ type: 'message', message: result('snap', 32, [{ type: 'image', data: fourth.toString('base64'), mimeType: 'image/png' }]) }),
  ].join('\n') + '\n');
  const afterTail = statSync(file);
  assert.equal(afterTail.ino, beforeTail.ino);
  assert.ok(afterTail.size > beforeTail.size);
  const rewrittenTail = await client.request('agent', { profile: 'tail', id });
  assert.equal(rewrittenTail.total, 3);
  assert.equal((rewrittenTail.messages[1] as { content: string }).content.startsWith('Updated reply '), true);
  assert.deepEqual(Buffer.from(await (await img(0)).arrayBuffer()), fourth);

  // Metadata updates and deletions are immediately visible in the list.
  writeRun(directory, { id, state: 'completed', started: 1, ended: 20, task: 'Tail task', report: 'Finished.' });
  assert.partialDeepStrictEqual((await client.request('agents', { profile: 'tail' })).agents, [{ id, state: 'completed', headline: 'Finished.' }]);
  unlinkSync(join(directory, 'runs', `${id}.optchat.json`));
  assert.deepEqual((await client.request('agents', { profile: 'tail' })).agents, []);
});
