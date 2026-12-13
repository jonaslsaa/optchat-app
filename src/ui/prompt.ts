import { skillNames } from './cite.ts';
import { code, coded, inCode } from './code.ts';

/** What the composer shows as a chip in the words, for what the message names: a skill (`/skill:name`) or a file (`@path`,
 * `quoted` when it was written `@"path"` with no space in it). The message itself is only ever its text: a chip is how a
 * stretch of it looks while it is typed (`written`), letter for letter. */
export type Chip = { kind: 'skill'; name: string } | { kind: 'file'; path: string; quoted?: boolean };
/** A piece of a line of the composer: words, or a chip. */
export type Token = string | Chip;
/** The composer's lines, as the editor holds them: one paragraph each. */
export type Lines = readonly (readonly Token[])[];
/** What may be a chip: the skills the window's Pi lists, and the files that are known to be files (picked from the `@` list,
 * dropped, or that the server said are there). An `@word` that is none of them (`@jonas`, `@tiptap/core`) stays words. */
export interface Known { skills: readonly string[]; files: readonly string[] }
/** What is being typed in the editor, where an unclosed backtick before a name already makes it code (`coded`), and a name
 * the caret is in or right after is no chip yet (`caret`; a paste or a pick has none). */
export interface Typing { caret?: number }

/** A path as Pi's `@` reads one: quoted when it has a space in it. */
export const tag = (path: string) => /\s/.test(path) ? `@"${path}"` : `@${path}`;
/** The text a chip stands for, as it was written, which is what is sent and copied. */
export const written = (chip: Chip) => chip.kind === 'skill' ? `/skill:${chip.name}` : chip.quoted ? `@"${chip.path}"` : tag(chip.path);
const width = (token: Token) => typeof token === 'string' ? token.length : written(token).length;
/** The lines as the message they are. */
export const serialized = (lines: Lines) => lines.map(line => line.map(token => typeof token === 'string' ? token : written(token)).join('')).join('\n');

// An `@` at the start or after a space, then a path (quoted, for one with a space in it) up to a space or the end.
const FILE = /(?<=^|\s)@(?:"([^"\n]+)"|([^\s"]+))(?=\s|$)/g;
/** The paths `text` names with an `@`, not in code: what the server is asked are files. */
export function pathsIn(text: string) {
  const ranges = code(text);
  return [...new Set([...text.matchAll(FILE)].filter(match => !inCode(ranges, match.index)).map(match => match[1] ?? match[2]))];
}
export type Found = { from: number; to: number; chip: Chip };
/** Where `text` names something `known` as a chip, not in code: a skill as pi-optchat finds one, and a file as Pi's `@` names
 * one. They never overlap: of two that do, the one that starts first (or is longer) is the chip. */
export function chipsIn(text: string, known: Known, typing?: Typing): Found[] {
  const ranges = code(text), caret = typing?.caret;
  const found: Found[] = [
    ...skillNames(text).filter(({ name }) => known.skills.includes(name)).map(({ name, at, end }) => ({ from: at, to: end, chip: { kind: 'skill', name } as const })),
    ...[...text.matchAll(FILE)].filter(match => known.files.includes(match[1] ?? match[2])).map(match => ({
      from: match.index, to: match.index + match[0].length, chip: { kind: 'file', path: match[1] ?? match[2], ...match[1] !== undefined && !/\s/.test(match[1]) && { quoted: true } } as const,
    })),
  ];
  let end = 0;
  return found
    .filter(({ from, to }) => !(typing ? coded(text, from) : inCode(ranges, from)) && !(caret !== undefined && from < caret && caret <= to))
    .toSorted((a, b) => a.from - b.from || b.to - a.to)
    .filter(({ from, to }) => from >= end && (end = to, true));
}

/** `text` as the composer's lines, with `found` as chips. */
function built(text: string, found: readonly Found[]): Token[][] {
  const lines: Token[][] = [[]];
  const words = (from: number, to: number) => text.slice(from, to).split('\n').forEach((part, k) => { if (k) lines.push([]); if (part) lines.at(-1)!.push(part); });
  let at = 0;
  for (const { from, to, chip } of found) { words(at, from); lines.at(-1)!.push(chip); at = to; }
  words(at, text.length);
  return lines;
}
/** A message as the composer's lines, with what it names as chips (`chipsIn`). */
export const parsed = (text: string, known: Known, typing?: Typing) => built(text, chipsIn(text, known, typing));

/** What changes once what was typed settles: chips that are now in code are words again (`words`), and words that name a
 * chip (`chipsIn`) are one (`chips`). Any other chip stays one: a chip is not taken back into words by what is typed by it. */
export function settled(lines: Lines, known: Known, typing?: Typing): { words: Found[]; chips: Found[] } {
  const text = serialized(lines), ranges = code(text), words: Found[] = [], spans: [number, number][] = [];
  let at = 0;
  for (const line of lines) {
    for (const token of line) {
      const to = at + width(token);
      // A chip is no words to make chips of: one in code only becomes words.
      if (typeof token !== 'string') { if (inCode(ranges, at)) words.push({ from: at, to, chip: token }); at = to; continue; }
      if (spans.at(-1)?.[1] === at) spans.at(-1)![1] = to; else spans.push([at, to]);
      at = to;
    }
    at += 1;
  }
  return { words, chips: chipsIn(text, known, typing).filter(({ from, to }) => spans.some(([start, end]) => from >= start && to <= end)) };
}

/** Where `offset` in the message is in the editor's document, whose paragraphs each open and close one place, and where a chip
 * is one: one in a chip is after it, and one at its start before it. */
export function posAt(lines: Lines, offset: number) {
  let pos = 1, left = Math.max(0, offset);
  for (const [k, line] of lines.entries()) {
    const length = line.reduce((sum, token) => sum + width(token), 0);
    if (left <= length || k === lines.length - 1) {
      for (const token of line) {
        const size = width(token);
        if (typeof token === 'string' && left <= size) return pos + left;
        if (typeof token !== 'string' && left < size) return pos + (left > 0 ? 1 : 0);
        left -= size; pos += typeof token === 'string' ? size : 1;
      }
      return pos;
    }
    left -= length + 1;
    pos += line.reduce((sum, token) => sum + (typeof token === 'string' ? token.length : 1), 0) + 2;
  }
  return pos;
}
/** Where `pos` in the editor's document is in the message (`posAt` turned round). */
export function offsetAt(lines: Lines, pos: number) {
  let at = 0, start = 1;
  for (const line of lines) {
    const size = line.reduce((sum, token) => sum + (typeof token === 'string' ? token.length : 1), 0);
    if (pos <= start + size) {
      let left = pos - start;
      for (const token of line) {
        if (left <= 0) break;
        const step = typeof token === 'string' ? Math.min(left, token.length) : 1;
        at += typeof token === 'string' ? step : written(token).length; left -= step;
      }
      return at;
    }
    at += line.reduce((sum, token) => sum + width(token), 0) + 1;
    start += size + 2;
  }
  return Math.max(0, at - 1);
}
