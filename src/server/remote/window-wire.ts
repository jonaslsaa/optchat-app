import { Duplex } from 'node:stream';
import type { WindowTitleOptions } from 'pi-optchat/files';
import type { PiRecord } from '../../protocol.ts';
import type { Snapshot } from '../window-records.ts';

export type WindowChannel = { kind: 'window'; key: string; window: string } & (
  | { action: 'attach'; persistent?: boolean; unused?: boolean; profile: string; cwd: string; pi?: string; prompt: string }
  | { action: 'stop'; grace: number; agent?: string }
  | { action: 'title'; agent: string; options: WindowTitleOptions }
  | { action: 'models'; pi?: string; cwd: string }
);
export type ToPi = { id?: number; command: PiRecord };
export type FromPi = { snapshot: Snapshot } | { record: PiRecord } | { exited: true; error?: string }
  | { id: number; data?: unknown; error?: string } | { completing: boolean };

/** RPC records (especially get_messages) can be larger than the mux control channel. Split only at LF. */
export class WindowWire<In, Out> extends Duplex {
  constructor(receive: (frame: In) => void) {
    const parts: Buffer[] = [];
    super({ read() {}, write(chunk: Buffer, _, done) {
      try {
        let from = 0;
        for (let end = chunk.indexOf(10); end >= 0; from = end + 1, end = chunk.indexOf(10, from)) {
          const slice = chunk.subarray(from, end);
          const line = parts.length ? (parts.push(slice), Buffer.concat(parts).toString('utf8')) : slice.toString('utf8');
          parts.length = 0;
          receive(JSON.parse(line));
        }
        if (from < chunk.length) parts.push(from ? chunk.subarray(from) : chunk);
        done();
      } catch { parts.length = 0; done(new Error('Invalid remote window record.')); }
    } });
    this.once('close', () => { parts.length = 0; });
    this.once('error', () => this.destroy());
  }
  send(frame: Out) { this.push(Buffer.from(JSON.stringify(frame) + '\n')); }
}
