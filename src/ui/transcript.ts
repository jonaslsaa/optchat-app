import { parseWindowOpened, said as recorded } from 'pi-optchat/core';
import type { Message, PiRecord, Result } from '../protocol.ts';
import { asTyped, leadingSkills, yours, type Cite, type Place, type Skill } from './cite.ts';

/** What the chat shows, and how it gets there. The chat is the profile's log: every item is a log entry, or what a message Pi
 * has not logged yet will be logged as, so a reply looks the same while it streams, after it is logged, and a year later.
 * Nothing here touches the DOM. */

/** A message as Pi writes it in its records (its docs: message-types.md), read only as far as the chat needs. */
export interface PiMessage { role: string; timestamp: number; content?: unknown; stopReason?: string; errorMessage?: string; toolName?: string; display?: boolean; customType?: string }

/** A block of the reply being written. A tool call's arguments arrive as JSON text (`json`) until its end has them whole. */
type Block = { type: 'text'; text: string } | { type: 'thinking'; thinking: string } | { type: 'toolCall'; id: string; name: string; arguments?: unknown; json: string };

/** One thing that was said, as pi-optchat logs it: your words, a piece of the reply, a tool call or its result, a report. */
export interface Line extends Pick<Message, 'kind' | 'text' | 'date'> {
  /** Still being written. */
  streaming?: boolean;
  /** The tool call's id, while Pi may still be running it. */
  call?: string;
  /** Part of a connected window's handoff: what its agent wrote for the main chat when the conversation was completed. */
  handoff?: boolean;
  /** Your message as it was sent, before Pi's copy of it is in the chat (`Live.sent`): Pi has not read the skills it names yet. */
  pending?: boolean;
  /** The images of your message or of a tool's result, as addresses the page can draw, while it is not in the log, which names
   * them by their files. */
  images?: string[];
}
/** A line in its place in the chat. `key` is its number in the profile's log (in a connected window, in its conversation), so it
 * is the same while the line streams, once it is logged, and whichever pages of the log are loaded. */
export interface Item extends Line { key: number }
export interface Live {
  /** The last record applied. */
  seq: number;
  running: boolean;
  /** The latest run's finished messages. */
  messages: PiMessage[];
  /** The reply being written: when it began, and its blocks as far as they have got. */
  streaming?: { timestamp: number; blocks: Block[] };
  /** Tools Pi is running, by call id, with what they have printed so far. */
  tools: Record<string, string>;
  queued: { steering: string[]; followUp: string[] };
  /** What Pi's extensions show: statuses by key, and the dialogs waiting for an answer. */
  status: Record<string, string>;
  dialogs: PiRecord[];
  /** What Pi or an extension said in passing (`notify`): why a message was refused, a warning, a thing it did. Each is said
   * once, and none is part of the chat or of memory. */
  notices: Notice[];
  /** What Pi is doing besides answering: retrying, compacting. */
  activity?: string;
  /** Your message, from when you send it until Pi has it: it is in the chat at once, Pi's own copy takes its place, and it is
   * taken back if it was not sent. It is only here: nothing keeps it. */
  sent?: PiMessage;
}
export interface Notice { text: string; kind: 'info' | 'warning' | 'error' }
export const idle = (): Live => ({ seq: 0, running: false, messages: [], tools: {}, queued: { steering: [], followUp: [] }, status: {}, dialogs: [], notices: [] });

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
export const isMessage = (value: unknown): value is PiMessage => isObject(value) && typeof value.role === 'string' && typeof value.timestamp === 'number';
const strings = (value: unknown) => Array.isArray(value) ? value.filter(v => typeof v === 'string') : [];
/** A message's or a tool result's words; an image is named as pi-optchat's log would, without its name. */
export function words(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => !isObject(part) ? '' : part.type === 'text' && typeof part.text === 'string' ? part.text : part.type === 'image' ? '[image]' : '').filter(Boolean).join('\n');
}

/** The next state after one of Pi's records (its docs: json.md, rpc-extension-ui.md). `seq` 0 is for records that stand outside the
 * run: what `records` returns as `ui`. */
export function apply(live: Live, record: PiRecord, seq = 0): Live {
  const next = { ...live, seq: seq || live.seq };
  switch (record.type) {
    case 'agent_start': return live.running ? next : { ...next, running: true, messages: [], streaming: undefined, tools: {}, activity: undefined };
    case 'agent_settled': return { ...next, running: false, streaming: undefined, tools: {}, activity: undefined };
    case 'message_start': return isMessage(record.message) && record.message.role === 'assistant' ? { ...next, streaming: { timestamp: record.message.timestamp, blocks: [] } } : next;
    case 'message_update': return live.streaming && isObject(record.assistantMessageEvent) ? { ...next, streaming: { ...live.streaming, blocks: written(live.streaming.blocks, record.assistantMessageEvent) } } : next;
    case 'message_end': return isMessage(record.message) ? { ...next, messages: [...live.messages, record.message], streaming: record.message.role === 'assistant' ? undefined : live.streaming, sent: record.message.role === 'user' ? undefined : live.sent } : next;
    case 'tool_execution_start': return typeof record.toolCallId === 'string' ? { ...next, tools: { ...live.tools, [record.toolCallId]: '' } } : next;
    case 'tool_execution_update': return typeof record.toolCallId === 'string' && isObject(record.partialResult) ? { ...next, tools: { ...live.tools, [record.toolCallId]: words(record.partialResult.content) } } : next;
    case 'tool_execution_end': { const { [String(record.toolCallId)]: _, ...tools } = live.tools; return { ...next, tools }; }
    case 'queue_update': return { ...next, queued: { steering: strings(record.steering), followUp: strings(record.followUp) } };
    case 'auto_retry_start': return { ...next, activity: `Retrying (${record.attempt} of ${record.maxAttempts}): ${record.errorMessage}` };
    case 'compaction_start': return { ...next, activity: 'Compacting' };
    case 'auto_retry_end': case 'compaction_end': return { ...next, activity: undefined };
    case 'extension_ui_request': return shown(next, record);
    default: return next;
  }
}
/** One streaming event of a reply, as RPC mode writes it: a block starts, grows by deltas and ends with its whole content, each
 * named by its place in the reply (`contentIndex`). The events carry no copy of the reply so far, so the deltas are added up here. */
function written(blocks: Block[], event: Record<string, unknown>): Block[] {
  const at = typeof event.contentIndex === 'number' ? event.contentIndex : -1, block = blocks[at], delta = typeof event.delta === 'string' ? event.delta : '';
  const put = (block: Block) => { const next = [...blocks]; next[at] = block; return next; };
  switch (event.type) {
    case 'text_start': return put({ type: 'text', text: '' });
    case 'thinking_start': return put({ type: 'thinking', thinking: '' });
    case 'toolcall_start': return put({ type: 'toolCall', id: String(event.id), name: String(event.toolName), json: '' });
    case 'text_delta': return block?.type === 'text' ? put({ ...block, text: block.text + delta }) : blocks;
    case 'thinking_delta': return block?.type === 'thinking' ? put({ ...block, thinking: block.thinking + delta }) : blocks;
    case 'toolcall_delta': return block?.type === 'toolCall' ? put({ ...block, json: block.json + delta }) : blocks;
    case 'text_end': return typeof event.content === 'string' ? put({ type: 'text', text: event.content }) : blocks;
    case 'thinking_end': return typeof event.content === 'string' ? put({ type: 'thinking', thinking: event.content }) : blocks;
    case 'toolcall_end': return isObject(event.toolCall) ? put({ type: 'toolCall', id: String(event.toolCall.id), name: String(event.toolCall.name), arguments: event.toolCall.arguments, json: '' }) : blocks;
    default: return blocks;
  }
}
function shown(live: Live, record: PiRecord): Live {
  const { method, statusKey, statusText, message: text, notifyType: kind } = record;
  if (method === 'notify') return typeof text === 'string' && text ? { ...live, notices: [...quiet(live, text).notices, { text, kind: kind === 'warning' || kind === 'error' ? kind : 'info' }] } : live;
  if (method === 'setStatus' && typeof statusKey === 'string') {
    const { [statusKey]: _, ...status } = live.status;
    return { ...live, status: typeof statusText === 'string' ? { ...status, [statusKey]: statusText } : status };
  }
  return method === 'select' || method === 'confirm' || method === 'input' || method === 'editor' ? { ...live, dialogs: [...live.dialogs.filter(d => d.id !== record.id), record] } : live;
}
/** A window's state from what `records` answered: the latest run, then what stands now (`ui`). The run's own records say what
 * was shown at the time, a dialog answered since among it, so only `ui` counts for that. */
export function replay({ ui, records }: { ui: PiRecord[]; records: { seq: number; record: PiRecord }[] }, seq: number): Live {
  const run = records.reduce((live, { seq, record }) => apply(live, record, seq), idle());
  return ui.reduce<Live>((live, record) => apply(live, record), { ...run, seq: Math.max(seq, run.seq), status: {}, dialogs: [] });
}
/** A window whose Pi has stopped: what its run said stays, and nothing is running, being written or asked any more. Pi can die
 * in a run, and then no `agent_settled` says so. */
export const stopped = (live: Live): Live => ({ ...live, running: false, streaming: undefined, tools: {}, dialogs: [], activity: undefined, sent: undefined });
/** Without a notice that was dismissed, or without any: they were read, or the next message is on its way. */
export function quiet(live: Live, text?: string): Live { return { ...live, notices: text === undefined ? [] : live.notices.filter(notice => notice.text !== text) }; }
/** Without the dialog `id`: it was answered, or its time ran out. */
export const without = (live: Live, id: unknown): Live => ({ ...live, dialogs: live.dialogs.filter(dialog => dialog.id !== id) });

const date = (message: PiMessage) => new Date(message.timestamp).toISOString();
/** What pi-optchat logs a message as, by its own `said`: your words as `user`, a reply's text as `talk` and its tool calls as
 * `tool`, a tool's result and a failed reply as `echo`. What OptChat itself puts in the chat (a subagent's report) is Pi's
 * custom message, which pi-optchat logs as `work` where it sends it. A tool call keeps its id, which the log does not have.
 * The log names an image by its file, which is not written yet: your message and a tool's result keep theirs. An agent's tool results
 * have only references to the images in its session file (agents.ts). */
export function said(message: PiMessage, streaming = false): Line[] {
  const report = message.role === 'custom' && message.display !== false && words(message.content);
  const calls = Array.isArray(message.content) ? message.content.flatMap(block => isObject(block) && block.type === 'toolCall' ? String(block.id) : []) : [];
  const images = (message.role === 'user' || message.role === 'toolResult') && Array.isArray(message.content) ? message.content.flatMap(block => {
    if (!isObject(block) || block.type !== 'image') return [];
    if (typeof block.data === 'string') return `data:${String(block.mimeType)};base64,${block.data}`;
    return typeof block.ref === 'string' && /^[a-zA-Z0-9-]+\/\d+$/.test(block.ref) ? block.ref : [];
  }) : [];
  return (report ? [['work', report] as const] : recorded(message, { imageRef: () => images.length ? '' : '[image]' })).map(([kind, text]) => {
    const call = kind === 'tool' ? calls.shift() : undefined;
    return { kind, text, date: date(message), ...streaming && { streaming }, ...call && { call }, ...images.length && { images } };
  });
}
/** The reply being written, as the lines it will become. A tool call is shown with its arguments as far as they parse. */
function writing({ timestamp, blocks }: NonNullable<Live['streaming']>): Line[] {
  // A block can be missing: the array has a hole where a later block started first.
  const content = Array.from(blocks, block => block?.type === 'toolCall' && block.arguments === undefined ? { ...block, arguments: partial(block.json) } : block).filter(block => block !== undefined);
  return said({ role: 'assistant', timestamp, content }, true);
}
function partial(json: string): unknown {
  try { return JSON.parse(json); } catch { return json ? { '…': json } : {}; }
}
/** What the reply being written has thought so far, the thought of each of its messages one after the other, and whether it is
 * thinking now (its last block is thought). pi-optchat does not log thought, so a reply has it only while it is being written. */
export interface Thinking { text: string; now: boolean }
export function thinking({ messages, streaming }: Live): Thinking {
  // The reply is what came after your last message: one that steered the run begins another.
  const reply = messages.slice(messages.findLastIndex(message => message.role === 'user') + 1);
  const blocks: unknown[] = [...reply.flatMap(message => message.role === 'assistant' && Array.isArray(message.content) ? message.content : []), ...streaming?.blocks ?? []];
  const text = blocks.flatMap(block => isObject(block) && block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim() ? [block.thinking.trim()] : []).join('\n\n');
  return { text, now: streaming?.blocks.at(-1)?.type === 'thinking' };
}

/** The last line of what the agent is thinking, in plain words, for the collapsed working line: headings, list marks,
 * links, inline code and emphasis markers come off so `**Deciding Next Steps**` reads cleanly without mangling code spans or
 * underscores inside identifiers. */
export function thoughtLine(text: string): string {
  const line = text.split('\n').at(-1) ?? '', code: string[] = [];
  const masked = line
    .replace(/^\s{0,3}(?:#{1,6}\s+|(?:>\s*)+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/, '')
    .replace(/`([^`]+)`/g, (_, inner: string) => `\0${code.push(inner) - 1}\0`)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[^\w_])__(?=\S)(.+?)(?<=\S)__(?!\w)/g, '$1$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?!\*)/g, '$1$2')
    .replace(/(^|[^\w_])_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, '$1$2')
    .replace(/^\*\*(\S.*)/, '$1');
  return masked.replace(/\0(\d+)\0/g, (_, index: string) => code[Number(index)]).trim();
}

/** How long a reply that streams is let take to show what has come, in ms. */
export const LAG = 200;
/** How many letters of a reply that streams are shown `ms` after `shown` were. The network brings a reply in bursts (a real
 * one: some 10 letters every 33 ms, then nothing for a quarter of a second, then 120 at once); the page lets them out at a
 * steady pace instead, faster the further it is behind, so all that has come is out within about `LAG`, up to a word's end. */
export function paced(text: string, shown: number, ms: number): number {
  if (shown >= text.length) return text.length;
  const to = shown + Math.ceil((text.length - shown) * Math.min(1, Math.max(1, ms) / LAG)), end = text.slice(to).search(/\s/);
  return end < 0 ? to : to + end;
}
/** A reply that streams, without the Markdown its end has opened and not closed yet, so it never shows as it was written: a
 * `**`, `` ` `` or `$` on its last line outside code, a `$$` formula, or a table's rows before the line under its head. What is
 * held back is at most `HOLD` letters: a longer one is more likely a lone `$` than a formula, and shows as it is. Nothing is
 * held in a code block, where all of it is code; fences close as in `markdownStreamBlocks.ts`. */
const HOLD = 80;
export function closed(text: string): string {
  const lines = text.split('\n'), display: number[] = [];
  let fence = '', offset = 0;
  for (const line of lines) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (opener?.[0] === fence[0] && opener.length >= fence.length && line.trim() === opener) fence = ''; }
    else if (opener) fence = opener;
    else if (line.trim() === '$$') display.push(offset);
    offset += line.length + 1;
  }
  if (fence) return text;
  // The last line with its code spans blanked out, up to a code span that is still open.
  const last = lines.at(-1) ?? '', start = text.length - last.length, bare = last.replace(/(`+)(?:[^]*?[^`])?\1(?!`)/g, span => '\0'.repeat(span.length));
  const tick = bare.indexOf('`'), prose = tick < 0 ? bare : bare.slice(0, tick), cuts = tick < 0 ? [] : [start + tick];
  for (const mark of ['**', '$']) {
    const at = prose.lastIndexOf(mark), run = mark === '**' ? prose.slice(0, at).match(/\**$/)![0].length : 0;
    if (prose.split(mark).length % 2 === 0 && !(mark === '$' && /[\s\d]/.test(prose.charAt(at + 1)))) cuts.push(start + at - run);
  }
  if (display.length % 2) cuts.push(display.at(-1) ?? 0);
  // The table rows the text ends in (the last may be half written, or the empty line after a row), read from the end.
  const end = lines.length - (last === '' ? 1 : 0);
  let row = end;
  while (row > 0 && /^[ \t]*\|/.test(lines[row - 1])) row--;
  const table = lines.slice(row);
  if (row < end && !table.slice(0, -1).some(line => /^[ \t|:-]*-[ \t|:-]*$/.test(line))) cuts.push(text.length - table.join('\n').length);
  const cut = Math.min(...cuts.filter(cut => text.length - cut <= HOLD));
  return cut < text.length ? text.slice(0, cut) : text;
}

/** pi-optchat's request for a handoff (its `rpc-window.ts`): Complete has a connected window's agent say one thing more, which is
 * for the main chat and no answer to you. */
const asksHandoff = (message: PiMessage) => message.role === 'custom' && message.customType === 'optchat-handoff-request';
/** Each message's lines, and those of the reply being written. From a request for a handoff up to your next message they are
 * the handoff; the request, which says nothing itself, is its first line, so the handoff is there before a word of it is. */
function told(messages: readonly PiMessage[], streaming?: Live['streaming']): Line[][] {
  let handoff = false;
  const lines = (message: PiMessage): Line[] => {
    if (asksHandoff(message)) { handoff = true; return [{ kind: 'work', text: '', date: date(message), handoff }]; }
    if (message.role === 'user') handoff = false;
    return said(message);
  };
  const marked = (lines: Line[]) => handoff ? lines.map(line => ({ ...line, handoff })) : lines;
  return [...messages.map(message => marked(lines(message))), ...streaming ? [marked(writing(streaming))] : []];
}

/** The loaded part of a profile's log, as the chat's items. */
export const logged = (entries: readonly Message[]): Item[] => entries.map(({ i, kind, text, date }) => ({ key: i, kind, text, date }));
/** A connected window's conversation, which only its Pi has, as the chat's items. */
export const spoken = (messages: readonly PiMessage[]): Item[] => told(messages).flat().map((line, key) => ({ ...line, key }));
/** The chat: `before` (what is logged, or a connected window's conversation), then what the latest run said that is not among it
 * yet. pi-optchat dates an entry with its message's time and logs a run in order, so a message is logged once the log has an
 * entry of its time, and so is everything before it. For Main, `next` is the whole log's length: its last entries may be
 * imports that are not in the chat. */
export function chat(before: readonly Item[], live: Live, next = (before.at(-1)?.key ?? -1) + 1): Item[] {
  const dates = new Set(before.map(item => item.date));
  const last = live.messages.findLastIndex(message => dates.has(date(message))), lines = told(live.messages, live.streaming);
  if (live.sent) lines.splice(live.messages.length, 0, said(live.sent).map(line => ({ ...line, pending: true })));
  // The log does not name a tool call; the run does, and what a call that is still running has printed goes by that name.
  const calls = new Map(live.messages.slice(0, last + 1).map((message, at) => [date(message), lines[at].flatMap(line => line.call ?? [])]));
  const named = before.map(item => { const call = item.kind === 'tool' ? calls.get(item.date)?.shift() : undefined; return call ? { ...item, call } : item; });
  return [...named, ...lines.slice(last + 1).flat().map((line, n) => ({ ...line, key: next + n }))];
}
const sameMessage = (a: PiMessage, b: PiMessage) =>
  a === b || a.timestamp === b.timestamp && a.role === b.role && a.toolName === b.toolName && a.customType === b.customType
  && a.stopReason === b.stopReason && a.errorMessage === b.errorMessage && a.display === b.display
  && (a.content === b.content || JSON.stringify(a.content) === JSON.stringify(b.content));
/** A connected window's conversation with a cleanly settled turn's messages appended from an authoritative idle boundary. */
export function appended(session: readonly PiMessage[], messages: readonly PiMessage[]): PiMessage[] {
  if (!messages.length) return [...session];
  if (!session.length) return [...messages];
  for (let overlap = Math.min(session.length, messages.length); overlap > 0; overlap--) {
    let matched = true;
    for (let i = 0; i < overlap; i++) {
      if (!sameMessage(session[session.length - overlap + i], messages[i])) { matched = false; break; }
    }
    if (matched) return overlap === messages.length ? [...session] : [...session, ...messages.slice(overlap)];
  }
  return [...session, ...messages];
}
/** Join pages that touch or overlap. `start` skips any imports before the first message, so only a gap between
 * the older page's last entry and the newer page's cursor means chat messages went unread. */
export function merged(log: Result<'history'> | undefined, page: Result<'history'>): Result<'history'> {
  if (!log) return page;
  const [older, newer] = log.start < page.start ? [log, page] : [page, log];
  if ((older.messages.at(-1)?.i ?? -1) + 1 < newer.start) return newer;
  const messages = [...new Map([...log.messages, ...page.messages].map(entry => [entry.i, entry])).values()].sort((a, b) => a.i - b.i);
  return { total: Math.max(log.total, page.total), start: older.start, messages };
}

/** One step of the agent's work: something it said on the way, a tool call with what it printed, or what stopped it. `failed` is
 * read off the output, since the log does not say. */
export type Step = { key: number } & (
  | { type: 'talk'; text: string; streaming?: boolean }
  | { type: 'tool'; name: string; args: Record<string, unknown>; output?: string; images?: string[]; failed: boolean; call?: string; /** When it was made. */ date?: string }
  | { type: 'fault'; text: string });
export type Tool = Extract<Step, { type: 'tool' }>;
/** The chat in the blocks it is drawn as: your message with its images, a note, a report from an agent (with the `title` it was
 * started under, where the chat has its start), a connected window you opened (by the `agent` its conversation is to the main
 * chat, with the first message you sent it as `task`, and when it was handed off, where the chat has its handoff), the agent's
 * reply, which is its work and then its answer, or the handoff a connected window's agent wrote for the main chat (`body`, empty
 * until it is written). `items` is what the part was made from. Your message is what you typed, apart from what it `cites` and
 * the `skill` it runs; an answer's `said` is the messages it is, one for each of its blocks. */
/** Who opened a connected window with an auto-sent first message (`window-tools.ts`). */
export type Opener = { kind: 'main' } | { kind: 'window'; agent: string };
const AGENT_OPENED = /^\[Opened by (?:(Main chat)|connected window ([0-9a-f]{8})) agent, not the user\]\n\n([\s\S]*)$/;
/** Reads the server's prefix from an auto-sent opening prompt (after any expanded leading `<skill>` blocks), returning who opened it, the prompt body, and any skills loaded for it. */
export function agentOpened(text: string): { by: Opener; text: string; skills: Skill[] } | undefined {
  const { skills, text: rest } = leadingSkills(text);
  const match = AGENT_OPENED.exec(rest);
  if (!match) return;
  const [, main, agent, body] = match;
  return { by: main ? { kind: 'main' } : { kind: 'window', agent }, text: body, skills };
}

export type Part = { key: number; items: readonly Item[] } & (
  | { type: 'user'; date: string; text: string; cites: Cite[]; skills: Skill[]; /** Sent, and not in Pi's copy yet (`Line.pending`). */ pending?: boolean; /** Each by its name in the profile, or as an address where it is not kept there. */ images: string[] }
  | { type: 'prompt'; date: string; by: Opener; text: string; skills: Skill[]; images: string[] }
  | { type: 'note'; text: string }
  | { type: 'work'; date: string; reports: Report[] }
  | { type: 'handoff'; date: string; body: string }
  | { type: 'window'; date: string; agent: string; task: string; by: NonNullable<ReturnType<typeof parseWindowOpened>>['by']; ended?: string }
  | { type: 'reply'; steps: Step[]; answer?: { text: string; said: readonly Item[]; streaming?: boolean }; from: string; to: string; stopped: boolean });

/** How the handoff of a connected conversation begins, completed or cut off (pi-optchat's `deliverHandoff`). */
const HANDED = /^Connected conversation (?:completed(?: by user)?|interrupted \(([\w-]+)\))\. This describes the conversation ending, not proof that every task succeeded\.\n/;
/** The window and any child runs pi-optchat lists after the summary. Only remove complete records at the very end. */
const HANDOFF_SOURCES = /(?:\n\[[\w-]+\] \w+(?: · parent [\w-]+)?\n(?:Full transcript: .+|No transcript available\. Run metadata: .+|Full chat: zoom\("[\w-]+"\))(?:\nTranscript read failed: .+)?)+$/;

const inReply = ({ kind }: Item) => kind === 'talk' || kind === 'tool' || kind === 'echo';
const sameImages = (a?: string[], b?: string[]) => a === b || !!a && !!b && a.length === b.length && a.every((image, i) => image === b[i]);
const same = (a: Item, b: Item) => a === b || a.key === b.key && a.kind === b.kind && a.date === b.date && a.text === b.text && a.streaming === b.streaming
  && a.call === b.call && a.handoff === b.handoff && a.pending === b.pending && sameImages(a.images, b.images);
/** One agent's report in a `work` part: the agent it is from and the title it was started under, where the report names them. */
export interface Report { agent?: string; title?: string; body: string }

/** Groups the chat into its parts. A part of `previous` whose items all still say the same is returned as it was, so that only
 * what changed is drawn again: while a reply streams that is the reply, not the whole chat. */
export function parts(items: readonly Item[], previous: readonly Part[] = []): Part[] {
  const groups: Item[][] = [], before = new Map(previous.map(part => [part.key, part]));
  for (const item of items) {
    const last = groups.at(-1);
    // A handoff is one part, from the request for it on, and no part of the reply before it.
    if (last && (item.handoff ? last[0].handoff && item.kind !== 'work' : inReply(item) && inReply(last[0]) && !last[0].handoff)) last.push(item); else groups.push([item]);
  }
  const firstUser = items[0]?.key === 0 ? items.find(item => item.kind === 'user') : undefined;
  const made = groups.map(group => {
    const opener = group[0] === firstUser && !group[0].pending ? agentOpened(group[0].text) : undefined;
    const old = before.get(group[0].key);
    return old && old.items.length === group.length && old.items.every((item, at) => same(item, group[at]))
      && (old.type === 'prompt') === !!opener ? old : part(group, opener);
  });
  // A report that does not say its agent's title is named by its number; the call that started the agent, where the chat
  // reaches back to it, has the title. A window that was opened ended with its handoff, where the chat has it.
  const titles = new Map(made.flatMap(part => part.type === 'reply' ? part.steps.flatMap(spawned) : []));
  const handed = new Map(made.flatMap(part => part.type === 'work' ? part.reports.flatMap(({ agent, body }) => agent && HANDED.test(body) ? [[agent, part.date] as const] : []) : []));
  return made.map(part => {
    if (part.type === 'window') { const ended = handed.get(part.agent); return part.ended === ended ? part : { ...part, ended }; }
    if (part.type !== 'work' || !part.reports.some(report => report.agent && report.title === undefined && titles.has(report.agent))) return part;
    return { ...part, reports: part.reports.map(report => { const title = report.agent && report.title === undefined ? titles.get(report.agent) : undefined; return title === undefined ? report : { ...report, title }; }) };
  });
}
// Both tools return “Started: <id>, <id>. …”. A computer call is itself a single task.
export function launches({ name, text }: { name?: string; text: string }) {
  if (name !== 'spawn' && name !== 'computer') return;
  const [, ids, rest = ''] = /^Started: (\w+(?:, \w+)*)\.(?: ([^]*))?$/.exec(text) ?? [];
  return ids === undefined ? undefined : { runs: ids.split(', '), rest };
}
export const started = (step: Step): string[] => step.type === 'tool' ? launches({ name: step.name, text: step.output ?? '' })?.runs ?? [] : [];
function tasksOf({ name, args }: Pick<Tool, 'name' | 'args'>): unknown[] | undefined {
  if (name === 'computer') return [args];
  if (name === 'spawn' && Array.isArray(args.tasks)) return args.tasks;
}
const OPENED_CONVERSATION = /^Opened conversation ([^\s.]+)\./;
const OPENED_EMPTY = /^Opened empty tab \(app window reference: ([^)\s]+)\)\./;
/** A connected window created by a successful `open_window` tool call: either a started conversation (`agent`, 8 hex) or an
 * empty tab (`ref`, independent of its reusable app ID). `label` is the title or prompt it was asked for, as a fallback before the window is named. */
export type OpenedWindow =
  | { kind: 'agent'; agent: string; label?: string }
  | { kind: 'empty'; ref: string; label?: string };
export function openedWindow(step: Step): OpenedWindow | undefined {
  if (step.type !== 'tool' || step.name !== 'open_window' || step.failed || !step.output) return;
  const output = step.output.trim();
  const label = typeof step.args.title === 'string' && step.args.title.trim() ? step.args.title.trim()
    : typeof step.args.prompt === 'string' && step.args.prompt.trim() ? step.args.prompt.trim() : undefined;
  const conversation = OPENED_CONVERSATION.exec(output);
  if (conversation) return { kind: 'agent', agent: conversation[1], label };
  const empty = OPENED_EMPTY.exec(output);
  if (empty) return { kind: 'empty', ref: empty[1], label };
}
/** The agents a call started, each with the title it was given. */
function spawned(step: Step): [id: string, title: string][] {
  const tasks = step.type === 'tool' ? tasksOf(step) ?? [] : [];
  return started(step).flatMap((id, at): [string, string][] => { const task: unknown = tasks[at]; return isObject(task) && typeof task.title === 'string' ? [[id, task.title]] : []; });
}
/** The text a message ended on: pi-optchat logs each block of it as an entry of its own, under the message's date. */
function closing(items: readonly Item[]): Item[] {
  const last = items.at(-1);
  return items.slice(items.findLastIndex(item => item.kind !== 'talk' || item.date !== last?.date) + 1);
}
const text = (items: Item[]) => items.map(item => item.text).join('\n\n');
const IMAGE = /\[image ([0-9a-f]{16})\]/g;
/** The pictures a message or a tool's result has, and its text without their names: the addresses it was said with while it is
 * live (`live`), or else the files the log names, by their names in the profile. */
function pictured(text: string, live?: string[]) {
  const images = live ?? [...text.matchAll(IMAGE)].map(match => match[1]);
  return { images, text: images.length ? text.replace(IMAGE, '').trim() : text };
}
function part(items: readonly Item[], opener?: { by: Opener; text: string; skills: Skill[] }): Part {
  const [first] = items, last = items.at(-1)!, common = { key: first.key, items };
  if (first.handoff) {
    // The handoff is the text of the agent's last message, if that was text and no tool call, as pi-optchat reads it (its `handoffText`).
    const written = !last.streaming && !items.some(item => item.kind === 'tool' && item.date === last.date);
    return { ...common, type: 'handoff', date: last.date, body: written ? text(closing(items)) : '' };
  }
  if (first.kind === 'user') {
    if (opener) {
      const { images, text: body } = pictured(opener.text, first.images);
      return { ...common, type: 'prompt', date: first.date, by: opener.by, skills: opener.skills, text: body.trim(), images };
    }
    // A picture is named under what was typed. One that is named in what the message cites is the cited message's.
    const { skills, cites, text } = yours(first.text), { images, text: typed } = pictured(text, first.images);
    return { ...common, type: 'user', date: first.date, skills, cites, text: typed.trim(), images, ...first.pending && { pending: true } };
  }
  if (first.kind === 'note') return { ...common, type: 'note', text: first.text };
  if (first.kind === 'work') {
    const opened = parseWindowOpened(first.text);
    return opened ? { ...common, type: 'window', date: first.date, ...opened } : { ...common, type: 'work', date: first.date, reports: reported(first.text) };
  }
  // What the agent was saying when it was stopped stays in view, as its answer does.
  const cut = last.kind === 'echo' && last.text.startsWith('Agent aborted'), answer = closing(cut ? items.slice(0, -1) : items);
  const work = steps(items.filter(item => !answer.includes(item)));
  return {
    ...common, type: 'reply', steps: work, from: first.date, to: last.date, stopped: cut || work.some(step => step.type === 'fault' && step.text.startsWith('Agent aborted')),
    ...answer.length > 0 && { answer: { text: text(answer), said: answer, ...answer.at(-1)?.streaming && { streaming: true } } },
  };
}
/** The head pi-optchat writes in front of a report: the agent, with its title if it has one (`[1a2b3c4d · Why it flakes] …`). */
const HEAD = /^\[([\w-]+)(?: · ([^\]\n]*))?\] ([\s\S]*)$/;
/** What pi-optchat reports for an agent you deleted while it worked. */
const DELETED = 'Deleted by the user while it was working. The user dropped this task on purpose: do not redo it or delegate it again unless they ask.';
/** The reports in a `work` entry. The reports of one spawn can arrive together (pi-optchat's `groupReports`), one after the
 * other with a blank line between them. Each begins with its head, and ends in a line for the main agent that names the agent's
 * chat (`Full chat: zoom("1a2b3c4d")`), which here is a click on its name: only that agent's line ends it, so a report that
 * quotes another's goes on past it. A deleted agent's has no such line, its chat being gone, and is pi-optchat's words alone. */
export function reported(text: string): Report[] {
  const reports: Report[] = [];
  for (let from = 0; from < text.length || !reports.length;) {
    const rest = text.slice(from), [, agent, title, body = rest] = HEAD.exec(rest) ?? [], head = rest.length - body.length;
    let end = body.length, next = text.length;
    if (agent && body.startsWith(DELETED) && (body.length === DELETED.length || body.startsWith('\n\n[', DELETED.length))) [end, next] = [DELETED.length, from + head + DELETED.length + 2];
    else if (agent) {
      const line = `\n\nFull chat: zoom("${agent}")`;
      for (let at = body.indexOf(line); at >= 0; at = body.indexOf(line, at + 1)) {
        if (at + line.length < body.length && !body.startsWith('\n\n', at + line.length)) continue;
        [end, next] = [at, from + head + at + line.length + 2];
        break;
      }
    }
    reports.push({ ...agent && { agent }, ...title && { title }, body: body.slice(0, end) });
    from = next;
  }
  return reports;
}
/** pi-optchat marks a message sent before the final report, even when its agent has since finished. */
const UPDATE = 'Message from subagent (still running): ';
export const updateText = (body: string) => body.startsWith(UPDATE) ? body.slice(UPDATE.length) : undefined;
/** How an agent's report ended where it says so itself, and what of it is for you. pi-optchat writes a stopped or deleted
 * agent's report for the main agent ("Stopped by the user. They ended it on purpose, so it did not fail: do not redo…"), which
 * here is a few words (`lead`) and the agent's last message (`text`). A failed one keeps its error, without the word that it
 * failed, which `ended` says. */
export function plainly(body: string): { update?: true; ended?: 'failed' | 'stopped'; handoff?: { interrupted?: string }; lead?: string; text: string } {
  const update = updateText(body);
  if (update !== undefined) return { update: true, text: update };
  const handoff = HANDED.exec(body);
  if (handoff) return { handoff: { interrupted: handoff[1] }, text: body.slice(handoff[0].length).replace(HANDOFF_SOURCES, '') };
  for (const [said, lead] of STOPPED) if (body.startsWith(said)) return { ended: 'stopped', lead, text: body.slice(said.length).replace(/^\s*Its last message before the stop:\n/, '').trim() };
  const [cut, how] = /^(?:Task (error|aborted)|Launch (failed)|(failed)|(stopped)): /.exec(body)?.filter(Boolean) ?? [];
  if (cut) return { ended: how === 'aborted' || how === 'stopped' ? 'stopped' : 'failed', lead: how === 'aborted' || how === 'stopped' ? 'Stopped.' : 'Failed.', text: body.slice(cut.length) };
  return { text: body };
}
/** A report as it is copied, and cited whole: the page's words for how it ended over what the agent wrote. */
export const copied = (body: string) => { const { handoff, lead, text } = plainly(body); return [handoff?.interrupted ? 'Interrupted.' : lead, text].filter(Boolean).join('\n\n'); };
/** Which of the reports of one message a quote is of, where it was cited whole: as it is copied, or the start of that when the
 * quote was cut (it ends in "…"). Words selected in a report are looked for on the page instead (`located` in find.ts). */
export function quoting(reports: readonly Report[], quote: string): number[] {
  const cut = quote.endsWith('…') ? quote.slice(0, -1).trimEnd() : undefined;
  return reports.flatMap(({ body }, at) => { const copy = copied(body).trim(); return copy === quote || cut && copy.startsWith(cut) ? [at] : []; });
}
/** pi-optchat's words for a stop (its `STOPPED`, and what a deleted agent reports), and how they are said to you. */
const STOPPED = [
  ['Stopped by the user. They ended it on purpose, so it did not fail: do not redo or delegate this task again unless they ask. Its chat is kept, so tell resumes it where it stopped.', 'Stopped by you.'],
  ['Stopped because the agent that started it stopped or ended. Its chat is kept, so tell resumes it where it stopped.', 'Stopped with the agent that started it.'],
  ['Stopped because Pi closed or reloaded while it waited for the user. It is not resumed on its own; its chat is kept, so tell resumes it where it stopped.', 'Stopped when Pi closed.'],
  [DELETED, 'Deleted by you while it worked.'],
] as const;
/** What Pi's bash adds under a command's output when it failed. */
const COMMAND_FAILED = /(^|\n)Command (exited with code [1-9]\d*|aborted|timed out after \d+ seconds)[^\n]*$/;
/** The log has no failure bit. Launch errors (including aborts) aren't prefixed with “Error”. */
function failedCall(step: Tool, output: string) {
  if (tasksOf(step)) return !launches({ name: step.name, text: output });
  if (step.name === 'edit' || step.name === 'write') return !output.startsWith('Successfully');
  return /^error\b/i.test(output) || step.name === 'bash' && COMMAND_FAILED.test(output);
}
/** A reply's tool calls come first and their results after, in the same order: each result goes to the oldest call still without
 * one. A tool call's entry is the tool's name, then its arguments as JSON; a result's is the tool's name, a colon, and what it
 * printed. */
function steps(items: readonly Item[]): Step[] {
  const result: Step[] = [], waiting: Tool[] = [];
  for (const { key, kind, text, date, streaming, call, images } of items) {
    if (kind === 'talk') result.push({ key, type: 'talk', text, ...streaming && { streaming } });
    else if (kind === 'tool') {
      const space = text.indexOf(' '), step: Tool = { key, type: 'tool', name: space < 0 ? text : text.slice(0, space), args: {}, failed: false, date, ...call && { call } };
      try { const args: unknown = JSON.parse(text.slice(space + 1)); if (isObject(args)) step.args = args; } catch {}
      result.push(step); waiting.push(step);
    } else if (/^Agent (error|aborted): /.test(text) || !waiting.length) result.push({ key, type: 'fault', text });
    else {
      const { images: shown, text: output } = pictured(text.slice(text.indexOf(': ') + 2), images);
      const step = waiting.shift()!;
      Object.assign(step, { output, ...shown.length && { images: shown }, failed: failedCall(step, output) });
    }
  }
  return result;
}
/** A finished reply's work in a few words: "Worked for 42s", "Stopped after 3m 05s", "Failed after 2s". The time is from
 * the reply's first message to its last, and the log dates a message when it began, not when it ended: how long the last one
 * was written is not in it. So a reply of one message, such as one stopped while it was being written, has no time to say,
 * and says none rather than 0s. */
export function worked({ from, to, stopped, steps }: Extract<Part, { type: 'reply' }>) {
  const [verb, word] = stopped ? ['Stopped', 'after'] : steps.some(step => step.type === 'fault') ? ['Failed', 'after'] : ['Worked', 'for'], time = took(from, to);
  return time === '0s' ? verb : `${verb} ${word} ${time}`;
}
/** What ↑ (`back`) or ↓ in the composer brings back of what you said in the chat: the message before the one in the box or the
 * one after it, and an empty box after the newest. Only while the box is empty or holds one of them as it was sent, so the
 * key never takes what you are typing. A message sent twice is there once, where it was sent last. A message is here as it was
 * typed, with what it cites (`asTyped`). */
export function recalled(chat: readonly Item[], text: string, back: boolean) {
  // A picture you sent is not text to send again: the log names it, and a message as Pi has it says only that there was one.
  // An auto-sent first message from an agent is not something you typed.
  const firstUser = chat[0]?.key === 0 ? chat.find(item => item.kind === 'user') : undefined;
  const said = chat.flatMap(item => {
    if (item.kind !== 'user' || (item === firstUser && agentOpened(item.text))) return [];
    const said = yours(item.text);
    return asTyped({ ...said, text: said.text.replace(/\[image(?: [0-9a-f]{16})?\]/g, '').trim() }).trim() || [];
  });
  // A draft that cites with nothing typed under it carries a trailing blank line in `citing`, while `past` is trimmed: match
  // both without matching a plain message the user has added a trailing space to.
  const current = text.endsWith('\n\n') ? text.trimEnd() : text;
  const past = [...new Set(said.reverse())], at = past.indexOf(current);
  if (text ? at < 0 : !back) return;
  return past[at + (back ? 1 : -1)] ?? (back ? undefined : '');
}
/** How long something took, as 42s, 3m 05s or 1h 15m. */
export function took(from: string, to: string) {
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000)), minutes = Math.floor(seconds / 60), two = (count: number) => String(count).padStart(2, '0');
  return seconds < 60 ? `${seconds}s` : minutes < 60 ? `${minutes}m ${two(seconds % 60)}s` : `${Math.floor(minutes / 60)}h ${two(minutes % 60)}m`;
}

const VERBS: Record<string, [doing: string, done: string]> = {
  bash: ['Running', 'Ran'], read: ['Reading', 'Read'], edit: ['Editing', 'Edited'], write: ['Writing', 'Wrote'],
  grep: ['Searching for', 'Searched for'], find: ['Finding', 'Found'], ls: ['Listing', 'Listed'],
  zoom: ['Looking back', 'Looked back'], search: ['Searching memory for', 'Searched memory for'], date: ['Checking the date of', 'Checked the date of'], tell: ['Telling', 'Told'],
  open_window: ['Opening window', 'Opened window'], complete_window: ['Requesting handoff', 'Requested handoff'],
};
/** When the messages of a stretch of the log were said: its earliest and its latest. */
export interface Span { from: string; to: string }
/** What the app knows of what calls name by number (`act`): what a run is called (an agent, or a connected window), by its id,
 * when the messages of a line of the log were said, and the time it is. `logged`: a call's key is its place in the profile's
 * log (the main chat, the memory view), so how far back it looked can be counted in messages. What is not known yet is said
 * without it. */
export interface Names { run?: (id: string) => string | undefined; span?: (line: Place) => Span | undefined; logged?: boolean; now?: number }
/** What a zoom opened: a line of the memory (`id`+`n`), or a subagent's chat by its run id. pi-optchat tells them apart so: a
 * number, or digits that are not eight long, is a line; Pi's run ids are eight hex digits. */
export function zoomed({ id, n }: Record<string, unknown>): { line: Place } | { run: string } | undefined {
  if (typeof id === 'string' && id && !(/^\d+$/.test(id) && id.length !== 8)) return { run: id };
  // What is no line of a log is no line: it says nothing, rather than make the server refuse what it is asked with it.
  const line = { id: typeof id === 'string' ? Number(id) : id, n: n ?? 1 };
  if (typeof line.id === 'number' && typeof line.n === 'number' && Number.isSafeInteger(line.id) && line.id >= 0 && Number.isSafeInteger(line.n) && line.n >= 1) return { line: { id: line.id, n: line.n } };
}
/** What the app looks up to say rows in words (`Names`): lines of the log, and runs. */
export interface Wanted { lines: readonly Place[]; runs: readonly string[] }
export const NOTHING_WANTED: Wanted = { lines: [], runs: [] };
/** What the app looks up for a call to say it in words: the line a zoom opened, the run it opened or that was told something. */
export function wanted({ name, args }: Pick<Tool, 'name' | 'args'>): Wanted {
  const opened = name === 'zoom' ? zoomed(args) : undefined, run = (name === 'tell' || name === 'complete_window') && typeof args.id === 'string' ? args.id : undefined;
  return { lines: opened && 'line' in opened ? [opened.line] : [], runs: opened && 'run' in opened ? [opened.run] : run ? [run] : [] };
}
/** An agent's title in a line that says what was done to it, set apart from the words around it. */
const quoted = (title: string) => `“${title}”`;
/** Fewer messages back than this are counted; further back, the time says it. */
const MESSAGES = 15;
const DAY = 86_400_000;
const midnight = (time: number) => { const date = new Date(time); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };
/** How far back a look at the memory went, in words. Close to the call (`made`), by how long before it, which stays true however
 * long ago that was: `20 minutes`. Further, by the day, as you would say it now: `to earlier today`, `to yesterday`, `to 3 days
 * ago`, `to last week`, and past two weeks the date (`to 23 Oct`, as the page's language writes a date). A stretch of more than
 * one day is the days it covers: `to 2–4 Dec`. */
export function lookedBack({ from, to }: Span, made: number | undefined, now: number, locale?: string): string {
  const start = Date.parse(from), end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'in memory';
  const dated = (time: number) => new Date(time).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' } as const;
  const format = (time: number) => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...dated(time) });
  if (midnight(start) !== midnight(end)) return `to ${format(start).formatRange(new Date(start), new Date(end))}`;
  const minutes = made === undefined ? -1 : Math.round((made - end) / 60_000);
  if (minutes >= 0 && minutes < 60) return minutes <= 1 ? 'a minute' : `${minutes} minutes`;
  // Days by the calendar, where you are: rounded, as a day with a change of clock is not 24 hours long.
  const ago = Math.round((midnight(now) - midnight(end)) / DAY);
  return ago <= 0 ? 'to earlier today' : ago === 1 ? 'to yesterday' : ago < 7 ? `to ${ago} days ago` : ago <= 14 ? 'to last week' : `to ${format(end).format(new Date(end))}`;
}
/** The argument a call is named by, the first of these it has, or else its first. */
const NAMED = ['command', 'pattern', 'query', 'path', 'file_path', 'url', 'title', 'id'];
/** A piece of what an opened call shows of itself. `change`: text an edit took out of the file, or put in. */
export type Shown = { text: string; change?: 'removed' | 'added' };
const MARKS = { removed: '−', added: '+' };
/** How many lines a change put in and took out. */
interface Stat { added: number; removed: number }
const counted = (lines: Shown[]): Stat => ({ added: lines.filter(line => line.change === 'added').length, removed: lines.filter(line => line.change === 'removed').length });
/** A line of a diff: one a change kept, or took out or put in. */
const marked = (line: string, change?: Shown['change']): Shown => ({ text: `${change ? MARKS[change] : ' '} ${line}`, ...change && { change } });
/** What an edit that is on its way or failed was given: each line of `text`, as taken out or put in. */
const changed = (change: 'removed' | 'added', text: unknown): Shown[] => typeof text === 'string' && text ? text.split('\n').map(line => marked(line, change)) : [];
/** The lines `before` and `after` have in common, and those taken out and put in: around the longest run of lines both have, as the
 * `diff` command finds it. Pi's edits are a few lines each; past a million pairs to compare, all go out and come in. An edit's
 * text ends in the middle of a line of the file, at the line break the text has last or none, so that last piece is a line too:
 * a line break put in or taken out there is a line put in or taken out. When both end on one, the empty pieces after it are no news. */
export function diff(before: string, after: string): Shown[] {
  const a = before.split('\n'), b = after.split('\n');
  if (a.at(-1) === '' && b.at(-1) === '') { a.pop(); b.pop(); }
  if (a.length * b.length > 1e6) return [{ text: 'Too long to compare line by line: all of it was taken out, and this put in.' }, ...a.map(text => marked(text, 'removed')), ...b.map(text => marked(text, 'added'))];
  // common[i][j]: how many lines a[i…] and b[j…] have in common.
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1)), lines: Shown[] = [];
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { lines.push(marked(a[i])); i++; j++; }
    else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) lines.push(marked(a[i++], 'removed'));
    else lines.push(marked(b[j++], 'added'));
  }
  return lines;
}
/** A tool call in words: what it does (`Ran`, or `Running` while it does; a tool the app does not know goes by its name) and
 * to what, which is its command, pattern or path, the agents it starts, or else its first argument. `detail` is what the call
 * shows of itself when it is opened, which is only what the line (whole, once opened) does not say: an edit as the diff it
 * made, a file written as the lines it put in (`stat` counts them, once the call is done), the text told to an agent, a command
 * of several lines (the line has its first), and for anything else the arguments as given. */
export function act({ key: place, name, args, output, failed, date }: Tool, live: boolean, names: Names = {}): { verb: string; subject: string; detail: Shown[]; stat?: Stat; hint?: string } {
  const pending = live && output === undefined, done = output !== undefined && !failed;
  const batch = tasksOf({ name, args });
  if (batch) {
    const tasks = batch.filter(isObject), titles = tasks.flatMap(task => typeof task.title === 'string' ? [task.title] : []);
    const who = name === 'computer' ? 'a desktop agent' : batch.length !== 1 ? `${batch.length} agents` : 'an agent';
    return {
      verb: `${failed ? 'Could not start' : pending ? 'Starting' : 'Started'} ${who}${titles.length ? ':' : ''}`, subject: titles.join(', '),
      detail: tasks.map(task => ({ text: [task.title, task.task].filter(part => typeof part === 'string').join('\n') })),
    };
  }
  // Pi gives null for an argument the agent left out.
  const given = Object.fromEntries(Object.entries(args).filter(([, value]) => value != null));
  const key = NAMED.find(key => key in given) ?? Object.keys(given)[0] ?? '', first = given[key], { path, offset, limit, edits, content, message } = given;
  let subject = typeof first === 'string' ? first : first === undefined ? '' : JSON.stringify(first), detail: Shown[] | undefined, stat: Stat | false = false, hint: string | undefined, verbs = VERBS[name];
  const opened = name === 'zoom' ? zoomed(given) : undefined;
  // How long a command may take is nobody's news.
  const said = [key, ...name === 'bash' ? ['timeout'] : []];
  if (name === 'read' && (typeof offset === 'number' || typeof limit === 'number')) {
    const from = typeof offset === 'number' ? offset : 1;
    subject += typeof limit === 'number' ? `, lines ${from}–${from + limit - 1}` : `, from line ${from}`;
    said.push('offset', 'limit');
  } else if ((name === 'grep' || name === 'find') && typeof path === 'string') { subject += ` in ${path}`; said.push('path'); }
  // A look back is said by how far back it went, and a subagent's chat by the agent's name; what it named by number is the hint.
  else if (opened && 'run' in opened) {
    const title = names.run?.(opened.run);
    [verbs, subject, hint] = [title ? ['Looking at agent', 'Looked at agent'] : ['Looking at', 'Looked at'], title ? quoted(title) : 'an agent\'s chat', opened.run];
  } else if (opened) {
    // Counted in messages while the line is close, unless it holds more than one day: from its last message it is close, and
    // it goes back much further.
    const { line } = opened, back = names.logged ? place - (line.id + line.n - 1) : 0, span = names.span?.(line), days = span && midnight(Date.parse(span.from)) !== midnight(Date.parse(span.to));
    hint = `${line.id}+${line.n}`;
    subject = back > 0 && back < MESSAGES && !days ? `${back} ${back === 1 ? 'message' : 'messages'}` : span ? lookedBack(span, date === undefined ? undefined : Date.parse(date), names.now ?? Date.now()) : 'in memory';
  }
  // An edit or a write that was done is the diff it made, with how many lines it put in and took out; one that is still on its
  // way or failed, the text it was given.
  else if (name === 'edit' && Array.isArray(edits)) {
    const pairs = edits.flatMap(edit => isObject(edit) && typeof edit.oldText === 'string' && typeof edit.newText === 'string' ? [[edit.oldText, edit.newText] as const] : []);
    if (done && pairs.length === edits.length) stat = counted(detail = pairs.flatMap(([before, after], index) => [...index ? [{ text: '…' }] : [], ...diff(before, after)]));
    else detail = edits.filter(isObject).flatMap((edit, index) => [...index ? [{ text: '…' }] : [], ...changed('removed', edit.oldText), ...changed('added', edit.newText)]);
  } else if (name === 'write' && typeof content === 'string') {
    // The line break that ends a file begins no line.
    detail = done ? (content ? content.replace(/\n$/, '').split('\n') : []).map(line => marked(line, 'added')) : [{ text: content }];
    if (done) stat = counted(detail);
  }
  else if (name === 'tell') {
    // Whose it is, by the id alone: while the call streams in, what it has of its arguments may not have that yet.
    const told = typeof given.id === 'string' ? given.id : undefined, title = told && names.run?.(told);
    hint = told;
    said.push('id');
    subject = title ? quoted(title) : 'an agent';
    if (typeof message === 'string') detail = [{ text: message }];
  } else if (name === 'complete_window' && typeof given.id === 'string') {
    const title = names.run?.(given.id);
    hint = given.id;
    if (title) subject = quoted(title);
  }
  // Lookups open straight to the result. Keep the request in the tooltip only.
  if (opened) {
    detail = [];
    if (offset !== undefined || limit !== undefined) hint += `\n${JSON.stringify(given)}`;
  }
  const [line, ...more] = subject.split('\n');
  detail ??= Object.keys(given).some(key => !said.includes(key)) ? [{ text: JSON.stringify(given, null, 2) }] : more.length ? [{ text: subject }] : [];
  return { verb: verbs?.[pending ? 0 : 1] ?? name, subject: more.length ? `${line} …` : subject, detail, ...stat && { stat }, ...hint && { hint } };
}
/** What pi-optchat's status line says that is news. It is written for a terminal (`OptChat: work · 350 messages · 2 pending ·
 * 1 agents · 1 handing off`, a window's `OptChat: work · connected window · main window not reachable`): the profile, the size
 * of the log and what the window is are on the page already, and so are the agents at work (over the composer, and in the
 * panel) and the windows handing off (on the sidebar's shelf, and on their line in the chat), a count of nothing says nothing, and
 * the rest is said in words. */
export function news(status = ''): string[] {
  return status.split(' · ').slice(1).flatMap(part => {
    const [, count, what] = /^(\d+) (messages|pending|agents|handing off)$/.exec(part) ?? [];
    if (what === 'pending') return count === '0' ? [] : [`${count} ${count === '1' ? 'summary' : 'summaries'} to write`];
    return what || part === 'connected window' || part === 'completed' ? [] : [part];
  });
}
/** Why a window's Pi is not running: a headline, the detail, and what to do next. The server says `Pi exited (code 3).` and what
 * Pi wrote last; pi-optchat says `Profile already running: <profile> · PID <pid> · <host> · <directory>` when a Pi outside
 * the app has the profile. */
export function failure(error: string): { title: string; detail: string; next: string } {
  const [, profile, pid, host, cwd] = /^Profile already running: (.+?) · PID (\d+) · (.+?) · (.+)$/.exec(error) ?? [];
  if (profile) return { title: `${profile} is running outside the app`, detail: `A Pi in a terminal has it open: PID ${pid} on ${host}, in ${cwd}.`, next: 'Close it there, then send your message again.' };
  const [, how, why] = /^Pi exited \((.+?)\)\.\s*([\s\S]*)$/.exec(error) ?? [];
  return { title: how ? 'Pi stopped' : 'Pi is not running', detail: how ? `Pi exited with ${how}${why && `: ${why}`}` : error, next: 'Your next message starts it again.' };
}
