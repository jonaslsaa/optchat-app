import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkLabel } from '../src/ui/links.ts';
import { dropped, relative } from '../src/ui/drop.ts';
import { offsetAt, parsed, posAt, serialized, settled, tag } from '../src/ui/prompt.ts';

const known = { skills: ['sol-loop', 'use-codex'], files: ['src/ui/Composer.tsx', 'my notes.md', 'README.md', 'a.ts', 'b.ts', 'my /skill:sol-loop notes.txt'] };
const skill = (name: string) => ({ kind: 'skill', name }) as const, file = (path: string, quoted?: true) => ({ kind: 'file', path, ...quoted && { quoted } }) as const;

test('a message is the composer\'s lines with what it names as chips, and they are the same message again, letter for letter', () => {
  const text = '/skill:sol-loop look at @src/ui/Composer.tsx\nthen @"my notes.md" with /skill:use-codex, not /skill:typo';
  const lines = parsed(text, known);
  assert.deepEqual(lines, [
    [skill('sol-loop'), ' look at ', file('src/ui/Composer.tsx')],
    ['then ', file('my notes.md'), ' with ', skill('use-codex'), ', not /skill:typo'],
  ]);
  // A path quoted that needs no quotes stays quoted, and a skill in a quoted path is the path's: chips never overlap.
  for (const one of [text, 'compare @"README.md" to HEAD', 'check @"my /skill:sol-loop notes.txt" please', 'x @"a.ts" @a.ts\r\n\n `@b.ts` @b.ts']) assert.equal(serialized(parsed(one, known)), one);
  assert.deepEqual(parsed('compare @"README.md" to HEAD', known), [['compare ', file('README.md', true), ' to HEAD']]);
  assert.deepEqual(parsed('check @"my /skill:sol-loop notes.txt" please', known), [['check ', file('my /skill:sol-loop notes.txt'), ' please']]);
  // Not in code, not an e-mail address, not a skill the window's Pi does not list, and no `@word` not known to be a file.
  assert.deepEqual(parsed('see `@a.ts` and me@b.com and /skill:sol-loop @tiptap/core @jonas', { skills: [], files: ['a.ts'] }), [['see `@a.ts` and me@b.com and /skill:sol-loop @tiptap/core @jonas']]);
  assert.deepEqual(parsed('', known), [[]]);
});

test('conversation references round-trip as zoom calls, with example code and ordinary zoom calls left alone', () => {
  const example = ' and `agent zoom("deadbeef")` or zoom("a41f09c2")', text = `See window zoom("01234567"), agent zoom("a41f09c2")${example}`;
  const lines = parsed(text, known);
  assert.deepEqual(lines, [['See ', { kind: 'window', run: '01234567' }, ', ', { kind: 'agent', run: 'a41f09c2' }, example]]);
  assert.equal(serialized(lines), text);
});

test('file references are syntax, not a filesystem check or a guess at the identity of an @mention', () => {
  const none = { skills: [], files: [] };
  assert.deepEqual(parsed('Ask @jonas about @future.ts, @./Makefile and @"my draft".', none),
    [['Ask @jonas about ', file('future.ts'), ', ', file('./Makefile'), ' and ', file('my draft'), '.']]);
  const plain = '@jonas @tiptap/core @Component() @https://site.com `@file.ts`';
  assert.deepEqual(parsed(plain, none), [[plain]]);
  assert.deepEqual(parsed('@Makefile', { ...none, files: ['Makefile'] }), [[file('Makefile')]]);
});

test('what is typed settles: the name the caret is in or after, or after an open backtick, is no chip yet, and a chip in code is words', () => {
  assert.deepEqual(parsed('/skill:sol-loop ', known, { caret: 16 }), [[skill('sol-loop'), ' ']]);
  assert.deepEqual(parsed('look at @a.ts', known, { caret: 13 }), [['look at @a.ts']]);
  assert.deepEqual(parsed('see `x /skill:sol-loop ', known, { caret: 23 }), [['see `x /skill:sol-loop ']]);
  // Given whole, the open backtick is a letter, as Markdown reads it.
  assert.deepEqual(parsed('see `x /skill:sol-loop ', known), [['see `x ', skill('sol-loop'), ' ']]);
  const lines = [[file('a.ts'), ' and @b.ts ', skill('sol-loop')]];
  assert.deepEqual(settled(lines, known), { words: [], chips: [{ from: 10, to: 15, chip: file('b.ts') }] });
  assert.deepEqual(settled(lines, known, { caret: 15 }), { words: [], chips: [] });
  // A chip is not taken back into words by what is typed by it, but by code around it.
  assert.deepEqual(settled([[file('a.ts'), 'x']], { skills: [], files: [] }), { words: [], chips: [] });
  assert.deepEqual(settled([['hello `x ', file('a.ts'), ' x` and ', skill('sol-loop')]], known, { caret: 30 }), { words: [{ from: 9, to: 14, chip: file('a.ts') }], chips: [] });
  assert.deepEqual(settled([['```'], [file('a.ts')]], known).words, [{ from: 4, to: 9, chip: file('a.ts') }]);
});

test('a place in the message is one in the editor\'s document, where a chip is one place and each line opens and closes one', () => {
  const lines = [['ab', skill('sol-loop'), 'c'], [], [file('x y')]];
  // "ab/skill:sol-loopc\n\n@"x y"": the chip is 15 letters and one place, the lines are paragraphs.
  const pairs: [number, number][] = [[0, 1], [2, 3], [17, 4], [18, 5], [19, 7], [20, 9], [26, 10]];
  for (const [offset, pos] of pairs) { assert.equal(posAt(lines, offset), pos, `offset ${offset}`); assert.equal(offsetAt(lines, pos), offset, `pos ${pos}`); }
  // In a chip is after it; past the end is the end.
  assert.deepEqual([posAt(lines, 5), posAt(lines, Infinity)], [4, 10]);
});

test('a dropped file that is no image is named by its path, from the window\'s folder when it is in it; one the page has no path for is refused', () => {
  assert.deepEqual([relative('/work/app/src/a.ts', '/work/app'), relative('/work/app/src/a.ts', '/work/app/'), relative('/work/apple/a.ts', '/work/app'), relative('/elsewhere/b c.md', '/work/app'), relative('/tmp/a', '/')],
    ['src/a.ts', 'src/a.ts', '/work/apple/a.ts', '/elsewhere/b c.md', 'tmp/a']);
  assert.equal(tag('/elsewhere/b c.md'), '@"/elsewhere/b c.md"');
  const png = new File([new Uint8Array(8)], 'shot.png', { type: 'image/png' }), notes = new File(['x'], 'notes.md', { type: 'text/markdown' }), data = new File(['x'], 'data.bin');
  const paths: Record<string, string> = { 'notes.md': '/work/app/docs/notes.md', 'data.bin': '/tmp/data.bin', 'shot.png': '/work/app/shot.png' };
  const both = dropped([png, notes, data], [], { cwd: '/work/app' }, file => paths[file.name]);
  assert.deepEqual([both.taken, both.paths, both.refused], [[png], ['docs/notes.md', '/tmp/data.bin'], []]);
  // In a browser there is no path: the image still goes, and the file says why it does not.
  const browser = dropped([png, notes], [], { cwd: '/work/app' });
  assert.deepEqual([browser.taken, browser.paths, browser.refused.length], [[png], [], 1]);
  const remote = dropped([png, notes], [], { cwd: '/work/app', machine: 'lab' }, () => assert.fail('must not ask for a local path'));
  assert.deepEqual([remote.taken, remote.paths], [[png], []]);
  assert.match(remote.refused[0], /Use @/);
});

test('a bare web link and a finished folder are badges, not the punctuation around them, code or a Markdown target', () => {
  const href = 'https://example.com/wiki/Apple_(fruit)?page=2#notes', text = `See (${href}), @src/ui/ and @"some docs/".`;
  const lines = parsed(text, known);
  assert.deepEqual(lines, [['See (', { kind: 'link', href }, '), ', file('src/ui/'), ' and ', file('some docs/'), '.']]);
  assert.equal(serialized(lines), text);
  for (const plain of ['`https://example.com`', '[link](https://example.com)', 'https://', 'ftp://example.com']) {
    assert.deepEqual(parsed(plain, known), [[plain]]);
  }
  for (const plain of ['@src/', 'https://example.com.', 'https://example.com/']) {
    assert.deepEqual(parsed(plain, known, { caret: plain.length }), [[plain]]);
  }
  assert.deepEqual(parsed('```\nhttps://example.com @src/\n```', known), [['```'], ['https://example.com @src/'], ['```']]);
});

test('labels come only from the destination, with no status, channel name or document title guessed', () => {
  assert.deepEqual(linkLabel('https://github.com/org/repo/pull/17/files#diff'), { icon: 'pull', text: 'repo #17' });
  assert.deepEqual(linkLabel('https://github.com/org/repo/issues/42'), { icon: 'issues', text: 'repo #42' });
  assert.deepEqual(linkLabel('https://github.com/org/repo/commit/abc123456789'), { icon: 'commit', text: 'repo abc1234' });
  assert.equal(linkLabel('https://work.slack.com/archives/C123/p1234?thread_ts=0')?.text, 'Slack message');
  assert.equal(linkLabel('https://www.figma.com/design/id/Design-System?node-id=2')?.text, 'Figma · Design System');
  assert.equal(linkLabel('https://www.figma.com/file/id/a%')?.text, 'www.figma.com');
  assert.equal(linkLabel('https://github.com.example.net/org/repo/pull/17')?.text, 'github.com.example.net');
  assert.equal(linkLabel('http://localhost:3000/path')?.text, 'localhost:3000');
});
