import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { isMime } from 'pi-optchat/core';
import type { Result } from '../../protocol.ts';
import { picture } from '../files.ts';
import { mentions } from '../mentions.ts';
import type { Transport } from './transport.ts';

type Request = { op: 'folders'; cwd?: string } | { op: 'mentions'; cwd: string; query: string } | { op: 'picture'; path: string };
export type FileChannel = { kind: 'files'; request: Request };

/** Run on the helper. A relative starting folder is relative to the SSH account, not the daemon or the app. */
const directory = (path = '~') => resolve(homedir(), path === '~' ? '' : path.replace(/^~\//, ''));
async function folders(path?: string): Promise<Result<'remoteFolders'>> {
  const cwd = directory(path), parent = dirname(cwd);
  const entries = await readdir(cwd, { withFileTypes: true });
  return { cwd, parent: parent === cwd ? undefined : parent,
    folders: entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name).sort((a, b) => a.localeCompare(b)) };
}

/** The small request travels with open. Return one JSON line followed, only for a picture, by the file itself.
 * Neither a large directory nor a picture competes with the heartbeat for space in control frames. */
export function serveFiles(request: Request) {
  const reply = new PassThrough();
  async function read() {
    if (request.op === 'picture') {
      const image = picture(request.path);
      reply.write(JSON.stringify({ type: image?.type }) + '\n');
      reply.end(image?.data);
    } else {
      const value = request.op === 'folders' ? await folders(request.cwd) : { mentions: await mentions(directory(request.cwd), request.query) };
      reply.end(JSON.stringify({ value }) + '\n');
    }
  }
  void read().catch(error => reply.end(JSON.stringify({ error: String(error) }) + '\n'));
  return reply;
}

export function remoteFiles(ssh: Transport, request: Extract<Request, { op: 'folders' }>): Promise<Result<'remoteFolders'>>;
export function remoteFiles(ssh: Transport, request: Extract<Request, { op: 'mentions' }>): Promise<Result<'mentions'>>;
export function remoteFiles(ssh: Transport, request: Extract<Request, { op: 'picture' }>): Promise<ReturnType<typeof picture>>;
export async function remoteFiles(ssh: Transport, request: Request): Promise<Result<'mentions' | 'remoteFolders'> | ReturnType<typeof picture>> {
  if (Buffer.byteLength(JSON.stringify(request)) > 64 * 1024) throw new Error('Path too long.');
  // Autocomplete and Markdown must not override the transport's backoff on every key or image.
  if (request.op !== 'folders' && ssh.status.status === 'offline') throw new Error(ssh.status.reason);
  const link = await ssh.connect(), release = link.hold(), chunks: Buffer[] = [];
  let size = 0;
  const sink = new Duplex({ read() {}, write(chunk: Buffer, _, done) {
    size += chunk.length;
    if (size > 11 * 1024 * 1024) return done(new Error('Remote file response too large.'));
    chunks.push(chunk); done();
  } });
  try {
    link.open(sink, { kind: 'files', request });
    await finished(sink, { readable: false }); // Reject partial data if SSH disappears before EOF.
    const bytes = Buffer.concat(chunks), newline = bytes.indexOf(10);
    const { error, type, value }: { error?: string; type?: string; value?: Result<'mentions' | 'remoteFolders'> } = JSON.parse(bytes.toString('utf8', 0, newline));
    if (error) throw new Error(error);
    if (request.op !== 'picture') return value;
    return type && isMime(type) ? { type, data: bytes.subarray(newline + 1) } : undefined;
  } finally { sink.push(null); release(); }
}
