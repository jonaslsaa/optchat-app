import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { WorkerSpec } from './mux.ts';
import { invalidateProbeCache, packages, workerSocket } from './probe.ts';

async function listening(path: string) {
  const socket = connect(path);
  try { await once(socket, 'connect'); return true; }
  catch (error) {
    if (['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  } finally { socket.destroy(); }
}

/** The daemon owns worker stdin, not the SSH bridge. No timeout on a disconnected worker: it can still be running
 * a child, and only Home knows when all work has been delivered. A fresh bridge reuses even an in-progress start. */
export class Workers {
  private readonly root: string;
  private readonly changed: () => void;
  private readonly running = new Map<string, { protocol: number; ready: Promise<void> }>();
  constructor(root: string, changed: () => void) { this.root = root; this.changed = changed; }
  get active() { return this.running.size > 0; }
  directory(key: string) {
    if (!/^[0-9a-f]{16}$/.test(key)) throw new Error('Invalid worker key');
    return join(this.root, key);
  }
  connect(key: string) { return connect(join(this.directory(key), 'remote.sock')); }
  async ensure(spec: WorkerSpec) {
    const { key, protocol } = spec, current = this.running.get(key);
    if (current) {
      if (protocol !== current.protocol) throw new Error(`Worker protocol ${current.protocol} does not match Home (${protocol}).`);
      return current.ready;
    }
    const forget = () => {
      if (this.running.get(key)?.ready !== ready) return;
      this.running.delete(key); this.changed();
    };
    const ready = this.start(spec, forget).catch(error => { forget(); throw error; });
    this.running.set(key, { protocol, ready });
    return ready;
  }
  private async start({ key, pi: command, cwd, protocol }: WorkerSpec, forget: () => void) {
    const dir = this.directory(key);
    const { pi, optchat } = await packages(command);
    if (pi && 'error' in pi) throw new Error(pi.error);
    if (!pi || !optchat) throw new Error('Install Pi and pi-optchat on this machine first.');
    const socket = await workerSocket(optchat, dir, protocol);
    if (Buffer.byteLength(socket) > 103) throw new Error('The remote home path is too long for a worker socket');
    // A different daemon version may still own the Pi. Its own socket lock arbitrates concurrent starts.
    if (await listening(socket)) { forget(); return; }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // A deleted project must not strand overnight reports. The link supplies the real default
    // for new spawns, so Pi still rejects a missing task folder instead of running it elsewhere.
    const requested = resolve(homedir(), cwd === '~' ? '' : cwd?.replace(/^~\//, '') ?? '');
    const directory = statSync(requested, { throwIfNoEntry: false })?.isDirectory() ? requested : homedir();
    const child = spawn(pi.path, ['--mode', 'rpc', '--no-session', '--optchat-worker', dir], { cwd: directory, stdio: ['pipe', 'ignore', 'pipe'] });
    let failure = '', stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on('error', () => {});
    child.once('error', error => { failure = error.message; });
    child.once('close', (code, signal) => {
      failure ||= `Worker exited (${code ?? signal}). ${stderr.trim().split('\n').at(-1)}`.trim();
      if (!child.killed && code !== 0) console.error(`${key}: ${failure}`);
      forget();
    });
    try {
      for (let attempt = 0; attempt < 600; attempt++) {
        if (failure) throw new Error(failure);
        if (await listening(socket)) return;
        await wait(50);
      }
      throw new Error(`Timed out starting the worker in ${directory}. ${stderr}`);
    } catch (error) {
      child.stdin.end();
      if (!failure) child.kill();
      invalidateProbeCache();
      throw error;
    }
  }
}
