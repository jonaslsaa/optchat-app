import { connect, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { profileSocket, REMOTE_PROTOCOL, type Announcement, type CatalogEvent } from 'pi-optchat/files';
import type { Machine } from '../../protocol.ts';
import { reason } from '../pi.ts';
import { profileDirectory } from '../profiles.ts';
import { workspaceKey } from './machines.ts';
import { Transport } from './transport.ts';

type Destination = { machine: Machine; identity: string; ssh: Transport };
type Options = {
  home: string;
  owned(profile: string): Promise<void>;
  warn(profile: string, message: string): void;
  transport?: ConstructorParameters<typeof Transport>[2];
};
const announce = (socket: Socket, frame: Announcement, done?: () => void) => socket.write(JSON.stringify(frame) + '\n', done);

/** One transport per machine; one catalog per enabled profile. Starting the profile lets Home drain overnight
 * work. Merely advertising a machine never opens SSH: only Home knows which workers need a connection. */
export class Remote {
  private readonly options: Options;
  private readonly destinations = new Map<string, Destination>();
  private readonly catalogs = new Map<string, Catalog>();
  constructor(options: Options) { this.options = options; }
  configure(homeId: string, machines: Machine[]) {
    const profiles = new Set(machines.flatMap(machine => machine.profiles));
    for (const [id, old] of this.destinations) {
      const next = machines.find(m => m.id === id), m = old.machine;
      if (next?.profiles.length && (['host', 'user', 'port', 'node', 'pi', 'cwd'] as const).every(field => next[field] === m[field])) {
        old.machine = next;
      } else { old.ssh.disconnect(); this.destinations.delete(id); }
    }
    for (const machine of machines) {
      const { id } = machine;
      if (!machine.profiles.length || this.destinations.has(id)) continue;
      // Two SSH aliases can reach the same account. Fence and namespace both the transport and its workers by id.
      const identity = `${homeId}:${id}`;
      const ssh = new Transport(machine, identity, { ...this.options.transport, changed: state => {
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
        catalog = new Catalog(profileSocket(dir, 'remote'), profile, message => this.options.warn(profile, message));
        this.catalogs.set(profile, catalog);
        void this.options.owned(profile).then(() => this.announce(profile), error => {
          if (this.catalogs.get(profile) === catalog) this.options.warn(profile, reason(error));
        });
      }
      catalog.update([...this.destinations.values()].filter(d => d.machine.profiles.includes(profile)));
    }
  }
  /** Resolve through the profile's opt-in, never by machine ID alone. */
  destination(profile: string, machine: string) {
    const destination = this.destinations.get(machine);
    if (!destination?.machine.profiles.includes(profile)) throw new Error(`Machine ${machine} is not enabled for profile ${profile}.`);
    return destination;
  }
  /** Called as soon as Pi owns the profile, before the first prompt, and on a change of owner. */
  announce(profile: string) { return this.catalogs.get(profile)?.start(); }
  close() {
    for (const catalog of this.catalogs.values()) catalog.close();
    for (const { ssh } of this.destinations.values()) ssh.disconnect();
    this.catalogs.clear(); this.destinations.clear();
  }
}

class Catalog {
  private readonly path: string;
  private readonly profile: string;
  private readonly warn: (message: string) => void;
  private readonly links = new Map<string, Link>();
  private destinations: Destination[] = [];
  private socket?: Socket;
  private starting?: Promise<void>;
  private retry?: NodeJS.Timeout;
  private failure?: string;
  constructor(path: string, profile: string, warn: (message: string) => void) {
    this.path = path; this.profile = profile; this.warn = warn;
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
  private receive({ machine, kind }: CatalogEvent) {
    const destination = this.destinations.find(d => d.machine.id === machine);
    if (!destination) return;
    let link = this.links.get(machine);
    if (!link && kind === 'connect') {
      link = new Link(destination, this.path, this.profile, this.warn);
      this.links.set(machine, link);
    }
    if (kind === 'connect') link?.request(); else link?.busy(kind === 'busy');
  }
  online(ssh: Transport) {
    for (const link of this.links.values()) if (link.destination.ssh === ssh) link.online();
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
  private readonly key: string;
  private readonly path: string;
  private readonly warn: (message: string) => void;
  private wanted = false;
  private confirmed = false;
  private delay = 1000;
  private opening = false;
  private socket?: Socket;
  private connection?: Awaited<ReturnType<Transport['connect']>>;
  private release?: () => void;
  private retry?: NodeJS.Timeout;
  private failure?: string;
  constructor(destination: Destination, path: string, profile: string, warn: (message: string) => void) {
    this.destination = destination; this.path = path; this.warn = warn;
    this.key = workspaceKey(destination.identity, profile);
  }
  busy(active: boolean) {
    // The first busy/idle confirms that the worker accepted Home's hello. Opening the mux stream does not.
    if (!this.socket) return;
    this.confirmed = true; this.failure = undefined; this.delay = 1000; this.wanted = false;
    if (active) this.release ??= this.connection?.hold();
    else { this.release?.(); this.release = undefined; }
  }
  request() { this.wanted = true; this.online(); }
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
    if (this.failure !== message) this.warn(`${this.destination.machine.id}: ${message}`);
    this.failure = message;
  }
  private async open() {
    const { machine, ssh } = this.destination, key = this.key;
    const link = await ssh.connect();
    if (!this.wanted) return;
    await link.ensure({ key, protocol: REMOTE_PROTOCOL, cwd: machine.cwd });
    if (!this.wanted) return;
    const socket = this.socket = connect(this.path);
    const release = link.hold();
    this.connection = link; this.release = release; this.confirmed = false;
    socket.once('close', () => {
      if (this.socket !== socket) { release(); return; }
      this.release?.(); // May be a new hold taken after an idle → busy transition.
      this.socket = undefined; this.release = undefined; this.connection = undefined;
      if (!this.confirmed && ssh.status.status === 'online') {
        this.report('The worker disconnected before it was ready. Check the remote Pi and pi-optchat versions.');
        this.retry = setTimeout(() => { this.retry = undefined; this.online(); }, this.delay);
        this.delay = Math.min(15_000, this.delay * 2);
      }
      this.online();
    });
    socket.on('error', () => socket.destroy());
    try {
      announce(socket, { kind: 'link', machine: machine.id });
      link.open(socket, { kind: 'worker', key });
      this.wanted = false;
    } catch (error) { this.socket = undefined; socket.destroy(); throw error; }
  }
  close() {
    this.wanted = false; clearTimeout(this.retry);
    this.release?.(); this.socket?.destroy(); this.socket = undefined;
  }
}
