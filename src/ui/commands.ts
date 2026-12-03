import type { Command, WindowState } from '../protocol.ts';
import { coded } from './code.ts';

/** pi-optchat's `/optchat` is one command to Pi, with a word after it for what to do. These answer in the app, by a dialog
 * and a notice. The others open a screen of the terminal (`profile`, `settings`, `model`, `agents`, `agents model`, `usage`,
 * `activity`: over RPC pi-optchat 0.11.13 answers each "requires interactive Pi"), as `/optchat` alone offers them, and
 * `browse` opens what the memory view shows here. */
const OPTCHAT: Command[] = [
  { name: 'optchat instructions', description: 'Edit this profile\'s instructions', source: 'extension' },
  { name: 'optchat import', description: 'Import conversations into this profile, or resume or discard an import that was paused', source: 'extension' },
];
/** pi-optchat's commands for a connected window: in the main chat it answers that they are not for it. */
const CONNECTED = ['complete', 'tell-main'];
const ORDER: Command['source'][] = ['prompt', 'skill', 'extension'];
export const SOURCES: Record<Command['source'], string> = { prompt: 'Prompt templates', skill: 'Skills', extension: 'Commands' };

/** The commands a window's list has, of those its Pi knows: your prompt templates, your skills, then what extensions add. Of
 * pi-optchat's own, the ones that do something in this window. */
export function offered(commands: readonly Command[], role: WindowState['role']): Command[] {
  return commands.flatMap(command => command.source !== 'extension' ? [command]
    : command.name === 'optchat' ? role === 'main' ? OPTCHAT : []
    : role === 'main' && CONNECTED.includes(command.name) ? [] : [command])
    .toSorted((a, b) => ORDER.indexOf(a.source) - ORDER.indexOf(b.source));
}
/** What a message asks the list for: the name typed so far, while the message is a `/` and no more than a name. */
export const asked = (text: string) => text.startsWith('/') && !text.includes('\n') ? text.slice(1).toLowerCase() : undefined;
/** The commands whose name has what was typed in it, the best first: the one of that very name, then one that begins with it,
 * then one a word of whose name does (`skill:sol-loop` for `sol`), then the rest. What is typed after a name matches none, so the list is gone by then. */
export function matching(commands: readonly Command[], typed: string): Command[] {
  const rank = ({ name }: Command) => { const at = name.toLowerCase().indexOf(typed); return at < 0 ? Infinity : at > 0 ? /[\s:\-_.]/.test(name[at - 1]) ? 2 : 3 : name.length === typed.length ? 0 : 1; };
  return commands.filter(command => rank(command) < Infinity).toSorted((a, b) => rank(a) - rank(b));
}

/** The skills of the commands a window's Pi knows, by their own names (`sol-loop`, not `skill:sol-loop`). */
export const skillsOf = (commands: readonly Command[]) => commands.flatMap(command => command.source === 'skill' ? { ...command, name: command.name.slice('skill:'.length) } : []);
/** A `/` the caret is in further on in a message, or in one that cites (where a command is no command): at the start or after a
 * space, then what is typed up to the caret (`query`). A skill can be named there, and only a skill: pi-optchat sends a skill
 * named anywhere in a message. A path (`/usr/bin`) has a `/` in it, and is none, and in code there is none (`coded`). */
export interface Naming { start: number; query: string }
export function naming(text: string, caret: number): Naming | undefined {
  const found = /(^|\s)\/([^\s/]*)$/.exec(text.slice(0, caret)), start = found && found.index + found[1].length;
  return found && start !== null && !coded(text, start) ? { start, query: found[2].toLowerCase() } : undefined;
}
/** The skills whose name has what was typed after the `/`, the best first (`matching`), also where `skill:` was typed too. */
export const skilling = (skills: readonly Command[], query: string) => matching(skills, query.replace(/^skill:/, ''));
/** The message with the `/` the caret is in made the skill picked, `/skill:name`, and the caret after it and the space after it:
 * one is put there at the end of the message. What the name had after the caret goes with it, and only that: a colon, a comma
 * or a line after it stays. Only a `skill` being typed has a colon in it, and the name after that. */
export function named(text: string, caret: number, { start }: Naming, name: string) {
  const after = text.slice(caret), word = /^[\w-]*/.exec(after)?.[0] ?? '', prefix = !text.slice(start, caret).includes(':') && /^\/skill$/i.test(text.slice(start, caret) + word) && after[word.length] === ':';
  const value = `/skill:${name}`, rest = after.slice(prefix ? word.length + 1 + (/^[\w-]*/.exec(after.slice(word.length + 1))?.[0].length ?? 0) : word.length), space = rest ? /^[ \t]/.test(rest) ? 1 : 0 : 1;
  return { text: text.slice(0, start) + value + (rest || ' '), caret: start + value.length + space };
}
