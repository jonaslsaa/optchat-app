import { skillNames } from './cite.ts';
import { code, inCode } from './code.ts';

/** What the composer shows as a chip in the words, for what the message names: a skill (`/skill:name`) or a file (`@path`).
 * The message itself is only ever its text: a chip is how a stretch of it looks while it is typed (`written`). */
export type Chip = { kind: 'skill'; name: string } | { kind: 'file'; path: string };
/** A piece of a line of the composer: words, or a chip. */
export type Token = string | Chip;
/** The composer's lines, as the editor holds them: one paragraph each. */
export type Lines = readonly (readonly Token[])[];

/** A path as Pi's `@` reads one: quoted when it has a space in it. */
export const tag = (path: string) => /\s/.test(path) ? `@"${path}"` : `@${path}`;
/** The text a chip stands for, which is what is sent and copied. */
export const written = (chip: Chip) => chip.kind === 'skill' ? `/skill:${chip.name}` : tag(chip.path);
const width = (token: Token) => typeof token === 'string' ? token.length : written(token).length;
/** The lines as the message they are. */
export const serialized = (lines: Lines) => lines.map(line => line.map(token => typeof token === 'string' ? token : written(token)).join('')).join('\n');

// An `@` at the start or after a space, then a path (quoted, for one with a space in it) up to a space or the end.
const FILE = /(?<=^|\s)@(?:"([^"\n]+)"|([^\s"]+))(?=\s|$)/g;
/** Where `text` names something the composer shows as a chip: a skill of the ones the window's Pi lists (`skills`), as
 * pi-optchat finds one, and a file, as Pi's `@` names one, neither in code. A name the caret is in or right after is still
 * being typed, and is no chip yet (`caret`). */
export function chipsIn(text: string, skills: readonly string[], caret?: number) {
  const ranges = code(text), typing = (from: number, to: number) => caret !== undefined && from < caret && caret <= to;
  const found = [
    ...skillNames(text).filter(({ name }) => skills.includes(name)).map(({ name, at, end }) => ({ from: at, to: end, chip: { kind: 'skill', name } as Chip })),
    ...[...text.matchAll(FILE)].filter(match => !inCode(ranges, match.index)).map(match => ({ from: match.index, to: match.index + match[0].length, chip: { kind: 'file', path: match[1] ?? match[2] } as Chip })),
  ];
  return found.filter(({ from, to }) => !typing(from, to)).toSorted((a, b) => a.from - b.from);
}

/** A message as the composer's lines, with what it names as chips (`chipsIn`). */
export function parsed(text: string, skills: readonly string[], caret?: number): Token[][] {
  const lines: Token[][] = [[]], found = chipsIn(text, skills, caret);
  const words = (from: number, to: number) => text.slice(from, to).split('\n').forEach((part, k) => { if (k) lines.push([]); if (part) lines.at(-1)!.push(part); });
  let at = 0;
  for (const { from, to, chip } of found) { words(at, from); lines.at(-1)!.push(chip); at = to; }
  words(at, text.length);
  return lines;
}

/** The new chips in what is typed: what names a chip in the words of a line, where no chip is yet (one is never taken back
 * into words), as `chipsIn` finds them, by where they are in the message. */
export function fresh(lines: Lines, skills: readonly string[], caret?: number) {
  const words: [number, number][] = [];
  let at = 0;
  for (const line of lines) {
    for (const token of line) { if (typeof token === 'string') words.push([at, at + token.length]); at += width(token); }
    at += 1;
  }
  return chipsIn(serialized(lines), skills, caret).filter(({ from, to }) => words.some(([start, end]) => from >= start && to <= end));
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
