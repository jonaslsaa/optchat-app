import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launches } from '../src/ui/transcript.ts';
import { asks, called, leaf, lookupText, printed, reports, size, spawned, tagged } from '../src/ui/memory.ts';

test('a line of one message is who said it and what it says: by its own kind, else by how its summary begins', () => {
  assert.deepEqual(leaf({ kind: 'user', text: 'user: merge #95' }), { kind: 'user', text: 'merge #95' });
  // Imported history has the day it was written in front.
  assert.deepEqual(leaf({ kind: 'note', text: '[IMP 2026-10-05] note: worktrees go in ~/.worktrees' }), { kind: 'note', imported: '2026-10-05', text: 'worktrees go in ~/.worktrees' });
  // A summary the compactor wrote that begins otherwise is all text, and its kind is still the line's.
  assert.deepEqual(leaf({ kind: 'work', text: '8d195225 final: PR #101 is ready' }), { kind: 'work', text: '8d195225 final: PR #101 is ready' });
  // From a server that does not send the kind, the head says it, and with neither there is none.
  assert.deepEqual(leaf({ text: 'echo: bash: ok' }), { kind: 'echo', text: 'bash: ok' });
  assert.deepEqual(leaf({ text: 'Fixed it: the timer.' }), { kind: undefined, text: 'Fixed it: the timer.' });
});

test('an opened lookup drops memory and paging metadata, but not a quoted message or a transcript line', () => {
  assert.equal(lookupText({ id: 17 }, '17+1|work: Found this:\n2+1|user: hello\n[showing characters 0-25 of 50; next page: offset 25]'), 'Found this:\n2+1|user: hello…');
  assert.equal(lookupText({ id: 2, n: 2 }, '2+1|user: hello\n3+1|talk: Hi!'), 'user: hello\ntalk: Hi!');
  assert.equal(lookupText({ id: 'ce3d516d' }, '2+1|user: hello\n[characters 0-15 of 15]'), '2+1|user: hello');
});

test('a tool call is said in the chat\'s words, with the folder a command goes to set apart; a summary of one is its words', () => {
  assert.deepEqual(called('read {"limit":null,"offset":null,"path":"/tmp/radius-crops/crop.png"}'), { name: 'read', verb: 'Read', subject: '/tmp/radius-crops/crop.png' });
  assert.deepEqual(called('bash {"command":"cd ~/Documents/Personal/optchat-app && gh pr merge 101 --squash","timeout":60}'), { name: 'bash', verb: 'Ran', folder: 'optchat-app', subject: 'gh pr merge 101 --squash' });
  assert.deepEqual(called('bash {"command":"npm test"}'), { name: 'bash', verb: 'Ran', subject: 'npm test' });
  assert.deepEqual(called('spawned Opus 5.5 on the gutter'), { name: 'spawned', subject: 'spawned Opus 5.5 on the gutter' });
  assert.deepEqual(called('bash: ran the tests {not json}'), { name: 'bash', subject: 'bash: ran the tests {not json}' });
  // What a call names by number is said in words where the page knows them, counted from the call's own place in the log.
  const names = { logged: true, run: (id: string) => id === 'ce3d516d' ? 'Reconnects' : undefined };
  assert.deepEqual(called('zoom {"id":340,"n":2}', names, { id: 349 }), { name: 'zoom', verb: 'Looked back', subject: '8 messages', hint: '340+2' });
  assert.deepEqual(called('tell {"id":"ce3d516d","message":"Go on."}', names), { name: 'tell', verb: 'Told', subject: '“Reconnects”', hint: 'ce3d516d' });
});

test('a line of one message asks for what it names by number: what a call opened or told, and agents of reports without a title', () => {
  assert.deepEqual(asks({ n: 1, kind: 'tool', text: 'tool: zoom {"id":340,"n":2}' }), { lines: [{ id: 340, n: 2 }], runs: [] });
  assert.deepEqual(asks({ n: 1, kind: 'tool', text: 'tool: tell {"id":"ce3d516d","message":"Go on."}' }), { lines: [], runs: ['ce3d516d'] });
  assert.deepEqual(asks({ n: 1, kind: 'work', text: 'work: [ce3d516d · Reconnects] Done.\n\nFull chat: zoom("ce3d516d")\n\n[a41f09c2] Offline.\n\nFull chat: zoom("a41f09c2")' }), { lines: [], runs: ['a41f09c2'] });
  assert.deepEqual(asks({ n: 1, kind: 'echo', text: 'echo: spawn: Started: ce3d516d, a41f09c2. Reports will arrive automatically.' }), { lines: [], runs: ['ce3d516d', 'a41f09c2'] });
  // A summary names nothing to look up.
  assert.deepEqual(asks({ n: 2, text: 'tool: zoom {"id":340}' }), { lines: [], runs: [] });
});

test('a spawn\'s result names the agents it started, and counts those the page has no name for', () => {
  const result = launches(printed('spawn: Started: ce3d516d, a41f09c2, 0badf00d. Reports will arrive automatically.'))!, run = (id: string) => ({ ce3d516d: 'Reconnects', a41f09c2: 'Windows, again' })[id];
  assert.deepEqual(result, { runs: ['ce3d516d', 'a41f09c2', '0badf00d'], rest: 'Reports will arrive automatically.' });
  assert.equal(spawned(result, { run }), 'Started “Reconnects”, “Windows, again” and 1 other agent. Reports will arrive automatically.');
  assert.equal(spawned(result, {}), 'Started 3 agents. Reports will arrive automatically.');
  assert.equal(spawned(launches(printed('spawn: Started: ce3d516d.'))!, { run }), 'Started “Reconnects”.');
  assert.deepEqual(launches(printed('computer: Started: ce3d516d. Its report will arrive automatically.'))?.runs, ['ce3d516d']);
  assert.equal(launches(printed('bash: Started: ce3d516d.')), undefined);
});

test('a result goes without its tool\'s name, and a report by its agent and title', () => {
  assert.deepEqual(printed('bash: ℹ tests 18'), { name: 'bash', text: 'ℹ tests 18' });
  assert.deepEqual(printed('Agent aborted: No further details'), { text: 'Agent aborted: No further details' });
  assert.deepEqual(reports('[801252b8 · Grouped reports] Message from subagent (still running): Not yet.'), [{ agent: '801252b8', title: 'Grouped reports', running: true, text: 'Not yet.' }]);
  assert.deepEqual(reports('8d195225 merged it'), [{ running: false, text: '8d195225 merged it' }]);
  // Reports that arrived together are each there.
  assert.deepEqual(reports('[ce3d516d · Reconnects] By sequence number.\n\nFull chat: zoom("ce3d516d")\n\n[a41f09c2] Offline.\n\nFull chat: zoom("a41f09c2")'), [
    { agent: 'ce3d516d', title: 'Reconnects', running: false, text: 'By sequence number.' }, { agent: 'a41f09c2', running: false, text: 'Offline.' },
  ]);
});

test('a summary\'s tags are pieces of their own where they begin it, a line or a sentence, and nowhere else', () => {
  assert.deepEqual(tagged('user: "merge 101" → talk: merged a831a5b. tool: worktree removed\necho: ok'), [
    { kind: 'user' }, { text: '"merge 101" → ' }, { kind: 'talk' }, { text: 'merged a831a5b. ' }, { kind: 'tool' }, { text: 'worktree removed\n' }, { kind: 'echo' }, { text: 'ok' },
  ]);
  assert.deepEqual(tagged('[IMP 2026-10-04] user: asked; the user: field stays'), [{ text: '[IMP 2026-10-04] ' }, { kind: 'user' }, { text: 'asked; the user: field stays' }]);
  assert.deepEqual(tagged('no tags here'), [{ text: 'no tags here' }]);
  // Code is as it is written: a tag in it is its words.
  assert.deepEqual(tagged('note: saved `a; user: hello`. talk: done'), [{ kind: 'note' }, { text: 'saved `a; user: hello`. ' }, { kind: 'talk' }, { text: 'done' }]);
  assert.deepEqual(tagged('user: the config:\n```yaml\nuser: alice\n```\ntalk: ok'), [{ kind: 'user' }, { text: 'the config:\n```yaml\nuser: alice\n```\n' }, { kind: 'talk' }, { text: 'ok' }]);
});

test('a line\'s badge is how many messages it holds', () => {
  assert.deepEqual([2, 256, 1024, 16384].map(size), ['2', '256', '1k', '16k']);
});
