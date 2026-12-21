import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { older } from '../versions.ts';
import type { Targets, WorkerSpec } from './mux.ts';
import { desktopEnvironment, displayId } from './desktop.ts';
import { invalidateProbeCache, packages, workerSocket } from './probe.ts';

export function stale(loaded: Targets, disk: Targets) {
  return (['pi', 'optchat'] as const).some(what => loaded[what] && disk[what] && older(loaded[what], disk[what]));
}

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
  private readonly stopping = new Map<string, Promise<void>>();
  private readonly owned = new Map<string, { versions: Targets & { display?: string }; stop: () => Promise<void> }>();
  private readonly running = new Map<string, { protocol: number; ready: Promise<void> }>();
  constructor(root: string, changed: () => void) { this.root = root; this.changed = changed; }
  get active() { return this.running.size > 0; }
  get keys() { return [...this.running.keys()]; }
  async stopAll() {
    await Promise.allSettled([...this.running.values()].map(worker => worker.ready));
    await Promise.all([...this.owned.values()].map(worker => worker.stop()));
  }
  directory(key: string) {
    if (!/^[0-9a-f]{16}$/.test(key)) throw new Error('Invalid worker key');
    return join(this.root, key);
  }
  connect(key: string) { return connect(join(this.directory(key), 'remote.sock')); }
  /** Only stop an idle, confirmed link (or a manual restart). Ensure waits for the old Pi
   * to release its socket: a reconnect during shutdown must not rediscover the dying worker. */
  async restart(key: string, disk: Targets, allowed: boolean, display?: string) {
    const dir = this.directory(key);
    await this.running.get(key)?.ready;
    const stop = this.owned.get(key) ?? await inherited(dir);
    if (!stop) return;
    const update = stale(stop.versions, disk);
    if (!update && (!display || display === stop.versions.display)) return;
    if (!allowed) return update ? 'pending' : 'display';
    if (!this.stopping.has(key)) {
      this.stopping.set(key, stop.stop().finally(() => this.stopping.delete(key)));
    }
    await this.stopping.get(key);
    return 'stopped';
  }
  async ensure(spec: WorkerSpec) {
    if (this.stopping.has(spec.key)) await this.stopping.get(spec.key);
    const { key, protocol } = spec, current = this.running.get(key);
    if (current) {
      if (protocol !== current.protocol) throw new Error(`Worker protocol ${current.protocol} does not match Home (${protocol}).`);
      return current.ready;
    }
    const forget = () => {
      if (this.running.get(key)?.ready !== ready) return;
      this.owned.delete(key); this.running.delete(key); this.changed();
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
    const env = await desktopEnvironment();
    const child = spawn(pi.path, ['--mode', 'rpc', '--no-session', '--optchat-worker', dir], { cwd: directory, env, stdio: ['pipe', 'ignore', 'pipe'] });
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
        if (await listening(socket)) {
          const versions = { pid: child.pid, display: displayId(env), pi: pi.version, optchat: optchat.version };
          writeFileSync(join(dir, 'worker.json'), JSON.stringify(versions), { mode: 0o600 });
          this.owned.set(key, { versions, stop: async () => {
            const exited = once(child, 'close');
            child.stdin.end();
            const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000);
            try { await exited; } finally { clearTimeout(timeout); }
          } });
          return;
        }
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

/** A worker can outlive its daemon. A pid file on its own is never permission to signal a
 * process: verify the live command and workspace. Pre-maintenance workers drain naturally. */
async function inherited(dir: string) {
  const socket = join(dir, 'remote.sock');
  if (!await listening(socket)) return;
  let versions: Targets & { pid: number; display?: string };
  try { versions = JSON.parse(readFileSync(join(dir, 'worker.json'), 'utf8')); } catch { return; }
  return { versions, stop: async () => {
    const { pid } = versions;
    let args: string[] = [];
    if (Number.isSafeInteger(pid) && pid > 1 && process.platform === 'linux') {
      try { args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); } catch {}
    }
    const flag = args.indexOf('--optchat-worker');
    if (flag < 0 || args[flag + 1] !== dir) throw new Error('Cannot verify this worker. Finish its work and let the previous helper exit.');
    process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 200; i++) {
      if (!await listening(socket)) return;
      await wait(50);
    }
    throw new Error('The previous Pi worker is still running.');
  } };
}
