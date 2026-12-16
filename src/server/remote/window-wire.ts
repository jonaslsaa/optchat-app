import { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { WindowTitleOptions } from 'pi-optchat/files';
import type { PiRecord } from '../../protocol.ts';
import type { Snapshot } from '../window-records.ts';

export type WindowChannel = { kind: 'window'; key: string; window: string } & (
  | { action: 'attach'; profile: string; cwd: string; pi?: string; prompt: string }
  | { action: 'stop'; grace: number }
  | { action: 'title'; agent: string; options: WindowTitleOptions }
  | { action: 'models'; pi?: string; cwd: string }
);
export type ToPi = { id?: number; command: PiRecord };
export type FromPi = { snapshot: Snapshot } | { record: PiRecord } | { exited: true; error?: string }
  | { id: number; data?: unknown; error?: string } | { completing: boolean };

/** RPC records (especially get_messages) can be larger than the mux control channel. Split only at LF. */
export class WindowWire<In, Out> extends Duplex {
  constructor(receive: (frame: In) => void) {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    super({ read() {}, write(chunk: Buffer, _, done) {
      try {
        const lines = (rest + decoder.write(chunk)).split('\n');
        rest = lines.pop()!;
        for (const line of lines) receive(JSON.parse(line));
        done();
      } catch { done(new Error('Invalid remote window record.')); }
    } });
    this.once('error', () => this.destroy());
  }
  send(frame: Out) { this.push(Buffer.from(JSON.stringify(frame) + '\n')); }
}
