import type { Duplex, Readable, Writable } from 'node:stream';

export const VERSION = 1;
export type Control =
  | { type: 'hello'; v: number; home: string; gen: number }
  | { type: 'welcome'; v: number; boot: string; gen: number }
  | { type: 'incompatible'; version: number }
  | { type: 'superseded' }
  | { type: 'req'; id: number; op: 'ping' | 'probe'; pi?: string }
  | { type: 'res'; id: number; value?: unknown; error?: string }
  | { type: 'open'; ch: number; kind: 'echo' };
type Frame = Control | { type: 'data'; ch: number; bytes: string } | { type: 'credit'; ch: number; n: number } | { type: 'close'; ch: number; abort?: true };

const CHUNK = 48 * 1024, WINDOW = 2 * CHUNK, MAX_LINE = 128 * 1024, MAX_QUEUE = 1024 * 1024;
interface Channel { stream: Duplex; send: number; receive: number; closing: boolean }

/** One wire, many byte streams. Don't pause the wire for a slow consumer. Each direction grants two chunks initially,
 * then returns only bytes its own sink has accepted. If the wire itself fills, leave bulk bytes in their source
 * streams (Node backpressure) and send pending control frames first on drain. */
export class Mux {
  private readonly output: Writable;
  private readonly channels = new Map<number, Channel>();
  private readonly queue: Buffer[] = [];
  private readonly fail: (error: Error) => void;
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
      for (const [id, channel] of this.channels) this.pump(id, channel);
    });
  }

  send(frame: Frame) {
    if (this.closed) return;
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

  open(stream: Duplex, kind: 'echo') {
    const ch = ++this.next;
    this.attach(ch, stream);
    this.send({ type: 'open', kind, ch });
  }

  attach(ch: number, stream: Duplex) {
    if (this.closed || this.channels.has(ch)) throw new Error('Invalid remote channel');
    const channel = { stream, send: WINDOW, receive: WINDOW, closing: false };
    this.channels.set(ch, channel);
    const close = (abort?: true) => {
      if (!channel.closing && this.channels.has(ch)) this.send({ type: 'close', ch, abort });
      this.finish(ch, abort);
    };
    const cancel = () => close(true);
    stream.on('readable', () => this.pump(ch, channel));
    stream.once('end', () => close()).once('error', cancel).once('close', cancel);
  }

  /** An EOF still owes the sink its buffered writes. Keep the channel until they flush so a transport loss can
   * cancel even a permanently paused sink. An explicit cancellation or error owes no further writes. */
  private finish(ch: number, abort?: boolean) {
    const channel = this.channels.get(ch);
    if (!channel) return;
    const destroy = () => { this.channels.delete(ch); channel.stream.destroy(); };
    if (abort) destroy();
    else if (!channel.closing) {
      channel.closing = true;
      channel.stream.end(destroy);
    }
  }

  private pump(ch: number, channel: Channel) {
    const { stream } = channel;
    while (!this.blocked && !channel.closing && !stream.destroyed && this.channels.has(ch)) {
      // A delayed EOF notifies us with an empty readable buffer. read(0) lets Node emit end without spending credit.
      const bytes: Buffer | null = stream.read(Math.min(CHUNK, channel.send, stream.readableLength));
      if (!bytes) break;
      channel.send -= bytes.length;
      this.send({ type: 'data', ch, bytes: bytes.toString('base64') });
    }
  }

  private receive(frame: Frame, control: (frame: Control) => void) {
    if (frame.type !== 'data' && frame.type !== 'credit' && frame.type !== 'close') return control(frame);
    const { ch } = frame, channel = this.channels.get(ch);
    if (frame.type === 'close') return this.finish(ch, frame.abort);
    if (!channel || channel.closing) return; // Bytes or credits already in flight when the local socket closed.
    if (frame.type === 'credit') {
      if (!Number.isInteger(frame.n) || frame.n <= 0 || channel.send + frame.n > WINDOW) throw new Error('Invalid remote credit');
      channel.send += frame.n;
      this.pump(ch, channel);
    } else {
      const bytes = Buffer.from(frame.bytes, 'base64'), n = bytes.length;
      if (!n || n > CHUNK || n > channel.receive) throw new Error('Invalid remote chunk');
      channel.receive -= n;
      channel.stream.write(bytes, error => {
        if (!error && !channel.closing && this.channels.has(ch)) {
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
