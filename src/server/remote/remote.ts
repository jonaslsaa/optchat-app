import { randomUUID } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { profileSocket, REMOTE_PROTOCOL, type Announcement, type CatalogEvent } from 'pi-optchat/files';
import type { Machine, Params, Result, WindowState } from '../../protocol.ts';
import { reason } from '../pi.ts';
import { profileDirectory } from '../profiles.ts';
import { workspaceKey } from './machines.ts';
import { Replica } from './replica.ts';
import { checkMachine } from './onboarding.ts';
import { Transport } from './transport.ts';

const sameEndpoint = (m: Machine, next: Machine) => (['host', 'user', 'port'] as const).every(field => next[field] === m[field]);
type Destination = { machine: Machine; identity: string; ssh: Transport };
type Options = {
  home: string;
  owned(profile: string): Promise<void>;
  warn(profile: string, message: string): void;
  changed?(): void;
  transport?: ConstructorParameters<typeof Transport>[2];
};
const announce = (socket: Socket, frame: Announcement, done?: () => void) => socket.write(JSON.stringify(frame) + '\n', done);

/** One transport per machine; one catalog per enabled profile. Starting the profile lets Home drain overnight
 * work. Merely advertising a machine never opens SSH: only Home knows which workers need a connection. */
export class Remote {
  private readonly options: Options;
  private readonly destinations = new Map<string, Destination>();
  private readonly closing = new AbortController();
  private readonly checking = new Set<string>();
  private readonly inventories = new Map<string, Promise<Result<'packages'>>>();
  private readonly catalogs = new Map<string, Catalog>();
  constructor(options: Options) { this.options = options; }
  /** Keep a host's RPC and outstanding prompts bound to that account until its window is closed. */
  checkWindows(machines: Machine[], windows: WindowState[]) {
    for (const { machine, profile } of windows) {
      if (!machine) continue;
      const next = machines.find(m => m.id === machine);
      if (!next?.profiles.includes(profile) || !sameEndpoint(this.destination(profile, machine).machine, next)) {
        throw new Error(`Close the connected windows on ${machine} for ${profile} first.`);
      }
    }
  }
  configure(homeId: string, machines: Machine[]) {
    const profiles = new Set(machines.flatMap(machine => machine.profiles));
    for (const [id, old] of this.destinations) {
      const next = machines.find(m => m.id === id), m = old.machine;
      if (next?.profiles.length && sameEndpoint(m, next)) {
        old.machine = next;
        if (m.node !== next.node || m.pi !== next.pi || m.cwd !== next.cwd) old.ssh.reconfigure(next);
      } else { old.ssh.disconnect(); this.destinations.delete(id); }
    }
    for (const machine of machines) {
      const { id } = machine;
      if (!machine.profiles.length || this.destinations.has(id)) continue;
      // Two SSH aliases can reach the same account. Fence and namespace both the transport and its workers by id.
      const identity = `${homeId}:${id}`;
      const ssh = new Transport(machine, identity, { ...this.options.transport, changed: state => {
        this.options.changed?.();
        if (state.status === 'online') for (const catalog of this.catalogs.values()) catalog.online(ssh);
      } });
      this.destinations.set(id, { machine, identity, ssh });
    }
    for (const [profile, catalog] of this.catalogs) if (!profiles.has(profile)) {
      catalog.close(); this.catalogs.delete(profile);
    }
    for (const profile of profiles) {
      let catalog = this.catalogs.get(profile);
      if (!catalog) {
        let dir: string;
        try { dir = profileDirectory(this.options.home, profile); } catch { continue; } // A deleted profile.
        catalog = new Catalog(dir, profile, message => this.options.warn(profile, message));
        this.catalogs.set(profile, catalog);
        void this.options.owned(profile).then(() => this.announce(profile), error => {
          if (this.catalogs.get(profile) === catalog) this.options.warn(profile, reason(error));
        });
      }
      catalog.update([...this.destinations.values()].filter(d => d.machine.profiles.includes(profile)));
    }
  }
  /** Snapshot of the existing SSH transports. Never connect to draw Settings. */
  connections() {
    return Object.fromEntries([...this.destinations].map(([id, { ssh }]) => [id, ssh.status.status]));
  }
  /** Resolve through the profile's opt-in, never by machine ID alone. */
  destination(profile: string, machine: string) {
    const destination = this.destinations.get(machine);
    if (!destination?.machine.profiles.includes(profile)) throw new Error(`Machine ${machine} is not enabled for profile ${profile}.`);
    return destination;
  }
  private memoryLink({ profile, id }: Params<'machineMemory'>) {
    const link = this.catalogs.get(profile)?.link(id);
    if (!link) throw new Error(`Machine ${id} is not enabled for ${profile}.`);
    return link;
  }
  machineMemory(params: Params<'machineMemory'>) { return this.memoryLink(params).replica.status; }
  deleteMachineMemory(params: Params<'deleteMachineMemory'>) {
    const link = this.memoryLink(params);
    return link.replica.delete(link.destination.ssh);
  }
  useMemory(profile: string, id: string) { this.memoryLink({ profile, id }).replica.use(); }
  offline(profile: string, machine: string) {
    const destination = this.destinations.get(machine);
    return !destination?.machine.profiles.includes(profile) || destination.ssh.status.status === 'offline';
  }
  /** Setup, history and user packages belong to the account. None grants a profile access. */
  private async account<T>(machine: Machine, use: (ssh: Transport, active: boolean) => Promise<T>, readOnly = false, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { id } = machine;
    if (this.checking.has(id)) throw new Error('A check or package operation is already running on this machine.');
    if (!readOnly) this.checking.add(id);
    const active = this.destinations.get(id)?.ssh;
    // Independent short reads (packages, scans, previews) must not supersede one another.
    const ssh = active ?? new Transport(machine, `${readOnly ? randomUUID() : 'check'}:${id}`, this.options.transport);
    const stop = () => ssh.disconnect();
    this.closing.signal.addEventListener('abort', stop);
    // A preview may be cancelled even before SSH connects or the daemon answers its capability probe.
    if (!active) signal?.addEventListener('abort', stop);
    try { return await use(ssh, !!active); }
    finally {
      if (!readOnly) this.checking.delete(id);
      this.closing.signal.removeEventListener('abort', stop);
      signal?.removeEventListener('abort', stop);
      if (!active) stop();
    }
  }
  history<T>(machine: Machine, use: (ssh: Transport) => Promise<T>, signal?: AbortSignal) { return this.account(machine, use, true, signal); }
  packages(machine: Machine, change: Params<'packages'>['change']) {
    const request = async (ssh: Transport) => (await ssh.connect()).packages(change);
    if (change) return this.account(machine, request);
    // Reopening Settings while SSH connects should share the in-flight read, not fence its temporary bridge.
    const key = JSON.stringify(machine), pending = this.inventories.get(key);
    if (pending) return pending;
    const result = this.account(machine, request, true).finally(() => this.inventories.delete(key));
    this.inventories.set(key, result);
    return result;
  }
  check(machine: Machine, terminal: boolean, plan?: string) {
    return this.account(machine, async (ssh, active) => {
      const result = await checkMachine(machine, ssh, terminal, this.closing.signal, plan, this.options.transport?.launch);
      if (active && result.status === 'ready') {
        for (const catalog of this.catalogs.values()) catalog.checked(ssh);
        // A repaired Pi doesn't cause another SSH transition when the transport was healthy all along.
        ssh.wakeWindows();
      }
      return result;
    });
  }
  /** A window can be the first use of this worker. Only Home can confirm it has received the seed. */
  async ready(profile: string, machine: string) {
    const destination = this.destination(profile, machine);
    await this.options.owned(profile);
    await this.announce(profile);
    const catalog = this.catalogs.get(profile);
    if (!catalog || this.destination(profile, machine) !== destination) throw new Error('The remote machine changed.');
    await this.memoryLink({ profile, id: machine }).ready();
    return destination.ssh.connect();
  }
  /** Called as soon as Pi owns the profile, before the first prompt, and on a change of owner. */
  announce(profile: string) { return this.catalogs.get(profile)?.start(); }
  close() {
    this.closing.abort();
    for (const catalog of this.catalogs.values()) catalog.close();
    for (const { ssh } of this.destinations.values()) ssh.disconnect();
    this.catalogs.clear(); this.destinations.clear();
  }
}

class Catalog {
  private readonly path: string;
  private readonly profile: string;
  private readonly dir: string;
  private readonly warn: (message: string) => void;
  private readonly links = new Map<string, Link>();
  private destinations: Destination[] = [];
  private socket?: Socket;
  private starting?: Promise<void>;
  private retry?: NodeJS.Timeout;
  private failure?: string;
  constructor(dir: string, profile: string, warn: (message: string) => void) {
    this.dir = dir; this.path = profileSocket(dir, 'remote'); this.profile = profile; this.warn = warn;
  }
  start() {
    if (this.socket) return this.starting;
    clearTimeout(this.retry);
    const socket = this.socket = connect(this.path);
    const ready = Promise.withResolvers<void>();
    socket.once('connect', () => { this.failure = undefined; this.send(ready.resolve); });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') return; // Main stopped or is restarting.
      if (this.socket === socket && this.failure !== error.message) {
        this.failure = error.message;
        this.warn(`Could not reach Home: ${error.message}`);
      }
    });
    socket.once('close', () => {
      ready.resolve();
      if (this.socket !== socket) return;
      this.close();
      this.retry = setTimeout(() => this.start(), 3000);
    });
    createInterface({ input: socket }).on('line', line => {
      if (this.socket !== socket) return;
      try { this.receive(JSON.parse(line)); } catch { socket.destroy(); }
    }).on('error', () => socket.destroy());
    return this.starting = ready.promise;
  }
  private send(done?: () => void) {
    if (this.socket) announce(this.socket, { kind: 'machines', machines: this.destinations.map(d => d.machine.id) }, done);
  }
  update(destinations: Destination[]) {
    this.destinations = destinations;
    for (const [id, link] of this.links) if (!destinations.includes(link.destination)) {
      link.close(); this.links.delete(id);
    }
    if (this.socket && !this.socket.connecting) this.send();
  }
  link(machine: string) {
    const destination = this.destinations.find(d => d.machine.id === machine);
    if (!destination) return;
    let link = this.links.get(machine);
    if (!link) {
      link = new Link(destination, this.dir, this.profile, this.warn);
      this.links.set(machine, link);
    }
    return link;
  }
  private receive({ machine, kind, useMemory }: CatalogEvent) {
    const link = this.link(machine);
    if (kind === 'connect') link?.request(); else link?.busy(kind === 'busy', useMemory);
  }
  online(ssh: Transport) {
    for (const link of this.links.values()) if (link.destination.ssh === ssh) link.online();
  }
  checked(ssh: Transport) {
    const destination = this.destinations.find(d => d.ssh === ssh);
    if (!destination) return;
    this.links.get(destination.machine.id)?.clearCooldown();
    // Home asks only once for an overnight drain. Let it decide whether the work still needs a link.
    if (this.socket && !this.socket.connecting) this.send();
  }
  close() {
    clearTimeout(this.retry);
    this.socket?.destroy(); this.socket = undefined;
    for (const link of this.links.values()) link.close();
    this.links.clear();
  }
}

/** A link is disposable. Pipe the handshake and everything after it unmodified; only Pi retries operations and ACKs
 * reports. Once a link has opened Home will ask for another if needed, even when no call is pending. */
class Link {
  readonly destination: Destination;
  readonly replica: Replica;
  private readonly key: string;
  private readonly path: string;
  private readonly warn: (message: string) => void;
  private wanted = false;
  private confirmed = false;
  private seed?: string;
  private delay = 1000;
  private opening = false;
  private socket?: Socket;
  private connection?: Awaited<ReturnType<Transport['connect']>>;
  private release?: () => void;
  private retry?: NodeJS.Timeout;
  private failure?: string;
  constructor(destination: Destination, dir: string, profile: string, warn: (message: string) => void) {
    this.destination = destination; this.path = profileSocket(dir, 'remote'); this.warn = warn;
    this.key = workspaceKey(destination.identity, profile);
    this.replica = new Replica(dir, this.key);
  }
  private waiting?: PromiseWithResolvers<void>;
  async ready() {
    if (!this.confirmed || !this.socket || this.socket.destroyed) await this.waitForLink();
    // Replica transfers don't update the worker's live context. Refresh only the Home channel;
    // SSH, the worker and all attached windows stay open. Check after any in-flight handshake.
    if (this.seed !== this.replica.seedRevision) {
      this.socket?.destroy();
      await this.waitForLink();
    }
  }
  private waitForLink() {
    // A user retry or repaired machine can wake a failed setup before the poll cooldown expires.
    if (this.retry) { clearTimeout(this.retry); this.retry = undefined; }
    if (!this.waiting) {
      const waiting = this.waiting = Promise.withResolvers<void>();
      const timer = setTimeout(() => waiting.reject(new Error('Timed out waiting for the remote worker.')), 60_000);
      void waiting.promise.finally(() => { this.waiting = undefined; clearTimeout(timer); }).catch(() => {});
      this.request();
    }
    return this.waiting.promise;
  }
  busy(active: boolean, useMemory?: boolean) {
    // The first busy/idle confirms that the worker accepted Home's hello. Opening the mux stream does not.
    if (!this.socket || this.socket.destroyed) return;
    this.waiting?.resolve();
    this.confirmed = true; this.failure = undefined; this.delay = 1000; this.wanted = false;
    if (this.connection) this.replica.ready(this.connection, active, useMemory);
    if (active) this.release ??= this.connection?.hold();
    else { this.release?.(); this.release = undefined; }
  }
  request() { this.wanted = true; this.online(); }
  clearCooldown() {
    clearTimeout(this.retry); this.retry = undefined; this.failure = undefined; this.delay = 1000;
  }
  online() {
    const { ssh } = this.destination;
    if (!this.wanted || this.opening || this.socket || this.retry || (ssh.status.status === 'offline' && ssh.status.retry)) return;
    this.opening = true;
    void this.open().catch(error => {
      if (!this.wanted) return;
      this.report(reason(error));
      if (ssh.status.status === 'offline' && ssh.status.retry) return; // Transport reconnects and calls online().
      // Permission and setup failures need user action. Ignore polls from this call; only fresh demand retries.
      this.wanted = false;
      this.retry = setTimeout(() => { this.retry = undefined; this.wanted = false; }, ssh.status.status === 'offline' ? 30_000 : 15_000);
    }).finally(() => { this.opening = false; });
  }
  private report(message: string) {
    this.waiting?.reject(new Error(message));
    if (this.failure !== message) this.warn(`${this.destination.machine.id}: ${message}`);
    this.failure = message;
  }
  private async open() {
    const { machine, ssh } = this.destination, key = this.key;
    const link = await ssh.connect();
    if (!this.wanted) return;
    await link.ensure({ key, protocol: REMOTE_PROTOCOL, cwd: machine.cwd });
    if (!this.wanted) return;
    this.seed = this.replica.seedRevision;
    const socket = this.socket = connect(this.path);
    const release = link.hold();
    this.connection = link; this.release = release; this.confirmed = false;
    socket.once('close', () => {
      if (this.socket !== socket) { release(); return; }
      this.release?.(); // May be a new hold taken after an idle → busy transition.
      this.socket = undefined; this.release = undefined; this.connection = undefined;
      this.replica.stop();
      if (!this.confirmed && ssh.status.status === 'online') {
        this.report('The worker disconnected before it was ready. Check the remote Pi and pi-optchat versions.');
        this.retry = setTimeout(() => { this.retry = undefined; this.online(); }, this.delay);
        this.delay = Math.min(15_000, this.delay * 2);
      }
      this.online();
    });
    socket.on('error', () => socket.destroy());
    try {
      const linkInfo = { kind: 'link', machine: machine.id, cwd: machine.cwd || '~' } as const;
      announce(socket, linkInfo);
      link.open(socket, { kind: 'worker', key });
      this.wanted = false;
    } catch (error) { this.socket = undefined; socket.destroy(); throw error; }
  }
  close() {
    this.replica.stop();
    this.waiting?.reject(new Error('Home disconnected.'));
    this.wanted = false; clearTimeout(this.retry);
    this.release?.(); this.socket?.destroy(); this.socket = undefined;
  }
}
