import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { connect } from '../src/client.ts';
import type { Command, Push } from '../src/protocol.ts';
import { startServer } from '../src/server/server.ts';
import { asked, matching, named, naming, offered, skilling, skillsOf } from '../src/ui/commands.ts';
import { createProfile, temporaryHome } from './support.ts';

const pi = { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] };

test('the commands are the window\'s Pi\'s, which is started for them; a window lists the ones that do something in it', { timeout: 30_000 }, async t => {
  const home = temporaryHome(), server = await startServer({ home, cwd: home, pi }), statuses: string[] = [];
  createProfile(home, 'work');
  const client = await connect(server.url, (push: Push) => { if (push.push === 'window') statuses.push(push.window.status); });
  t.after(async () => { client.close(); await server.close(); });
  const { window } = await client.request('open', { profile: 'work' });
  const { commands } = await client.request('commands', { window: window.id });
  // No message was sent: its Pi runs, and nothing else does.
  assert.deepEqual(statuses.filter((status, k) => status !== statuses[k - 1]), ['stopped', 'starting', 'idle']);
  assert.deepEqual(commands.slice(0, 3).map(command => [command.name, command.source]), [['complete', 'extension'], ['tell-main', 'extension'], ['optchat', 'extension']]);

  // Your prompt templates and skills first, then what extensions add. `/optchat` is the words of it that answer in the app, in
  // the main chat only, and the two commands of a connected window are in a connected window only.
  const names = (role: 'main' | 'connected') => offered(commands, role).map(command => command.name);
  assert.deepEqual(names('main'), ['fix-tests', 'skill:sol-loop', 'skill:use-codex', 'skill:write-a-skill', 'optchat instructions', 'optchat import', 'mcp']);
  assert.deepEqual(names('connected'), ['fix-tests', 'skill:sol-loop', 'skill:use-codex', 'skill:write-a-skill', 'complete', 'tell-main', 'mcp']);

  // The list is asked for a name while the message is no more than one, and is gone once more is typed after it.
  const found = (text: string) => { const typed = asked(text); return typed === undefined ? undefined : matching(offered(commands, 'main'), typed).map(command => command.name); };
  assert.deepEqual(found('/')?.length, 7);
  assert.deepEqual(found('/s'), ['skill:sol-loop', 'skill:use-codex', 'skill:write-a-skill', 'fix-tests', 'optchat instructions']);
  assert.deepEqual(found('/Sol'), ['skill:sol-loop']);
  assert.deepEqual(found('/optchat i'), ['optchat instructions', 'optchat import']);
  assert.deepEqual(found('/skill:sol-loop the last commit'), []);
  assert.deepEqual([found('hello /s'), found('/s\nmore')], [undefined, undefined]);
  // A name typed in full is first, before a longer one that begins with it: Enter then sends it.
  const two: Command[] = [{ name: 'mcp-tools', source: 'prompt' }, { name: 'mcp', source: 'extension' }];
  assert.deepEqual(matching(two, 'mcp').map(command => command.name), ['mcp', 'mcp-tools']);
});

test('a / further on in a message lists only skills, by their names, and the one taken is named where the / was', () => {
  const commands: Command[] = [{ name: 'fix-tests', source: 'prompt' }, { name: 'skill:sol-loop', source: 'skill' }, { name: 'skill:use-codex', source: 'skill' }, { name: 'mcp', source: 'extension' }];
  const skills = skillsOf(commands), at = (text: string, caret = text.length) => naming(text, caret);
  assert.deepEqual(skills.map(skill => skill.name), ['sol-loop', 'use-codex']);
  assert.deepEqual(at('review it with /So'), { start: 15, query: 'so' });
  assert.deepEqual(at('/'), { start: 0, query: '' });
  // Only after a space, and not in a path or a fraction, nor once a space was typed after it.
  assert.deepEqual([at('and/or'), at('see /usr/bin'), at('1/2'), at('/sol now')], [undefined, undefined, undefined, undefined]);
  assert.deepEqual(skilling(skills, 'codex').map(skill => skill.name), ['use-codex']);
  assert.deepEqual(skilling(skills, 'skill:sol').map(skill => skill.name), ['sol-loop']);
  assert.deepEqual(skilling(skills, 'xyz'), []);
  // What the name had after the caret goes with it, and so does the space after it.
  const text = 'review /so and then', caret = 'review /so'.length;
  assert.deepEqual(named(text, caret, at(text, caret)!, 'sol-loop'), { text: 'review /skill:sol-loop and then', caret: 'review /skill:sol-loop '.length });
  assert.deepEqual(named('ask /us', 7, at('ask /us')!, 'use-codex'), { text: 'ask /skill:use-codex ', caret: 21 });
  // Only the name's letters go: a comma, what follows it and a line under it stay, and no space is put before them.
  const pick = (text: string, caret: number) => named(text, caret, at(text, caret)!, 'sol-loop');
  assert.deepEqual(pick('test /sol, please', 9), { text: 'test /skill:sol-loop, please', caret: 20 });
  assert.deepEqual(pick('test /so,or/next', 8), { text: 'test /skill:sol-loop,or/next', caret: 20 });
  assert.deepEqual(pick('test /so\nnext line', 8), { text: 'test /skill:sol-loop\nnext line', caret: 20 });
  assert.deepEqual(pick('test /s|ol more', 7), { text: 'test /skill:sol-loop|ol more', caret: 20 });
  assert.deepEqual(pick('test /skill:sol-loop more', 20), { text: 'test /skill:sol-loop more', caret: 21 });
  // A colon after the name is the words', and only `skill` being typed goes on past one, to the name after it.
  assert.deepEqual(pick('test /sol:next', 9), { text: 'test /skill:sol-loop:next', caret: 20 });
  assert.deepEqual(pick('test /ski:next', 9), { text: 'test /skill:sol-loop:next', caret: 20 });
  assert.deepEqual(pick('see /ski|ll:sol more', 8).text, 'see /skill:sol-loop|ll:sol more');
  assert.deepEqual(pick('see /skill:sol-loop more', 8), { text: 'see /skill:sol-loop more', caret: 20 });
  // In code it is no skill: in a fence of backticks or tildes, in a code span, or one being typed.
  assert.deepEqual(['```\n/so', '~~~\n/so', 'see `/so`', 'see `/so', '````\n```\n/so'].map(text => at(text, text.indexOf('/so') + 3)), [undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual(at('```\nx\n```\n/so'), { start: 10, query: 'so' });
});
