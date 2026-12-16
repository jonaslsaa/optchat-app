import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Duplex, duplexPair, PassThrough } from 'node:stream';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';
import { Value } from 'typebox/value';
import { Machine, type FollowUp, type PiRecord, type Push, type WindowState } from '../src/protocol.ts';
import { FollowUps, queueDirectory, recovered, type SavedQueue } from '../src/server/follow-ups.ts';
import { Machines, workspaceKey } from '../src/server/remote/machines.ts';
import { Mux, type Control } from '../src/server/remote/mux.ts';
import { sshHosts } from '../src/server/remote/ssh-config.ts';
import type { WindowEvents, WindowHost } from '../src/server/window-host.ts';
import { Windows } from '../src/server/windows.ts';
import { createProfile, temporaryHome } from './support.ts';

/** Deterministic 32-bit PRNG (Mulberry32) so any fuzz failure reproduces with `SEED=<n>`. */
export class Rng {
  private state: number;
  constructor(seed: number) { this.state = seed >>> 0; }
  next() {
    let t = this.state = (this.state + 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(max: number) { return Math.floor(this.next() * max); }
  range(min: number, max: number) { return min + this.int(max - min + 1); }
  bool(probability = 0.5) { return this.next() < probability; }
  pick<T>(items: readonly T[]): T { return items[this.int(items.length)]; }
}

const withSeed = (seed: number, step: string, error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  throw new Error(`[SEED=${seed}] ${step}: ${message}`, { cause: error });
};

/** 1. Randomized SSH config parser & Include traversal fuzzer. */
export async function fuzzSshConfig({ seed, iterations = 40 }: { seed: number; iterations?: number }) {
  const rng = new Rng(seed);
  const validAliases = ['lab', 'box-1', 'prod_2.eu', 'alpha', 'srv.01', 'dev-box', '::1', 'fe80::1%en0', 'a', 'z9'];
  const badAliases = ['-oProxyCommand=id', '-J', '*', '*.example.com', '!excluded', 'host?', 'a b', 'semi;cmd', 'user@host', 'back`tick`', 'dollar$x', 'slash/name'];
  const keywords = ['Host', 'host', 'HOST', 'hOsT'];
  const includes = ['Include', 'include', 'INCLUDE'];

  for (let iter = 0; iter < iterations; iter++) {
    const dir = temporaryHome(), ssh = join(dir, '.ssh'), config = join(ssh, 'config');
    mkdirSync(join(ssh, 'conf.d'), { recursive: true });
    mkdirSync(join(ssh, 'my dir'), { recursive: true });
    const locked: string[] = [];
    const expectedFromRoot = new Set<string>();

    try {
      const files = ['config', 'conf.d/a.conf', 'conf.d/b.conf', 'conf.d/c.conf', 'my dir/sp.conf', 'extra', 'deep0'];
      const makeLine = (isRoot: boolean) => {
        const kind = rng.int(10);
        if (kind <= 2) {
          const kw = rng.pick(keywords), sep = rng.pick([' ', '\t', '=', ' = ', '= ', ' =']);
          const tokens: string[] = [];
          const count = rng.range(1, 5);
          const unterminated = rng.bool(0.12);
          const rootHits: string[] = [];
          for (let k = 0; k < count; k++) {
            if (rng.bool(0.6)) {
              const alias = rng.pick(validAliases);
              const q = rng.pick(['', '"', "'"]);
              tokens.push(`${q}${alias}${q}`);
              if (isRoot && !unterminated) rootHits.push(alias);
            } else {
              const bad = rng.pick(badAliases);
              tokens.push(bad.includes(' ') ? `"${bad}"` : bad);
            }
          }
          if (unterminated) tokens.push('"unterminated');
          else if (rng.bool(0.3)) tokens.push('# trailing comment ' + rng.pick(validAliases));
          for (const h of rootHits) expectedFromRoot.add(h);
          return `${rng.bool(0.3) ? '  ' : ''}${kw}${sep}${tokens.join(rng.pick([' ', '  ', '\t']))}`;
        }
        if (kind === 3 || kind === 4) {
          const kw = rng.pick(includes), sep = rng.pick([' ', ' = ', '=']);
          const targets = [
            'conf.d/*.conf', 'conf.d/**/*.conf', '"my dir/*.conf"', 'my\\ dir/sp.conf', 'extra', 'missing.conf',
            'loop-self', 'loop-a', 'dangling', 'conf.d', 'broken[glob', '~/home-inc', 'huge.conf', 'bin.conf', 'noperm.conf', 'deep0',
          ];
          const chosen = Array.from({ length: rng.range(1, 3) }, () => rng.pick(targets));
          return `${kw}${sep}${chosen.join(' ')}${rng.bool(0.25) ? ' # inc comment' : ''}`;
        }
        if (kind === 5) return `# Host ${rng.pick(validAliases)} comment`;
        if (kind === 6) return `Match host ${rng.pick(validAliases)}`;
        if (kind === 7) return `  HostName ${rng.pick(validAliases)}.internal`;
        if (kind === 8) return `Host trailing\\`;
        return `  User dev  `;
      };

      const eol = rng.bool(0.5) ? '\r\n' : '\n';
      for (const rel of files) {
        const isRoot = rel === 'config';
        const lines = Array.from({ length: rng.range(2, 16) }, () => makeLine(isRoot));
        const bom = rng.bool(0.2) ? '\uFEFF' : '';
        writeFileSync(join(ssh, rel), bom + lines.join(eol) + (rng.bool(0.5) ? eol : ''));
      }
      writeFileSync(join(dir, 'home-inc'), `Host home-ok${eol}`);
      if (rng.bool(0.5)) writeFileSync(join(ssh, 'huge.conf'), `Host too-big\n${'x'.repeat(1024 * 1024 + 32)}`);
      if (rng.bool(0.5)) writeFileSync(join(ssh, 'bin.conf'), Buffer.from([0, 1, 2, 0xff, 0xfe, ...Buffer.from('Host \0bad\n')]));
      if (rng.bool(0.4)) {
        const np = join(ssh, 'noperm.conf');
        writeFileSync(np, 'Host secret\n');
        chmodSync(np, 0o000);
        locked.push(np);
      }
      // Deep chain past depth 16
      for (let d = 0; d <= 18; d++) {
        writeFileSync(join(ssh, `deep${d}`), `Host depth-${d}\n${d < 18 ? `Include deep${d + 1}\n` : ''}`);
      }
      symlinkSync(config, join(ssh, 'loop-self'));
      symlinkSync(join(ssh, 'loop-b'), join(ssh, 'loop-a'));
      symlinkSync(join(ssh, 'loop-a'), join(ssh, 'loop-b'));
      symlinkSync(join(ssh, 'does-not-exist'), join(ssh, 'dangling'));

      const hosts = await sshHosts(config, dir);
      assert.deepEqual(hosts, [...new Set(hosts)].sort(), 'hosts must be sorted and unique');
      for (const host of hosts) {
        assert.ok(Value.Check(Machine.properties.host, host), `invalid host returned: ${JSON.stringify(host)}`);
        assert.ok(!badAliases.includes(host), `rejected alias leaked: ${host}`);
        assert.notEqual(host, 'too-big', 'file > 1 MiB must be skipped');
      }
      for (const expected of expectedFromRoot) {
        assert.ok(hosts.includes(expected), `missing root literal alias ${expected} from [${hosts.join(', ')}]`);
      }
    } catch (error) {
      withSeed(seed, `sshHosts iter=${iter}`, error);
    } finally {
      for (const p of locked) try { chmodSync(p, 0o600); } catch { /* ignore */ }
    }
  }
}

/** 2. Model-based state-machine fuzzer for Machines storage across multiple OPTCHAT_HOMEs & disk faults. */
export function fuzzMachines({ seed, iterations = 15, steps = 80 }: { seed: number; iterations?: number; steps?: number }) {
  const rng = new Rng(seed);
  const ids = ['lab-1', 'box.2', 'dev_3', 'gpu', 'mac-mini'];
  const hostNames = ['lab', 'box.example.com', '10.0.0.5', '::1'];
  const users = [undefined, 'alice', 'bob'];
  const ports = [undefined, 22, 2222, 2200];

  for (let iter = 0; iter < iterations; iter++) {
    const root = temporaryHome(), app = join(root, 'app'), file = join(app, 'machines.json');
    const homeCount = rng.range(2, 3);
    const homes = Array.from({ length: homeCount }, (_, i) => {
      const h = join(root, `home-${i}`);
      const existing = ['work', 'personal', 'sandbox'].slice(0, rng.range(2, 3));
      for (const p of existing) createProfile(h, p);
      return {
        path: h,
        existing,
        allProfiles: [...existing, 'ghost'],
        model: new Map<string, Machine>(),
        order: [] as string[],
        homeId: undefined as string | undefined,
        pushes: [] as Machine[][],
        store: undefined as unknown as Machines,
      };
    });
    const reopen = (entry: (typeof homes)[number]) => {
      entry.store = new Machines(app, entry.path, list => entry.pushes.push(structuredClone(list)));
    };
    for (const h of homes) reopen(h);

    const modelList = (entry: (typeof homes)[number]) => entry.order.map(id => entry.model.get(id)!);
    const randomProfiles = (entry: (typeof homes)[number], validOnly: boolean) => {
      const pool = validOnly ? entry.existing : entry.allProfiles;
      const out: string[] = [];
      for (const p of pool) if (rng.bool(0.45)) out.push(p);
      return out;
    };
    const makeMachine = (id: string, profiles: string[]): Machine => ({
      id,
      host: rng.pick(hostNames),
      ...rng.bool(0.5) && { name: `Box ${rng.int(100)}` },
      ...rng.pick(users) !== undefined && { user: rng.pick(users.filter((u): u is string => u !== undefined)) },
      ...rng.pick(ports) !== undefined && { port: rng.pick(ports.filter((p): p is number => p !== undefined)) },
      ...rng.bool(0.4) && { cwd: `/work/${rng.int(10)}` },
      ...rng.bool(0.3) && { node: '/usr/local/bin/node' },
      ...rng.bool(0.3) && { pi: 'pi' },
      profiles,
    });

    for (let step = 0; step < steps; step++) {
      const h = rng.pick(homes);
      const op = rng.int(10);
      try {
        if (op <= 1) {
          // add
          const id = rng.pick(ids);
          const candidate = makeMachine(id, randomProfiles(h, rng.bool(0.8)));
          const beforeBytes = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
          const beforePushes = h.pushes.length;
          const badProfile = candidate.profiles.some(p => !h.existing.includes(p));
          if (h.model.has(id) || badProfile) {
            assert.throws(() => h.store.add(structuredClone(candidate)));
            assert.equal(h.pushes.length, beforePushes, 'failed add must not push');
            assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : undefined, beforeBytes, 'failed add must not modify file');
          } else {
            const snap = existsSync(file) ? join(app, `snap-${step}`) : undefined;
            if (snap) linkSync(file, snap);
            const result = h.store.add(structuredClone(candidate));
            h.model.set(id, structuredClone(candidate));
            h.order.push(id);
            assert.deepEqual(result.machines, modelList(h));
            assert.equal(h.pushes.length, beforePushes + 1);
            assert.deepEqual(h.pushes.at(-1), modelList(h));
            if (snap) { assert.equal(readFileSync(snap, 'utf8'), beforeBytes, 'writes must replace atomically'); rmSync(snap); }
            assert.equal(statSync(file).mode & 0o777, 0o600);
          }
        } else if (op <= 3) {
          // update
          const id = rng.pick(ids);
          const omitProfiles = rng.bool(0.6);
          const suppliedProfiles = omitProfiles ? undefined : randomProfiles(h, rng.bool(0.85));
          const old = h.model.get(id);
          const keepTarget = old && rng.bool(0.5);
          const next = {
            id,
            host: keepTarget ? old.host : rng.pick(hostNames),
            ...keepTarget ? (old.user !== undefined ? { user: old.user } : {}) : (rng.bool(0.5) ? { user: rng.pick(['alice', 'bob']) } : {}),
            ...keepTarget ? (old.port !== undefined ? { port: old.port } : {}) : (rng.bool(0.5) ? { port: rng.pick([22, 2222]) } : {}),
            ...rng.bool(0.5) && { name: `Renamed ${step}` },
            ...rng.bool(0.4) && { cwd: `/dir/${step}` },
            ...suppliedProfiles !== undefined && { profiles: suppliedProfiles },
          };
          const beforeBytes = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
          const beforePushes = h.pushes.length;
          const badProfile = (suppliedProfiles ?? []).some(p => !h.existing.includes(p));
          if (!old || badProfile) {
            assert.throws(() => h.store.update(structuredClone(next)));
            assert.equal(h.pushes.length, beforePushes);
            assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : undefined, beforeBytes);
          } else {
            const sameTarget = old.host === next.host && old.user === next.user && old.port === next.port;
            const expectedProfiles = suppliedProfiles ?? (sameTarget ? old.profiles : []);
            const result = h.store.update(structuredClone(next));
            h.model.set(id, structuredClone({ ...next, profiles: expectedProfiles }));
            assert.deepEqual(result.machines, modelList(h));
            assert.equal(h.pushes.length, beforePushes + 1);
          }
        } else if (op === 4) {
          // remove
          const id = rng.pick(ids);
          const beforePushes = h.pushes.length;
          if (!h.model.has(id)) {
            assert.throws(() => h.store.remove({ id }));
            assert.equal(h.pushes.length, beforePushes);
          } else {
            const result = h.store.remove({ id });
            h.model.delete(id);
            h.order = h.order.filter(x => x !== id);
            assert.deepEqual(result.machines, modelList(h));
            assert.equal(h.pushes.length, beforePushes + 1);
          }
        } else if (op <= 6) {
          // enable / disable
          const id = rng.pick(ids), profile = rng.pick(h.allProfiles), enabled = rng.bool(0.5);
          const old = h.model.get(id);
          const beforePushes = h.pushes.length;
          if (!old || (enabled && !h.existing.includes(profile))) {
            assert.throws(() => h.store.enable({ id, profile, enabled }));
            assert.equal(h.pushes.length, beforePushes);
          } else {
            const result = h.store.enable({ id, profile, enabled });
            const nextProfiles = enabled
              ? (old.profiles.includes(profile) ? old.profiles : [...old.profiles, profile])
              : old.profiles.filter(p => p !== profile);
            h.model.set(id, { ...old, profiles: nextProfiles });
            assert.deepEqual(result.machines, modelList(h));
            assert.equal(h.pushes.length, beforePushes + 1);
          }
        } else if (op === 7) {
          // homeId & workspaceKey stability
          const id = h.store.homeId;
          assert.match(id, /^[0-9a-f]{16}$/);
          if (h.homeId) assert.equal(id, h.homeId, 'homeId must remain stable');
          else h.homeId = id;
          for (const other of homes) if (other !== h && other.homeId) assert.notEqual(id, other.homeId);
          const wk = workspaceKey(id, 'p'.repeat(64));
          assert.match(wk, /^[0-9a-f]{16}$/);
          assert.equal(wk, workspaceKey(id, 'p'.repeat(64)));
        } else if (op === 8) {
          // restart + cross-home isolation check
          reopen(h);
          for (const other of homes) assert.deepEqual(other.store.list().machines, modelList(other));
        } else {
          // corrupt file fault injection: never silently overwrite damaged machines.json
          const backup = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
          mkdirSync(app, { recursive: true });
          const badPayloads = [
            '', '{broken', 'null', '[]', '"str"',
            JSON.stringify({ [h.path]: { homeId: 'short', machines: [] } }),
            JSON.stringify({ [h.path]: { homeId: '0123456789abcdef', machines: [{ id: 'bad/id', host: 'lab', profiles: [] }] } }),
            JSON.stringify({ [h.path]: { homeId: '0123456789abcdef', machines: [{ id: 'dup', host: 'a', profiles: [] }, { id: 'dup', host: 'b', profiles: [] }] } }),
            JSON.stringify({ [h.path]: { homeId: '0123456789abcdef', machines: [{ id: 'ok', host: 'a', profiles: [], extra: 1 }] } }),
          ];
          const damaged = rng.pick(badPayloads);
          writeFileSync(file, damaged);
          assert.throws(() => h.store.list());
          assert.throws(() => h.store.homeId);
          assert.throws(() => h.store.add(makeMachine('z1', [])));
          assert.equal(readFileSync(file, 'utf8'), damaged, 'damaged machines.json must never be overwritten');
          if (backup !== undefined) writeFileSync(file, backup);
          else rmSync(file, { force: true });
        }
      } catch (error) {
        withSeed(seed, `machines iter=${iter} step=${step} op=${op}`, error);
      }
    }
  }
}

/** 3. Model-based state-machine fuzzer for FollowUps + crash/restart recovery + malformed queue files. */
export async function fuzzFollowUps({ seed, iterations = 25, steps = 60 }: { seed: number; iterations?: number; steps?: number }) {
  const rng = new Rng(seed);
  const home = temporaryHome();
  createProfile(home, 'work');
  const img = [{ type: 'image' as const, data: 'cG5n', mimeType: 'image/png' }];

  for (let iter = 0; iter < iterations; iter++) {
    const isRemote = rng.bool(0.65);
    const directory = mkdtempSync(join(home, 'q-'));
    const baseState = (): WindowState => isRemote
      ? { id: 'work/lab-a1', profile: 'work', role: 'connected', cwd: '/remote/work', status: 'idle', seq: 0, machine: 'lab', agent: 'conv-1' }
      : { id: rng.bool(0.5) ? 'work/main' : 'work/1', profile: 'work', role: 'main', cwd: home, status: 'idle', seq: 0 };
    const state = baseState();
    if (!isRemote && state.id === 'work/1') state.role = 'connected';
    let queue = new FollowUps(directory, state, () => {});
    const scope = isRemote ? 'remote' : 'local';
    const readDisk = (): SavedQueue | undefined => [...recovered(directory, home, scope)][0];

    // Accounting & state model
    let added = 0, delivered = 0, removed = 0, takenBack = 0;
    let editClient: object | undefined, editId: string | undefined;
    let boundConv: string | undefined, isOffline = false;
    const isDestMismatch = () => isRemote && boundConv !== undefined && (state.agent !== boundConv || state.completed === true);
    const clientA = { name: 'A' }, clientB = { name: 'B' };

    const checkInvariants = (step: number) => {
      const disk = readDisk();
      const count = state.queue?.items.length ?? 0;
      assert.equal(queue.pending, count > 0, `pending mismatch at step ${step}`);
      assert.equal(added, count + delivered + removed + takenBack, `message accounting mismatch at step ${step}`);
      if (count === 0) {
        assert.equal(disk, undefined, `empty queue must remove file at step ${step}`);
        assert.equal(state.queue, undefined, `empty queue must clear state.queue at step ${step}`);
        assert.equal(queue.next, undefined);
      } else {
        assert.ok(disk, `non-empty queue must persist to disk at step ${step}`);
        assert.equal(disk.items.length, count);
        assert.deepEqual(disk.items.map(i => i.id), state.queue!.items.map(i => i.id));
        if (isRemote) {
          assert.ok('machine' in disk);
          assert.equal(disk.machine, 'lab');
        } else {
          assert.ok(!('machine' in disk));
        }
      }
      if (isDestMismatch() && count > 0) {
        assert.equal(queue.next, undefined, `wrongDestination must block next at step ${step}`);
      }
    };

    for (let step = 0; step < steps; step++) {
      const op = rng.int(13);
      try {
        if (op <= 2) {
          // add
          const isCmd = rng.bool(0.15);
          const msg: FollowUp = isCmd
            ? { text: rng.pick(['/complete', ' /complete ', '/compact', '/model foo']) }
            : { text: rng.bool(0.15) ? '/skill:review this' : `msg-${step}`, ...rng.bool(0.3) && { images: img } };
          if (isCmd || (isDestMismatch() && queue.pending) || (isRemote && !queue.pending && (state.completed || !state.agent))) {
            assert.throws(() => queue.add(msg));
          } else {
            const wasEmpty = !queue.pending;
            queue.add(msg);
            if (isRemote && wasEmpty) boundConv = state.agent;
            added++;
          }
        } else if (op === 3) {
          // editQueued
          const items = state.queue?.items ?? [];
          if (items.length && !editClient) {
            const target = rng.pick(items);
            const c = rng.bool(0.5) ? clientA : clientB;
            const draft = queue.editQueued(target.id, c);
            assert.equal(draft.text, target.text);
            editClient = c; editId = target.id;
            assert.equal(readDisk()?.paused, 'manual' === readDisk()?.paused ? 'manual' : 'uncertain');
          } else if (items.length && editClient) {
            assert.throws(() => queue.editQueued(items[0].id, clientB), /Finish editing/);
          }
        } else if (op === 4) {
          // finishEdit
          if (editClient && editId) {
            if (rng.bool(0.2)) {
              // wrong client fails
              assert.throws(() => queue.finishEdit(editId!, editClient === clientA ? clientB : clientA), /no longer open/);
            } else if (rng.bool(0.15)) {
              // empty or command fails
              assert.throws(() => queue.finishEdit(editId!, editClient!, { text: rng.bool(0.5) ? '   ' : '/complete' }));
            } else {
              const save = rng.bool(0.6) ? { text: `edited-${step}`, ...rng.bool(0.3) && { images: img } } : undefined;
              queue.finishEdit(editId, editClient, save);
              editClient = undefined; editId = undefined;
            }
          }
        } else if (op === 5) {
          // disconnected
          const c = rng.bool(0.7) ? (editClient ?? clientA) : clientB;
          queue.disconnected(c);
          if (c === editClient) { editClient = undefined; editId = undefined; }
        } else if (op === 6) {
          // remove
          const items = state.queue?.items ?? [];
          if (items.length && !editClient) {
            const target = rng.pick(items);
            queue.remove(target.id);
            removed++;
            if (!queue.pending) boundConv = undefined;
          } else if (items.length && editClient) {
            assert.throws(() => queue.remove(items[0].id), /Finish editing/);
          }
        } else if (op === 7) {
          // pause / onNewPrompt / resume
          const sub = rng.int(3);
          if (sub === 0) queue.pause('Stopped.', rng.bool(0.5));
          else if (sub === 1) queue.onNewPrompt()();
          else {
            if (editClient || (isDestMismatch() && queue.pending)) assert.throws(() => queue.resume());
            else queue.resume();
          }
        } else if (op === 8) {
          // offline / reconnect / destination flip (remote only)
          if (isRemote) {
            const sub = rng.int(3);
            if (sub === 0) { isOffline = true; queue.pauseForReconnect(); }
            else if (sub === 1) { isOffline = false; queue.onReconnected(); }
            else {
              // flip destination mismatch
              if (rng.bool(0.5)) {
                state.agent = rng.pick(['conv-1', 'conv-other']);
                if (rng.bool(0.3)) state.completed = true; else delete state.completed;
              } else {
                state.agent = boundConv ?? 'conv-1';
                delete state.completed;
              }
              if (isOffline) queue.pauseForReconnect(); else queue.onReconnected();
            }
          }
        } else if (op === 9) {
          // deliver (succeed, fail mid-send, or crash mid-send!)
          const next = queue.next;
          const items = state.queue?.items ?? [];
          if (items.length && !editClient) {
            const target = next ?? rng.pick(items);
            const outcome = rng.int(4);
            const willBlock = isOffline || isDestMismatch();
            if (willBlock) {
              await assert.rejects(queue.deliver(target.id, async () => assert.fail('must not call send when blocked')));
            } else if (outcome === 0) {
              // crash mid-send: simulate process death while `sending` is on disk!
              let crashedDisk: SavedQueue | undefined;
              await assert.rejects(queue.deliver(target.id, async () => {
                crashedDisk = readDisk();
                assert.equal(crashedDisk?.sending, target.id);
                if (rng.bool(0.5)) { queue.add({ text: `during-send-${step}` }); added++; }
                throw new Error('simulated crash');
              }), /simulated crash/);
              // Reconstruct from the mid-flight snapshot (as if process died right before catch ran)
              const recoveredFromCrash = new FollowUps(directory, { ...state }, () => {}, crashedDisk);
              recoveredFromCrash.onReconnected();
              recoveredFromCrash.onNewPrompt()();
              assert.equal(recoveredFromCrash.next, undefined, 'crash mid-send must recover paused uncertain');
              // Also verify live queue is uncertain and never auto-resumes on onNewPrompt
              queue.onNewPrompt()();
              assert.equal(queue.next, undefined);
              assert.equal(readDisk()?.paused, 'uncertain');
            } else if (outcome === 1) {
              // fail mid-send
              await assert.rejects(queue.deliver(target.id, async () => { throw new Error('transport lost'); }), /transport lost/);
              assert.equal(readDisk()?.sending, undefined);
              assert.equal(readDisk()?.paused, 'uncertain');
              assert.equal(queue.next, undefined);
            } else {
              // succeed (optionally adding another item while in flight)
              let deliveredText = '';
              await queue.deliver(target.id, async msg => {
                deliveredText = msg.text;
                if (rng.bool(0.35)) { queue.add({ text: `concurrent-${step}` }); added++; }
              });
              assert.equal(deliveredText, target.text);
              delivered++;
              if (!queue.pending) boundConv = undefined;
            }
          }
        } else if (op === 10) {
          // takeBack (succeed with concurrent add, or fail)
          if (!editClient) {
            const countBefore = state.queue?.items.length ?? 0;
            if (rng.bool(0.25)) {
              await assert.rejects(queue.takeBack(async () => { throw new Error('clear_queue failed'); }), /clear_queue failed/);
              if (countBefore > 0) assert.equal(queue.next, undefined);
            } else {
              let addedDuring = false;
              const result = await queue.takeBack(async () => {
                if (rng.bool(0.4) && (!isDestMismatch() || !queue.pending) && (!isRemote || (state.agent && !state.completed))) {
                  const wasEmpty = !queue.pending;
                  queue.add({ text: `arrived-during-takeback-${step}` });
                  if (isRemote && wasEmpty) boundConv = state.agent;
                  added++;
                  addedDuring = true;
                }
                return { steering: ['native-s'], followUp: [] };
              });
              assert.equal(result.items.length, countBefore);
              takenBack += countBefore;
              if (addedDuring) assert.equal(state.queue?.items.length, 1);
              else if (!queue.pending) boundConv = undefined;
            }
          }
        } else {
          // crash & restart recovery from disk!
          const disk = readDisk();
          const hadEdit = !!editClient;
          const hadItems = state.queue?.items.map(i => i.text) ?? [];
          editClient = undefined; editId = undefined;
          delete state.queue;
          queue = new FollowUps(directory, state, () => {}, disk);
          if (isRemote && disk) isOffline = true;
          const restored = ((): WindowState['queue'] => state.queue)();
          assert.deepEqual(restored?.items.map(i => i.text) ?? [], hadItems, 'restart must preserve exact items');
          if (hadEdit && hadItems.length) {
            queue.onReconnected();
            isOffline = false;
            assert.equal(queue.next, undefined, 'crash mid-edit must recover paused');
            assert.equal(restored?.editing, undefined);
          }
          if (!isRemote && hadItems.length) {
            assert.equal(queue.next, undefined, 'local queue must recover paused');
          }
        }
        checkInvariants(step);
      } catch (error) {
        withSeed(seed, `followUps iter=${iter} isRemote=${isRemote} step=${step} op=${op}`, error);
      }
    }
  }

  // Malformed queue files fuzzing for recovered()
  const badDir = mkdtempSync(join(home, 'bad-q-'));
  const badFiles: [string, string][] = [
    ['work%2Fmain.json', ''],
    ['work%2Fmain.json.123.new', JSON.stringify({ window: 'work/main', cwd: home, items: [{ id: '1', text: 'tmp' }] })],
    ['wrong-name.json', JSON.stringify({ window: 'work/main', cwd: home, items: [{ id: '1', text: 'a' }] })],
    ['work%2F1.json', JSON.stringify({ window: 'work/1', cwd: home, items: [] })],
    ['work%2F2.json', JSON.stringify({ window: 'work/2', cwd: home, items: [{ id: 'dup', text: 'a' }, { id: 'dup', text: 'b' }] })],
    ['work%2F99999999999999999999.json', JSON.stringify({ window: 'work/99999999999999999999', cwd: home, items: [{ id: '1', text: 'overflow' }] })],
    ['nobody%2Fmain.json', JSON.stringify({ window: 'nobody/main', cwd: home, items: [{ id: '1', text: 'ghost' }] })],
    ['work%2F3.json', JSON.stringify({ window: 'work/3', cwd: home, items: [{ id: '1', text: 'x' }], extra: true })],
    ['work%2F4.json', '{truncated'],
  ];
  for (const [name, body] of badFiles) writeFileSync(join(badDir, name), body);
  mkdirSync(join(badDir, 'dir-as-file.json'));
  const validSaved = { window: 'work/5', cwd: home, items: [{ id: 'ok-1', text: 'survives' }] };
  writeFileSync(join(badDir, 'work%2F5.json'), JSON.stringify(validSaved));
  const warn = console.warn;
  console.warn = () => {};
  try {
    const found = [...recovered(badDir, home, 'all')];
    assert.deepEqual(found, [validSaved], 'recovered() must skip all malformed files and still yield valid ones');
  } finally { console.warn = warn; }
}

/** 4. Event & RPC chaos fuzzer for Windows + WindowHost + WindowRecords. */
export async function fuzzWindowsChaos({ seed, iterations = 15, steps = 50 }: { seed: number; iterations?: number; steps?: number }) {
  const rng = new Rng(seed);
  const roleRecord = (id: string, completed = false): PiRecord => ({
    type: 'extension_ui_request', method: 'setStatus', statusKey: 'optchat.role',
    statusText: JSON.stringify({ profile: 'work', id, ...completed && { completed: true } }),
  });

  for (let iter = 0; iter < iterations; iter++) {
    const home = temporaryHome(), app = join(home, 'app');
    createProfile(home, 'work');
    const pushes: Push[] = [];
    const deliveredTo: { key: string; conv: string; completed: boolean; message: string }[] = [];
    const windows = new Windows({
      home, app, grace: 500, cwd: () => home, versions: async () => ({}),
      push: push => pushes.push(push),
      pi: async () => ({ command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] }),
      catalog: async () => ({ models: [] }),
    });

    interface FakeRemote {
      key: string;
      windowId: string;
      conv: string;
      completed: boolean;
      online: boolean;
      failAttach: boolean;
      failStop: boolean;
      events?: WindowEvents;
      attached: boolean;
      stoppedCount: number;
      detachedCount: number;
      boundConv?: string;
    }

    const remotes = new Map<string, FakeRemote>();
    const makeHost = (remote: FakeRemote): WindowHost => ({
      machine: 'lab',
      directory: () => '/remote/work',
      catalog: async () => ({ models: [] }),
      async stop() {
        if (remote.failStop) throw new Error('Host offline');
        remote.stoppedCount++;
      },
      async title(_profile, agent) { return `Title ${agent}`; },
      async prepare() {
        return {
          start(callbacks) {
            remote.events = callbacks;
            remote.attached = true;
            let first = true;
            return {
              get online() { return remote.online; },
              async request(cmd) {
                if (first) {
                  first = false;
                  callbacks.replay([roleRecord(remote.conv, remote.completed)]);
                  if (remote.failAttach) throw new Error('Attach failed');
                }
                if (cmd.type === 'get_state') return { model: { provider: 'test', id: 'm1' }, thinkingLevel: 'off' };
                if (cmd.type === 'get_commands') return { commands: [] };
                if (cmd.type === 'set_model' || cmd.type === 'set_thinking_level') return {};
                if (cmd.type === 'clear_queue') return { steering: [], followUp: [] };
                if (cmd.type === 'abort') return {};
                if (cmd.type === 'prompt') {
                  if (!remote.online) throw new Error('Link offline');
                  const text = String(cmd.message ?? '');
                  if (text === '/complete') {
                    remote.completed = true;
                    callbacks.record(roleRecord(remote.conv, true));
                    return { disposition: 'handled' };
                  }
                  deliveredTo.push({ key: remote.key, conv: remote.conv, completed: remote.completed, message: text });
                  return { disposition: 'started' };
                }
                return {};
              },
              send() {},
              async stop() {
                if (remote.failStop) throw new Error('Stop failed');
                remote.stoppedCount++;
                remote.attached = false;
                callbacks.exited();
              },
              async detach() {
                remote.detachedCount++;
                remote.attached = false;
              },
            };
          },
        };
      },
    });

    const keys = ['lab-a', 'lab-b'];
    const hosts = new Map<string, WindowHost>();
    for (const key of keys) {
      const remote: FakeRemote = {
        key, windowId: `work/${key}`, conv: `${key}-c1`, completed: false, online: true,
        failAttach: false, failStop: false, attached: false, stoppedCount: 0, detachedCount: 0,
      };
      const host = makeHost(remote);
      remotes.set(key, remote);
      hosts.set(key, host);
      await windows.open({ profile: 'work', role: 'connected' }, { host, key });
    }

    const client = {};
    const checkWindowInvariants = (step: number) => {
      // Remote windows never show up in local activity
      assert.deepEqual(windows.activity(), { owners: [], active: [] }, `remote leaked into activity at step ${step}`);
      for (const state of windows.list().windows) {
        const key = state.id.split('/')[1];
        const remote = remotes.get(key)!;
        // Records strictly ascending seq
        const rec = windows.records({ window: state.id });
        for (let i = 1; i < rec.records.length; i++) {
          assert.ok(rec.records[i].seq > rec.records[i - 1].seq, `non-monotonic seq at step ${step}`);
        }
        assert.equal(rec.seq, state.seq);
        // Stopped invariants
        if (state.status === 'stopped') {
          assert.equal(state.completionQueued, undefined);
          assert.equal(state.stale, undefined);
        }
        // Destination mismatch must ALWAYS show in state.queue.paused
        if (state.queue?.items.length && remote.boundConv && (state.agent !== remote.boundConv || state.completed)) {
          assert.match(state.queue.paused ?? '', /conversation changed/, `stale queue.paused at step ${step} for ${state.id}`);
        }
      }
      // Every queued follow-up delivered must have matched its tagged target conversation!
      for (const d of deliveredTo) {
        const match = /^for:([^:]+):/.exec(d.message);
        if (match) {
          assert.equal(d.conv, match[1], `queued message ${d.message} delivered to wrong conv ${d.conv}`);
          assert.equal(d.completed, false, `queued message ${d.message} delivered to completed conv ${d.conv}`);
        }
      }
    };

    for (let step = 0; step < steps; step++) {
      const key = rng.pick(keys), remote = remotes.get(key)!, host = hosts.get(key)!;
      const list = windows.list().windows;
      const state = list.find(w => w.id === remote.windowId);
      const op = rng.int(16);
      try {
        if (!state) {
          // Re-open closed window
          remote.conv = `${key}-reopen-${step}`;
          remote.completed = false;
          remote.boundConv = undefined;
          await windows.open({ profile: 'work', role: 'connected' }, { host, key });
        } else if (op === 0) {
          // attach via commands
          remote.failAttach = rng.bool(0.2);
          await windows.commands({ window: state.id }).catch(() => {});
          remote.failAttach = false;
        } else if (op <= 2) {
          // prompt (steer or followUp)
          const whenBusy = rng.bool(0.6) ? 'followUp' : 'steer';
          const tag = whenBusy === 'followUp' && (state.status === 'running' || state.queue?.items.length)
            ? `for:${remote.boundConv ?? state.agent ?? 'none'}:${step}`
            : `direct-${step}`;
          const res = await windows.prompt({ window: state.id, text: tag, whenBusy }).catch(() => undefined);
          if (res?.disposition === 'queued' && !remote.boundConv) remote.boundConv = state.agent;
        } else if (op === 3 && remote.attached && remote.events) {
          // live agent_start / message / agent_settled
          const sub = rng.int(5);
          if (sub === 0) remote.events.record({ type: 'agent_start' });
          else if (sub === 1) remote.events.record({ type: 'message_update', text: 'chunk' });
          else if (sub === 2) remote.events.record({ type: 'message_end', message: { role: rng.bool(0.5) ? 'user' : 'assistant', stopReason: rng.pick(['stop', 'error', 'aborted']) } });
          else if (sub === 3) remote.events.record({ type: 'agent_settled', aborted: rng.bool(0.3) });
          else remote.events.record({ type: 'extension_ui_request', id: `dlg-${step}`, method: 'confirm', timeout: rng.pick([5, Infinity, 3_000_000_000, -1]) });
        } else if (op === 4 && remote.attached && remote.events) {
          // live role change (new conversation or completed or malformed)
          const sub = rng.int(3);
          if (sub === 0) {
            remote.conv = `${key}-c${step}`;
            remote.completed = false;
            remote.events.record(roleRecord(remote.conv, false));
          } else if (sub === 1) {
            remote.completed = true;
            remote.events.record(roleRecord(remote.conv, true));
          } else {
            remote.events.record({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'optchat.role', statusText: '{malformed' });
          }
        } else if (op === 5 && remote.attached && remote.events) {
          // replay batch + optional synced
          const batch: PiRecord[] = [];
          if (rng.bool(0.4)) batch.push({ type: 'agent_start' });
          if (rng.bool(0.5)) batch.push({ type: 'message_end', message: { role: 'assistant', stopReason: rng.pick(['stop', 'error']) } });
          if (rng.bool(0.6)) batch.push({ type: 'agent_settled', aborted: rng.bool(0.2) });
          remote.events.replay(batch, remote.conv);
          if (rng.bool(0.7)) remote.events.synced();
        } else if (op === 6 && remote.attached && remote.events) {
          // unexpected Pi exit — check no bogus intermediate push!
          const beforeLen = pushes.length;
          remote.attached = false;
          remote.events.exited(rng.bool(0.5) ? 'Remote Pi crashed' : undefined);
          const newPushes = pushes.slice(beforeLen).filter((p): p is Extract<Push, { push: 'window' }> => p.push === 'window' && p.window.id === state.id);
          for (const p of newPushes) {
            assert.equal(p.window.status, 'stopped', `exit emitted non-stopped intermediate push: ${JSON.stringify(p.window)}`);
          }
          // After exit, remote host might advance to a new conversation before next attach
          if (rng.bool(0.5)) { remote.conv = `${key}-after-exit-${step}`; remote.completed = false; }
        } else if (op === 7) {
          // flip online / synced
          remote.online = !remote.online;
          if (remote.online && remote.attached && remote.events) remote.events.synced();
        } else if (op === 8) {
          // queueAction (resume / send / remove)
          const items = state.queue?.items ?? [];
          const sub = rng.int(3);
          if (sub === 0) await windows.queueAction({ window: state.id, action: 'resume' }).catch(() => {});
          else if (sub === 1 && items.length) await windows.queueAction({ window: state.id, action: 'send', id: rng.pick(items).id }).catch(() => {});
          else if (items.length) {
            await windows.queueAction({ window: state.id, action: 'remove', id: rng.pick(items).id }).catch(() => {});
            if (!state.queue?.items.length) remote.boundConv = undefined;
          }
        } else if (op === 9) {
          // editQueued / finishEdit / disconnected
          const items = state.queue?.items ?? [];
          if (!state.queue?.editing && items.length) {
            try { windows.editQueued({ window: state.id, id: rng.pick(items).id }, client); } catch { /* busy */ }
          } else if (state.queue?.editing) {
            if (rng.bool(0.3)) windows.disconnected(client);
            else try { windows.finishEdit({ window: state.id, id: state.queue.editing, message: rng.bool(0.5) ? { text: `for:${remote.boundConv ?? 'x'}:ed-${step}` } : undefined }, client); } catch { /* ok */ }
          }
        } else if (op === 10) {
          // dequeue
          await windows.dequeue({ window: state.id }).then(() => { if (!state.queue?.items.length) remote.boundConv = undefined; }, () => {});
        } else if (op === 11) {
          // abort
          await windows.abort({ window: state.id }).catch(() => {});
        } else if (op === 12) {
          // complete
          await windows.complete({ window: state.id, action: rng.pick([undefined, 'cancel', 'force']) }).catch(() => {});
        } else if (op === 13) {
          // rename / setModel / regenerateTitle
          const sub = rng.int(3);
          if (sub === 0) windows.rename({ window: state.id, name: rng.bool(0.5) ? `Win ${step}` : '' });
          else if (sub === 1) await windows.setModel({ window: state.id, model: { provider: 'test', model: `m${step}`, thinking: 'off' } }).catch(() => {});
          else await windows.regenerateTitle({ window: state.id }, async () => {}).catch(() => {});
        } else {
          // close (sometimes concurrent!)
          remote.failStop = rng.bool(0.3);
          const [r1] = await Promise.allSettled([
            windows.close({ window: state.id }),
            ...rng.bool(0.4) ? [windows.close({ window: state.id })] : [],
          ]);
          remote.failStop = false;
          if (r1.status === 'fulfilled') {
            assert.equal(windows.list().windows.some(w => w.id === state.id), false, 'fulfilled close must remove window');
            remote.boundConv = undefined;
          }
        }
        await setImmediate();
        checkWindowInvariants(step);
      } catch (error) {
        withSeed(seed, `windowsChaos iter=${iter} step=${step} op=${op}`, error);
      }
    }

    await windows.shutdown();
    assert.deepEqual(windows.activity(), { owners: [], active: [] });
  }
}

/** 5. Wire-chunking, multi-channel backpressure, bidirectional half-close, abort & malformed-frame fuzzer for Mux. */
export async function fuzzMux({ seed, iterations = 25 }: { seed: number; iterations?: number }) {
  const rng = new Rng(seed);

  for (let iter = 0; iter < iterations; iter++) {
    try {
      // Part A: Multi-channel random payloads + random wire byte-splitting + slow sinks + bidirectional half-close + control frames
      const [rawA, rawB] = duplexPair();
      const wireA = new PassThrough(), wireB = new PassThrough();
      const splitPipe = (from: Duplex, to: PassThrough) => {
        from.on('data', (chunk: Buffer) => {
          let at = 0;
          while (at < chunk.length) {
            const take = Math.min(chunk.length - at, rng.range(1, Math.min(256, chunk.length - at)));
            to.write(chunk.subarray(at, at + take));
            at += take;
          }
        });
        from.on('end', () => to.end());
      };
      splitPipe(rawB, wireB);
      splitPipe(rawA, wireA);

      const serverControls: Control[] = [], clientControls: Control[] = [];
      const sinks = new Map<number, { done: PromiseWithResolvers<Buffer>; reply: Buffer }>();

      const server = new Mux(wireB, rawB, frame => {
        if (frame.type === 'open') {
          const received: Buffer[] = [], done = Promise.withResolvers<Buffer>(), slow = rng.bool(0.5);
          const replySize = rng.bool(0.4) ? rng.range(0, 1500) : rng.range(50_000, 105_000);
          const reply = Buffer.alloc(replySize);
          for (let i = 0; i < replySize; i += 64) reply[i] = (seed + iter + frame.ch * 17 + i) & 0xff;
          sinks.set(frame.ch, { done, reply });
          const sink = new Duplex({
            read() {},
            write(chunk: Buffer, _enc, cb) {
              received.push(Buffer.from(chunk));
              if (slow) globalThis.setImmediate(cb); else cb();
            },
            final(cb) {
              // Half-close: client ended its send side, server can still send a full reverse reply before ending!
              let at = 0;
              while (at < reply.length) {
                const n = Math.min(reply.length - at, rng.range(1, 16_384));
                this.push(reply.subarray(at, at + n));
                at += n;
              }
              this.push(null);
              cb();
            },
          });
          sink.once('close', () => done.resolve(Buffer.concat(received)));
          server.attach(frame.ch, sink);
        } else {
          serverControls.push(frame);
          if (frame.type === 'req') server.send({ type: 'res', id: frame.id, value: `ok-${frame.id}` });
        }
      }, error => { throw error; });

      const client = new Mux(wireA, rawA, frame => { clientControls.push(frame); }, error => { throw error; });

      const channelCount = rng.range(2, 4);
      const expected = new Map<number, { body: Buffer; abort: boolean; clientDone: PromiseWithResolvers<Buffer> }>();
      for (let c = 1; c <= channelCount; c++) {
        const [source, appSide] = duplexPair();
        const abort = rng.bool(0.2);
        const size = rng.bool(0.4) ? rng.range(1, 2000) : rng.range(50_000, 120_000);
        const body = Buffer.alloc(size);
        for (let i = 0; i < size; i += 64) body[i] = (seed + iter + c + i) & 0xff;
        const replyChunks: Buffer[] = [], clientDone = Promise.withResolvers<Buffer>();
        appSide.on('data', (chunk: Buffer) => replyChunks.push(Buffer.from(chunk)));
        appSide.once('end', () => clientDone.resolve(Buffer.concat(replyChunks)));
        appSide.once('close', () => clientDone.resolve(Buffer.concat(replyChunks)));
        client.open(source, 'echo');
        expected.set(c, { body, abort, clientDone });
        if (abort) {
          appSide.write(body.subarray(0, Math.min(size, 1024)));
          setImmediate().then(() => source.destroy());
        } else {
          let at = 0;
          while (at < size) {
            const n = Math.min(size - at, rng.range(1, 16_384));
            appSide.write(body.subarray(at, at + n));
            at += n;
          }
          appSide.end();
        }
        client.send({ type: 'req', id: c, op: 'ping' });
      }

      // Wait for all sinks & client sides to close and all control replies
      for (let c = 1; c <= channelCount; c++) {
        for (let tries = 0; !sinks.has(c) && tries < 200; tries++) await sleep(5);
        const sink = sinks.get(c)!;
        const spec = expected.get(c)!;
        const [gotRequest, gotReply] = await Promise.all([sink.done.promise, spec.clientDone.promise]);
        if (!spec.abort) {
          assert.deepEqual(gotRequest, spec.body, `channel ${c} request byte mismatch (got ${gotRequest.length} vs ${spec.body.length})`);
          assert.deepEqual(gotReply, sink.reply, `channel ${c} half-close reply byte mismatch (got ${gotReply.length} vs ${sink.reply.length})`);
        }
      }
      for (let tries = 0; clientControls.length < channelCount && tries < 200; tries++) await sleep(5);
      assert.equal(clientControls.length, channelCount, 'all control replies must arrive');

      client.close();
      server.close();

      // Part B: Malformed wire frames must invoke fail() cleanly without uncaught throws
      const badFrames = [
        'not json\n',
        'null\n',
        `${'x'.repeat(130_000)}\n`,
        JSON.stringify({ type: 'credit', ch: 1, n: 0 }) + '\n',
        JSON.stringify({ type: 'credit', ch: 1, n: -1 }) + '\n',
        JSON.stringify({ type: 'credit', ch: 1, n: 1.5 }) + '\n',
        JSON.stringify({ type: 'credit', ch: 1, n: 1_000_000 }) + '\n',
        JSON.stringify({ type: 'data', ch: 1, bytes: '' }) + '\n',
        JSON.stringify({ type: 'data', ch: 1, bytes: 42 }) + '\n',
        JSON.stringify({ type: 'data', ch: 1, bytes: Buffer.alloc(60_000).toString('base64') }) + '\n',
      ];
      const bad = rng.pick(badFrames);
      const input = new PassThrough(), out = new PassThrough();
      let failed = false;
      const mux = new Mux(input, out, () => {}, () => { failed = true; });
      mux.attach(1, new PassThrough());
      // Feed in random splits
      const buf = Buffer.from(bad);
      const cut = rng.int(buf.length);
      input.write(buf.subarray(0, cut));
      input.write(buf.subarray(cut));
      assert.equal(failed, true, `malformed frame must fail: ${bad.slice(0, 60)}`);
      mux.close();
    } catch (error) {
      withSeed(seed, `mux iter=${iter}`, error);
    }
  }
}
