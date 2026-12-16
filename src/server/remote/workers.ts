import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { WorkerSpec } from './mux.ts';
import { packages } from './probe.ts';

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
  private directory(key: string) {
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
    // Resolve the installed Pi package, not the copy bundled with the app. Check before Home sends any context.
    const url = pathToFileURL(join(optchat.path, 'dist/files.js'));
    const files: typeof import('pi-optchat/files') = await import(/* @vite-ignore */ url.href);
    if (files.REMOTE_PROTOCOL !== protocol) throw new Error(`Remote pi-optchat ${optchat.version} uses protocol ${files.REMOTE_PROTOCOL ?? 'unknown'}; Home needs ${protocol}. Update pi-optchat.`);
    const socket = files.profileSocket(dir, 'remote');
    if (Buffer.byteLength(socket) > 103) throw new Error('The remote home path is too long for a worker socket');
    // A different daemon version may still own the Pi. Its own socket lock arbitrates concurrent starts.
    if (await listening(socket)) { forget(); return; }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const directory = resolve(homedir(), cwd === '~' ? '' : cwd?.replace(/^~\//, '') ?? '');
    const child = spawn(pi.path, ['--mode', 'rpc', '--no-session', '--optchat-worker', dir], { cwd: directory, stdio: ['pipe', 'ignore', 'pipe'] });
    let failure = '', stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on('error', () => {});
    child.once('error', error => { failure = error.message; });
    child.once('close', code => { failure ||= `Worker exited (${code}). ${stderr}`; forget(); });
    try {
      for (let attempt = 0; attempt < 300; attempt++) {
        if (failure) throw new Error(failure);
        if (await listening(socket)) return;
        await wait(50);
      }
      throw new Error(`Timed out starting the worker in ${directory}. ${stderr}`);
    } catch (error) {
      child.stdin.end();
      if (!failure) child.kill();
      throw error;
    }
  }
}
