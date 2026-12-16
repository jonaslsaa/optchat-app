import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { isMime, type Mime } from 'pi-optchat/core';
import { readRun, type RunInfo } from 'pi-optchat/files';
import type { Result } from '../protocol.ts';

export type Message = Record<string, unknown>;
const KEPT = 20;
export const isObject = (value: unknown): value is Message => typeof value === 'object' && value !== null;
/** A report can outlast its agent. Look up exactly that agent; never walk every run to show a single picture. */
export function agentRun(directory: string, id: string) {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) return;
  try {
    const run = readRun(directory, id);
    if (!run.connected) return run;
  } catch { /* No record. */ }
}

/** Index just the pictures in tool results. A chat sent to the page (and kept here) never carries their base64. */
function session(file: string, { id, task }: RunInfo) {
  const bytes = readFileSync(file), messages: Message[] = [], images: { start: number; length: number; type: Mime }[] = [];
  for (let start = 0, end; start < bytes.length; start = end + 1) {
    end = bytes.indexOf('\n', start);
    if (end < 0) end = bytes.length;
    let entry: unknown;
    try { entry = JSON.parse(bytes.toString('utf8', start, end)); } catch { continue; } // Pi may still be writing this line.
    if (!isObject(entry) || entry.type !== 'message' || !isObject(entry.message) || entry.message.role === 'system') continue;
    const message = entry.message;
    let cursor = start;
    if (!messages.length && message.role === 'user') message.content = task;
    else if (Array.isArray(message.content)) message.content = message.content.map(part => {
      if (!isObject(part) || part.type !== 'image') return part;
      const { data, mimeType } = part;
      if (message.role !== 'toolResult' || typeof data !== 'string' || !data || typeof mimeType !== 'string' || !isMime(mimeType)) return { type: 'image' };
      // Pi writes JSON.stringify: base64 is verbatim, so even a result with several pictures needs one read per picture.
      const offset = bytes.subarray(cursor, end).indexOf(data);
      if (offset < 0) return { type: 'image' };
      const ref = `${id}/${images.length}`;
      cursor += offset;
      images.push({ start: cursor, length: data.length, type: mimeType });
      cursor += data.length;
      return { type: 'image', ref };
    });
    messages.push(message);
  }
  return { file, messages, images };
}

/** A small cache on the machine holding the session files. Reads of a running chat are by message, not by word. */
export class AgentSessions {
  /** Session files as last read, the latest few: one is read again only when it has grown. */
  private readonly read = new Map<string, ReturnType<typeof session> & { print: string }>();
  /** An agent's chat: what its session file has of the conversation, with its task alone as the first message (it was sent
   * under a view of the profile's memory, which is the main chat's and long) and images named but not carried. */
  chat(run: RunInfo) {
    const file = run.sessionFile;
    if (!file) return;
    // A session file can go at any moment (a run deleted in a terminal): then there is no chat, as when it never was.
    try {
      const { size, mtimeMs } = statSync(file), read = this.read.get(file), print = `${size}|${mtimeMs}`;
      if (read?.print === print) return read;
      const chat = { ...session(file, run), print };
      this.read.delete(file);
      this.read.set(file, chat);
      for (const oldest of this.read.keys()) { if (this.read.size <= KEPT) break; this.read.delete(oldest); }
      return chat;
    } catch { return; }
  }
  page(run: RunInfo, after: number): Pick<Result<'agent'>, 'total' | 'messages'> {
    const messages = this.chat(run)?.messages ?? [];
    return { total: messages.length, messages: messages.slice(after) };
  }
  /** A picture from a tool call the page opened. Pi appends, so its bytes stay put even as the agent goes on. */
  image(run: RunInfo, index: number) {
    const chat = this.chat(run);
    const image = chat?.images[index];
    if (!chat || !image) return;
    const bytes = Buffer.allocUnsafe(image.length), fd = openSync(chat.file, 'r');
    try {
      if (readSync(fd, bytes, 0, image.length, image.start) !== image.length) return;
      return { type: image.type, data: bytes.toString('ascii') };
    } finally { closeSync(fd); }
  }
}
