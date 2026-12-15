import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asTyped, called, cite, cited, citing, commented, inlined, joined, previewed, paired, place, placed, whole, written, yours, type Cite } from '../src/ui/cite.ts';

test('a message is written with what it cites first, each with its place in the memory, and is read back as it was', () => {
  const cites: Cite[] = [cite('  the two lines\nthat were selected ', { id: 11953, n: 1 }), whole({ id: 11904, n: 4 }, 'How the snapshot is taken'), whole({ id: 64, n: 2 }), cite('said in a run')];
  const message = citing(cites, 'What about these?');
  assert.equal(message, '<cite zoom="11953">the two lines\nthat were selected</cite>\n<cite zoom="11904+4">How the snapshot is taken</cite>\n<cite zoom="64+2"/>\n<cite>said in a run</cite>\n\nWhat about these?');
  assert.deepEqual(cited(message), { cites, text: 'What about these?' });
  // Sent with nothing typed, the message is its citations; one that cites nothing is what was typed, to the letter.
  assert.deepEqual(cited(citing(cites, '').trim()), { cites, text: '' });
  for (const typed of ['', '\nunder an empty line', '> an old quote', 'if (a < b && c) return <cite>;']) {
    assert.equal(citing([], typed), typed);
    assert.deepEqual(cited(citing(cites, typed)), { cites, text: typed });
  }
});

test('what is cited cannot end its citation early, and code is cited as it is written', () => {
  for (const text of ['a </cite> in it\n\n<cite zoom="1">not one</cite>', 'Array<string> && a < b', '&lt;/cite> and &amp;lt; and &amp;', '<cite zoom="3"/>']) {
    assert.deepEqual(cited(citing([cite(text, { id: 7, n: 1 })], 'typed')), { cites: [{ text, at: { id: 7, n: 1 } }], text: 'typed' }, text);
  }
  assert.equal(citing([cite('Array<string> && a < b')], ''), '<cite>Array<string> && a < b</cite>\n\n');
  assert.equal(citing([cite('</cite>')], ''), '<cite>&lt;/cite></cite>\n\n');
});

test('only what a message begins with is a citation, and a long one is cut', () => {
  const typed = 'See <cite zoom="5">this</cite> in the middle';
  assert.deepEqual(cited(typed), { cites: [], text: typed });
  assert.deepEqual(cited('<cite zoom="five">no place</cite>'), { cites: [], text: '<cite zoom="five">no place</cite>' });
  const long = cite('word '.repeat(2000)), line = whole({ id: 0, n: 8 }, 'word '.repeat(100));
  assert.equal(long.text.length, 8000);
  assert.ok(long.text.endsWith('word…'));
  assert.equal(line.text.length, 200);
  // The "…" is in the cap, and a character of two code units is kept whole or left out, never cut in half.
  const emoji = cite(`${'a'.repeat(7998)}😀 and more`);
  assert.deepEqual([emoji.text.length, emoji.text.endsWith('a…'), /[\uD800-\uDBFF]…$/.test(emoji.text)], [7999, true, false]);
  assert.equal(cite(`${'a'.repeat(7997)}😀 and more`).text, `${'a'.repeat(7997)}😀…`);
  assert.equal(cite('b'.repeat(8000)).text, 'b'.repeat(8000));
  assert.deepEqual([place('11953'), place('11904+4'), place(''), place('4+'), place('5+0')], [{ id: 11953, n: 1 }, { id: 11904, n: 4 }, undefined, undefined, undefined]);
});

test('messages that go back into the composer are one message: what they cite, then what they say', () => {
  const first = citing([cite('one', { id: 1, n: 1 })], 'first'), second = citing([cite('two')], 'second');
  assert.equal(joined([first, 'plain', '', second]), citing([cite('one', { id: 1, n: 1 }), cite('two')], 'first\n\nplain\n\nsecond'));
  assert.equal(joined(['only', '']), 'only');
});

test('a mark follows its citation through the message by its words and place, whatever its comment, and is left over once it is gone', () => {
  const one = cite('the words', { id: 4, n: 1 }), same = cite('the words', { id: 9, n: 1 }), loose = cite('said in a run');
  const marks = [{ cite: one, range: 'a' }, { cite: same, range: 'b' }, { cite: loose, range: 'c' }, { cite: one, range: 'd' }];
  // Read back from the draft, with a comment added to one and the first taken off: each takes the first mark not yet taken.
  const { cites } = cited(citing([commented(same, 'why?'), loose, one, one, whole({ id: 4, n: 1 }, 'the')], ''));
  assert.deepEqual(paired(cites, marks).map(mark => mark?.range), ['b', 'c', 'a', 'd', undefined]);
  assert.deepEqual(paired(cites.slice(1, 2), marks).map(mark => mark?.range), ['c']);
});

test('a citation can carry an optional comment as a sibling tag, multi-line and escaped, while older plain citations stay valid', () => {
  const cites: Cite[] = [
    cite('quoted words', { id: 13928, n: 1 }, '  yeah same as T3!\nsecond line  '),
    whole({ id: 64, n: 2 }, '', 'check this whole block'),
    cite('plain quote', { id: 9, n: 1 }),
    cite('run quote', undefined, 'comment without place'),
  ];
  const message = citing(cites, 'overall message');
  assert.equal(message, [
    '<cite zoom="13928">quoted words</cite>',
    '<comment>yeah same as T3!\nsecond line</comment>',
    '<cite zoom="64+2"/>',
    '<comment>check this whole block</comment>',
    '<cite zoom="9">plain quote</cite>',
    '<cite>run quote</cite>',
    '<comment>comment without place</comment>',
    '',
    'overall message',
  ].join('\n'));
  assert.deepEqual(cited(message), { cites, text: 'overall message' });
  // Sent with nothing typed under commented citations, and round-tripped through yours / asTyped / joined.
  const only = citing(cites, '').trim();
  assert.deepEqual(cited(only), { cites, text: '' });
  assert.equal(asTyped(yours(only)), only);
  assert.equal(joined([citing([cites[0]], 'first'), citing([cites[2]], 'second')]), citing([cites[0], cites[2]], 'first\n\nsecond'));
  // Comments with blank lines, code, CRLF line endings, and closing tags cannot end early.
  for (const comment of ['first\n\nsecond', 'a </comment> inside\n<cite zoom="1">not one</cite>', 'a < b && c &lt;/comment> &amp;']) {
    const item = cite('x', { id: 5, n: 1 }, comment);
    assert.deepEqual(cited(citing([item], 'body')), { cites: [item], text: 'body' }, comment);
  }
  assert.deepEqual(cited('<cite zoom="5">quoted</cite>\r\n<comment>from windows</comment>\r\n\r\nbody'), { cites: [{ text: 'quoted', at: { id: 5, n: 1 }, comment: 'from windows' }], text: 'body' });
  assert.equal(citing([cite('x', undefined, '</comment>')], ''), '<cite>x</cite>\n<comment>&lt;/comment></comment>\n\n');
  // Blank comments are omitted, and a standalone <comment> in the body is never parsed as a citation comment.
  assert.equal(citing([commented(cites[0], '   ')], 'hi'), '<cite zoom="13928">quoted words</cite>\n\nhi');
  assert.deepEqual(cited('<comment>not attached</comment>'), { cites: [], text: '<comment>not attached</comment>' });
  assert.deepEqual(cited('<cite>one</cite>\n\n<comment>typed body</comment>'), { cites: [{ text: 'one' }], text: '<comment>typed body</comment>' });
  // A chip is called by its comment, else its words, and only one with no words by its place.
  assert.deepEqual([called(cites[0]), called(cites[1]), called(cites[2]), called(whole({ id: 64, n: 2 })), called(whole({ id: 0, n: 8 }, 'how the line begins'))], ['yeah same as T3!\nsecond line', 'check this whole block', 'plain quote', 'Memory 64+2', 'how the line begins']);
  assert.equal(called(cite('```ts\nconst n = 2;\n```', { id: 42, n: 1 })), '```ts\nconst n = 2;\n```');
  assert.equal(called({ text: '\n  Pi update failed  \nExit code: 1' }), 'Pi update failed');
  // In the chat a place is shown only where its number says something: a line of several messages, or no words of its own.
  assert.deepEqual([placed(cites[0]), placed(cites[1]), placed(cites[3]), placed(whole({ id: 0, n: 8 }, 'how the line begins')), placed(whole({ id: 7, n: 1 }))], [undefined, { id: 64, n: 2 }, undefined, { id: 0, n: 8 }, { id: 7, n: 1 }]);
});

test('a message that runs a skill is its name and what was typed after it, as Pi sent it, and is written back as typed; as typed it runs none', () => {
  const path = '/home/.agents/skills/sol-loop/SKILL.md', body = 'References are relative to /home/.agents/skills/sol-loop.\n\n# Sol loop\n\nReview it.';
  const sent = `<skill name="sol-loop" location="${path}">\n${body}\n</skill>`, skill = { name: 'sol-loop', path, body };
  assert.deepEqual(yours(`${sent}\n\nthe last commit\n\nand the one before`), { skills: [skill], cites: [], text: 'the last commit\n\nand the one before' });
  assert.deepEqual(yours(sent), { skills: [skill], cites: [], text: '' });
  // Sent with an image and no words, it is logged with the image's name a line under it.
  assert.deepEqual(yours(`${sent}\n[image 0123456789abcdef]`), { skills: [skill], cites: [], text: '[image 0123456789abcdef]' });
  assert.equal(asTyped(yours(`${sent}\n\nthe last commit`)), '/skill:sol-loop the last commit');
  // Taken back from the queue with what is typed in the box, it is the skill as typed, not its file.
  assert.equal(joined([sent, 'and say why']), '/skill:sol-loop\n\nand say why');
  // As typed, or logged as Pi left it, it runs no skill: only Pi's file in front of a message is one. A name of none, or one with
  // a comma after it that Pi did not take, stays the words it was.
  for (const message of [`Look at this:\n\n${sent}`, '/skill:', '/skill:sol-loop the last commit', '/skill:typo hello', '/skill:sol-loop, check', ' /skill:sol-loop']) {
    assert.deepEqual(yours(message), { skills: [], cites: [], text: message }, message);
    assert.deepEqual(inlined(message, []), { pieces: [message], above: [] }, message);
    assert.equal(asTyped(yours(message)), message.trimEnd(), message);
  }
});

test('a message of yours is cited whole as what you wrote: your comments on what it cites, then what was typed', () => {
  const quoted = [cite('the quote', { id: 3, n: 1 }, 'Please hold the release.'), cite('another'), cite('third', undefined, 'And this one?')];
  assert.equal(written(yours(citing(quoted, ''))), 'Please hold the release.\n\nAnd this one?');
  assert.equal(written(yours(citing(quoted, 'Check this'))), 'Please hold the release.\n\nAnd this one?\n\nCheck this');
  assert.equal(written(yours(citing([cite('only a quote')], ''))), '');
  assert.equal(written({ skills: [], cites: [], text: '' }), '', 'a message of images alone has no words to cite');
  assert.equal(written(yours('/skill:review the PR')), '/skill:review the PR');
});

test('a message that names skills anywhere runs each, as pi-optchat sends it: their files in front of it, then what it cites and what was typed, and it shows each skill where it was named', () => {
  const file = (name: string) => ({ name, path: `/home/.agents/skills/${name}/SKILL.md`, body: `# ${name}\n\nWhat it does.` });
  const block = ({ name, path, body }: ReturnType<typeof file>) => `<skill name="${name}" location="${path}">\n${body}\n</skill>`;
  const loop = file('sol-loop'), codex = file('use-codex'), quoted = [cite('the timer', { id: 12, n: 1 }, 'this one')];
  const typed = citing(quoted, 'review /skill:sol-loop, then ask /skill:use-codex.');
  const sent = `${block(loop)}\n\n${block(codex)}\n\n${typed}`, said = yours(sent);
  assert.deepEqual(said, { skills: [loop, codex], cites: quoted, text: 'review /skill:sol-loop, then ask /skill:use-codex.' });
  // Each is a chip where it was named, its full stop the words'; none is left over it.
  assert.deepEqual(inlined(said.text, said.skills), { pieces: ['review ', loop, ', then ask ', codex, '.'], above: [] });
  // It is copied and brought back as it was typed, with what it cites, and cited whole as what was written.
  assert.equal(asTyped(said), typed);
  assert.equal(written(said), 'this one\n\nreview /skill:sol-loop, then ask /skill:use-codex.');
  assert.equal(joined([sent, 'and why']), citing(quoted, 'review /skill:sol-loop, then ask /skill:use-codex.\n\nand why'));
  // A skill it runs and does not name (the one Pi took from its start) is over it, and is named in front of it as typed.
  const leading = yours(`${block(loop)}\n\n${block(codex)}\n\nthen /skill:use-codex`);
  assert.deepEqual(inlined(leading.text, leading.skills), { pieces: ['then ', codex], above: [loop] });
  assert.equal(asTyped(leading), '/skill:sol-loop then /skill:use-codex');
  // A name of no skill it runs stays words, as does one in code, even of a skill it runs.
  const words = 'try /skill:typo, `/skill:sol-loop` and\n~~~\n/skill:use-codex\n~~~\n/skill:use-codex';
  assert.deepEqual(inlined(words, []).pieces, [words]);
  assert.deepEqual(inlined(words, [loop, codex]).pieces, [words.slice(0, -'/skill:use-codex'.length), codex]);
  assert.deepEqual(inlined('a/skill:sol-loop b', [loop]), { pieces: ['a/skill:sol-loop b'], above: [loop] });
  // A skill named twice, once at the start, as pi-optchat sends it (Pi takes no name out of it): it comes back as typed.
  const twice = yours(`${block(loop)}\n\n/skill:sol-loop then /skill:sol-loop`);
  assert.deepEqual(inlined(twice.text, twice.skills).pieces, [loop, ' then ', loop]);
  for (const message of [twice, yours('/skill:sol-loop then /skill:sol-loop')]) {
    assert.equal(asTyped(message), '/skill:sol-loop then /skill:sol-loop');
    assert.equal(written(message), '/skill:sol-loop then /skill:sol-loop');
  }
  assert.equal(joined(['/skill:sol-loop then /skill:sol-loop', `${block(loop)}\n\n/skill:sol-loop then /skill:sol-loop`]), '/skill:sol-loop then /skill:sol-loop\n\n/skill:sol-loop then /skill:sol-loop');
});

test('a message just sent shows the skills the window\'s Pi lists as it will send them, and a settled one only those Pi sent', () => {
  const known = ['sol-loop', 'use-codex'], typed = (text: string, cites: Cite[] = []) => previewed({ skills: [], cites, text }, known);
  // Pi takes the one skill a message begins with out of it, named once with a space after it; pi-optchat leaves the rest named.
  assert.deepEqual(typed('/skill:sol-loop the last commit'), { skills: [{ name: 'sol-loop' }], cites: [], text: 'the last commit' });
  assert.deepEqual(typed('/skill:sol-loop'), { skills: [{ name: 'sol-loop' }], cites: [], text: '' });
  for (const text of ['/skill:sol-loop then /skill:sol-loop', '/skill:sol-loop, check', 'ask /skill:use-codex and /skill:sol-loop']) {
    const said = typed(text);
    assert.equal(said.text, text, text);
    assert.deepEqual(inlined(said.text, said.skills).above, [], text);
  }
  assert.deepEqual(typed('/skill:sol-loop x', [cite('a quote')]).skills, [{ name: 'sol-loop' }]);
  assert.equal(typed('/skill:sol-loop x', [cite('a quote')]).text, '/skill:sol-loop x');
  // A name it does not list, and one in code, is none; and what Pi sent is shown as Pi sent it.
  for (const text of ['/skill:typo hello', 'see `/skill:sol-loop`', '````\n```\n/skill:sol-loop\n```\n````']) assert.deepEqual(typed(text).skills, [], text);
  const sent = { skills: [{ name: 'use-codex', body: 'x' }], cites: [], text: 'and /skill:sol-loop' };
  assert.equal(previewed(sent, known), sent);
});
