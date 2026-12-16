import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { isMime, type Mime } from 'pi-optchat/core';
import { readRun, type RunInfo } from 'pi-optchat/files';
import type { Result } from '../protocol.ts';

export type Message = Record<string, unknown>;
type ImageRef = { start: number; length: number; type: Mime };
interface CachedSession {
  file: string;
  size: number;
  mtimeNs: bigint;
  ctimeNs: bigint;
  ino: bigint;
  offset: number;
  head: Buffer;
  tail: Buffer;
  id: string;
  task: string;
  messages: Message[];
  images: ImageRef[];
}
const KEPT = 20, ANCHOR = 64;
export const isObject = (value: unknown): value is Message => typeof value === 'object' && value !== null;
/** A report can outlast its agent. Look up exactly that agent; never walk every run to show a single picture. */
export function agentRun(directory: string, id: string) {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) return;
  try {
    const run = readRun(directory, id);
    if (!run.connected) return run;
  } catch { /* No record. */ }
}

function readSlice(fd: number, offset: number, length: number) {
  if (length <= 0) return Buffer.alloc(0);
  const bytes = Buffer.allocUnsafe(length);
  let read = 0;
  while (read < length) {
    const n = readSync(fd, bytes, read, length - read, offset + read);
    if (n === 0) break;
    read += n;
  }
  return read === length ? bytes : bytes.subarray(0, read);
}

function matchesAnchor(fd: number, prev: CachedSession) {
  if (!prev.offset) return false;
  if (!readSlice(fd, 0, prev.head.length).equals(prev.head)) return false;
  if (prev.offset <= prev.head.length) return true;
  return readSlice(fd, prev.offset - prev.tail.length, prev.tail.length).equals(prev.tail);
}

function anchors(parsed: Buffer, prev?: Pick<CachedSession, 'head' | 'tail'>) {
  if (!prev) {
    return {
      head: Buffer.from(parsed.subarray(0, ANCHOR)),
      tail: Buffer.from(parsed.subarray(Math.max(0, parsed.length - ANCHOR))),
    };
  }
  const head = prev.head.length === ANCHOR ? prev.head : Buffer.concat([prev.head, parsed]).subarray(0, ANCHOR);
  const tail = parsed.length >= ANCHOR
    ? Buffer.from(parsed.subarray(parsed.length - ANCHOR))
    : parsed.length ? Buffer.concat([prev.tail, parsed]).subarray(-ANCHOR) : prev.tail;
  return { head, tail };
}

/** Index just the pictures in tool results. A chat sent to the page (and kept here) never carries their base64.
 * Returns the file byte offset after the last complete line so the next read only parses newly appended bytes. */
function parseChunk(bytes: Buffer, base: number, { id, task }: RunInfo, messages: Message[], images: ImageRef[]) {
  let offset = base;
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(10, start);
    const end = newline < 0 ? bytes.length : newline;
    if (end === start) {
      offset = base + end + (newline < 0 ? 0 : 1);
      start = end + 1;
      continue;
    }
    let entry: unknown;
    try { entry = JSON.parse(bytes.toString('utf8', start, end)); } catch {
      // Pi may still be writing a trailing line with no LF yet: retry it from `start` on the next read.
      if (newline < 0) break;
      offset = base + end + 1;
      start = end + 1;
      continue;
    }
    offset = base + end + (newline < 0 ? 0 : 1);
    if (isObject(entry) && entry.type === 'message' && isObject(entry.message) && entry.message.role !== 'system') {
      const message = entry.message;
      let cursor = start;
      if (!messages.length && message.role === 'user') message.content = task;
      else if (Array.isArray(message.content)) message.content = message.content.map(part => {
        if (!isObject(part) || part.type !== 'image') return part;
        const { data, mimeType } = part;
        if (message.role !== 'toolResult' || typeof data !== 'string' || !data || typeof mimeType !== 'string' || !isMime(mimeType)) return { type: 'image' };
        // Pi writes JSON.stringify: base64 is verbatim, so even a result with several pictures needs one read per picture.
        const found = bytes.subarray(cursor, end).indexOf(data);
        if (found < 0) return { type: 'image' };
        const ref = `${id}/${images.length}`;
        cursor += found;
        images.push({ start: base + cursor, length: data.length, type: mimeType });
        cursor += data.length;
        return { type: 'image', ref };
      });
      messages.push(message);
    }
    start = end + 1;
  }
  return offset;
}

/** A small cache on the machine holding the session files. Reads of a running chat are by message, not by word. */
export class AgentSessions {
  /** Session files as last read, the latest few: one reads only newly appended bytes when it grows. */
  private readonly read = new Map<string, CachedSession>();
  /** An agent's chat: what its session file has of the conversation, with its task alone as the first message (it was sent
   * under a view of the profile's memory, which is the main chat's and long) and images named but not carried. */
  chat(run: RunInfo) {
    const file = run.sessionFile;
    if (!file) return;
    // A session file can go at any moment (a run deleted in a terminal): then there is no chat, as when it never was.
    try {
      const stat = statSync(file, { bigint: true }), prev = this.read.get(file);
      if (prev && prev.size === Number(stat.size) && prev.mtimeNs === stat.mtimeNs && prev.ctimeNs === stat.ctimeNs && prev.ino === stat.ino && prev.id === run.id && prev.task === run.task) {
        return prev;
      }
      const fd = openSync(file, 'r');
      try {
        const info = fstatSync(fd, { bigint: true }), size = Number(info.size);
        let canAppend = prev !== undefined && prev.ino === info.ino && size > prev.size && prev.offset <= size
          && prev.id === run.id && prev.task === run.task && matchesAnchor(fd, prev);
        let base = canAppend ? prev!.offset : 0;
        let messages = canAppend ? prev!.messages : [];
        let images = canAppend ? prev!.images : [];
        let bytes = readSlice(fd, base, size - base);
        let finalInfo = info;
        if (canAppend && bytes.length < size - base) {
          // The file shrank between fstat and read: reset and parse from the start.
          finalInfo = fstatSync(fd, { bigint: true });
          canAppend = false; base = 0; messages = []; images = [];
          bytes = readSlice(fd, 0, Number(finalInfo.size));
        }
        const offset = parseChunk(bytes, base, run, messages, images);
        const parsed = bytes.subarray(0, Math.max(0, offset - base));
        const { head, tail } = anchors(parsed, canAppend ? prev : undefined);
        const chat: CachedSession = {
          file, size: base + bytes.length, mtimeNs: finalInfo.mtimeNs, ctimeNs: finalInfo.ctimeNs, ino: finalInfo.ino,
          offset, head, tail, id: run.id, task: run.task, messages, images,
        };
        this.read.delete(file);
        this.read.set(file, chat);
        for (const oldest of this.read.keys()) { if (this.read.size <= KEPT) break; this.read.delete(oldest); }
        return chat;
      } finally { closeSync(fd); }
    } catch { this.read.delete(file); return; }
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
