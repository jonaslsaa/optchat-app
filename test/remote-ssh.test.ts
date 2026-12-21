import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Duplex, duplexPair, PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { CHUNK, Mux, RELEASE, VERSION, WINDOW } from '../src/server/remote/mux.ts';
import { WindowWire } from '../src/server/remote/window-wire.ts';
import { trimLog } from '../src/server/remote/helper.ts';
import { Transfer } from '../src/server/remote/transfer.ts';
import { Transport } from '../src/server/remote/transport.ts';
import { profileSocket, wire, type ImportedEntry, type ImportSelection } from 'pi-optchat/files';
import { ImportHistory } from '../src/server/import-history.ts';
import { Imports } from '../src/server/imports.ts';
import { Remote } from '../src/server/remote/remote.ts';
import { readHistory, scanHistory } from '../src/server/remote/history.ts';
import { writeHistories } from './histories.ts';
import { createProfile, temporaryHome } from './support.ts';

const socketName = `daemon-v${VERSION}.sock`;
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 500; i++) { if (ready()) return; await wait(10); }
  assert.fail('Timed out waiting for transport');
};

/** Fake ssh executes just its final argument (OpenSSH's remote shell command), with an isolated account and fake Pi. */
function account(t: TestContext, shell = (command: string) => command, extraEnv: Record<string, string> = {}) {
  const home = temporaryHome(), root = join(home, '.optchat-remote'), bin = join(home, 'bin'), plugin = join(home, 'π-🌍');
  mkdirSync(bin);
  mkdirSync(plugin);
  symlinkSync(process.execPath, join(bin, 'node'));
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.14.0' }));
  writeFileSync(join(bin, 'pi'), `#!/bin/sh\nif [ "$1" = list ]; then echo "npm:pi-optchat"; echo "  ${plugin}"; else echo 1.10.0; fi\n`, { mode: 0o700 });
  const children: ChildProcessWithoutNullStreams[] = [], attempts: string[][] = [];
  const launch = (args: string[]) => {
    attempts.push(args);
    const child = spawn('/bin/sh', ['-c', "printf 'shell startup noise 😃'; " + shell(args.at(-1)!)], { cwd: home, env: {
      HOME: home, OPTCHAT_HOME: join(home, 'profiles'), OPTCHAT_APP_HOME: join(home, 'app'), PATH: bin,
      PI_CODING_AGENT_DIR: join(home, 'pi'), OPTCHAT_DAEMON_IDLE_MS: '1500', ...extraEnv,
    } });
    children.push(child);
    return child;
  };
  const machine = (overrides: ConstructorParameters<typeof Transport>[2] = {}, homeId = 'home', node = '') => {
    const transport = new Transport({ host: 'lab', user: 'alice', port: 2222, node, pi: join(bin, 'pi') }, homeId, { launch, ...overrides });
    t.after(() => transport.disconnect());
    return transport;
  };
  return { home, root, bin, plugin, children, attempts, machine, launch };
}

test('first use uploads a private helper; reconnect reuses the artifact and the same daemon', async t => {
  const { home, root, bin, plugin, attempts, machine } = account(t);
  const ssh = machine();
  const [link, same] = await Promise.all([ssh.connect(), ssh.connect()]);
  assert.equal(link, same);
  assert.equal(attempts.length, 1);
  assert.deepEqual(attempts[0].slice(0, -1), ['-T', '-x', '-o', 'BatchMode=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
    '-o', 'ClearAllForwardings=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=10',
    '-l', 'alice', '-p', '2222', '--', 'lab']);
  assert.doesNotMatch(attempts[0].at(-1)!, /[\n\r]/);
  const installed = join(root, readdirSync(root).find(s => /^server-[a-f0-9]{64}\.mjs$/.test(s))!);
  const first = statSync(installed), online = ssh.status;
  assert.equal(first.mode & 0o777, 0o600);
  assert.equal(statSync(join(root, 'daemon.log')).mode & 0o777, 0o600);
  assert.equal(statSync(join(root, socketName)).mode & 0o777, 0o600);
  const probe = await link.probe();
  assert.equal(probe.home, home);
  assert.equal(probe.node.version, process.versions.node);
  assert.ok(probe.hostname);
  assert.deepEqual(probe.pi, { path: join(bin, 'pi'), version: '1.10.0' });
  assert.deepEqual(probe.optchat, { path: plugin, version: '0.14.0' });
  ssh.disconnect();
  chmodSync(root, 0o755);
  assert.equal(await (await ssh.connect()).ping(), 'pong');
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert.deepEqual(ssh.status, online);
  assert.equal(statSync(installed).ino, first.ino);
});

test('an empty helper steps aside at hello, never downgrades or interrupts another Home', async t => {
  const { machine, attempts } = account(t);
  const current = machine();
  await current.connect();
  const before = current.status;
  current.disconnect();
  const next = machine({ release: () => attempts.length === 1 ? '99.0.0' : RELEASE });
  assert.equal(await (await next.connect()).ping(), 'pong');
  assert.equal(attempts.length, 3);
  assert.notDeepEqual(next.status, before);
  const older = machine({ release: () => '0.0.1' }, 'older');
  await older.connect();
  assert.deepEqual(older.status, next.status);
  const spec = { force: true, keys: [], idle: [] };
  await assert.rejects(older.replace(spec), /newer/);
  await assert.rejects(next.replace(spec), /Another OptChat/);
  assert.equal(await (await older.connect()).ping(), 'pong');
});

test('a protocol mismatch clears after an in-place upgrade without restarting the daemon', async t => {
  const { plugin, machine, root } = account(t), key = '0123456789abcdef';
  const dist = join(plugin, 'dist'), catalog = join(dist, 'catalog.js');
  mkdirSync(dist);
  writeFileSync(join(dist, 'files.js'), `export { REMOTE_PROTOCOL } from './catalog.js';
    export const profileSocket = dir => dir + '/remote.sock';`);
  const install = (version: string, protocol: number) => {
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: 'pi-optchat', version, type: 'module', exports: { './files': './dist/files.js' } }));
    writeFileSync(catalog, `export const REMOTE_PROTOCOL = ${protocol};`);
  };
  install('0.13.1', 1);
  const link = await machine().connect();
  await assert.rejects(link.ensure({ key, protocol: 2 }), /protocol 1; Home needs 2/);
  install('0.14.0', 2);
  mkdirSync(join(root, key));
  const worker = createServer(socket => socket.destroy()).listen(join(root, key, 'remote.sock'));
  t.after(() => { worker.close(); });
  await once(worker, 'listening');
  await link.ensure({ key, protocol: 2 });
});

test('newest bridge fences only its Home, even during concurrent first installs', async t => {
  const { machine } = account(t);
  const old = machine(), other = machine({}, 'other'), fresh = machine();
  const [, separate] = await Promise.all([old.connect(), other.connect()]);
  assert.deepEqual(old.status, other.status);
  const newer = await fresh.connect();
  await until(() => old.status.status === 'offline');
  assert.deepEqual(old.status, { status: 'offline', reason: 'Superseded by a newer connection', retry: false });
  assert.equal(await newer.ping(), 'pong');
  assert.equal(await separate.ping(), 'pong');
});

test('an unblocked wire waits for credit instead of rearming readable on buffered data', async () => {
  const input = new PassThrough(), wire = new PassThrough({ objectMode: true }), [source, sender] = duplexPair();
  // A fast pipe accepts the full credit window synchronously. Additional writes fill the readable high water mark.
  const frames: Array<{ type: string; bytes?: string }> = [];
  wire.on('data', chunk => frames.push(JSON.parse(chunk)));
  const mux = new Mux(input, wire, () => assert.fail(), assert.fail);
  mux.open(source, 'echo');
  // A nextTick loop would starve even the test runner's timeout.
  const writes = WINDOW / (32 * 1024) + 4;
  let notifications = 0;
  source.on('readable', () => { if (++notifications > writes * 2) source.destroy(); });
  for (let i = 0; i < writes; i++) sender.write(Buffer.alloc(32 * 1024));
  await wait(0);
  const sentBytes = () => frames.filter(f => f.type === 'data').reduce((sum, f) => sum + Buffer.from(f.bytes!, 'base64').length, 0);
  assert.equal(source.destroyed, false, 'readable kept firing while waiting for credit');
  assert.equal(frames[0].type, 'open');
  assert.equal(sentBytes(), WINDOW);
  input.write(JSON.stringify({ type: 'credit', ch: 1, n: CHUNK }) + '\n');
  assert.equal(sentBytes(), WINDOW + CHUNK);
  mux.close();
});

test('mux negotiates down to the 96 KiB legacy window when connected to an older v14 peer without win', async () => {
  // New Home -> older v14 helper (welcome omits win): Home caps sends at 2 * CHUNK.
  const old = new PassThrough(), out = new PassThrough({ objectMode: true });
  const sent: Array<{ type: string }> = [];
  out.on('data', chunk => sent.push(JSON.parse(chunk)));
  let welded = false;
  const client = new Mux(old, out, frame => { if (frame.type === 'welcome') welded = true; }, assert.fail);
  client.send({ type: 'hello', v: VERSION, home: 'h', gen: 1 });
  old.write(JSON.stringify({ type: 'welcome', v: VERSION, boot: 'old', gen: 1 }) + '\n');
  assert.equal(welded, true);
  const [source, sender] = duplexPair();
  client.open(source, 'echo');
  for (let i = 0; i < 8; i++) sender.write(Buffer.alloc(32 * 1024));
  await wait(0);
  assert.equal(sent.filter(f => f.type === 'data').length, 2);
  client.close();

  // Older v14 Home (hello omits win) -> new helper: helper caps sends at 2 * CHUNK too.
  const legacyIn = new PassThrough(), daemonOut = new PassThrough({ objectMode: true });
  const replies: Array<{ type: string; win?: number }> = [];
  daemonOut.on('data', chunk => replies.push(JSON.parse(chunk)));
  const daemon = new Mux(legacyIn, daemonOut, frame => {
    if (frame.type === 'hello') daemon.send({ type: 'welcome', v: VERSION, boot: 'new', gen: frame.gen });
  }, assert.fail);
  legacyIn.write(JSON.stringify({ type: 'hello', v: VERSION, home: 'old', gen: 1 }) + '\n');
  assert.equal(replies[0].win, 2 * CHUNK);
  daemon.close();
});

test('WindowWire decodes large multi-chunk frames and split UTF-8 without splitting U+2028/U+2029', async () => {
  const frames: Array<{ text: string }> = [];
  const wire = new WindowWire<{ text: string }, { text: string }>(frame => frames.push(frame));
  const payload = Buffer.from(JSON.stringify({ text: '🦊\u2028\u2029' + 'a'.repeat(500_000) }) + '\n' + JSON.stringify({ text: 'second' }) + '\n');
  // Split directly inside the 4-byte emoji and across many chunks.
  wire.write(payload.subarray(0, 12));
  for (let i = 12; i < payload.length; i += 17_000) wire.write(payload.subarray(i, Math.min(payload.length, i + 17_000)));
  await wait(0);
  assert.equal(frames.length, 2);
  assert.equal(frames[0].text, '🦊\u2028\u2029' + 'a'.repeat(500_000));
  assert.equal(frames[1].text, 'second');
});

test('a paused stream cannot stall control or another stream; credit resumes without losing bytes', async t => {
  const { machine } = account(t);
  const link = await machine().connect();
  const [a, reader] = duplexPair(), [b, interactive] = duplexPair();
  link.open(a, 'echo');
  link.open(b, 'echo');
  const body = Buffer.alloc(2_000_000, 37);
  for (let i = 0; i < body.length; i += 6000) body.writeUInt32LE(i, i);
  let sent = false;
  for (let i = 0; i < body.length; i += 32_768) reader.write(body.subarray(i, i + 32_768));
  reader.write(Buffer.from('!'), () => { sent = true; });
  await once(reader, 'readable');
  for (let i = 0; i < 4; i++) assert.equal(await link.ping(), 'pong');
  assert.equal(sent, false);
  interactive.write('working');
  assert.equal(String((await once(interactive, 'data'))[0]), 'working');
  const chunks: Buffer[] = [];
  let size = 0;
  reader.on('data', (chunk: Buffer) => { chunks.push(chunk); size += chunk.length; });
  await until(() => size === body.length + 1);
  assert.deepEqual(Buffer.concat(chunks), Buffer.concat([body, Buffer.from('!')]));
});

test('a lost bridge and a half-open one reconnect; heartbeats do not prevent deliberate sleep', async t => {
  const { children, machine } = account(t);
  // This deadline also covers the cold start of the shell, Node and daemon under parallel test load.
  const ssh = machine({ backoffMs: 80, heartbeatMs: 40, timeoutMs: 3000, idleMs: 500 });
  await ssh.connect();
  const first = ssh.status;
  children[0].kill();
  await until(() => ssh.status.status === 'offline');
  assert.equal(children.length, 1);
  await until(() => children.length === 2 && ssh.status.status === 'online');
  assert.deepEqual(ssh.status, first);
  const release = (await ssh.connect()).hold(), transient = (await ssh.connect()).hold();
  transient();
  transient();
  children[1].stdout.pause();
  await until(() => ssh.status.status === 'offline');
  release();
  assert.deepEqual(ssh.status, { status: 'offline', reason: 'Remote heartbeat timed out', retry: true });
  await until(() => ssh.status.status === 'disconnected');
  assert.equal(children.length, 3);
  assert.equal(await (await ssh.connect()).ping(), 'pong');
  assert.equal(children.length, 4);
});

test('shell startup noise and the exit code cannot prevent retries after going online', async t => {
  const { children, machine } = account(t, command => `echo 'bash: pyenv: command not found' >&2; (${command}); exit 127`);
  const ssh = machine({ backoffMs: 10 });
  await ssh.connect();
  children[0].stdin.end();
  await once(children[0], 'close');
  assert.equal(ssh.status.status, 'offline');
  assert.equal(ssh.status.retry, true);
  await until(() => children.length === 2 && ssh.status.status === 'online');
});

test('SSH and bootstrap failures that require attention stop retries and keep the diagnostic', async t => {
  const { home, machine } = account(t);
  for (const message of ['Permission denied (publickey).', 'Host key verification failed.', 'zsh: command not found: node',
    'fish: Unknown command: node', 'The remote home path is too long', 'Not installed']) {
    const code = message === 'Not installed' ? 127 : 255;
    const ssh = machine({ launch: () => spawn('/bin/sh', ['-c', `echo '${message}' >&2; exit ${code}`], { cwd: home }) });
    await assert.rejects(ssh.connect(), { message });
    assert.deepEqual(ssh.status, { status: 'offline', reason: message, retry: false });
  }
});

test('mux decodes split UTF-8 and rejects oversized unterminated lines', () => {
  const input = new PassThrough(), frames: unknown[] = [], errors: Error[] = [];
  new Mux(input, new PassThrough(), frame => frames.push(frame), error => errors.push(error));
  const frame = { type: 'res', id: 7, value: '🦊' };
  for (const byte of Buffer.from(JSON.stringify(frame) + '\n')) input.write(Buffer.from([byte]));
  assert.deepEqual(frames, [frame]);
  input.write('a'.repeat(150_000));
  assert.match(errors[0].message, /Oversize/);
});

test('a daemon reclaims a stale socket and removes its own when empty', async t => {
  const { home, root, machine } = account(t);
  mkdirSync(root);
  const socket = join(root, socketName);
  const stale = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(process.argv[1], () => process.exit())`, socket],
    { cwd: home, env: { HOME: home, OPTCHAT_HOME: join(home, 'profiles'), OPTCHAT_APP_HOME: join(home, 'app') } });
  await once(stale, 'close');
  assert.ok(existsSync(socket));
  const ssh = machine();
  assert.equal(await (await ssh.connect()).ping(), 'pong');
  ssh.disconnect();
  await until(() => !existsSync(socket));
});

test('a control call already waiting on a full wire goes before the next bulk chunk', async () => {
  // Inspect one write at a time: a byte stream may coalesce several frames in read().
  const wire = new PassThrough({ highWaterMark: 1, objectMode: true }), source = new PassThrough();
  const mux = new Mux(new PassThrough(), wire, () => assert.fail(), assert.fail);
  const next = async (): Promise<unknown> => {
    if (!wire.readableLength) await once(wire, 'readable');
    return JSON.parse(wire.read().toString()).type;
  };
  mux.open(source, 'echo');
  source.write(Buffer.alloc(70_000));
  assert.equal(await next(), 'open');
  await until(() => wire.readableLength > 0);
  mux.send({ type: 'req', id: 1, op: 'ping' });
  assert.equal(await next(), 'data');
  assert.equal(await next(), 'req');
  assert.equal(await next(), 'data');
  mux.close();
});

function route(source: Duplex, sink: Duplex) {
  const [wire, peer] = duplexPair();
  const out = new Mux(wire, wire, () => assert.fail(), assert.fail);
  const incoming = new Mux(peer, peer, frame => {
    assert.equal(frame.type, 'open');
    incoming.attach(frame.ch, sink);
  }, assert.fail);
  out.open(source, 'echo');
}

test('a delayed EOF closes both ends once a paused receiver resumes', async () => {
  const [source, sender] = duplexPair(), [sink, paused] = duplexPair({ highWaterMark: 1 });
  sender.resume();
  route(source, sink);
  const message = 'x'.repeat(60_000);
  sender.write(message);
  await once(paused, 'readable');
  sender.end();
  await wait(0);
  assert.ok(sink.writableEnded);
  const received = await text(paused);
  assert.equal(received.length, message.length);
  assert.equal(received, message);
  assert.ok(paused.readableEnded);
});

test('a graceful channel close flushes both chunks even when the second write is queued', async () => {
  const source = new PassThrough(), received: Buffer[] = [];
  const sink = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      received.push(chunk);
      setImmediate(done);
    },
  });
  route(source, sink);
  const body = Buffer.concat([Buffer.alloc(48 * 1024, 1), Buffer.alloc(48 * 1024, 2)]);
  source.end(body);
  await once(sink, 'finish');
  assert.equal(sink.destroyed, false);
  const delivered = Buffer.concat(received);
  assert.equal(delivered.length, body.length);
  assert.deepEqual(delivered, body);
  sink.push(null);
  await once(sink, 'close');
});

test('cancelling a channel does not wait for a paused receiver', async () => {
  const source = new PassThrough(), [sink, paused] = duplexPair({ highWaterMark: 1 });
  route(source, sink);
  source.write('message');
  await once(paused, 'readable');
  source.destroy();
  await once(sink, 'close');
  assert.equal(sink.writableFinished, false);
});

test('when the last write fills the wire, drain still sends the pending EOF', async () => {
  const wire = new PassThrough({ highWaterMark: 1 }), stream = new PassThrough();
  const mux = new Mux(new PassThrough(), wire, () => assert.fail(), assert.fail);
  mux.open(stream, 'echo');
  wire.read(); // open
  stream.write('data');
  await once(wire, 'readable');
  stream.end();
  await wait(0);
  assert.equal(JSON.parse(wire.read().toString()).type, 'data');
  await wait(0);
  assert.equal(JSON.parse(wire.read()?.toString() ?? '{}').type, 'close');
});

test('the configured Node also runs Pi, and failed package discovery is not a missing plugin', async t => {
  const { bin, machine } = account(t);
  // Replace the symlink, never its target. The login shell has an older Node first on PATH.
  const pi = join(bin, 'pi');
  unlinkSync(join(bin, 'node'));
  writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  writeFileSync(pi, '#!/usr/bin/env node\nif (process.argv[2] === "list") process.exit(1); console.log(process.version);\n');
  const ssh = machine({}, 'home', process.execPath);
  const link = await ssh.connect();
  const probe = await link.probe();
  assert.deepEqual(probe.pi, { path: pi, version: process.version, error: 'Pi did not list its packages.' });
});

test('a mismatched hello gets an explicit protocol reply; the client does not retry it', async t => {
  const { root, machine } = account(t);
  const ssh = machine();
  await ssh.connect();
  const socket = join(root, socketName), raw = connect(socket);
  t.after(() => { raw.destroy(); });
  raw.write(JSON.stringify({ type: 'hello', v: VERSION + 1, home: 'other', gen: 1 }) + '\n');
  const [reply] = await once(raw, 'data');
  assert.deepEqual(JSON.parse(reply), { type: 'incompatible', version: VERSION });
  ssh.disconnect();
  await until(() => !existsSync(socket));
  const old = createServer(client => client.once('data', () => client.end(reply)));
  old.listen(socket);
  await once(old, 'listening');
  t.after(() => { old.close(); });
  await assert.rejects(ssh.connect(), /Incompatible remote helper/);
  assert.deepEqual(ssh.status, { status: 'offline', reason: `Incompatible remote helper (protocol ${VERSION})`, retry: false });
});

test('a stalled wire cannot accumulate unlimited control responses', () => {
  const errors: Error[] = [];
  const mux = new Mux(new PassThrough(), new PassThrough({ highWaterMark: 1 }), () => assert.fail(), error => errors.push(error));
  for (let id = 0; id < 24; id++) mux.send({ type: 'res', id, value: 'x'.repeat(64 * 1024) });
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /queue full/);
});

test('a half-closed channel still delivers the peer reply across multiple chunks', async () => {
  const [source, client] = duplexPair(), [sink, server] = duplexPair();
  route(source, sink);
  client.end('request');
  assert.equal(await text(server.iterator({ destroyOnReturn: false })), 'request');
  const reply = 'r'.repeat(200_000);
  server.end(reply);
  assert.equal(await text(client), reply);
  await until(() => source.destroyed && sink.destroyed);
});

test('a half-closed socket with default allowHalfOpen=false still delivers the full reverse reply', async t => {
  const [source, client] = duplexPair(), [sink, server] = duplexPair();
  source.allowHalfOpen = false;
  sink.allowHalfOpen = false;
  route(source, sink);
  client.end('request');
  assert.equal(await text(server.iterator({ destroyOnReturn: false })), 'request');
  const reply = 'r'.repeat(200_000);
  server.end(reply);
  assert.equal(await text(client), reply);
  await until(() => source.destroyed && sink.destroyed);

  // Also verify with a real net.connect() socket (default allowHalfOpen: false) attached to Mux.
  const home = temporaryHome(), sock = join(home, 'half-open.sock');
  const srv = createServer({ allowHalfOpen: true }, peer => {
    void text(peer.iterator({ destroyOnReturn: false })).then(req => {
      assert.equal(req, 'ping');
      peer.end(reply);
    });
  });
  srv.listen(sock);
  await once(srv, 'listening');
  t.after(() => srv.close());
  const upstream = connect(sock);
  await once(upstream, 'connect');
  const [bridge, caller] = duplexPair();
  bridge.allowHalfOpen = false;
  route(bridge, upstream);
  caller.end('ping');
  assert.equal(await text(caller), reply);
  await until(() => bridge.destroyed && upstream.destroyed);
});

test('destroying a half-closed channel aborts the peer stream instead of leaking it', async () => {
  const [source, client] = duplexPair(), [sink, server] = duplexPair();
  route(source, sink);
  client.end('request');
  assert.equal(await text(server.iterator({ destroyOnReturn: false })), 'request');
  source.destroy();
  await once(sink, 'close');
  assert.equal(sink.destroyed, true);
});

test('echo channel over SSH delivers the full payload when the caller half-closes immediately', async t => {
  const { machine } = account(t);
  const link = await machine().connect();
  const [channel, caller] = duplexPair();
  link.open(channel, 'echo');
  const payload = 'e'.repeat(200_000);
  caller.end(payload);
  assert.equal(await text(caller), payload);
});

test('daemon.log stays bounded across restarts and keeps recent diagnostics', async t => {
  const { root, machine } = account(t, undefined, { OPTCHAT_DAEMON_LOG_MAX_BYTES: '4096' });
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const log = join(root, 'daemon.log');
  const lines = Array.from({ length: 400 }, (_, i) => `diagnostic line ${i} ${'x'.repeat(40)}`).join('\n') + '\nLATEST-DIAGNOSTIC\n';
  writeFileSync(log, lines, { mode: 0o600 });
  assert.ok(statSync(log).size > 4096);
  const link = await machine().connect();
  assert.equal(await link.ping(), 'pong');
  const info = statSync(log);
  assert.ok(info.size <= 4096, `expected daemon.log <= 4096 bytes, got ${info.size}`);
  assert.equal(info.mode & 0o777, 0o600);
  assert.match(readFileSync(log, 'utf8'), /LATEST-DIAGNOSTIC/);
});

test('trimLog skips partial multi-byte UTF-8 sequences when trimming a long line without newlines', () => {
  const dir = temporaryHome(), log = join(dir, 'daemon.log');
  writeFileSync(log, '🦊'.repeat(400) + 'a', { mode: 0o600 });
  trimLog(log, 1024);
  const content = readFileSync(log, 'utf8');
  assert.ok(Buffer.byteLength(content) <= 1024);
  assert.equal(content.includes('\uFFFD'), false);
  assert.ok(content.startsWith('🦊'));
});

test('connecting prunes stale helper versions and orphaned upload temp files without touching active ones', async t => {
  const { root, machine } = account(t);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const past = new Date(Date.now() - 60 * 60_000);
  const oldHelper = join(root, `server-${'a'.repeat(64)}.mjs`);
  const recentOther = join(root, `server-${'b'.repeat(64)}.mjs`);
  const deadTemp = join(root, `server-${'c'.repeat(64)}.mjs.99999999`);
  const liveTemp = join(root, `server-${'d'.repeat(64)}.mjs.${process.pid}`);
  const staleTemp = join(root, `server-${'e'.repeat(64)}.mjs.${process.pid}`);
  const unrelated = join(root, 'keep.txt');
  for (const file of [oldHelper, recentOther, deadTemp, liveTemp, staleTemp, unrelated]) writeFileSync(file, 'placeholder', { mode: 0o600 });
  utimesSync(oldHelper, past, past);
  utimesSync(staleTemp, past, past);
  const link = await machine().connect();
  assert.equal(await link.ping(), 'pong');
  assert.equal(existsSync(oldHelper), false);
  assert.equal(existsSync(recentOther), true);
  assert.equal(existsSync(deadTemp), false);
  assert.equal(existsSync(liveTemp), true);
  assert.equal(existsSync(staleTemp), false);
  assert.equal(existsSync(unrelated), true);
});

test('package commands reach the configured remote Pi without sharing a project, local paths or installer output', async t => {
  const { bin, plugin, machine, attempts } = account(t);
  writeFileSync(join(bin, 'pi'), `#!/usr/bin/env node
const fs = require('node:fs'), [verb, source, scope] = process.argv.slice(2);
if (verb === 'list' && source === '--no-approve') {
  console.log('User packages:');
  console.log('  ../checkout (filtered)'); console.log('    ${plugin}');
  if (fs.existsSync('added')) { console.log('  ' + fs.readFileSync('added')); console.log('    ${bin}'); }
  console.log('Project packages:'); console.log('  npm:project');
} else if (verb === 'install' && scope === '--no-approve') fs.writeFileSync('added', source);
else { console.error('private output'); process.exit(1); }`);
  const link = await machine().connect(), source = 'https://github.com/example/tools';
  const { packages } = await link.packages({ action: 'install', source });
  assert.deepEqual(packages.map(p => [p.name, p.filtered, p.source]), [['pi-optchat', true, undefined], ['tools', false, source]]);
  assert.doesNotMatch(JSON.stringify(packages), /checkout|optchat-app-test/);
  await assert.rejects(link.packages({ action: 'update', source }), { message: 'pi update failed. Check Pi and the package source on this machine, then refresh.' });
  assert.equal(await link.ping(), 'pong');
  assert.equal(attempts.length, 1);
});

test('a helper from before Packages keeps its sessions and still answers other requests', async t => {
  const { root, machine } = account(t);
  mkdirSync(root);
  const old = createServer(socket => {
    createInterface({ input: socket }).on('line', line => {
      const { type, gen, id, op } = JSON.parse(line);
      const response = type === 'hello' ? { type: 'welcome', v: 14, gen, boot: 'original' }
        : { type: 'res', id, ...op === 'ping' ? { value: 'pong' } : { error: 'Unknown operation' } };
      socket.write(JSON.stringify(response) + '\n');
    });
  }).listen(join(root, 'daemon-v14.sock'));
  t.after(() => { old.close(); });
  await once(old, 'listening');
  const ssh = machine(), link = await ssh.connect();
  await assert.rejects(link.packages(), /older OptChat helper/);
  await assert.rejects(link.upgrade({ pi: '1.7.0' }, 1), /older OptChat helper/);
  await assert.rejects(scanHistory(ssh), /older OptChat helper/);
  assert.equal(await link.ping(), 'pong');
});

test('malformed history records fail before preview, without dropping the SSH link', async t => {
  const { root, machine } = account(t), ssh = machine();
  mkdirSync(root);
  const row = { source: 'claude', id: 'one', file: '/one.jsonl', title: 'One', project: '/app', date: new Date().toISOString(), size: 1 } as const;
  let record: unknown;
  const daemon = createServer(socket => {
    const mux = new Mux(socket, socket, frame => {
      if (frame.type === 'hello') mux.send({ type: 'welcome', v: VERSION, gen: frame.gen, boot: 'fixture' });
      if (frame.type === 'req') mux.send({ type: 'res', id: frame.id, value: frame.op === 'ping' ? 'pong' : true });
      if (frame.type === 'open') {
        const wire = new Transfer();
        mux.attach(frame.ch, wire.channel);
        void wire.send(Buffer.from(JSON.stringify(record)));
      }
    }, err => assert.fail(err));
    socket.on('close', () => mux.close());
  }).listen(join(root, socketName));
  t.after(() => { daemon.close(); });
  await once(daemon, 'listening');
  record = null;
  await assert.rejects(scanHistory(ssh), /Invalid transfer record/);
  record = { ...row, size: -1 };
  await assert.rejects(scanHistory(ssh), /Invalid remote history conversation/);
  record = { warnings: 'not a list' };
  await assert.rejects(scanHistory(ssh), /Invalid remote history warnings/);
  record = { warnings: [1] };
  await assert.rejects(readHistory(ssh, [row]), /Invalid remote history warnings/);
  record = { entry: { kind: 'user', text: 'bad receipt', date: row.date, receipt: 'wrong' } };
  await assert.rejects(readHistory(ssh, [row]), /Invalid remote history entry/);
  assert.equal(await (await ssh.connect()).ping(), 'pong');
});

test('cancel stops a temporary history transport even before the SSH handshake', async t => {
  const { home, launch, children } = account(t, () => 'read waiting');
  const remote = new Remote({ home, warn: assert.fail, owned: async () => {}, transport: { launch } });
  t.after(() => remote.close());
  const cut = new AbortController();
  const pending = remote.history({ id: 'lab', host: 'lab', profiles: [] }, ssh => readHistory(ssh, [], cut.signal), cut.signal);
  await until(() => children.length > 0);
  cut.abort();
  await assert.rejects(pending, /SSH disconnected|aborted/);
  assert.ok(children[0].killed);
});

test('remote preview warnings name the conversation, cancellation removes private input and a new account needs a rescan', async t => {
  const { home: accountHome, launch } = account(t), home = temporaryHome(), profile = 'work', app = join(home, 'app');
  createProfile(home, profile);
  writeHistories(accountHome, Date.now());
  mkdirSync(app);
  const stale = join(app, 'import-stale.jsonl');
  writeFileSync(stale, 'abandoned preview');
  const original = { id: 'lab', host: 'lab', profiles: [] }, machines = [original];
  const remote = new Remote({ home, warn: assert.fail, owned: async () => {}, transport: { launch } });
  const history = new ImportHistory(app, () => machines, remote);
  const imports = new Imports({ home, app, history, owned: async () => {} });
  t.after(() => { imports.close(); remote.close(); });
  assert.ok(!existsSync(stale));
  const { claude } = await history.scan({ machine: 'lab' });
  const picked = claude.found.filter(c => c.project.endsWith('/tmp/scratch')).map(({ id }) => ({ id, source: 'claude' as const, machine: 'lab' }));
  const preview = () => imports.preview({ profile, picked });
  const { warnings } = await preview();
  assert.match(warnings[0], /^lab: “.+”, line \d+: unsupported Claude content block/);
  const snapshots = () => readdirSync(app).filter(f => /^import-.*\.jsonl$/.test(f));
  assert.equal(snapshots().length, 1);
  imports.cancel(profile);
  assert.deepEqual(snapshots(), []);
  await preview();
  for (const change of [{ host: 'another' }, { user: 'other' }, { port: 2222 }]) {
    machines[0] = { ...original, ...change };
    await assert.rejects(imports.start({ profile, picked, mode: 'append' }), /Scan again/);
    await assert.rejects(preview(), /Scan again/);
  }
});

test('an SSH history scan and a mixed preview use receipts across machines; start stages exactly that preview without SSH', async t => {
  const { home: accountHome, launch, attempts } = account(t), now = Date.now();
  const home = temporaryHome(), profile = 'work', dir = createProfile(home, profile), app = join(home, 'app');
  writeHistories(accountHome, now); writeHistories(join(home, 'local'), now);
  const machines = ['lab', 'studio'].map(id => ({ id, host: id, profiles: [] }));
  const remote = new Remote({ home, warn: assert.fail, owned: async () => assert.fail('No worker Pi needed'), transport: { launch } });
  const history = new ImportHistory(app, () => machines, remote);
  const imports = new Imports({ app, home, histories: join(home, 'local'), history, owned: async () => {} });
  t.after(() => { imports.close(); remote.close(); });
  const lab = await history.scan({ machine: 'lab' });
  assert.equal(lab['claude-memory'].found.length, 5);
  const { id, project } = lab.codex.found[0];
  assert.equal(lab.codex.found[0].machine, 'lab');
  assert.ok(!('file' in lab.codex.found[0]));
  await history.scan({ machine: 'studio' });
  const picked = [{ machine: 'studio', source: 'codex', id }, { source: 'codex', id }, { machine: 'lab', source: 'codex', id }] as const;
  await assert.rejects(imports.preview({ profile, picked: [{ ...picked[0], id: '../no' }] }), /Scan again/);
  const preview = await imports.preview({ profile, picked: [...picked] });
  assert.equal(preview.conversations, 3);
  assert.ok(preview.added > 0);
  assert.equal(preview.skipped, preview.added * 2);
  const before = attempts.length;
  await assert.rejects(imports.start({ profile, picked: [picked[0]], mode: 'append' }), /selection changed/);
  await assert.rejects(imports.start({ profile, picked: [...picked], mode: 'append' }, async () => { throw new Error('Pi busy'); }), /Pi busy/);
  let selection: ImportSelection | undefined, entries: ImportedEntry[] = [];
  const owner = createServer(socket => {
    const send = wire(socket, frame => {
      if (frame.kind !== 'request') return;
      assert.equal(frame.action, 'import-start-entries');
      const batch: ImportSelection = JSON.parse(frame.text!);
      selection = batch;
      assert.equal(statSync(batch.entries!).mode & 0o777, 0o600);
      entries = readFileSync(batch.entries!, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      send({ kind: 'reply', id: frame.id });
    });
  }).listen(profileSocket(dir, 'windows'));
  t.after(() => { owner.close(); });
  await once(owner, 'listening');
  await imports.start({ profile, picked: [...picked], mode: 'append' });
  assert.equal(attempts.length, before);
  assert.equal(selection?.conversations.length, 1);
  assert.equal(entries.length, preview.skipped);
  assert.equal(entries[0].origin?.project, `lab:${project}`);
  assert.equal(entries.at(-1)?.origin?.project, `studio:${project}`);
  assert.ok(!existsSync(selection!.entries!));
});

test('history entries spanning many mux credits stream intact and cancel without closing the bridge', async t => {
  const { home, machine } = account(t), ssh = machine(), path = join(home, '.claude/projects/app');
  mkdirSync(path, { recursive: true });
  const text = '🌍'.repeat(100_000);
  writeFileSync(join(path, 'long.jsonl'), JSON.stringify({ type: 'user', sessionId: 'long', uuid: 'one', cwd: '/app', timestamp: new Date().toISOString(), message: { role: 'user', content: text } }));
  const { claude } = await scanHistory(ssh);
  assert.equal((await readHistory(ssh, claude.conversations)).entries[0].text, text);
  const cut = new AbortController(), pending = readHistory(ssh, Array(80).fill(claude.conversations[0]), cut.signal);
  await wait(5); cut.abort();
  await assert.rejects(pending);
  assert.equal(await (await ssh.connect()).ping(), 'pong');
});

test('daemon caches packages and workerSocket across worker starts and invalidates on package changes or check', async t => {
  const { home, bin, plugin, root, machine } = account(t), key = 'abcdef0123456789';
  const dist = join(plugin, 'dist');
  mkdirSync(dist);
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.15.0', type: 'module', exports: { './files': './dist/files.js' } }));
  writeFileSync(join(dist, 'files.js'), `export const REMOTE_PROTOCOL = 2; export const profileSocket = dir => dir + '/remote.sock';`);
  const callsLog = join(home, 'pi-calls.log');
  writeFileSync(join(bin, 'pi'), `#!/bin/sh
echo "$*" >> "${callsLog}"
case "$1" in
  --version) echo 1.10.0 ;;
  list) echo "User packages:"; echo "  npm:pi-optchat"; echo "    ${plugin}"; if [ -f "${home}/added" ]; then echo "  npm:example"; echo "    ${bin}"; fi ;;
  install) : > "${home}/added" ;;
  remove|update) exit 0 ;;
  --offline) echo "provider model context" ;;
esac
`, { mode: 0o700 });
  mkdirSync(join(root, key), { recursive: true });
  const worker = createServer(socket => socket.destroy()).listen(join(root, key, 'remote.sock'));
  t.after(() => { worker.close(); });
  await once(worker, 'listening');

  const link = await machine().connect();
  await link.ensure({ key, protocol: 2 });
  const firstCalls = readFileSync(callsLog, 'utf8').trim().split('\n');
  assert.equal(firstCalls.filter(line => line === '--version').length, 1);

  // Second ensure hits the daemon cache without spawning pi again.
  await link.ensure({ key, protocol: 2 });
  assert.equal(readFileSync(callsLog, 'utf8').trim().split('\n').filter(line => line === '--version').length, 1);

  // Package mutation invalidates the cache, so the next ensure re-probes.
  await link.packages({ action: 'install', source: 'npm:example' });
  await link.ensure({ key, protocol: 2 });
  assert.equal(readFileSync(callsLog, 'utf8').trim().split('\n').filter(line => line === '--version').length, 2);

  // Check also runs fresh and repopulates the cache for subsequent ensures.
  await link.check({ protocol: 2 });
  const afterCheck = readFileSync(callsLog, 'utf8').trim().split('\n').filter(line => line === '--version').length;
  assert.equal(afterCheck, 3);
  await link.ensure({ key, protocol: 2 });
  assert.equal(readFileSync(callsLog, 'utf8').trim().split('\n').filter(line => line === '--version').length, 3);
});
