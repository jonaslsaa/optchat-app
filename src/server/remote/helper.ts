import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, closeSync, fchmodSync, lstatSync, openSync, rmSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { Mux, VERSION, type Control } from './mux.ts';
import { probe } from './probe.ts';

const file = process.argv[1], root = dirname(file), socket = join(root, `daemon-v${VERSION}.sock`);
if (Buffer.byteLength(socket) > 103) throw new Error('The remote home path is too long for the daemon socket');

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

/** The daemon, not the disposable bridge, owns process lifetimes. A reconnect replaces just its Home's stream. */
async function daemon() {
  const boot = randomUUID(), homes = new Map<string, { gen: number; supersede: () => void }>();
  let bridges = 0, idle: NodeJS.Timeout;
  const sleep = () => {
    if (!bridges) idle = setTimeout(() => server.close(), Number(process.env.OPTCHAT_DAEMON_IDLE_MS) || 120_000);
  };
  const server = createServer(client => {
    clearTimeout(idle);
    bridges++;
    let home: string | undefined;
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
        mux.send({ type: 'welcome', v: VERSION, boot, gen: frame.gen });
      } else {
        if (frame.type === 'open' && frame.kind === 'echo') mux.attach(frame.ch, new PassThrough());
        else if (frame.type === 'req') {
          const { id, op } = frame;
          if (op === 'ping') mux.send({ type: 'res', id, value: 'pong' });
          else if (op === 'probe') void probe(frame.pi).then(value => mux.send({ type: 'res', id, value }),
            error => mux.send({ type: 'res', id, error: String(error) }));
          else mux.send({ type: 'res', id, error: 'Unknown operation' });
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
  for (let attempt = 0; ; attempt++) {
    let client: Socket;
    try { client = await dial(); } catch (error) {
      if (attempt >= 100 || !['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      if (!attempt) {
        const log = openSync(join(root, 'daemon.log'), 'a', 0o600);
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

if (process.argv[2] === '--daemon') await daemon();
else if (process.argv[2] === '--bridge') await bridge();
