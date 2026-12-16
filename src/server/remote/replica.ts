import { setTimeout as wait } from 'node:timers/promises';
import { fingerprint, loadConfig, memoryDirectory, memoryGeneration, memoryPlan, readInstructions, readMemoryChunk, type MemoryManifest } from 'pi-optchat/files';
import type { Result } from '../../protocol.ts';
import { reason } from '../pi.ts';
import { ReplicaWire } from './replica-wire.ts';
import type { Transport } from './transport.ts';

type Connection = Awaited<ReturnType<Transport['connect']>>;
type Status = Result<'machineMemory'>;

/** Recheck cheap log sizes and mutable metadata, not the entire image inventory, between transfers. */
function revision(dir: string) {
  const root = memoryDirectory(dir);
  return JSON.stringify([root, fingerprint(root), loadConfig(dir), readInstructions(dir)]);
}

async function copy(dir: string, key: string, link: Connection, used: boolean, signal: AbortSignal): Promise<Status> {
  const wire = new ReplicaWire(), release = link.hold();
  const cancel = () => wire.channel.destroy();
  signal.addEventListener('abort', cancel);
  try {
    link.open(wire.channel, { kind: 'replica', key, action: 'sync', generation: memoryGeneration(dir), used });
    const manifest = await wire.receive<MemoryManifest | { state: 'deleted' }>();
    if ('state' in manifest) return manifest;
    const plan = memoryPlan(dir, manifest);
    // A disk error can arrive while the sender is backpressured. Listen before sending the first chunk.
    const send = async () => {
      await wire.json(plan);
      for (const file of plan.files) {
        for (let offset = file.offset; offset < file.size;) {
          const chunk = readMemoryChunk(dir, plan.generation, file, offset);
          await wire.send(chunk);
          offset += chunk.byteLength;
        }
      }
    };
    const [receipt] = await Promise.all([wire.receive<{ state: 'complete' }>(), send()]);
    return receipt;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel(); release();
  }
}

/** A confirmed Home link starts one independent sync loop. Polling is local: it never opens or holds SSH.
 * Only a real transfer gets a hold. A reconnect always starts with a new manifest (including staged offsets). */
export class Replica {
  private readonly dir: string;
  private readonly key: string;
  private controller?: AbortController;
  private connection?: Connection;
  private active = false;
  private used = false;
  private deleting = false;
  status: Status = { state: 'idle' };
  constructor(dir: string, key: string) { this.dir = dir; this.key = key; }

  ready(connection: Connection, active: boolean, useMemory = false) {
    this.connection = connection;
    // Busy can also mean Home is only collecting reports. Only a new task can undo Delete.
    this.used ||= useMemory;
    this.active = active;
    this.start();
  }
  use() { this.used = true; this.start(); }
  private start() {
    if (!this.connection || this.controller || this.deleting || (!this.used && this.status.state === 'deleted')) return;
    this.controller = new AbortController();
    void this.watch(this.connection, this.controller.signal);
  }
  private async watch(link: Connection, signal: AbortSignal) {
    let last: string | undefined;
    while (!signal.aborted) {
      let current: string | undefined;
      try {
        current = revision(this.dir);
        if (last !== current || (this.status.state === 'failed' && (this.used || this.active))) {
          const used = this.used;
          this.used = false;
          this.status = { state: 'syncing' };
          const status = await copy(this.dir, this.key, link, used, signal);
          if (signal.aborted) return;
          if (status.state === 'deleted' && this.used) continue; // A window attached during an idle check.
          this.status = status;
          if (status.state === 'deleted') { this.controller = undefined; return; }
          last = current;
        }
      } catch (error) {
        if (signal.aborted) return;
        this.status = { state: 'failed', error: reason(error) };
        // A window can still be using an idle worker. Keep checking locally, but don't keep SSH awake
        // retrying the same failed revision unless there is work in flight or a new request.
        last = current;
      }
      await wait(2000, undefined, { signal }).catch(() => {});
    }
  }
  async delete(ssh: Transport): Promise<Status> {
    if (this.deleting) throw new Error('Already deleting this copy.');
    this.deleting = true;
    this.controller?.abort(); this.controller = undefined;
    this.used = false;
    const wire = new ReplicaWire();
    try {
      const link = await ssh.connect(), release = link.hold();
      try {
        link.open(wire.channel, { kind: 'replica', key: this.key, action: 'delete' });
        return this.status = await wire.receive<{ state: 'deleted' }>();
      } finally { release(); }
    } catch (error) {
      this.status = { state: 'failed', error: reason(error) };
      throw error;
    } finally {
      wire.channel.destroy();
      this.deleting = false;
    }
  }
  stop() {
    this.controller?.abort(); this.controller = undefined;
    this.connection = undefined; this.active = this.used = false;
    if (this.status.state === 'syncing') this.status = { state: 'offline' };
  }
}
