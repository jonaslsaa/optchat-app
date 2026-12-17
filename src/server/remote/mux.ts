import app from '../../../package.json' with { type: 'json' };
import type { PackageChange, Setup } from '../../protocol.ts';
import type { Check } from './probe.ts';
import type { Duplex, Readable, Writable } from 'node:stream';
import type { FileChannel } from './files.ts';
import type { AgentChannel } from './agent.ts';
import type { WindowChannel } from './window-wire.ts';

export const VERSION = 14;
// Ordered independently of the wire protocol: an older app must never evict a newer daemon.
export const RELEASE = app.version;
export type Replacement = { keys: string[]; idle: string[]; force: boolean };
export type Targets = NonNullable<Setup['targets']>;
export type Restart = Replacement & { protocol: number };
export type WorkerSpec = { key: string; protocol: number; cwd?: string; pi?: string };
export type ReplicaChannel = { kind: 'replica'; key: string } & ({ action: 'delete' } | { action: 'sync'; generation: string; used: boolean });
export type WorkerChannel = { kind: 'worker'; key: string };
export type HistoryChannel = { kind: 'history'; action: 'scan' | 'read' };
export type Request = { op: 'history' } | { op: 'ping' | 'probe'; pi?: string } | { op: 'worker'; worker: WorkerSpec } | { op: 'check'; check: Check }
  | { op: 'upgrade'; pi?: string; targets: Targets; protocol: number }
  | ({ op: 'replace' } & Replacement)
  | ({ op: 'restart'; pi?: string } & Restart)
  | { op: 'packages'; pi?: string; change?: PackageChange };
export type Control =
  | { type: 'hello'; v: number; home: string; gen: number; win?: number; release?: string }
  | { type: 'welcome'; v: number; boot: string; gen: number; win?: number; release?: string; reconnect?: boolean }
  | { type: 'incompatible'; version: number }
  | { type: 'superseded' }
  | ({ type: 'req'; id: number } & Request)
  | { type: 'res'; id: number; value?: unknown; error?: string }
  | ({ type: 'open'; ch: number } & ({ kind: 'echo' } | WorkerChannel | ReplicaChannel | AgentChannel | FileChannel | HistoryChannel | WindowChannel));
type Frame = Control | { type: 'data'; ch: number; bytes: string } | { type: 'credit'; ch: number; n: number } | { type: 'close'; ch: number; abort?: true };

export const CHUNK = 48 * 1024;
const LEGACY_WINDOW = 2 * CHUNK;
export const WINDOW = 16 * CHUNK;
const MAX_LINE = 128 * 1024, MAX_QUEUE = 1024 * 1024;
interface Channel { stream: Duplex; send: number; receive: number; sendEnded: boolean; receiveEnded: boolean; writeFinished: boolean }

/** One wire, many byte streams. Don't pause the wire for a slow consumer. Each direction grants a credit window
 * initially (negotiated via `win` on hello/welcome so older v14 helpers stay at 96 KiB), then returns only bytes its
 * own sink has accepted. If the wire itself fills, leave bulk bytes in their source streams (Node backpressure), send
 * pending control frames first on drain, and rotate blocked channels so bulk streams don't starve interactive ones. */
export class Mux {
  private readonly output: Writable;
  private readonly channels = new Map<number, Channel>();
  private readonly queue: Buffer[] = [];
  private readonly fail: (error: Error) => void;
  private window = WINDOW;
  private queued = 0;
  private blocked = false;
  private closed = false;
  private next = 0;

  constructor(input: Readable, output: Writable, control: (frame: Control) => void, fail: (error: Error) => void,
    startup?: (line: string) => boolean) {
    this.output = output;
    this.fail = fail;
    let rest = '';
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      if (this.closed) return;
      try {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop()!;
        if (rest.length > MAX_LINE) throw new Error('Oversize remote frame');
        for (const line of lines) {
          if (this.closed) return;
          if (line.length > MAX_LINE) throw new Error('Oversize remote frame');
          if (startup) {
            if (startup(line)) startup = undefined;
          } else this.receive(JSON.parse(line), control);
        }
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
    output.on('drain', () => {
      this.blocked = false;
      while (!this.blocked && this.queue.length) {
        const line = this.queue.shift()!;
        this.queued -= line.length;
        this.blocked = !output.write(line);
      }
      for (const [id, channel] of this.channels) {
        if (this.blocked) break;
        this.pump(id, channel);
        if (this.blocked && this.channels.get(id) === channel) {
          this.channels.delete(id);
          this.channels.set(id, channel);
          break;
        }
      }
    });
  }

  send(frame: Frame) {
    if (this.closed) return;
    if ((frame.type === 'hello' || frame.type === 'welcome') && frame.win === undefined) frame = { ...frame, win: this.window };
    const line = JSON.stringify(frame) + '\n';
    if (!this.blocked) this.blocked = !this.output.write(line);
    else {
      const bytes = Buffer.from(line);
      this.queued += bytes.length;
      if (this.queued > MAX_QUEUE) {
        this.close();
        this.fail(new Error('Remote control queue full'));
      } else this.queue.push(bytes);
    }
  }

  open(stream: Duplex, target: 'echo' | WorkerChannel | ReplicaChannel | AgentChannel | FileChannel | HistoryChannel | WindowChannel) {
    const ch = ++this.next;
    this.attach(ch, stream);
    this.send({ type: 'open', ch, ...(target === 'echo' ? { kind: target } : target) });
  }

  attach(ch: number, stream: Duplex) {
    if (this.closed || this.channels.has(ch)) throw new Error('Invalid remote channel');
    // Node sockets default to allowHalfOpen=false and would auto-end writes on readable EOF, dropping reverse replies.
    stream.allowHalfOpen = true;
    const channel: Channel = { stream, send: this.window, receive: this.window, sendEnded: false, receiveEnded: false, writeFinished: false };
    this.channels.set(ch, channel);
    const cancel = () => {
      if (this.channels.has(ch)) this.send({ type: 'close', ch, abort: true });
      this.drop(ch);
    };
    stream.on('readable', () => this.pump(ch, channel));
    stream.once('end', () => {
      if (channel.sendEnded || !this.channels.has(ch)) return;
      channel.sendEnded = true;
      this.send({ type: 'close', ch });
      if (channel.writeFinished) this.drop(ch);
    });
    stream.once('error', cancel);
    stream.once('close', () => {
      if (!this.channels.has(ch)) return;
      // After a graceful send EOF, a one-way stream (like PassThrough) finishes and closes cleanly; don't abort the peer's sink.
      if (!channel.sendEnded || !stream.writableFinished) cancel();
      else this.drop(ch);
    });
  }

  private drop(ch: number) {
    const channel = this.channels.get(ch);
    if (!channel) return;
    this.channels.delete(ch);
    channel.stream.destroy();
  }

  private pump(ch: number, channel: Channel) {
    const { stream } = channel;
    while (!this.blocked && !channel.sendEnded && !stream.destroyed && this.channels.has(ch)) {
      // With buffered bytes, read(0) can rearm readable forever and starve the credit frame.
      if (!channel.send && stream.readableLength) break;
      // A delayed EOF notifies us with an empty readable buffer. read(0) lets Node emit end without spending credit.
      const bytes: Buffer | null = stream.read(Math.min(CHUNK, channel.send, stream.readableLength));
      if (!bytes) break;
      channel.send -= bytes.length;
      this.send({ type: 'data', ch, bytes: bytes.toString('base64') });
    }
  }

  private receive(frame: Frame, control: (frame: Control) => void) {
    if (frame.type !== 'data' && frame.type !== 'credit' && frame.type !== 'close') {
      if ((frame.type === 'hello' || frame.type === 'welcome') && !this.channels.size) {
        const peer = typeof frame.win === 'number' && Number.isInteger(frame.win) && frame.win >= LEGACY_WINDOW ? frame.win : LEGACY_WINDOW;
        this.window = Math.min(WINDOW, peer);
      }
      return control(frame);
    }
    const { ch } = frame, channel = this.channels.get(ch);
    if (frame.type === 'close') {
      if (frame.abort) return this.drop(ch);
      if (!channel || channel.receiveEnded) return;
      channel.receiveEnded = true;
      channel.stream.end(() => {
        channel.writeFinished = true;
        if (channel.sendEnded) this.drop(ch);
      });
      return;
    }
    if (!channel) {
      if (frame.type === 'data') this.send({ type: 'close', ch, abort: true });
      return;
    }
    if (frame.type === 'credit') {
      if (channel.sendEnded) return;
      if (!Number.isInteger(frame.n) || frame.n <= 0 || channel.send + frame.n > this.window) throw new Error('Invalid remote credit');
      channel.send += frame.n;
      this.pump(ch, channel);
    } else {
      if (channel.receiveEnded) return;
      const bytes = Buffer.from(frame.bytes, 'base64'), n = bytes.length;
      if (!n || n > CHUNK || n > channel.receive) throw new Error('Invalid remote chunk');
      channel.receive -= n;
      channel.stream.write(bytes, error => {
        if (!error && !channel.receiveEnded && this.channels.has(ch)) {
          channel.receive += n;
          this.send({ type: 'credit', ch, n });
        }
      });
    }
  }

  close() {
    this.closed = true;
    this.queue.length = 0;
    this.queued = 0;
    for (const { stream } of this.channels.values()) stream.destroy();
    this.channels.clear();
  }
}
