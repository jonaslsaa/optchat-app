import type { PackageChange, Result } from '../../protocol.ts';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { helper, sshArgs, type Target } from './bootstrap.ts';
import { older } from '../versions.ts';
import { Mux, RELEASE, VERSION, type Replacement, type Control, type Request, type Restart, type Targets, type WorkerSpec } from './mux.ts';
import type { Check, Checked, Probe } from './probe.ts';

type State = { status: 'disconnected' | 'connecting' } | { status: 'online'; boot: string }
  | { status: 'offline'; reason: string; retry: boolean };
interface Options {
  launch?: (args: string[]) => ChildProcessWithoutNullStreams;
  changed?: (state: State) => void;
  quiet?: () => void;
  /** The local release for this bridge (tests can simulate the next app launch). */
  release?: () => string;
  idleMs?: number;
  heartbeatMs?: number;
  timeoutMs?: number;
  backoffMs?: number;
}

// A slow earlier ssh must not take the wire back after its replacement has reached the daemon.
let generation = 0;
export const missingNode = /needs Node\.js|node: (?:command )?not found|(?:command not found|unknown command):\s*node\b/i;
const legacy = 'This older OptChat helper cannot restart itself. Finish remote work, close its windows and quit OptChat for about 12 minutes.';
const attention = /permission denied|host key verification failed|remote host identification has changed|too many authentication failures|home path is too long/i;

/** One connection per machine. Losing a connection rejects its outstanding calls; only a caller knows which are safe to
 * repeat. Reconnect in the background after a drop, not after intentional sleep, failed authentication or replacement. */
export class Transport {
  private target: Target;
  private readonly home: string;
  private readonly options: Options;
  private current?: Connection;
  private replacing?: Promise<Connection>;
  private retries = 0;
  private retry?: NodeJS.Timeout;
  private state: State = { status: 'disconnected' };

  constructor(target: Target, homeId: string, options: Options = {}) {
    this.target = target;
    this.home = homeId;
    this.options = options;
  }
  get status() { return this.state; }
  private readonly listeners = new Set<() => void>();
  onOnline(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private change(state: State) {
    this.state = state;
    this.options.changed?.(state);
    if (state.status === 'online') this.wakeWindows();
  }
  wakeWindows() {
    for (const online of this.listeners) online();
  }

  get outdated() { return this.current?.outdated ?? false; }
  get legacyHelper() { return this.state.status === 'online' && !this.current?.replaceable; }
  /** Queue new demand behind the decision. Never replay a call already sent. */
  async replace(spec: Replacement) {
    const link = await this.connect();
    if (link.closed) throw new Error('SSH disconnected');
    if (this.replacing || (!spec.force && (!link.outdated || link.held))) return [];
    let pending: string[] = [];
    const decision = link.replace(spec).then(result => {
      if (result !== null) { pending = result; return link; }
      if (link.closed) throw new Error('SSH disconnected');
      this.replacing = undefined;
      link.close();
      return this.connect();
    });
    this.replacing = decision;
    try { await decision; return pending; }
    finally { if (this.replacing === decision) this.replacing = undefined; }
  }

  connect(): Promise<Connection> { return this.dial(false); }
  private dial(redirected: boolean): Promise<Connection> {
    if (this.replacing) return this.replacing;
    if (this.current) return this.current.ready.promise;
    clearTimeout(this.retry);
    const link = this.current = new Connection(this.options);
    void link.start(this.target, this.home, (boot, reconnect) => {
      if (reconnect) {
        if (redirected) return link.close('Could not start the updated OptChat helper.', false);
        this.current = undefined;
        link.ready.resolve(this.dial(true));
        link.close();
        return;
      }
      this.retries = 0;
      this.change({ status: 'online', boot });
    }, (reason, retry) => {
      if (this.current !== link) return;
      this.current = undefined;
      if (!reason) { this.change({ status: 'disconnected' }); return; }
      if (retry) {
        const delay = Math.min(60_000, (this.options.backoffMs ?? 1000) * 2 ** Math.min(this.retries++, 20));
        this.retry = setTimeout(() => void this.connect().catch(() => {}), delay);
      }
      this.change({ status: 'offline', reason, retry });
    }).catch(error => link.close(error instanceof Error ? error.message : String(error), false));
    this.change({ status: 'connecting' });
    return link.ready.promise;
  }

  /** Keep the subscriptions for this account when its Pi or Node path is corrected. */
  reconfigure(target: Target) {
    this.target = target;
    this.disconnect();
    if (this.listeners.size) void this.connect().catch(() => {});
  }

  disconnect() {
    clearTimeout(this.retry);
    this.replacing = undefined;
    this.retries = 0;
    if (this.current) this.current.close();
    else this.change({ status: 'disconnected' });
  }
}

/** Scoped to a specific SSH process. Old streams never become live on a replacement connection. */
class Connection {
  readonly ready = Promise.withResolvers<Connection>();
  private readonly options: Options;
  private pi?: string;
  private ssh?: ChildProcessWithoutNullStreams;
  private mux?: Mux;
  private done?: (reason: string | undefined, retry: boolean) => void;
  private timeout?: NodeJS.Timeout;
  private heartbeat?: NodeJS.Timeout;
  private idle?: NodeJS.Timeout;
  private busy = 0;
  private readonly local: string;
  private release?: string;
  get replaceable() { return !!this.release; }
  get outdated() { return !!this.release && older(this.release, this.local); }
  get held() { return !!this.busy; }
  private next = 0;
  private readonly pending = new Map<number, PromiseWithResolvers<unknown>>();

  constructor(options: Options) { this.options = options; this.local = options.release?.() ?? RELEASE; }

  async start(target: Target, home: string, online: (boot: string, reconnect?: boolean) => void, done: NonNullable<Connection['done']>) {
    this.done = done;
    this.pi = target.pi;
    const body = await helper();
    if (!this.done) return;
    const marker = `OPTCHAT-${randomUUID()}`, args = sshArgs(target, body, marker);
    const ssh = this.ssh = this.options.launch?.(args) ?? spawn('ssh', args);
    const gen = generation = Math.max(Date.now(), generation + 1);
    let stderr = '', connected = false;
    ssh.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    ssh.once('error', error => this.close(error.message, false));
    // Wait for close (all stderr seen) rather than letting a broken pipe hide the SSH diagnosis.
    ssh.stdin.on('error', () => ssh.kill());
    ssh.once('close', code => {
      // Login shell noise on stderr is not a setup failure once the helper has answered.
      const retry = connected || (code !== 127 && !attention.test(stderr) && !missingNode.test(stderr));
      this.close(stderr.trim() || `SSH disconnected (${code})`, retry);
    });
    this.timeout = setTimeout(() => this.close('SSH handshake timed out'), this.options.timeoutMs ?? 20_000);
    const mux = this.mux = new Mux(ssh.stdout, ssh.stdin, frame => {
      if (frame.type === 'incompatible') return this.close(`Incompatible remote helper (protocol ${frame.version})`, false);
      if (frame.type === 'superseded') return this.close('Superseded by a newer connection', false);
      if (connected && frame.type === 'res') return this.response(frame);
      if (connected || frame.type !== 'welcome' || frame.v !== VERSION || frame.gen !== gen) return this.close('Incompatible remote helper', false);
      connected = true;
      clearTimeout(this.timeout);
      this.release = frame.release;
      if (frame.reconnect && this.outdated) return online(frame.boot, true);
      this.tick();
      this.sleep();
      this.ready.resolve(this);
      online(frame.boot);
    }, error => this.close(error.message, false), line => {
      if (line === marker + ' upload') ssh.stdin.write(body);
      if (line !== marker + ' ready') return false;
      mux.send({ type: 'hello', v: VERSION, home, gen, release: this.local });
      return true;
    });
  }

  private tick() {
    this.heartbeat = setTimeout(() => {
      this.timeout = setTimeout(() => this.close('Remote heartbeat timed out'), this.options.timeoutMs ?? 15_000);
      this.request({ op: 'ping' }).then(() => {
        clearTimeout(this.timeout);
        if (this.done) { this.tick(); this.quiet(); }
      }, () => this.close('Remote heartbeat failed'));
    }, this.options.heartbeatMs ?? 15_000);
  }

  get closed() { return !this.done; }

  /** Busy links, running windows and transfers hold the connection awake. Dormant channels and heartbeats don't. */
  hold() {
    clearTimeout(this.idle);
    this.busy++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (!--this.busy) { this.sleep(); this.quiet(); }
    };
  }
  private quiet() {
    // A finishing transfer can be the last hold. A heartbeat also catches other Homes draining.
    if (this.done && this.outdated && !this.busy) this.options.quiet?.();
  }
  private sleep() {
    if (this.done) this.idle = setTimeout(() => this.close(), this.options.idleMs ?? 600_000);
  }

  private request(request: Request) {
    if (!this.done) return Promise.reject(new Error('SSH disconnected'));
    const id = ++this.next, call = Promise.withResolvers<unknown>();
    this.pending.set(id, call);
    this.mux!.send({ type: 'req', id, ...request });
    return call.promise;
  }
  private response({ id, value, error }: Extract<Control, { type: 'res' }>) {
    const call = this.pending.get(id);
    this.pending.delete(id);
    if (error) call?.reject(new Error(error)); else call?.resolve(value);
  }
  ping() { return this.request({ op: 'ping' }).finally(this.hold()); }
  check(spec: Check) { return this.request({ op: 'check', check: { ...spec, pi: this.pi } }).finally(this.hold()) as Promise<Checked>; }
  // An older v14 daemon can still own live windows. Do not start a second daemon against the same sessions.
  packages(change?: PackageChange) { return this.optional({ op: 'packages', pi: this.pi, change }) as Promise<Result<'packages'>>; }
  history() { return this.optional({ op: 'history' }); }
  private async optional(request: Request) {
    try { return await this.request(request).finally(this.hold()); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== 'Unknown operation') throw error;
      throw new Error(legacy);
    }
  }
  replace(spec: Replacement) {
    if (!this.release) throw new Error(legacy);
    if (older(this.local, this.release)) throw new Error('This helper is newer. Update OptChat on this computer first.');
    return this.request({ op: 'replace', ...spec }) as Promise<string[] | null>;
  }
  upgrade(targets: Targets, protocol: number) { return this.optional({ op: 'upgrade', pi: this.pi, targets, protocol }) as Promise<Checked>; }
  restart(spec: Restart) { return this.optional({ op: 'restart', pi: this.pi, ...spec }) as Promise<{ windows: boolean; workers: string[]; displays?: string[]; stopped: string[] }>; }
  probe() { return this.request({ op: 'probe', pi: this.pi }).finally(this.hold()) as Promise<Probe>; }
  ensure(worker: WorkerSpec) { return this.request({ op: 'worker', worker: { ...worker, pi: this.pi } }).finally(this.hold()); }
  open(stream: Duplex, kind: Parameters<Mux['open']>[1]) {
    if (!this.done) throw new Error('SSH disconnected');
    this.mux!.open(stream, kind);
  }

  close(reason?: string, retry = true) {
    const done = this.done;
    if (!done) return;
    this.done = undefined;
    clearTimeout(this.heartbeat);
    clearTimeout(this.timeout);
    clearTimeout(this.idle);
    this.mux?.close();
    this.ssh?.stdin.destroy();
    this.ssh?.kill();
    const error = new Error(reason ?? 'SSH disconnected');
    this.ready.reject(error);
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
    done(reason, retry);
  }
}
