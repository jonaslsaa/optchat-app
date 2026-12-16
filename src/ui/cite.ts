import type { Line } from '../protocol.ts';
import { code, inCode } from './code.ts';
import { key } from './memory.ts';

/** Where something is in a profile's memory, as pi-optchat names it: the `n` messages from `id` on, so a message is `n` 1. */
export type Place = Pick<Line, 'id' | 'n'>;
/** Something a message cites: the words, where in the memory they are (so that the agent can read what is around them), and
 * an optional comment you attached to that citation. A line cited whole has no words but its first ones, and what is not in
 * the log yet (a reply in a run, a connected window's conversation) no place. */
export interface Cite { text: string; at?: Place; comment?: string }

/** How much of what is cited goes with the message: the agent can zoom to the rest. A comment on one is yours, and goes whole. */
const CAP = 8000, LINE = 200;
// Cut to `cap` with the "…": never through a character that takes two code units (an emoji), which would leave half of it.
const cut = (text: string, cap: number) => {
  if (text.length <= cap) return text;
  const kept = text.slice(0, cap - 1);
  return `${(/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept).trimEnd()}…`;
};
/** What was selected, or a message of the chat cited whole, as a citation; and a line of the memory cited whole, by how it begins. */
export const cite = (text: string, at?: Place, comment?: string): Cite => {
  const note = comment?.trim();
  return { text: cut(text.trim(), CAP), ...at && { at }, ...note && { comment: note } };
};
export const whole = (at: Place, text = '', comment?: string): Cite => {
  const note = comment?.trim();
  return { text: cut(text.trim(), LINE), at, ...note && { comment: note } };
};
/** A citation with a new comment, or without one when blank. */
export const commented = (item: Cite, comment: string): Cite => {
  const note = comment.trim(), { comment: _, ...rest } = item;
  return note ? { ...rest, comment: note } : rest;
};

const same = (one: Cite, other: Cite) => one.text === other.text && one.at?.id === other.at?.id && one.at?.n === other.at?.n;
/** Each citation of a message paired with the first of `marks` made for the same words at the same place that no citation
 * before it took (its comment may have changed since): so a mark follows its citation wherever the message moves it, and is
 * left over once that is gone. */
export function paired<Mark extends { cite: Cite }>(cites: readonly Cite[], marks: readonly Mark[]): (Mark | undefined)[] {
  const left = [...marks];
  return cites.map(cite => {
    const at = left.findIndex(mark => same(mark.cite, cite));
    return at < 0 ? undefined : left.splice(at, 1)[0];
  });
}

/** A place as it is written: a message by its number, a line as pi-optchat's view heads it (`id+n`). */
export const named = (at: Place) => at.n === 1 ? String(at.id) : key(at);
/** What a citation is called on its chip in the composer: your comment when it has one, else the quote (the first nonempty line
 * for an unplaced quote, such as a diagnostic), and a line with no words by its place. */
export const called = ({ text, at, comment }: Cite) => comment?.trim() || (at ? text || `Memory ${named(at)}` : text.trim().split('\n', 1)[0].trimEnd());
/** Whether a citation's place is worth showing in the chat: a number tells you something only for a line of several messages,
 * or for a citation with no words of its own, where it stands in for them. A quote from the chat is its words. */
export const placed = ({ text, at }: Cite) => at && (at.n > 1 || !text) ? at : undefined;
export function place(name = ''): Place | undefined {
  const [, id, n = '1'] = /^(\d+)(?:\+([1-9]\d*))?$/.exec(name) ?? [];
  return id === undefined ? undefined : { id: Number(id), n: Number(n) };
}

// Only what would end a citation or its comment early is written another way, so that what is cited reads as it was said: code
// keeps its `<`.
const escaped = (text: string, tag: 'cite' | 'comment') =>
  text.replace(tag === 'cite' ? /&(?=(?:amp|lt);)|<(?=\/cite>)/g : /&(?=(?:amp|lt);)|<(?=\/comment>)/g, sign => sign === '&' ? '&amp;' : '&lt;');
const plain = (text: string) => text.replace(/&(amp|lt);/g, (_, name: string) => name === 'amp' ? '&' : '<');
const TAG = /<cite(?: zoom="([\d+]+)")?(?:\/>|>([\s\S]*?)<\/cite>)(?:\r?\n<comment>([\s\S]*?)<\/comment>)?(?:\r?\n)?/g, HEAD = new RegExp(`^(?:${TAG.source})+`);
/** A message with what it cites: the citations first, a line each (each with its `<comment>` on the next line when it has one),
 * then what was typed. The agent reads it as it is written here and the page draws it (`cited`), so this is the one place that
 * says how. The place is named after the agent's `zoom` tool, which opens it: a real model goes and reads it then, and under
 * other names mostly says that it could. */
export function citing(cites: readonly Cite[], typed: string) {
  if (!cites.length) return typed;
  const line = ({ text, at, comment }: Cite) => {
    const note = comment?.trim();
    return `<cite${at ? ` zoom="${named(at)}"` : ''}${text ? `>${escaped(text, 'cite')}</cite>` : '/>'}${note ? `\n<comment>${escaped(note, 'comment')}</comment>` : ''}`;
  };
  return `${cites.map(line).join('\n')}\n\n${typed}`;
}
/** What a message cites, and what was typed under it: `citing`, read back. Only what a message begins with is a citation. */
export function cited(message: string): { cites: Cite[]; text: string } {
  const head = HEAD.exec(message)?.[0];
  if (!head) return { cites: [], text: message };
  const cites = [...head.matchAll(TAG)].map(([, name, text = '', comment]): Cite => {
    const at = place(name), note = comment === undefined ? undefined : plain(comment).trim();
    return { text: plain(text), ...at && { at }, ...note && { comment: note } };
  });
  return { cites, text: message.slice(head.length).replace(/^\r?\n/, '') };
}
/** A skill a message runs: `/skill:name`, which Pi sends as the skill's file (`body`, from `path`) in front of the message. One
 * that is only previewed (`previewed`) has only the name. */
export interface Skill { name: string; path?: string; body?: string }
// Pi's own format for a skill it sends (its `parseSkillBlock`), one after another as pi-optchat puts several in front of a
// message, each with a blank line under it, or one newline over the images sent alone (as pi-optchat logs them).
const SKILL = /<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n?|$)/gy;
/** A skill named in what was typed, as pi-optchat finds one: at the start or after a space, by a name Pi takes for one (lowercase
 * letters, digits and hyphens), so the comma or full stop after it is not its. */
const NAMED = /(?<=^|\s)\/skill:([a-z0-9][a-z0-9-]*)(?![\w-])/g;
/** The skills named in what was typed, each time it is named and in order, where they are: not in code (`code.ts`). */
export function skillNames(text: string) {
  const ranges = code(text);
  return [...text.matchAll(NAMED)].filter(match => !inCode(ranges, match.index)).map(match => ({ name: match[1], at: match.index, end: match.index + match[0].length }));
}
// The note Pi adds under your message for each picture it made smaller (its `formatDimensionNote`): for the model, not you.
// Other notes stay: one that a picture could not be sent says it never arrived.
const RESIZED = /\n*^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+\.\d+ to map to original image\.\]$/gm;
/** Your message as the chat shows it: the skills it runs, what it cites, and what was typed, which may name skills in it. */
export interface Yours { skills: Skill[]; cites: Cite[]; text: string }
/** Leading `<skill>` blocks Pi or pi-optchat put in front of a message, and the text that follows them. */
export function leadingSkills(message: string): { skills: Skill[]; text: string } {
  // Sticky, the blocks are those the message begins with, one right after another.
  const blocks = [...message.matchAll(SKILL)];
  if (!blocks.length) return { skills: [], text: message };
  return {
    skills: blocks.map(([, name, path, body]) => ({ name, path, body })),
    text: message.slice(blocks.reduce((end, [block]) => end + block.length, 0)),
  };
}
/** Your message, read as Pi sent it or as it was typed: the skills Pi sent in front of it (the one it begins with, as Pi sends
 * it, or those pi-optchat found in it), then what it cites (`cited`) and what was typed under that. As typed, it runs none:
 * only Pi knows which of the names in it are skills, until it has sent them. */
export function yours(said: string): Yours {
  const { skills, text: rest } = leadingSkills(said.replace(RESIZED, ''));
  const { cites, text } = cited(rest);
  return { skills, cites, text: skills.length ? text.trim() : text };
}
/** Your message as Pi will send it, while it has not yet (the row shown the moment it is sent): the skills named in it that
 * the window's Pi lists (`known`), by their names. As pi-optchat leaves it to Pi, a message that begins with the one skill it
 * names, once and with a space or nothing after it, runs it with the name taken out; any other names stay where they are. */
export function previewed(said: Yours, known: readonly string[]): Yours {
  const names = said.skills.length ? [] : skillNames(said.text).map(({ name }) => name).filter(name => known.includes(name)), unique = [...new Set(names)];
  if (!unique.length) return said;
  const [only] = unique, lead = `/skill:${only}`;
  if (!said.cites.length && names.length === 1 && (said.text === lead || said.text.startsWith(`${lead} `))) return { ...said, skills: [{ name: only }], text: said.text.slice(lead.length).trim() };
  return { ...said, skills: unique.map(name => ({ name })) };
}
/** A piece of what was typed: its words, or a skill it names. */
export type Piece = string | Skill;
/** What was typed, with the skills the message runs as themselves where it names them (`pieces`). A name of no skill it runs,
 * and one in code, stay words. The skills it runs that it does not name are `above` it: the one it began with, which Pi takes
 * out of it. */
export function inlined(text: string, skills: readonly Skill[]) {
  const pieces: Piece[] = [], named = new Set<string>();
  let from = 0;
  for (const { name, at, end } of skillNames(text)) {
    const skill = skills.find(skill => skill.name === name);
    if (!skill) continue;
    if (at > from) pieces.push(text.slice(from, at));
    pieces.push(skill);
    named.add(name);
    from = end;
  }
  if (from < text.length) pieces.push(text.slice(from));
  return { pieces, above: skills.filter(skill => !named.has(skill.name)) };
}
/** What you wrote in a message, which is how it is cited whole: your comments on what it cites, in order, and what was typed
 * with the skills it runs. Not what it cites: the agent reads that where the citation's place sends it. */
export const written = ({ skills, cites, text }: Yours) => [...cites.flatMap(({ comment }) => comment || []), asTyped({ skills, cites: [], text })].filter(Boolean).join('\n\n');
/** Your message as it was typed, which is how it is copied, brought back and sent again: `yours`, written back. A skill it runs
 * and does not name is named in front of what was typed, as it was. */
export const asTyped = ({ skills, cites, text }: Yours) => citing(cites, [...inlined(text, skills).above.map(({ name }) => `/skill:${name}`), text].filter(Boolean).join(' ')).trimEnd();
/** Messages that go back into the composer as one: what they cite, then what they say. */
export function joined(messages: readonly string[]) {
  const all = messages.map(yours);
  return citing(all.flatMap(({ cites }) => cites), all.flatMap(said => asTyped({ ...said, cites: [] }) || []).join('\n\n'));
}
