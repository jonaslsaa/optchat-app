import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitMemoryPlan, markMemorySync, memoryManifest, stageMemoryChunk, type MemoryPlan } from 'pi-optchat/files';
import type { ReplicaChannel } from './mux.ts';
import { ReplicaWire } from './replica-wire.ts';

// One writer per workspace. A replacement bridge or Delete fences even a transfer with buffered bytes.
const transfers = new Map<string, ReplicaWire>();
export function replicaChannel(workspace: string, request: ReplicaChannel) {
  const wire = new ReplicaWire();
  transfers.get(workspace)?.channel.destroy();
  transfers.set(workspace, wire);
  void receive(workspace, request, wire).catch(error => {
    if (!wire.channel.destroyed) return wire.json({ error: String(error) }).catch(() => wire.channel.destroy());
  }).finally(() => {
    if (transfers.get(workspace) === wire) transfers.delete(workspace);
  });
  return wire.channel;
}

async function receive(workspace: string, request: ReplicaChannel, wire: ReplicaWire) {
  const dir = join(workspace, 'replica'), deleted = join(workspace, 'replica-deleted');
  if (request.action === 'delete') {
    mkdirSync(workspace, { recursive: true, mode: 0o700 });
    writeFileSync(deleted, '');
  }
  // The marker records intent, not success. Finish even a previous interrupted deletion before answering.
  if (request.action === 'delete' || existsSync(deleted)) {
    rmSync(dir, { recursive: true, force: true });
    if (request.action === 'delete' || !request.used) return wire.json({ state: 'deleted' });
    rmSync(deleted);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  markMemorySync(dir, 'syncing');
  try {
    await wire.json(memoryManifest(dir, request.generation));
    const plan = await wire.receive<MemoryPlan>();
    for (const file of plan.files) {
      for (let offset = file.offset; offset < file.size;) {
        const data = await wire.bytes();
        if (wire.channel.destroyed) throw new Error('Memory transfer interrupted');
        stageMemoryChunk(dir, plan.generation, file.name, offset, data);
        offset += data.length;
      }
    }
    if (wire.channel.destroyed) throw new Error('Memory transfer interrupted');
    commitMemoryPlan(dir, plan);
  } catch (error) {
    if (transfers.get(workspace) === wire) {
      markMemorySync(dir, wire.channel.destroyed ? 'offline' : 'failed');
    }
    throw error;
  }
  await wire.json({ state: 'complete' });
}
