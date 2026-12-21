import { WindowService } from './window-service.ts';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, closeSync, fchmodSync, fstatSync, ftruncateSync, lstatSync, openSync, readdirSync, readSync, rmSync, writeSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { packages } from '../packages.ts';
import { serveHistory } from './history.ts';
import { serveFiles } from './files.ts';
import { older } from '../versions.ts';
import { Mux, RELEASE, VERSION, type Control, type Replacement } from './mux.ts';
import { replicaChannel } from './replica-store.ts';
import { agentStream } from './agent.ts';
import { Workers } from './workers.ts';
import { desktopEnvironment, displayId } from './desktop.ts';
import { check, invalidateProbeCache, packages as installed, piCommand, probe, upgrade, workerSocket } from './probe.ts';

const file = process.argv[1] ?? '', root = dirname(file), socket = join(root, `daemon-v${VERSION}.sock`), logPath = join(root, 'daemon.log');
const configuredLog = Number(process.env.OPTCHAT_DAEMON_LOG_MAX_BYTES);
const MAX_LOG = Number.isFinite(configuredLog) && configuredLog >= 1024 ? configuredLog : 512 * 1024;
const HELPER_GRACE_MS = 5 * 60_000, TEMP_GRACE_MS = 10 * 60_000;
const HELPER_FILE = /^server-[a-f0-9]{64}\.mjs$/;
const TEMP_FILE = /^server-[a-f0-9]{64}\.mjs\.(\d+)$/;

function pidAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2_147_483_647) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/** Keep daemon.log bounded in place (same inode and 0600 mode), retaining the newest tail on a line or UTF-8 boundary
 * (best-effort across concurrent appends). */
export function trimLog(path: string, max = MAX_LOG) {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size <= max) return;
    const keep = Math.floor(max / 2), tail = Buffer.alloc(keep);
    const fd = openSync(path, 'r+');
    try {
      const size = fstatSync(fd).size;
      if (size <= max) return;
      if (readSync(fd, tail, 0, keep, size - keep) < keep) return; // Another bridge may have trimmed first.
      const newline = tail.indexOf(10);
      let start = newline >= 0 && newline + 1 < tail.length ? newline + 1 : 0;
      if (!start) while (start < tail.length && (tail[start] & 0xc0) === 0x80) start++;
      const slice = tail.subarray(start);
      for (let at = 0; at < slice.length;) at += writeSync(fd, slice, at, slice.length - at, at);
      ftruncateSync(fd, slice.length);
    } finally { closeSync(fd); }
  } catch { /* Never let log trimming break the bridge or daemon. */ }
}

/** Drop superseded helpers past a short grace window and orphaned upload temp files without disturbing active peers. */
export function pruneHelpers(dir: string, current: string, now = Date.now()) {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return; }
  for (const name of entries) {
    if (name === current) continue;
    const temp = TEMP_FILE.exec(name);
    if (!temp && !HELPER_FILE.test(name)) continue;
    const path = join(dir, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile()) continue;
    const age = now - info.mtimeMs;
    const stale = temp ? Number(temp[1]) !== process.pid && (!pidAlive(Number(temp[1])) || age > TEMP_GRACE_MS) : age > HELPER_GRACE_MS;
    if (stale) try { rmSync(path, { force: true }); } catch {}
  }
}

async function dial() {
  const client = connect(socket);
  await once(client, 'connect');
  return client;
}

/** Multiple bridges may start a daemon at once. Only the listener wins; only a refused connection to the same inode
 * permits stale socket cleanup. A probe that connects never even sends hello, so cannot fence a live bridge. */
async function bind(server: Server) {
  for (;;) {
    try {
      server.listen(socket);
      await once(server, 'listening');
      chmodSync(socket, 0o600);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      const stale = lstatSync(socket, { throwIfNoEntry: false });
      if (!stale) continue;
      try { (await dial()).destroy(); return false; } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') continue;
        if (code !== 'ECONNREFUSED' || !stale.isSocket()) throw error;
        if (lstatSync(socket, { throwIfNoEntry: false })?.ino === stale.ino) rmSync(socket, { force: true });
      }
    }
  }
}

async function accountPackages({ pi, change }: Extract<Control, { op: 'packages' }>) {
  const command = piCommand(pi);
  if (!command) throw new Error('Pi not found. Check this machine in Settings → Machines.');
  try {
    const result = await packages({ command, args: [] }, homedir(), change);
    if (Buffer.byteLength(JSON.stringify(result)) > 120 * 1024) throw new Error('Too many packages to display. Run pi list on this machine.');
    return result;
  } finally {
    if (change) invalidateProbeCache();
  }
}

/** The daemon, not the disposable bridge, owns process lifetimes. A reconnect replaces just its Home's stream. */
async function daemon() {
  // Keep PATH's Pi first. A later managed install must be visible here, in workers and windows alike,
  // even when this daemon started before the directory existed.
  process.env.PATH = [process.env.PATH, join(root, 'pi/node_modules/.bin')].filter(Boolean).join(':');
  const writeStderr = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((...args: Parameters<typeof process.stderr.write>) => {
    const ok = writeStderr(...args);
    trimLog(logPath);
    return ok;
  }) as typeof process.stderr.write;
  const boot = randomUUID(), homes = new Map<string, { gen: number; supersede: () => void }>();
  let retiring = false, bridges = 0, idle: NodeJS.Timeout;
  const sleep = () => {
    clearTimeout(idle);
    if (!retiring && !bridges && !workers.active && !windows.active) idle = setTimeout(() => server.close(), Number(process.env.OPTCHAT_DAEMON_IDLE_MS) || 120_000);
  };
  const windows = new WindowService();
  const workers = new Workers(root, sleep);
  async function restart({ keys, idle, force, pi, protocol }: Extract<Control, { op: 'restart' }>) {
    const disk = await installed(pi);
    if (!disk.pi?.version || !disk.optchat) throw new Error('Check Pi and pi-optchat on this machine first.');
    await workerSocket(disk.optchat, homedir(), protocol);
    const versions = { pi: disk.pi.version, optchat: disk.optchat.version };
    const pending = await windows.restart(keys, versions, force);
    const display = displayId(await desktopEnvironment());
    const states = await Promise.all(keys.map(key => workers.restart(key, versions, force || idle.includes(key), display)));
    const matching = (state: typeof states[number]) => keys.filter((_, i) => states[i] === state);
    return { windows: pending, workers: matching('pending'), displays: matching('display'), stopped: matching('stopped') };
  }
  // Only the daemon knows every process sharing this account. A disconnected Home can
  // still have active work here. Never let another Home's restart interrupt it.
  async function replace({ keys, idle, force }: Replacement) {
    if (homes.size > 1 || [...workers.keys, ...windows.keys].some(key => !keys.includes(key))) {
      if (force) throw new Error('Another OptChat connection is using this helper. Close it first.');
      return [];
    }
    const pending = workers.keys.filter(key => !idle.includes(key));
    if (!force && (pending.length || windows.unfinished)) return pending;
    retiring = true;
    // Keep the socket bound until the last child exits. Windows need their worker to hand off.
    try {
      await windows.stopAll();
      await workers.stopAll();
    } finally { server.close(); }
    return null;
  }
  const server = createServer(client => {
    if (retiring) return client.destroy();
    clearTimeout(idle);
    bridges++;
    let home: string | undefined, release: string | undefined;
    client.setTimeout(15_000, () => client.destroy());
    client.on('error', () => client.destroy());
    client.once('close', () => {
      if (home && homes.get(home)?.supersede === supersede) homes.delete(home);
      mux.close();
      bridges--;
      sleep();
    });
    const finish = (frame: Extract<Control, { type: 'superseded' | 'incompatible' }>) => {
      mux.close();
      client.end(JSON.stringify(frame) + '\n');
      // A half-open bridge may never answer our FIN. Don't keep the daemon alive for it.
      const reap = setTimeout(() => client.destroy(), 5_000).unref();
      client.once('close', () => clearTimeout(reap));
    };
    const supersede = () => finish({ type: 'superseded' });
    const mux = new Mux(client, client, frame => {
      if (retiring && !(frame.type === 'req' && frame.op === 'ping')) return;
      if (!home) {
        if (frame.type !== 'hello') throw new Error('Expected hello');
        if (frame.v !== VERSION) return finish({ type: 'incompatible', version: VERSION });
        if (typeof frame.home !== 'string' || !frame.home || !Number.isSafeInteger(frame.gen) || frame.gen <= 0) throw new Error('Invalid hello');
        const old = homes.get(frame.home);
        if (old && old.gen >= frame.gen) { supersede(); return; }
        home = frame.home;
        old?.supersede();
        homes.set(home, { gen: frame.gen, supersede });
        client.setTimeout(0);
        release = frame.release;
        // A completely empty daemon can step aside before the first RPC or stream.
        const reconnect = !!release && older(RELEASE, release) && homes.size === 1 && !workers.active && !windows.active;
        if (reconnect) { retiring = true; server.close(); }
        mux.send({ type: 'welcome', v: VERSION, boot, gen: frame.gen, release: RELEASE, reconnect });
      } else {
        if (frame.type === 'open' && frame.kind === 'echo') mux.attach(frame.ch, new PassThrough());
        else if (frame.type === 'open' && frame.kind === 'files') mux.attach(frame.ch, serveFiles(frame.request));
        else if (frame.type === 'open' && frame.kind === 'history') mux.attach(frame.ch, serveHistory(frame.action));
        else if (frame.type === 'open' && frame.kind === 'worker') mux.attach(frame.ch, workers.connect(frame.key));
        else if (frame.type === 'open' && frame.kind === 'replica') mux.attach(frame.ch, replicaChannel(workers.directory(frame.key), frame));
        else if (frame.type === 'open' && frame.kind === 'agent') mux.attach(frame.ch, agentStream(workers.directory(frame.key), frame));
        else if (frame.type === 'open' && frame.kind === 'window') mux.attach(frame.ch, windows.open(root, frame, sleep));
        else if (frame.type === 'req') {
          const { id, op } = frame;
          if (op === 'ping' || op === 'history') mux.send({ type: 'res', id, value: op === 'ping' ? 'pong' : true });
          else {
            const result = op === 'check' ? check(frame.check)
              : op === 'upgrade' ? upgrade(frame)
              : op === 'replace' && release && !older(release, RELEASE) ? replace(frame)
              : op === 'restart' ? restart(frame)
              : op === 'packages' ? accountPackages(frame)
              : op === 'worker' ? workers.ensure(frame.worker)
              : op === 'probe' ? probe(frame.pi) : Promise.reject(new Error('Unknown operation'));
            void result.then(value => mux.send({ type: 'res', id, value }),
              error => mux.send({ type: 'res', id, error: error instanceof Error ? error.message : String(error) }));
          }
        } else throw new Error('Invalid remote frame');
      }
    }, () => client.destroy());
  });
  if (await bind(server)) {
    server.on('error', error => console.error(error));
    sleep();
  }
}

async function bridge() {
  pruneHelpers(root, basename(file));
  for (let attempt = 0; ; attempt++) {
    let client: Socket;
    try { client = await dial(); } catch (error) {
      if (attempt >= 100 || !['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      if (!attempt) {
        trimLog(logPath);
        const log = openSync(logPath, 'a', 0o600);
        try {
          fchmodSync(log, 0o600);
          spawn(process.execPath, [file, '--daemon'], { stdio: ['ignore', 'ignore', log], detached: true }).unref();
        } finally { closeSync(log); }
      }
      await wait(50);
      continue;
    }
    client.on('error', () => client.destroy());
    process.stdout.on('error', () => client.destroy());
    process.stdin.on('error', () => client.destroy());
    client.once('close', () => process.stdin.destroy());
    process.stdin.pipe(client).pipe(process.stdout);
    return;
  }
}

if (process.argv[2] === '--daemon' || process.argv[2] === '--bridge') {
  if (Buffer.byteLength(socket) > 103) throw new Error('The remote home path is too long for the daemon socket');
  if (process.argv[2] === '--daemon') await daemon();
  else await bridge();
}
