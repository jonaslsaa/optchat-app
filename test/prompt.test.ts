import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dropped, relative } from '../src/ui/drop.ts';
import { fresh, offsetAt, parsed, posAt, serialized, tag } from '../src/ui/prompt.ts';

const skills = ['sol-loop', 'use-codex'];
const skill = (name: string) => ({ kind: 'skill', name }) as const, file = (path: string) => ({ kind: 'file', path }) as const;

test('a message is the composer\'s lines with what it names as chips, and they are the same message again', () => {
  const text = '/skill:sol-loop look at @src/ui/Composer.tsx\nthen @"my notes.md" with /skill:use-codex, not /skill:typo';
  const lines = parsed(text, skills);
  assert.deepEqual(lines, [
    [skill('sol-loop'), ' look at ', file('src/ui/Composer.tsx')],
    ['then ', file('my notes.md'), ' with ', skill('use-codex'), ', not /skill:typo'],
  ]);
  assert.equal(serialized(lines), text);
  // Not in code, not an e-mail address, and not a skill the window's Pi does not list.
  assert.deepEqual(parsed('see `@a.ts` and me@b.com and /skill:sol-loop', []), [['see `@a.ts` and me@b.com and /skill:sol-loop']]);
  assert.deepEqual(parsed('', skills), [[]]);
});

test('what the caret is in or right after is still being typed, and only words become chips: a chip never goes back to words', () => {
  assert.deepEqual(parsed('look at @src/', skills, 13), [['look at @src/']]);
  assert.deepEqual(parsed('@"my dir/" x', skills, 9), [['@"my dir/" x']]);
  assert.deepEqual(parsed('/skill:sol-loop ', skills, 16), [[skill('sol-loop'), ' ']]);
  const lines = [[file('a.ts'), ' and @b.ts ', skill('sol-loop')]];
  assert.deepEqual(fresh(lines, skills), [{ from: 10, to: 15, chip: file('b.ts') }]);
  assert.deepEqual(fresh(lines, skills, 15), []);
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
  assert.deepEqual([relative('/work/app/src/a.ts', '/work/app'), relative('/work/app/src/a.ts', '/work/app/'), relative('/work/apple/a.ts', '/work/app'), relative('/elsewhere/b c.md', '/work/app')],
    ['src/a.ts', 'src/a.ts', '/work/apple/a.ts', '/elsewhere/b c.md']);
  assert.equal(tag('/elsewhere/b c.md'), '@"/elsewhere/b c.md"');
  const png = new File([new Uint8Array(8)], 'shot.png', { type: 'image/png' }), notes = new File(['x'], 'notes.md', { type: 'text/markdown' }), data = new File(['x'], 'data.bin');
  const paths: Record<string, string> = { 'notes.md': '/work/app/docs/notes.md', 'data.bin': '/tmp/data.bin', 'shot.png': '/work/app/shot.png' };
  const both = dropped([png, notes, data], [], '/work/app', file => paths[file.name]);
  assert.deepEqual([both.taken, both.paths, both.refused], [[png], ['docs/notes.md', '/tmp/data.bin'], []]);
  // In a browser there is no path: the image still goes, and the file says why it does not.
  const browser = dropped([png, notes], [], '/work/app');
  assert.deepEqual([browser.taken, browser.paths, browser.refused.length], [[png], [], 1]);
});
