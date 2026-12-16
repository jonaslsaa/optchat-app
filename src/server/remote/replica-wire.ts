import { once } from 'node:events';
import { duplexPair } from 'node:stream';

/** A manifest, a plan, the missing binary chunks in plan order and a receipt. Length prefixes let even a
 * manifest span many mux frames. Home closes after reading the receipt, or cancels by dropping the channel. */
export class ReplicaWire {
  private readonly pair = duplexPair();
  readonly channel = this.pair[0];
  private readonly stream = this.pair[1];
  private readonly reader = this.stream[Symbol.asyncIterator]();
  private readonly stopped = new AbortController();
  private rest: Buffer = Buffer.alloc(0);

  constructor() {
    this.channel.once('close', () => {
      this.stopped.abort();
      this.stream.destroy();
    });
  }
  async send(data: Uint8Array) {
    const { signal } = this.stopped;
    signal.throwIfAborted();
    const header = Buffer.alloc(4);
    header.writeUInt32BE(data.length);
    this.stream.write(header);
    if (!this.stream.write(data)) await once(this.stream, 'drain', { signal });
  }
  json(value: object) { return this.send(Buffer.from(JSON.stringify(value))); }
  private async read(length: number) {
    if (!length || length > 32 * 1024 * 1024) throw new Error('Invalid memory frame');
    const frame = Buffer.allocUnsafe(length);
    for (let offset = 0; offset < length;) {
      if (!this.rest.length) {
        const next = await this.reader.next();
        if (next.done) throw new Error('Memory transfer interrupted');
        this.rest = next.value;
      }
      const copied = this.rest.copy(frame, offset);
      offset += copied;
      this.rest = this.rest.subarray(copied);
    }
    return frame;
  }
  async bytes() { return this.read((await this.read(4)).readUInt32BE()); }
  async receive<T>() {
    const frame: T & { error?: string } = JSON.parse((await this.bytes()).toString());
    if (frame.error) throw new Error(frame.error);
    return frame;
  }
}
