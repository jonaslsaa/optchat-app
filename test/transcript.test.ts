import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatWindowOpened } from 'pi-optchat/core';
import { cite, citing, whole } from '../src/ui/cite.ts';
import type { Message, PiRecord } from '../src/protocol.ts';
import { act, agentOpened, appended, apply, chat, closed, copied, failure, idle, logged, lookedBack, merged, news, openedWindow, paced, parts, plainly, quiet, quoting, recalled, reported, replay, spoken, stopped, thinking, thoughtLine, took, wanted, without, worked, LAG, type Item, type Names, type PiMessage, type Tool } from '../src/ui/transcript.ts';

const T = Date.UTC(2026, 0, 1), at = (seconds: number) => new Date(T + seconds * 1000).toISOString();
const user = (seconds: number, text: string): PiMessage => ({ role: 'user', timestamp: T + seconds * 1000, content: [{ type: 'text', text }] });
const reply = (seconds: number, ...content: object[]): PiMessage => ({ role: 'assistant', timestamp: T + seconds * 1000, content, stopReason: 'stop' });
const text = (text: string) => ({ type: 'text', text }), bash = (id: string, command: string) => ({ type: 'toolCall', id, name: 'bash', arguments: { command } });
const result = (seconds: number, output: string): PiMessage => ({ role: 'toolResult', timestamp: T + seconds * 1000, toolName: 'bash', content: [{ type: 'text', text: output }] });
const ended = (message: PiMessage): PiRecord => ({ type: 'message_end', message });
const update = (assistantMessageEvent: object): PiRecord => ({ type: 'message_update', assistantMessageEvent });
const run = (...records: PiRecord[]) => records.reduce((live, record, index) => apply(live, record, index + 1), idle());
const shown = (items: Item[]) => items.map(item => [item.key, item.kind, item.text]);
const entry = (i: number, kind: Message['kind'], seconds: number, text: string): Message => ({ i, kind, date: at(seconds), text });

test('a reply is the same items under the same keys while it streams, when it has ended, and once it is in the log', () => {
  // The log has 40 entries already; what the run says is numbered on from there, as the log will number it.
  const earlier = logged([entry(38, 'user', -9, 'hello'), entry(39, 'talk', -8, 'Hello.')]);
  const asked = [{ type: 'agent_start' }, ended(user(1, 'list the files'))];
  const streaming = run(...asked, { type: 'message_start', message: reply(2) },
    update({ type: 'text_start', contentIndex: 0 }), update({ type: 'text_delta', contentIndex: 0, delta: 'Loo' }), update({ type: 'text_delta', contentIndex: 0, delta: 'king' }),
    update({ type: 'toolcall_start', contentIndex: 1, id: 'c1', toolName: 'bash' }));
  assert.deepEqual(chat(earlier, streaming).slice(2).map(item => [item.key, item.kind, item.text, item.streaming]), [
    [40, 'user', 'list the files', undefined], [41, 'talk', 'Looking', true], [42, 'tool', 'bash {}', true],
  ]);

  const messages = [reply(2, text('Looking'), bash('c1', 'ls')), result(3, 'a.ts\nb.ts'), reply(4, text('Two files.'))];
  const done = run(...asked, ...messages.map(ended), { type: 'agent_settled' });
  const whole = [[40, 'user', 'list the files'], [41, 'talk', 'Looking'], [42, 'tool', 'bash {"command":"ls"}'], [43, 'echo', 'bash: a.ts\nb.ts'], [44, 'talk', 'Two files.']];
  assert.deepEqual(shown(chat(earlier, done)).slice(2), whole);

  // pi-optchat logs the run as it goes: whatever the log has is shown from the log, and the rest from the run, once each.
  const log = [entry(40, 'user', 1, 'list the files'), entry(41, 'talk', 2, 'Looking'), entry(42, 'tool', 2, 'bash {"command":"ls"}'), entry(43, 'echo', 3, 'bash: a.ts\nb.ts'), entry(44, 'talk', 4, 'Two files.')];
  for (const length of [0, 1, 3, 4, 5]) assert.deepEqual(shown(chat([...earlier, ...logged(log.slice(0, length))], done)).slice(2), whole, `${length} entries logged`);
  // The log does not name a tool call, and what a running call has printed goes by its name: the run gives the logged call its name.
  const calling = run(...asked, ended(messages[0]), { type: 'tool_execution_update', toolCallId: 'c1', partialResult: { content: [text('a.ts')] } });
  assert.deepEqual(chat(logged(log.slice(0, 3)), calling).map(item => item.call), [undefined, undefined, 'c1']);
  assert.deepEqual(calling.tools, { c1: 'a.ts' });
  // A connected window's conversation is not in the log: its items are numbered by their place in it.
  assert.deepEqual(shown(chat(spoken([user(1, 'list the files'), messages[0]]), done)), whole.map(([key, ...rest]) => [Number(key) - 40, ...rest]));
});

test('a turn as real Pi writes it in RPC mode shows while it streams: text as it grows, a tool call by name before its arguments', () => {
  // test/pi-turn.jsonl is Pi 1.5.2's own output for one turn with a tool call, without its token counts and system prompt.
  const records: PiRecord[] = readFileSync(join(import.meta.dirname, 'pi-turn.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const seen: string[] = [];
  let live = idle();
  for (const [index, record] of records.entries()) {
    live = apply(live, record, index + 1);
    const last = chat([], live).at(-1), line = last && `${last.kind}${last.streaming ? ' (streaming)' : ''}: ${last.text}`;
    if (line && line !== seen.at(-1)) seen.push(line);
  }
  assert.deepEqual(seen, [
    'user: Use the bash tool to run: echo hi. Then reply with: done counting to five, one two three four five.',
    'talk (streaming): I\'ll run the command',
    'talk (streaming): I\'ll run the command first.',
    'tool (streaming): bash {}',
    'tool (streaming): bash {"…":"{\\"command\\": \\"echo"}',
    'tool (streaming): bash {"…":"{\\"command\\": \\"echo hi"}',
    'tool (streaming): bash {"…":"{\\"command\\": \\"echo hi\\", \\"timeout\\": null"}',
    'tool (streaming): bash {"command":"echo hi","timeout":null}',
    'tool: bash {"command":"echo hi","timeout":null}',
    'echo: bash: hi\n',
    'talk (streaming): done counting to five, one two',
    'talk (streaming): done counting to five, one two three four five.',
    'talk: done counting to five, one two three four five.',
  ]);
  assert.equal(live.running, false);
});

test('a client that connects late gets the state of one that saw every record', () => {
  const status = { type: 'extension_ui_request', method: 'setStatus', statusKey: 'optchat', statusText: 'OptChat: work · 3 messages' };
  const answered = { type: 'extension_ui_request', id: 'd0', method: 'confirm', title: 'Sure?' }, asked = { type: 'extension_ui_request', id: 'd1', method: 'confirm', title: 'Go on?' };
  // Pi started and set its status, an earlier run came and went, and the latest run asked twice; the first was answered.
  const earlier = [status, { type: 'agent_start' }, ended(user(1, 'hi')), { type: 'agent_settled' }];
  const latest = [{ type: 'agent_start' }, answered, ended(user(2, 'hello')), asked, { type: 'queue_update', steering: ['and this'], followUp: [] }];
  const there = without(run(...earlier, ...latest), 'd0');

  // The server keeps the latest run's records, and apart from them what stands now: the status, and the dialog still open.
  const kept = latest.map((record, index) => ({ seq: earlier.length + index + 1, record }));
  const late = replay({ ui: [status, asked], records: kept }, there.seq);
  assert.deepEqual(late, there);
  assert.deepEqual([late.running, late.dialogs, late.queued.steering], [true, [asked], ['and this']]);
  // Its Pi died in the run: what it said stays, and nothing runs or is asked any more.
  assert.partialDeepStrictEqual(stopped(late), { seq: there.seq, running: false, dialogs: [], messages: [user(2, 'hello')] });
});

test('the chat is drawn in parts: your message with its images, a report by its agent, and a reply as its work and then its answer', () => {
  const items = chat(logged([entry(0, 'note', 0, 'Prefers short answers.'), entry(1, 'user', 0, 'look at this [image 0123456789abcdef]'), entry(2, 'work', 0, '[1a2b3c4d] **Done.** All green.'), entry(3, 'work', 0, 'A report without a name')]), run({ type: 'agent_start' },
    ended(user(1, 'check both')),
    ended(reply(2, text('On it.'), bash('c1', 'one'), bash('c2', 'two'))), ended(result(3, 'first')), ended(result(4, 'Error: no such file')),
    ended(reply(5, text('One failed.'))),
    ended(user(6, 'and again')),
    ended({ ...reply(7, bash('c3', 'three')), stopReason: 'aborted' }),
  ));
  assert.deepEqual(parts(items).map(({ items: _, ...part }) => part), [
    { key: 0, type: 'note', text: 'Prefers short answers.' },
    { key: 1, type: 'user', date: at(0), text: 'look at this', skills: [], cites: [], images: ['0123456789abcdef'] },
    { key: 2, type: 'work', date: at(0), reports: [{ agent: '1a2b3c4d', body: '**Done.** All green.' }] },
    { key: 3, type: 'work', date: at(0), reports: [{ body: 'A report without a name' }] },
    { key: 4, type: 'user', date: at(1), text: 'check both', skills: [], cites: [], images: [] },
    {
      key: 5, type: 'reply', from: at(2), to: at(5), stopped: false, answer: { text: 'One failed.', said: [items[10]] },
      steps: [
        { key: 5, type: 'talk', text: 'On it.' },
        { key: 6, type: 'tool', name: 'bash', args: { command: 'one' }, call: 'c1', output: 'first', failed: false, date: at(2) },
        { key: 7, type: 'tool', name: 'bash', args: { command: 'two' }, call: 'c2', output: 'Error: no such file', failed: true, date: at(2) },
      ],
    },
    { key: 11, type: 'user', date: at(6), text: 'and again', skills: [], cites: [], images: [] },
    {
      key: 12, type: 'reply', from: at(7), to: at(7), stopped: true,
      steps: [{ key: 12, type: 'tool', name: 'bash', args: { command: 'three' }, call: 'c3', failed: false, date: at(7) }, { key: 13, type: 'fault', text: 'Agent aborted: No further details' }],
    },
  ]);
});

test('a tool call shows the pictures its result has, live or from the log, without their names in what it printed', () => {
  const picture = { type: 'image', data: 'aGk=', mimeType: 'image/png' }, read = { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'shot.png' } };
  const tool = (items: Item[]) => parts(items).flatMap(part => part.type === 'reply' ? part.steps : []).find(step => step.type === 'tool');
  // What it printed is kept as it was, a bare [image] too: only the names of the pictures it draws are taken out.
  const live = spoken([reply(1, read), { role: 'toolResult', timestamp: T + 2000, toolName: 'read', content: [text('Read image file [image/png], not [image]'), picture] }]);
  assert.partialDeepStrictEqual(tool(live), { output: 'Read image file [image/png], not [image]', images: ['data:image/png;base64,aGk='] });
  const kept = logged([entry(0, 'tool', 1, 'read {"path":"shot.png"}'), entry(1, 'echo', 2, 'read: Read image file [image/png]\n[image 0123456789abcdef]')]);
  assert.partialDeepStrictEqual(tool(kept), { output: 'Read image file [image/png]', images: ['0123456789abcdef'] });
  // A subagent's tool returns a reference into its own session, not the image data.
  const named = spoken([reply(1, read), { role: 'toolResult', timestamp: T + 2000, toolName: 'read', content: [text('Read image file [image/png]'), { type: 'image', ref: 'abcd1234/0' }] }]);
  assert.deepEqual(tool(named), { key: 0, type: 'tool', name: 'read', args: { path: 'shot.png' }, call: 'c1', output: 'Read image file [image/png]', images: ['abcd1234/0'], failed: false, date: at(1) });
});

test('a tool picture can move from live data to a session reference without changing the text', () => {
  const items = (image: object) => spoken([reply(1, bash('c1', 'preview')), {
    ...result(2, ''), content: [text('Preview'), { type: 'image', ...image }],
  }]);
  const live = parts(items({ mimeType: 'image/png', data: 'aGk=' }));
  const saved = parts(items({ ref: 'abcd1234/0' }), live);
  assert.partialDeepStrictEqual(saved, [{ steps: [{ images: ['abcd1234/0'] }] }]);
  assert.equal(parts(items({ ref: 'abcd1234/0' }), saved)[0], saved[0]);
});

test('while a reply streams only its own part is made again, so the chat above it is not drawn again', () => {
  const before = logged([entry(0, 'user', -9, 'hello'), entry(1, 'talk', -8, 'Hello.'), entry(2, 'user', -7, 'more'), entry(3, 'talk', -6, 'More.')]);
  const asked = [{ type: 'agent_start' }, ended(user(1, 'go on')), { type: 'message_start', message: reply(2) }, update({ type: 'text_start', contentIndex: 0 })];
  const first = parts(chat(before, run(...asked, update({ type: 'text_delta', contentIndex: 0, delta: 'So' }))));
  const second = parts(chat(before, run(...asked, update({ type: 'text_delta', contentIndex: 0, delta: 'So far' }))), first);
  assert.deepEqual(second.map((part, index) => part === first[index]), [true, true, true, true, true, false]);
  // The log read again says the same, in new objects: nothing is made again.
  const read = () => logged([entry(0, 'user', -9, 'hello'), entry(1, 'talk', -8, 'Hello.')]), once = parts(read());
  assert.deepEqual(parts(read(), once).map((part, index) => part === once[index]), [true, true]);
  assert.partialDeepStrictEqual(second.at(-1), { type: 'reply', answer: { text: 'So far', streaming: true } });
});

test('pages of the log join by their entries\' numbers, whichever order they arrive in and however they overlap', () => {
  const page = (start: number, total: number) => ({ start, total, messages: Array.from({ length: total - start }, (_, n) => entry(start + n, 'talk', start + n, `message ${start + n}`)) });
  const numbers = (page: ReturnType<typeof merged>) => page.messages.map(entry => entry.i);
  const newest = page(6, 10);
  assert.deepEqual(numbers(merged(newest, page(2, 6))), [2, 3, 4, 5, 6, 7, 8, 9]);
  // The same older page twice, and the newest page again once the log has grown: nothing is doubled.
  assert.deepEqual(numbers(merged(merged(newest, page(2, 6)), page(2, 6))), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(numbers(merged(newest, page(8, 12))), [6, 7, 8, 9, 10, 11]);
  // The log grew by more than a page while nobody read it: what was loaded no longer reaches the newest page, and is let go.
  assert.deepEqual(numbers(merged(newest, page(15, 18))), [15, 16, 17]);
  // Entries 0–5, 10–14 and 16 are imports: neither the gap within a page nor the one between pages is unread.
  const history = merged({ ...page(15, 18), start: 10, messages: [entry(15, 'user', 15, 'hello'), entry(17, 'talk', 17, 'hi')] }, { ...newest, start: 0 });
  assert.deepEqual([history.start, history.total, numbers(history)], [0, 18, [6, 7, 8, 9, 15, 17]]);
});

test('a live turn after imports keeps its log numbers and appears only once as the log catches up', () => {
  const before = entry(2, 'talk', -1, 'earlier'), question = entry(10, 'user', 1, 'hello');
  const live = run(ended(user(1, 'hello')), ended(reply(2, text('hi'))));
  const expected = [[2, 'talk', 'earlier'], [10, 'user', 'hello'], [11, 'talk', 'hi']];
  assert.deepEqual(shown(chat(logged([before]), live, 10)), expected);
  assert.deepEqual(shown(chat(logged([before, question]), live, 11)), expected);
});

test('a report is named by the title its agent was started under, once the chat reaches back to that start', () => {
  const start = [
    entry(0, 'tool', 0, 'spawn {"tasks":[{"title":"Why it flakes","task":"Look."},{"task":"No title."},{"title":"How T3 Code retries","task":"Read."}]}'),
    entry(1, 'echo', 1, 'spawn: Started: 1a2b3c4d, 22222222, 5e6f7a8b. Reports will arrive automatically.'),
  ];
  const reports = [entry(2, 'work', 2, '[5e6f7a8b] Capped at five seconds.'), entry(3, 'work', 3, '[22222222] Done.'), entry(4, 'work', 4, '[1a2b3c4d] A timer.')];
  // The page of the log with the reports is read first, and they go by their agents' numbers.
  const late = parts(logged(reports));
  assert.deepEqual(late.map(part => part.type === 'work' && [part.reports[0].agent, part.reports[0].title]), [['5e6f7a8b', undefined], ['22222222', undefined], ['1a2b3c4d', undefined]]);
  const whole = parts(logged([...start, ...reports]), late);
  assert.deepEqual(whole.slice(1).map(part => part.type === 'work' && part.reports[0].title), ['How T3 Code retries', undefined, 'Why it flakes']);
  // Only the reports that got a title are made again, and none of them a second time.
  assert.deepEqual(whole.slice(1).map((part, at) => part === late[at]), [false, true, false]);
  assert.deepEqual(parts(logged([...start, ...reports]), whole).map((part, at) => part === whole[at]), [true, true, true, true]);
  // pi-optchat writes the title in front of the report itself, and under it a line for the main agent, which is no part of it.
  assert.partialDeepStrictEqual(parts(logged([entry(0, 'work', 0, '[1a2b3c4d · Read the notes] The answer is 42.\n\nFull chat: zoom("1a2b3c4d")')])),
    [{ type: 'work', reports: [{ agent: '1a2b3c4d', title: 'Read the notes', body: 'The answer is 42.' }] }]);
});

test('a connected window you opened is a line of its own, which knows its conversation and when it was handed off', () => {
  const opened = (agent: string, task: string, external = false) => formatWindowOpened({ agent, cwd: '/work/env', task, by: 'user', external });
  const handoff = '[7c41d2e0] Connected conversation completed by user. This describes the conversation ending, not proof that every task succeeded.\nBumped it.\n[7c41d2e0] completed\nFull transcript: /s.jsonl\n\nFull chat: zoom("7c41d2e0")';
  const log = [entry(0, 'work', 0, opened('7c41d2e0', 'Bump it.\n\nThen check the canary.')), entry(1, 'work', 65, opened('029a986e', 'Why does it fire?', true))];
  const before = parts(logged(log));
  assert.partialDeepStrictEqual(before, [{ type: 'window', agent: '7c41d2e0', by: 'user', task: 'Bump it.\n\nThen check the canary.' }, { type: 'window', agent: '029a986e', task: 'Why does it fire?' }]);
  assert.ok(before.every(part => part.type === 'window' && part.ended === undefined));
  // Its handoff, once the chat has it, says when it ended; the handoff itself is a report as any other, and only the line it
  // ends is made again.
  const after = parts(logged([...log, entry(2, 'work', 1080, handoff)]), before);
  assert.partialDeepStrictEqual(after, [{ type: 'window', agent: '7c41d2e0', ended: at(1080) }, {}, { type: 'work', reports: [{ agent: '7c41d2e0' }] }]);
  assert.deepEqual([after[0] === before[0], after[1] === before[1]], [false, true]);
  const [{ body }] = reported(handoff), summary = 'Bumped it.';
  assert.equal(copied(body), summary);
  const interrupted = body.replace('completed by user', 'interrupted (owner-stopped)');
  assert.deepEqual(plainly(interrupted), { handoff: { interrupted: 'owner-stopped' }, text: summary });
  assert.equal(copied(interrupted), `Interrupted.\n\n${summary}`);
  // The window's evidence can include child runs. A transcript mentioned in the summary itself stays put.
  const quoted = 'Full transcript: /example.jsonl\nKeep this one.';
  assert.equal(copied(`${body.replace(summary, quoted)}\n[9b2e4f17] failed · parent 7c41d2e0\nNo transcript available. Run metadata: /child.json\n[ab123456] running\nFull chat: zoom("ab123456")`), quoted);
  // Words that only look like it are a report.
  assert.deepEqual(plainly('Connected conversation completed by user. Or did it?'), { text: 'Connected conversation completed by user. Or did it?' });
  assert.equal(parts(logged([entry(0, 'work', 0, '[1a2b3c4d] User started a connected conversation, it says.')]))[0].type, 'work');
});

test('a subagent update keeps its own words, even when they look like a failure', () => {
  const text = 'Task error: 503. Checking the logs.', [report] = reported(`[ce3d516d · Check the API] Message from subagent (still running): ${text}`);
  assert.deepEqual(plainly(report.body), { update: true, text });
  assert.equal(copied(report.body), text);
  assert.deepEqual(quoting([report], text), [0]);
});

test('the reports of one spawn that arrive together are each one report, without the lines for the main agent', () => {
  // As pi-optchat joins them (its `deliver`): a report of a deleted agent has no line under it, and a report may quote one.
  const report = (head: string, body: string, id?: string) => `[${head}] ${body}${id ? `\n\nFull chat: zoom("${id}")` : ''}`;
  const joined = [
    report('1a2b3c4d · Security review', '**One HIGH.**\n\n- `token.ts:41`', '1a2b3c4d'),
    report('5e6f7a8b', 'Deleted by the user while it was working. The user dropped this task on purpose: do not redo it or delegate it again unless they ask.'),
    report('22222222 · General review', 'It quotes another:\n\n[1a2b3c4d] old words\n\nFull chat: zoom("1a2b3c4d")\n\nand goes on.', '22222222'),
    report('3c3c3c3c · Last', 'Deleted by the user while it was working. The user dropped this task on purpose: do not redo it or delegate it again unless they ask.'),
  ].join('\n\n');
  assert.deepEqual(reported(joined), [
    { agent: '1a2b3c4d', title: 'Security review', body: '**One HIGH.**\n\n- `token.ts:41`' },
    { agent: '5e6f7a8b', body: 'Deleted by the user while it was working. The user dropped this task on purpose: do not redo it or delegate it again unless they ask.' },
    { agent: '22222222', title: 'General review', body: 'It quotes another:\n\n[1a2b3c4d] old words\n\nFull chat: zoom("1a2b3c4d")\n\nand goes on.' },
    { agent: '3c3c3c3c', title: 'Last', body: 'Deleted by the user while it was working. The user dropped this task on purpose: do not redo it or delegate it again unless they ask.' },
  ]);
  // One report, and a text that is no report at all, are one each.
  assert.deepEqual([reported('[1a2b3c4d] Done.\n\nFull chat: zoom("1a2b3c4d")'), reported('Just words.'), reported('')], [[{ agent: '1a2b3c4d', body: 'Done.' }], [{ body: 'Just words.' }], [{ body: '' }]]);
  // Each gets the title its agent was started under, where the chat has the start.
  const start = [entry(0, 'tool', 0, 'spawn {"tasks":[{"title":"Why it flakes","task":"Look."},{"title":"Retries","task":"Read."}]}'), entry(1, 'echo', 1, 'spawn: Started: 1a2b3c4d, 5e6f7a8b. Reports will arrive automatically.')];
  const both = parts(logged([...start, entry(2, 'work', 2, `${report('1a2b3c4d', 'A timer.', '1a2b3c4d')}\n\n${report('5e6f7a8b · Own title', 'Capped.', '5e6f7a8b')}`)]));
  assert.deepEqual(both.at(-1)?.type === 'work' && both.at(-1), { key: 2, type: 'work', date: at(2), items: both.at(-1)?.items, reports: [{ agent: '1a2b3c4d', title: 'Why it flakes', body: 'A timer.' }, { agent: '5e6f7a8b', title: 'Own title', body: 'Capped.' }] });
});

test('a report cited whole is told from the others of its message by how it is copied, whole or cut', () => {
  const reports = [{ body: '**Security review.** One HIGH.' }, { body: '**Round-2 review.** No blockers.' }, { body: 'Task error: 503 Service Unavailable' }, { body: '**Round-2 review.** No blockers.' }];
  assert.deepEqual(quoting(reports.slice(0, 3), '**Round-2 review.** No blockers.'), [1]);
  // As it is copied: the page's words for how it ended over what the agent wrote.
  assert.deepEqual(quoting(reports, 'Failed.\n\n503 Service Unavailable'), [2]);
  assert.deepEqual(quoting(reports, '**Security review.** O…'), [0]);
  // Two that say the same are both it; words selected in one are none of them.
  assert.deepEqual(quoting(reports, '**Round-2 review.** No blockers.'), [1, 3]);
  assert.deepEqual(quoting(reports, 'No blockers.'), []);
});

test('a stopped, deleted or failed report is said to you in a few words, and what the agent last wrote', () => {
  assert.deepEqual(plainly('Stopped by the user. They ended it on purpose, so it did not fail: do not redo or delegate this task again unless they ask. Its chat is kept, so tell resumes it where it stopped.\n\nIts last message before the stop:\nLooking at `chat/`.'),
    { ended: 'stopped', lead: 'Stopped by you.', text: 'Looking at `chat/`.' });
  assert.deepEqual(plainly('Stopped because the agent that started it stopped or ended. Its chat is kept, so tell resumes it where it stopped.'), { ended: 'stopped', lead: 'Stopped with the agent that started it.', text: '' });
  assert.deepEqual(plainly('Deleted by the user while it was working. The user dropped this task on purpose: do not redo it or delegate it again unless they ask.'), { ended: 'stopped', lead: 'Deleted by you while it worked.', text: '' });
  assert.deepEqual(plainly('Task error: 503 Service Unavailable'), { ended: 'failed', lead: 'Failed.', text: '503 Service Unavailable' });
  assert.deepEqual(plainly('Launch failed: Error: no model'), { ended: 'failed', lead: 'Failed.', text: 'Error: no model' });
  // A report that only begins like one is the agent's own words.
  assert.deepEqual(plainly('Stopped by the user, the logs say, at 14:02.'), { text: 'Stopped by the user, the logs say, at 14:02.' });
});

test('a tool call is said in words: what it did or is doing, and to what', () => {
  const call = (name: string, args: Record<string, unknown>, output?: string): Tool => ({ key: 0, type: 'tool', name, args, failed: false, ...output !== undefined && { output } });
  assert.deepEqual(act(call('bash', { command: 'npm test' }, 'ok'), false), { verb: 'Ran', subject: 'npm test', detail: [] });
  assert.deepEqual(act(call('bash', { command: 'npm test', timeout: null }), true), { verb: 'Running', subject: 'npm test', detail: [] });
  assert.deepEqual(act(call('read', { path: 'src/client.ts', offset: 40, limit: 60 }, '…'), false), { verb: 'Read', subject: 'src/client.ts, lines 40–99', detail: [] });
  assert.deepEqual(act(call('grep', { path: 'src', pattern: 'retry' }, ''), false), { verb: 'Searched for', subject: 'retry in src', detail: [] });
  assert.deepEqual(act(call('spawn', { tasks: [{ title: 'Why it flakes', task: 'Look.' }] }, 'Started: 1a2b3c4d.'), false), { verb: 'Started an agent:', subject: 'Why it flakes', detail: [{ text: 'Why it flakes\nLook.' }] });
  assert.partialDeepStrictEqual(act(call('spawn', { tasks: [{ title: 'One', task: '…' }, { title: 'Two', task: '…' }] }), true), { verb: 'Starting 2 agents:', subject: 'One, Two' });
  // OptChat's own tools are said in words too. A tool the app does not know goes by its name.
  assert.deepEqual(act(call('zoom', { n: 4, id: 128 }, '…'), false), { verb: 'Looked back', subject: 'in memory', detail: [], hint: '128+4' });
  assert.deepEqual(act(call('tell', { message: 'Stop there.', id: '1a2b3c4d' }, 'Sent.'), false), { verb: 'Told', subject: 'an agent', detail: [{ text: 'Stop there.' }], hint: '1a2b3c4d' });
  assert.deepEqual(act(call('fetch', { url: 'https://pi.dev' }, '…'), false), { verb: 'fetch', subject: 'https://pi.dev', detail: [] });
});

test('a look back is said by how far it went, and an agent by its name, with what the call named by number as the hint', () => {
  // Dates in the local time zone, as the page counts days.
  const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString(), now = Date.parse(local(9, 15));
  const zoom = (key: number, args: Record<string, unknown>, running = false): Tool => ({ key, type: 'tool', name: 'zoom', args, failed: false, date: local(9, 14), ...!running && { output: '…' } });
  const names = (spans: Record<string, [from: string, to: string]>, logged = true): Names => ({ logged, now, run: id => ({ ce3d516d: 'How T3 Code reconnects', 12345678: 'Numbered' })[id], span: ({ id, n }) => { const [from, to] = spans[`${id}+${n}`] ?? []; return from ? { from, to } : undefined; } });
  // A few messages back in the main chat, counted from the call; further back, or where the chat is not the log, by the time.
  const near = names({ '100+1': [local(9, 13, 58), local(9, 13, 58)], '90+2': [local(9, 13, 40), local(9, 13, 41)] });
  assert.deepEqual(act(zoom(108, { id: 100 }), false, near), { verb: 'Looked back', subject: '8 messages', detail: [], hint: '100+1' });
  assert.equal(act(zoom(101, { id: '100' }), true, near).subject, '1 message');
  assert.equal(act(zoom(120, { id: 90, n: 2 }), false, near).subject, '19 minutes');
  assert.equal(act(zoom(108, { id: 100 }), false, { ...near, logged: false }).subject, '2 minutes');
  // The day, as you would say it now, and the date past two weeks.
  const days = names({ '1+1': [local(9, 8), local(9, 8)], '2+1': [local(8, 22), local(8, 22)], '3+1': [local(6, 9), local(6, 9)], '4+1': [local(1, 9), local(1, 9)], '5+4': [local(2, 9), local(4, 18)] });
  assert.deepEqual([1, 2, 3, 4].map(id => act(zoom(500, { id }), false, days).subject), ['to earlier today', 'to yesterday', 'to 3 days ago', 'to last week']);
  assert.equal(lookedBack({ from: local(9, 8), to: local(9, 8) }, Date.parse(local(9, 8, 20)), now), '20 minutes');
  assert.equal(lookedBack({ from: new Date(2026, 9, 23, 9).toISOString(), to: new Date(2026, 9, 23, 9).toISOString() }, undefined, now, 'en-US'), 'to Oct 23');
  assert.equal(lookedBack({ from: new Date(2025, 9, 23, 9).toISOString(), to: new Date(2025, 9, 23, 9).toISOString() }, undefined, now, 'en-US'), 'to Oct 23, 2025');
  // A stretch over days is the days, whenever the call was.
  assert.equal(lookedBack({ from: local(2, 9), to: local(4, 18) }, Date.parse(local(4, 18, 5)), now, 'en-US'), 'to Dec 2\u2009–\u20094');
  // Not looked up yet, or not in the memory: said without it, the number in the hint.
  assert.deepEqual(act(zoom(500, { id: 7, n: 8 }, true), true, days), { verb: 'Looking back', subject: 'in memory', detail: [], hint: '7+8' });
  // A subagent's chat by the agent's name: eight digits are a run's id, as pi-optchat reads them.
  assert.deepEqual(act(zoom(500, { id: 'ce3d516d' }), false, days), { verb: 'Looked at agent', subject: '“How T3 Code reconnects”', detail: [], hint: 'ce3d516d' });
  assert.deepEqual(act(zoom(500, { id: '12345678' }, true), true, days), { verb: 'Looking at agent', subject: '“Numbered”', detail: [], hint: '12345678' });
  assert.deepEqual(act(zoom(500, { id: '0badf00d' }), false, days), { verb: 'Looked at', subject: 'an agent\'s chat', detail: [], hint: '0badf00d' });
  // An agent told by its id alone, wherever the id is among the arguments, and none while the call streams in without it.
  const tell = (args: Record<string, unknown>) => act({ ...zoom(500, args, true), name: 'tell' }, true, days);
  assert.deepEqual(tell({ message: 'Go on.', id: 'ce3d516d' }), { verb: 'Telling', subject: '“How T3 Code reconnects”', detail: [{ text: 'Go on.' }], hint: 'ce3d516d' });
  assert.deepEqual(tell({ message: 'Go o' }), { verb: 'Telling', subject: 'an agent', detail: [{ text: 'Go o' }] });
  // A line that holds more than a day is said by its days, though its last message is close.
  const year = names({ '0+1024': [new Date(2026, 0, 2, 9).toISOString(), local(9, 13, 50)] });
  assert.equal(act(zoom(1024, { id: 0, n: 1024 }), false, year).subject, `to ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).formatRange(new Date(2026, 0, 2, 9), new Date(2026, 11, 9))}`);
  // What is no line of a log is none, and asks nothing; a date that is none says nothing.
  for (const args of [{ id: -1 }, { id: 1.5 }, { id: 3, n: 0 }, { id: '9007199254740993' }, { id: 3, n: 'x' }]) assert.deepEqual(wanted(zoom(0, args)), { lines: [], runs: [] });
  assert.equal(lookedBack({ from: 'never', to: 'never' }, undefined, now), 'in memory');
  // What is looked up for it.
  assert.deepEqual(wanted(zoom(0, { id: '42', n: 2 })), { lines: [{ id: 42, n: 2 }], runs: [] });
  assert.deepEqual(wanted(zoom(0, { id: 'ce3d516d' })), { lines: [], runs: ['ce3d516d'] });
  assert.deepEqual(wanted({ name: 'tell', args: { id: 'a41f09c2', message: 'Hi.' } }), { lines: [], runs: ['a41f09c2'] });
  assert.deepEqual(wanted({ name: 'bash', args: { command: 'ls' } }), { lines: [], runs: [] });
});

test('an opened tool call shows what its line does not say, and no JSON for a call the app knows', () => {
  const shown = (name: string, args: Record<string, unknown>) => act({ key: 0, type: 'tool', name, args, failed: false, output: '' }, false).detail;
  // An edit is the diff it made, one edit after the other: the lines it kept stay, so only what changed is marked.
  assert.deepEqual(shown('edit', { path: 'a.ts', edits: [{ oldText: 'let a = 1;\nlet b;\nrun(a);', newText: 'const a = 1;\nrun(a);\ndone();' }, { oldText: 'unused();\n', newText: '' }] }), [
    { change: 'removed', text: '− let a = 1;' }, { change: 'removed', text: '− let b;' }, { change: 'added', text: '+ const a = 1;' }, { text: '  run(a);' }, { change: 'added', text: '+ done();' },
    { text: '…' }, { change: 'removed', text: '− unused();' },
  ]);
  // An edit's text ends where the file goes on, so a line break put in or taken out at its end is a line put in or taken out.
  assert.deepEqual([shown('edit', { path: 'a', edits: [{ oldText: 'hello', newText: 'hello\n' }] }), shown('edit', { path: 'a', edits: [{ oldText: 'a\nb\n', newText: 'a\nb' }] })], [
    [{ text: '  hello' }, { change: 'added', text: '+ ' }], [{ text: '  a' }, { text: '  b' }, { change: 'removed', text: '− ' }],
  ]);
  // Past a million pairs of lines to compare, all go out and come in, and the diff says so.
  const long = shown('edit', { path: 'a', edits: [{ oldText: 'x\n'.repeat(1001), newText: 'y\n'.repeat(1001) }] });
  assert.deepEqual([long[0], long.length, long.at(-1)], [{ text: 'Too long to compare line by line: all of it was taken out, and this put in.' }, 1 + 1001 * 2, { change: 'added', text: '+ y' }]);
  // Texts alike, line breaks and all, are no change.
  assert.deepEqual(shown('edit', { path: 'a', edits: [{ oldText: 'a\n', newText: 'a\n' }] }), [{ text: '  a' }]);
  // A file written is every line put in. The line break that ends a text begins no line.
  assert.deepEqual(shown('write', { path: 'notes.md', content: '# Notes\n\nOne.\n' }), [{ change: 'added', text: '+ # Notes' }, { change: 'added', text: '+ ' }, { change: 'added', text: '+ One.' }]);
  // A command is said by its line, unless it is more than a line: then the line has its first.
  assert.deepEqual(act({ key: 0, type: 'tool', name: 'bash', args: { command: 'cd src\nls' }, failed: false, output: '' }, false), { verb: 'Ran', subject: 'cd src …', detail: [{ text: 'cd src\nls' }] });
  // What the line leaves out of a call is shown as it was given.
  assert.deepEqual(shown('grep', { pattern: 'retry', glob: '*.ts', limit: null }), [{ text: '{\n  "pattern": "retry",\n  "glob": "*.ts"\n}' }]);
});

test('a real edit and write are their diff, live and from the log alike, and a failed edit or one on its way is what it was given', () => {
  // test/pi-edits.json is a real turn of Pi 1.5.2 with pi-optchat 0.11.13: a write, an edit of two lines and an edit that failed,
  // as Pi's records (`records`) and as pi-optchat logged them (`log`). Pi's own diff in an edit's `details` is not logged.
  const { records, log }: { records: PiRecord[]; log: Message[] } = JSON.parse(readFileSync(join(import.meta.dirname, 'pi-edits.json'), 'utf8'));
  const tools = (items: Item[]) => parts(items).flatMap(part => part.type === 'reply' ? part.steps : []).filter(step => step.type === 'tool').map(step => act(step, false));
  const shown = tools(logged(log));
  assert.deepEqual(tools(chat([], run(...records))), shown);
  assert.deepEqual(shown, [
    { verb: 'Wrote', subject: 'hello.ts', detail: ['+ export const a = 1;', '+ export const b = 2;', '+ export const c = 3;'].map(text => ({ change: 'added', text })), stat: { added: 3, removed: 0 } },
    { verb: 'Edited', subject: 'notes.txt', detail: [{ change: 'removed', text: '− gamma' }, { change: 'added', text: '+ GAMMA' }, { text: '…' }, { change: 'removed', text: '− zeta' }, { change: 'added', text: '+ ZETA' }], stat: { added: 2, removed: 2 } },
    // Pi says no more than this when an edit fails, and the log does not keep that it did: it failed all the same.
    { verb: 'Edited', subject: 'notes.txt', detail: [{ change: 'removed', text: '− nope-not-there' }, { change: 'added', text: '+ x' }] },
  ]);
  const edit = (output?: string): Tool => ({ key: 0, type: 'tool', name: 'edit', args: { path: 'a.ts', edits: [{ oldText: 'a\nb', newText: 'a\nc' }] }, failed: false, ...output !== undefined && { output } });
  // While it runs, and before its arguments are whole, an edit is what it was given so far.
  assert.deepEqual(act(edit(), true), { verb: 'Editing', subject: 'a.ts', detail: [{ change: 'removed', text: '− a' }, { change: 'removed', text: '− b' }, { change: 'added', text: '+ a' }, { change: 'added', text: '+ c' }] });
  assert.deepEqual(act({ ...edit(), args: { path: 'a.ts', edits: [{ oldText: 'a' }] } }, true).detail, [{ change: 'removed', text: '− a' }]);
});

test('what the reply being written has thought is all of its thought so far, across its messages, and not only while it thinks', () => {
  // Pi's records for thought, as Haiku 5.5 sends them through Pi 1.5.2: a thinking block streams like text, before the tool call.
  const first = [{ type: 'agent_start' }, ended(user(0, 'what is 17*23?')), { type: 'message_start', message: reply(1) },
    update({ type: 'thinking_start', contentIndex: 0 }), update({ type: 'thinking_delta', contentIndex: 0, delta: 'I\'m working out 17 × 23' }), update({ type: 'thinking_delta', contentIndex: 0, delta: ' = 391.\n' })];
  assert.deepEqual(thinking(run(...first)), { text: 'I\'m working out 17 × 23 = 391.', now: true });
  const call = [update({ type: 'thinking_end', contentIndex: 0, content: 'I\'m working out 17 × 23 = 391.\n' }), update({ type: 'toolcall_start', contentIndex: 1, id: 'c1', toolName: 'bash' })];
  assert.deepEqual(thinking(run(...first, ...call)), { text: 'I\'m working out 17 × 23 = 391.', now: false });
  // Its message ended and the next one thinks again: the thought of both, one after the other.
  const next = [ended(reply(1, { type: 'thinking', thinking: 'I\'m working out 17 × 23 = 391.\n' }, bash('c1', 'echo ok'))), ended(result(2, 'ok')), { type: 'message_start', message: reply(3) },
    update({ type: 'thinking_start', contentIndex: 0 }), update({ type: 'thinking_delta', contentIndex: 0, delta: 'The tool said ok.' })];
  assert.deepEqual(thinking(run(...first, ...call, ...next)), { text: 'I\'m working out 17 × 23 = 391.\n\nThe tool said ok.', now: true });
  // A message that steered the run begins another reply, with a thought of its own.
  assert.deepEqual(thinking(run(...first, ...call, ...next, ended(user(4, 'and 18*2?')), { type: 'message_start', message: reply(5) }, update({ type: 'thinking_start', contentIndex: 0 }), update({ type: 'thinking_delta', contentIndex: 0, delta: '18 × 2 = 36.' }))),
    { text: '18 × 2 = 36.', now: true });
  // A model that does not think, or a provider that sends no thought: nothing to show.
  assert.deepEqual(thinking(run(ended(user(0, 'hi')), ended(reply(1, text('Hello.'))))), { text: '', now: false });
});

test('the collapsed thinking preview strips Markdown syntax from its last line without mangling prose', () => {
  assert.equal(thoughtLine('First line\n\n**Deciding Next Steps**'), 'Deciding Next Steps');
  assert.equal(thoughtLine('### Clarifying `stop()` in [pi.ts](src/server/pi.ts)'), 'Clarifying stop() in pi.ts');
  assert.equal(thoughtLine('- [x] Check *italic*, _under_, and ~~old~~'), 'Check italic, under, and old');
  assert.equal(thoughtLine('**Still streaming bold'), 'Still streaming bold');
  assert.equal(thoughtLine('Keep foo_bar_baz and 2 * 3 * 4 intact'), 'Keep foo_bar_baz and 2 * 3 * 4 intact');
  assert.equal(thoughtLine('Check `__init__` and foo__bar__baz and __bold__'), 'Check __init__ and foo__bar__baz and bold');
  assert.equal(thoughtLine('Code `*raw*` and `foo$&bar` stay intact'), 'Code *raw* and foo$&bar stay intact');
});

test('how long a reply took is said in hours past an hour', () => {
  const after = (seconds: number) => took('2026-01-01T00:00:00Z', new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString());
  assert.deepEqual([42, 185, 4503].map(after), ['42s', '3m 05s', '1h 15m']);
});

test('a finished reply says how long its work took, and no time where the log has none to tell', () => {
  const replies = (...messages: PiMessage[]) => parts(chat([], run(...messages.map(ended)))).flatMap(part => part.type === 'reply' ? worked(part) : []);
  // Messages are dated when they begin. A reply of one message spans no time, however long it was written for.
  assert.deepEqual(replies(user(0, 'tell me a story'), { ...reply(1, text('Once upon a')), stopReason: 'aborted' }), ['Stopped']);
  assert.deepEqual(replies(user(0, 'check'), reply(1, bash('c1', 'one')), result(43, 'done'), reply(43, text('All good.'))), ['Worked for 42s']);
  assert.deepEqual(replies(user(0, 'check'), reply(1, bash('c1', 'one')), result(3, 'done'), { ...reply(6, bash('c2', 'two')), stopReason: 'aborted' }), ['Stopped after 5s']);
  assert.deepEqual(replies(user(0, 'check'), reply(1, bash('c1', 'one')), result(3, 'done'), { ...reply(4), stopReason: 'error', errorMessage: 'overloaded' }), ['Failed after 3s']);
});

test('a tool call that failed is marked so', () => {
  // That a command failed is read off what Pi's bash adds under its output.
  const ran = (output: string) => parts(logged([entry(0, 'tool', 0, 'bash {"command":"npm test"}'), entry(1, 'echo', 1, `bash: ${output}`)]))[0];
  assert.partialDeepStrictEqual(ran('✖ one test\n\nCommand exited with code 1'), { steps: [{ failed: true }] });
  assert.partialDeepStrictEqual(ran('Command exited with code 1 is what I grep for\nfound'), { steps: [{ failed: false }] });
  const read = parts(logged([entry(0, 'tool', 0, 'read {"path":"ci.log"}'), entry(1, 'echo', 1, 'read: ✖ one test\n\nCommand exited with code 1')]))[0];
  assert.partialDeepStrictEqual(read, { steps: [{ failed: false }] }); // A file that says so was read all right.
  // Pi's edit and write say what they did when it worked (Pi 1.5.2's words), and anything else when it did not.
  const changed = (call: string, output: string) => parts(logged([entry(0, 'tool', 0, call), entry(1, 'echo', 1, output)]))[0];
  const failed = [
    changed('write {"path":"a.md","content":"x"}', 'write: Successfully wrote to a.md'), changed('write {"path":"a.md","content":"x"}', 'write: EACCES: permission denied, open \'a.md\''),
    changed('edit {"path":"a.md","edits":[]}', 'edit: Successfully replaced 1 block(s) in a.md.'), changed('edit {"path":"a.md","edits":[]}', 'edit: Found 2 occurrences of the text in a.md.'),
  ].map(part => part.type === 'reply' && part.steps[0].type === 'tool' && part.steps[0].failed);
  assert.deepEqual(failed, [false, true, false, true]);
});

test('pi-optchat\'s status line and Pi\'s failures are said as news, not as they were written for a terminal', () => {
  assert.deepEqual(news('OptChat: work · 350 messages · 0 pending · 0 agents'), []);
  assert.deepEqual(news('OptChat: work · 350 messages · 3 pending · 1 agents · importing'), ['3 summaries to write', 'importing']);
  // A window handing off is on the sidebar's shelf, as the agents at work are over the composer.
  assert.deepEqual(news('OptChat: work · 350 messages · 0 pending · 0 agents · 1 handing off'), []);
  assert.deepEqual(news('OptChat: work · connected window · main window not reachable'), ['main window not reachable']);
  assert.deepEqual([news('OptChat: work · completed'), news('OptChat: choose profile'), news(undefined)], [[], [], []]);

  assert.deepEqual(failure('Pi exited (code 3). out of memory'), { title: 'Pi stopped', detail: 'Pi exited with code 3: out of memory', next: 'Your next message starts it again.' });
  assert.deepEqual(failure('Profile already running: work · PID 812 · macbook · /Users/me/code'),
    { title: 'work is running outside the app', detail: 'A Pi in a terminal has it open: PID 812 on macbook, in /Users/me/code.', next: 'Close it there, then send your message again.' });
  assert.partialDeepStrictEqual(failure('pi-optchat did not open the profile.'), { title: 'Pi is not running', detail: 'pi-optchat did not open the profile.' });
});

test('Complete\'s handoff is a part of its own under the conversation, and not the answer to what you asked', () => {
  const asks: PiMessage = { role: 'custom', customType: 'optchat-handoff-request', display: false, timestamp: T + 9000, content: '[OptChat] This connected conversation has ended.' };
  const conversation = [user(1, 'what is the port?'), reply(2, bash('c1', 'grep port')), result(3, '8080'), reply(4, text('It is 8080.'))];
  const kinds = (items: Item[]) => parts(items).map(part => [part.type, part.type === 'reply' ? part.answer?.text : part.type === 'handoff' ? part.body : undefined]);
  const answered = ['user', undefined], reply4 = ['reply', 'It is 8080.'];

  // While the agent writes it, the handoff is there with nothing in it, and the answer above it is as it was.
  const asked = run({ type: 'agent_start' }, ended(asks));
  assert.deepEqual(kinds(chat(spoken(conversation), asked)), [answered, reply4, ['handoff', '']]);
  const writing = apply(apply(asked, { type: 'message_start', message: reply(10) }, 3), update({ type: 'text_delta', contentIndex: 0, delta: 'Goal: the' }), 4);
  assert.deepEqual(kinds(chat(spoken(conversation), writing)), [answered, reply4, ['handoff', '']]);
  // Written, it reads the same from the run, from the window's Pi, and from both when the Pi was asked in the middle of it.
  const handoff = reply(10, text('Goal: the port.'), text('Done: it is 8080.')), whole = [answered, reply4, ['handoff', 'Goal: the port.\n\nDone: it is 8080.']];
  const done = run({ type: 'agent_start' }, ended(asks), ended(handoff), { type: 'agent_settled' });
  for (const session of [conversation, [...conversation, asks], [...conversation, asks, handoff]]) assert.deepEqual(kinds(chat(spoken(session), done)), whole);
  // A handoff that did not end on its text is none: the main chat writes it then.
  assert.deepEqual(kinds(spoken([...conversation, asks, reply(10, text('Let me check first.'), bash('c2', 'ls')), result(11, 'a.ts'), { ...reply(12), stopReason: 'error' }])).at(-1), ['handoff', '']);
  assert.deepEqual(kinds(spoken([...conversation, asks, reply(10, bash('c2', 'ls'), text('Checking first.'))])).at(-1), ['handoff', '']);
  // Your next message is a conversation again.
  assert.deepEqual(kinds(spoken([...conversation, asks, handoff, user(20, 'and the host?'), reply(21, text('localhost'))])), [...whole, answered, ['reply', 'localhost']]);

  // An answer in several blocks is one answer, and none of it is folded away with the work.
  assert.partialDeepStrictEqual(parts(spoken([user(1, 'and?'), reply(2, text('On it.'), bash('c1', 'ls')), result(3, 'a.ts'), reply(4, text('One file.'), text('It is a.ts.'))]))[1],
    { steps: [{ type: 'talk', text: 'On it.' }, { type: 'tool' }], answer: { text: 'One file.\n\nIt is a.ts.' } });

  // Complete stops a reply that is being written: what it had said by then stays in view, and is said to have been stopped.
  const cut = parts(spoken([user(1, 'what is the port?'), { ...reply(2, text('It is 80')), stopReason: 'aborted' }, asks, handoff]));
  assert.partialDeepStrictEqual(cut, [{ type: 'user' }, { type: 'reply', stopped: true, answer: { text: 'It is 80' }, steps: [{ type: 'fault' }] }, { type: 'handoff' }]);
});

test('↑ in the composer goes back through what you said and ↓ forward again, and neither takes what you are typing', () => {
  // What was said twice is there once, where it was said last.
  const picture = { type: 'image', data: 'aGk=', mimeType: 'image/png' };
  const said = spoken([{ role: 'user', timestamp: T, content: [picture] }, user(1, 'deploy it'), reply(2, text('Done.')), { role: 'user', timestamp: T + 3000, content: [text('and the docs?'), picture] }, user(4, 'deploy it')]);
  assert.deepEqual(['', 'deploy it', 'and the docs?'].map(box => recalled(said, box, true)), ['deploy it', 'and the docs?', undefined]);
  assert.deepEqual(['and the docs?', 'deploy it', ''].map(box => recalled(said, box, false)), ['deploy it', '', undefined]);
  assert.deepEqual([recalled(said, 'deploy it to stage', true), recalled(said, 'deploy it ', false)], [undefined, undefined]);
  // Only what you said: not a report, and of a message with a picture its words, as the log names the picture too.
  const mixed = logged([entry(0, 'user', 1, 'see this [image 0123456789abcdef]'), entry(1, 'work', 2, '[a1b2c3d4 · Tests] All pass. [image]'), entry(2, 'user', 3, '[image 0123456789abcdef]')]);
  assert.deepEqual([recalled(mixed, '', true), recalled(mixed, 'see this', true)], ['see this', undefined]);
  // A skill named twice, at the start too, comes back whole: as typed, and as pi-optchat sent it with the skill's file in front.
  const block = '<skill name="sol-loop" location="/s/SKILL.md">\n# Sol loop\n</skill>';
  for (const typed of ['/skill:sol-loop then /skill:sol-loop', `${block}\n\n/skill:sol-loop then /skill:sol-loop`]) assert.equal(recalled(spoken([user(1, typed)]), '', true), '/skill:sol-loop then /skill:sol-loop');
});

test('only the message just sent, before Pi has its copy, is pending: the skills it names are not read yet', () => {
  const sent = { role: 'user', timestamp: T + 5000, content: [text('ask /skill:sol-loop')] } as const;
  const shown = parts(chat([], { ...idle(), messages: [user(1, 'ask /skill:sol-loop')], sent }));
  assert.partialDeepStrictEqual(shown, [{ type: 'user', text: 'ask /skill:sol-loop', skills: [] }, { type: 'user', text: 'ask /skill:sol-loop', skills: [], pending: true }]);
  assert.equal('pending' in shown[0], false);
  // Pi's copy, at the same time and with the same words, is drawn again: it is not the preview it replaces.
  const settled = parts(chat([], { ...idle(), messages: [user(1, 'ask /skill:sol-loop'), sent] }), shown);
  assert.notEqual(settled[1], shown[1]);
  assert.equal('pending' in settled[1], false);
});

test('your message is what you typed with what it cites apart, and what is cited from an answer is cited as the message of the log it is in', () => {
  const sent = citing([cite('Nothing is replayed twice', { id: 3, n: 1 }), whole({ id: 0, n: 4 }, 'user: How is the snapshot taken? [image fedcba9876543210]')], 'Is that still so?');
  const items = logged([entry(7, 'user', 0, `${sent} [image 0123456789abcdef]`), entry(8, 'tool', 1, 'bash {"command":"ls"}'), entry(9, 'talk', 2, 'It is.'), entry(10, 'talk', 2, 'Twice, even.')]);
  // A picture that a cited line names is that line's, and not one sent with this message.
  // An answer in two blocks is two messages of the log: each is there under its own number.
  assert.partialDeepStrictEqual(parts(items), [
    { type: 'user', text: 'Is that still so?', cites: [{ text: 'Nothing is replayed twice', at: { id: 3, n: 1 } }, { text: 'user: How is the snapshot taken? [image fedcba9876543210]', at: { id: 0, n: 4 } }], images: ['0123456789abcdef'] },
    { type: 'reply', answer: { text: 'It is.\n\nTwice, even.', said: [{ key: 9, text: 'It is.' }, { key: 10, text: 'Twice, even.' }] } },
  ]);
  // ↑ brings a message back as it was sent, with what it cites, and cycles past a comment-only citation draft too.
  assert.equal(recalled(items, '', true), sent);
  const commentedOnly = citing([cite('Nothing is replayed twice', { id: 3, n: 1 }, 'check this')], '');
  const withComment = logged([entry(5, 'user', 0, 'earlier'), entry(6, 'user', 1, commentedOnly.trim())]);
  assert.equal(recalled(withComment, '', true), commentedOnly.trim());
  assert.equal(recalled(withComment, commentedOnly, true), 'earlier');
  assert.equal(recalled(withComment, commentedOnly, false), '');
});

test('your message is drawn without the note Pi adds for each picture it made smaller, and keeps every other note', () => {
  const note = (w: number, scale: string) => `[Image: original ${w}x1690, displayed at 2000x1335. Multiply coordinates by ${scale} to map to original image.]`;
  const omitted = 'Image omitted: could not be resized below the inline image size limit.';
  const items = logged([
    entry(0, 'user', 0, `which is wider?\n\n${note(2532, '1.27')}\n${note(4000, '2.00')}\n[image 0123456789abcdef]\n[image fedcba9876543210]`),
    entry(1, 'user', 1, `see [Image: foo]\n\n${omitted}`),
  ]);
  assert.partialDeepStrictEqual(parts(items), [{ type: 'user', text: 'which is wider?' }, { type: 'user', text: `see [Image: foo]\n\n${omitted}` }]);
  assert.equal(recalled(items, 'see [Image: foo]\n\n' + omitted, true), 'which is wider?');
});

test('a message says what pi-optchat would log, with your image to draw, and a tool call by its id', () => {
  const picture = { type: 'image', data: 'aGk=', mimeType: 'image/png' };
  // A message of yours that is not in the log yet, or never is (a connected window's), is drawn from Pi: with its pictures,
  // which the log would name by their files, and so one that is only a picture is not an empty bubble.
  const shown = spoken([{ role: 'user', timestamp: T, content: [text('this one'), picture] }, { role: 'user', timestamp: T + 1, content: [picture] }]);
  assert.deepEqual(shown.map(item => [item.kind, item.text, item.images]), [['user', 'this one', ['data:image/png;base64,aGk=']], ['user', '', ['data:image/png;base64,aGk=']]]);
  assert.partialDeepStrictEqual(parts(shown), [{ type: 'user', text: 'this one', images: ['data:image/png;base64,aGk='] }, { type: 'user', text: '', images: ['data:image/png;base64,aGk='] }]);
  assert.deepEqual(spoken([reply(1, text('Looking.'), bash('call-1', 'ls'), bash('call-2', 'pwd'))]).map(item => [item.kind, item.text, item.call]),
    [['talk', 'Looking.', undefined], ['tool', 'bash {"command":"ls"}', 'call-1'], ['tool', 'bash {"command":"pwd"}', 'call-2']]);
});

test('what Pi says in passing stands once, in its kind, until it is dismissed, and for a client that connects late too', () => {
  const notify = (message: string, notifyType?: string) => ({ type: 'extension_ui_request', id: message, method: 'notify', message, ...notifyType && { notifyType } });
  const records = [notify('An import is in progress.'), notify('Could not save input: disk full', 'error'), notify('An import is in progress.', 'info'), notify('')];
  const said = run(...records);
  // The refusal said twice stands once, where it was said last.
  assert.deepEqual(said.notices, [{ text: 'Could not save input: disk full', kind: 'error' }, { text: 'An import is in progress.', kind: 'info' }]);
  assert.deepEqual(replay({ ui: [], records: records.map((record, index) => ({ seq: index + 1, record })) }, 0).notices, said.notices);
  assert.deepEqual(quiet(said, 'An import is in progress.').notices, [{ text: 'Could not save input: disk full', kind: 'error' }]);
  assert.deepEqual(quiet(said).notices, []);
  // A run does not take them away: only you do.
  assert.deepEqual(apply(said, { type: 'agent_start' }).notices, said.notices);
});

test('a reply that streams is let out at a steady pace, catches up within LAG, and keeps words whole', () => {
  // A burst of 120 letters lands at once: a frame (16 ms) shows a part of it, not all, and up to a word's end.
  const burst = 'word '.repeat(24), frame = (shown: number) => paced(burst, shown, 16);
  const first = frame(0);
  assert.ok(first > 0 && first < 30, `${first}`);
  assert.equal(burst[first], ' ');
  // Frame by frame it is all out within about LAG, each frame showing some of it.
  let shown = 0, frames = 0;
  while (shown < burst.length) { const next = frame(shown); assert.ok(next > shown); shown = next; frames++; }
  assert.ok(frames * 16 <= LAG * 2.5, `${frames} frames`);
  // A frame that came late (the tab was hidden) shows all there is.
  assert.equal(paced(burst, 10, LAG), burst.length);
  // A word still being written is shown as far as it has come, and nothing is shown twice.
  assert.equal(paced('Hello wor', 6, 16), 7);
  assert.equal(paced('Hello', 5, 16), 5);
});

test('what a streaming reply has opened and not closed on its end is held back, and nothing else', () => {
  assert.equal(closed('It is **very'), 'It is ');
  assert.equal(closed('It is **very** big'), 'It is **very** big');
  assert.equal(closed('Run `npm te'), 'Run ');
  assert.equal(closed('So $E=mc'), 'So ');
  assert.equal(closed('So $E=mc^2$ and'), 'So $E=mc^2$ and');
  // A price is no formula.
  assert.equal(closed('It costs $5 a month'), 'It costs $5 a month');
  assert.equal(closed('Then:\n\n$$\nE = m'), 'Then:\n\n');
  // A table shows once the line under its head has come, and only then.
  assert.equal(closed('Zones:\n\n| Zone | Exposure |\n|---'), 'Zones:\n\n');
  assert.equal(closed('Zones:\n\n| Zone | Exposure |\n|---|---|\n| High | Dr'), 'Zones:\n\n| Zone | Exposure |\n|---|---|\n| High | Dr');
  assert.equal(closed('It is ***very'), 'It is ');
  assert.equal(closed('Zones:\n| Zone |\n'), 'Zones:\n');
  // Many rows that are no table are read once, not once for each row.
  const rows = `${'| a |\n'.repeat(20_000)}done`, from = performance.now();
  assert.equal(closed(rows), rows);
  assert.ok(performance.now() - from < 100);
  // In a code block all of it is code.
  assert.equal(closed('Run `echo $HOME` and `a ** b` here'), 'Run `echo $HOME` and `a ** b` here');
  assert.equal(closed('Run `echo $HO'), 'Run ');
  assert.equal(closed('Run ``a ` b`` and **so'), 'Run ``a ` b`` and ');
  assert.equal(closed('````md\n```js\nx\n```\nIt is **so'), '````md\n```js\nx\n```\nIt is **so');
  assert.equal(closed('````md\n```js\nx\n```\n````\nIt is **so'), '````md\n```js\nx\n```\n````\nIt is ');
  assert.equal(closed('```\n$$\n```\nAfter it'), '```\n$$\n```\nAfter it');
  assert.equal(closed('```py\nx = a ** b'), '```py\nx = a ** b');
  assert.equal(closed('```py\nx = 1\n```\nIt is **so'), '```py\nx = 1\n```\nIt is ');
  // More than a short stretch is more likely a lone mark than an opened one, and shows as written.
  const long = `A lone * or $HOME ${'and on '.repeat(15)}`;
  assert.equal(closed(long), long);
});

test('an auto-sent first user message from an agent is parsed as a prompt part, preserves leading skills, and stays out of ↑ recall', () => {
  const fromMain = '[Opened by Main chat agent, not the user]\n\nCheck why the canary alert fires.';
  const fromWindow = '[Opened by connected window 1234abcd agent, not the user]\n\nReview the palette contrast.';
  const skill = '<skill name="sol-loop" location="/s/SKILL.md">\n# Sol loop\n</skill>';
  const withSkill = `${skill}\n\n[Opened by Main chat agent, not the user]\n\nRun /skill:sol-loop on the diff.`;

  // Main chat agent and connected window (8 lowercase hex) as first user message.
  const mainParts = parts(spoken([user(1, fromMain), reply(2, text('On it.')), user(3, fromMain)]));
  assert.partialDeepStrictEqual(mainParts, [
    { type: 'prompt', by: { kind: 'main' }, text: 'Check why the canary alert fires.', skills: [] },
    { type: 'reply', answer: { text: 'On it.' } },
    // A subsequent user message with the exact same wire text remains a normal user bubble.
    { type: 'user', text: fromMain },
  ]);
  // Cache stability: re-running parts() reuses the prompt part.
  assert.equal(parts(spoken([user(1, fromMain), reply(2, text('On it.')), user(3, fromMain)]), mainParts)[0], mainParts[0]);

  const winParts = parts(spoken([user(1, fromWindow)]));
  assert.partialDeepStrictEqual(winParts, [{ type: 'prompt', by: { kind: 'window', agent: '1234abcd' }, text: 'Review the palette contrast.', skills: [] }]);

  // Leading <skill> blocks expanded by Pi/pi-optchat before the attribution line stay as skills and keep agent attribution.
  const skilledParts = parts(spoken([user(1, withSkill)]));
  assert.partialDeepStrictEqual(skilledParts, [
    { type: 'prompt', by: { kind: 'main' }, text: 'Run /skill:sol-loop on the diff.', skills: [{ name: 'sol-loop', path: '/s/SKILL.md', body: '# Sol loop' }] },
  ]);

  assert.equal(agentOpened(citing([cite('quote')], fromMain)), undefined, 'a quote is not an agent opening');
  // Paged log items not starting at key 0 stay normal user bubbles.
  assert.equal(parts(logged([entry(40, 'user', 0, fromMain)]))[0].type, 'user');
  // Pending optimistic user messages are not misclassified.
  const pending = parts(chat([], { ...idle(), sent: user(1, fromMain) }));
  assert.equal(pending[0].type, 'user');

  // ↑ recall skips the auto-sent first message and only recalls messages the user actually sent.
  const convo = spoken([user(1, fromMain), reply(2, text('Done.')), user(3, 'Thanks, check staging too')]);
  assert.equal(recalled(convo, '', true), 'Thanks, check staging too');
  assert.equal(recalled(convo, 'Thanks, check staging too', true), undefined);
  assert.equal(recalled(spoken([user(1, withSkill)]), '', true), undefined);
});

test('agent-opened window notices, completed handoffs without "by user", and window tool labels', () => {
  const agentOpenedNotice = '[7c41d2e0] An agent started a connected conversation in /work/env. That agent is handling this request with the user directly; don\'t do it yourself. Initial message: [Opened by Main chat agent, not the user]\n\nCheck the canary.\n\nUse tell with this agent ID only if you know something it needs. It stays open between replies and sends a final handoff on completion or disconnect.';
  const completedNew = '[7c41d2e0] Connected conversation completed. This describes the conversation ending, not proof that every task succeeded.\nFixed the timeout.\n[7c41d2e0] completed\nFull transcript: /s.jsonl\n\nFull chat: zoom("7c41d2e0")';
  const completedLegacy = '[029a986e] Connected conversation completed by user. This describes the conversation ending, not proof that every task succeeded.\nLegacy summary.\n[029a986e] completed\nFull transcript: /l.jsonl\n\nFull chat: zoom("029a986e")';

  const result = parts(logged([entry(0, 'work', 0, agentOpenedNotice), entry(1, 'work', 120, completedNew)]));
  assert.partialDeepStrictEqual(result, [
    { type: 'window', agent: '7c41d2e0', by: 'agent', ended: at(120) },
    { type: 'work', reports: [{ agent: '7c41d2e0' }] },
  ]);
  assert.equal(copied(reported(completedNew)[0].body), 'Fixed the timeout.');
  assert.equal(copied(reported(completedLegacy)[0].body), 'Legacy summary.');
  assert.deepEqual(plainly('Connected conversation completed. Or did it?'), { text: 'Connected conversation completed. Or did it?' });

  // Tool call verbs & name lookup for open_window and complete_window.
  const call = (name: string, args: Record<string, unknown>, output?: string): Tool => ({ key: 0, type: 'tool', name, args, failed: false, ...output !== undefined && { output } });
  const names: Names = { run: id => id === '7c41d2e0' ? 'Canary check' : undefined };
  assert.partialDeepStrictEqual(act(call('open_window', { title: 'Canary check', prompt: 'Look.' }), true), { verb: 'Opening window', subject: 'Canary check' });
  assert.partialDeepStrictEqual(act(call('open_window', { title: 'Canary check', prompt: 'Look.' }, 'Opened conversation 7c41d2e0. Opening message started.'), false), { verb: 'Opened window', subject: 'Canary check' });
  assert.partialDeepStrictEqual(act(call('complete_window', { id: '7c41d2e0' }), true, names), { verb: 'Requesting handoff', subject: '“Canary check”', hint: '7c41d2e0' });
  assert.partialDeepStrictEqual(act(call('complete_window', { id: '7c41d2e0' }, 'Complete queued.'), false, names), { verb: 'Requested handoff', subject: '“Canary check”', hint: '7c41d2e0' });
  assert.partialDeepStrictEqual(act(call('complete_window', {}, 'Complete queued.'), false), { verb: 'Requested handoff', subject: '' });
  assert.deepEqual(wanted(call('complete_window', { id: '7c41d2e0' })), { lines: [], runs: ['7c41d2e0'] });

  // open_window output parsing for inline navigation cards (prompted conversation, empty tab, failed/pending ignored).
  assert.deepEqual(openedWindow(call('open_window', { title: 'Canary', prompt: 'Look.' }, 'Opened conversation 7c41d2e0. Opening message started.')), { kind: 'agent', agent: '7c41d2e0', label: 'Canary' });
  assert.deepEqual(openedWindow(call('open_window', { prompt: 'Inspect logs.' }, 'Opened conversation 7c41d2e0. Opening message queued.')), { kind: 'agent', agent: '7c41d2e0', label: 'Inspect logs.' });
  assert.deepEqual(openedWindow(call('open_window', { title: 'Scratchpad' }, 'Opened empty tab (app window reference: scratch-123). No conversation to complete yet.')), { kind: 'empty', ref: 'scratch-123', label: 'Scratchpad' });
  assert.equal(openedWindow(call('open_window', { title: 'Canary' })), undefined);
  assert.equal(openedWindow({ ...call('open_window', { title: 'Canary' }, 'Opened a tab (app window reference: scratch-123), but could not confirm the first message: failed'), failed: true }), undefined);
});

test('appended merges settled connected-window turns without duplicating mid-run overlaps or dropping same-ms messages', () => {
  const u1 = user(1, 'first'), a1 = reply(2, text('one'));
  const u2 = user(3, 'second'), a2 = reply(4, bash('c1', 'a'), bash('c2', 'b'));
  const r1 = result(5, 'out-1'), r2 = result(5, 'out-2'); // Same timestamp, distinct outputs.
  const a3 = reply(6, text('done'));

  assert.deepEqual(appended([], [u1, a1]), [u1, a1]);
  assert.deepEqual(appended([u1, a1], [u2, a2]), [u1, a1, u2, a2]);
  // Mid-run get_messages returned through r1; settlement arrives with the whole run including r2 at the same ms.
  assert.deepEqual(appended([u1, a1, u2, a2, r1], [u2, a2, r1, r2, a3]), [u1, a1, u2, a2, r1, r2, a3]);
  // Full overlap adds nothing.
  assert.deepEqual(appended([u1, a1, u2, a2], [u2, a2]), [u1, a1, u2, a2]);
});

test('a computer call starts one agent whose report inherits the task title', () => {
  const timeline = parts(logged([
    entry(0, 'tool', 0, 'computer {"title":"Check layout","task":"Open preview."}'),
    entry(1, 'echo', 1, 'computer: Started: 1a2b3c4d. Its report will arrive automatically.'),
    entry(2, 'work', 2, '[1a2b3c4d] Looks good.\n\nFull chat: zoom("1a2b3c4d")'),
  ]));
  assert.partialDeepStrictEqual(timeline.at(-1), { type: 'work', reports: [{ agent: '1a2b3c4d', title: 'Check layout' }] });
});

test('only a successful computer launch says it started a desktop agent', () => {
  const call = entry(0, 'tool', 0, 'computer {"task":"Open preview."}');
  for (const [output, verb] of [
    [undefined, 'Starting'], ['Desktop in use by paused run abcd1234.', 'Could not start'],
    ['Operation aborted', 'Could not start'], ['Started: abcd1234.', 'Started'],
  ] as const) {
    const [reply] = parts(logged(output ? [call, entry(1, 'echo', 1, `computer: ${output}`)] : [call]));
    assert.ok(reply.type === 'reply' && reply.steps[0].type === 'tool');
    assert.equal(act(reply.steps[0], true).verb, `${verb} a desktop agent`);
  }
});
