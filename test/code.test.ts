import assert from 'node:assert/strict';
import { test } from 'node:test';
import { code, coded } from '../src/ui/code.ts';

/** What `code` finds in `text`, as the words it covers. */
const found = (text: string) => code(text).map(([from, to]) => text.slice(from, to));

test('code is what Markdown reads as code: fences of backticks or tildes closed by as many or more of the same, and code spans', () => {
  assert.deepEqual(found('a\n~~~\n/x\n~~~\nb'), ['~~~\n/x\n~~~']);
  // A fence of four is not closed by three, nor one of backticks by tildes, and one never closed runs to the end.
  assert.deepEqual(found('````md\n```\n/x\n```\n````\nafter'), ['````md\n```\n/x\n```\n````']);
  assert.deepEqual(found('```\n~~~\n/x'), ['```\n~~~\n/x']);
  assert.deepEqual(found('  ```\nindented\n  ```'), ['  ```\nindented\n  ```']);
  // A line with backticks and more in it closes nothing, and a backtick fence's info string has no backtick (it is a span).
  assert.deepEqual(found('```\na ``` b\n```'), ['```\na ``` b\n```']);
  assert.deepEqual(found('``` x ```'), ['``` x ```']);
  // Spans: a run of backticks to the next of as many, over a line end but not a blank line; one closed by none is a letter.
  assert.deepEqual(found('a `x` and ``y ` z`` and ``` w ```'), ['`x`', '``y ` z``', '``` w ```']);
  assert.deepEqual(found('`over\na line`'), ['`over\na line`']);
  assert.deepEqual(found('`not\n\nacross`'), []);
  // A line that begins with the closing backtick is no blank line.
  assert.deepEqual(found('`example\n /skill:sol-loop\n`'), ['`example\n /skill:sol-loop\n`']);
  assert.deepEqual(found('a `foo\n` b'), ['`foo\n`']);
  assert.deepEqual(found('`not\n \t\nacross`'), []);
  assert.deepEqual(found("it`s"), []);
});

test('what is typed in code, or after a backtick that nothing closes yet, is code', () => {
  const at = (text: string) => coded(text, text.lastIndexOf('/'));
  assert.deepEqual(['see `/so', 'see ``a` /so', '~~~\n/so', '```\nx\n``` y\n/so', 'x `y`\n\n` z\n\nok /so', 'done `a` /so', '```\nx\n```\n/so'].map(at), [true, true, true, true, false, false, false]);
});
