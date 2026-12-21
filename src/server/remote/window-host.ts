import type { PiRecord, Result } from '../../protocol.ts';
import { conversation } from '../../window.ts';
import { PROMPT, type WindowEvents, type WindowHost, type WindowSession } from '../window-host.ts';
import { workspaceKey } from './machines.ts';
import type { Remote } from './remote.ts';
import { WindowWire, type FromPi, type ToPi, type WindowChannel } from './window-wire.ts';

type Connection = Awaited<ReturnType<Remote['ready']>>;
type Wire = WindowWire<FromPi, ToPi>;
const disconnected = () => new Error('Remote window disconnected. Check the conversation before sending again.');

/** Short-lived operations don't need an attachment or a running window Pi. */
async function call(connection: Connection, spec: WindowChannel) {
  const release = connection.hold(), answer = Promise.withResolvers<unknown>();
  const wire: Wire = new WindowWire(frame => {
    if ('id' in frame) {
      if (frame.error) answer.reject(new Error(frame.error)); else answer.resolve(frame.data);
    }
  });
  wire.once('close', () => answer.reject(disconnected()));
  try {
    connection.open(wire, spec);
    return await answer.promise;
  } finally { wire.destroy(); release(); }
}

export function remoteHost(remote: Remote, profile: string, machine: string, window: string, grace: number, directory?: string, started = false): WindowHost {
  const destination = remote.destination(profile, machine);
  const { ssh, identity } = destination;
  const cwd = directory ?? destination.machine.cwd ?? '~';
  const base = { kind: 'window', window, key: workspaceKey(identity, profile) } as const;
  const ready = (withHome = true) => {
    if (destination !== remote.destination(profile, machine)) throw new Error('The remote machine changed.');
    return withHome ? remote.ready(profile, machine) : ssh.connect();
  };
  // A suspended window may have no daemon-side session left. Its owner still needs the ID to end it.
  const stop = async (agent?: string) => {
    if (!started) return;
    await call(await ready(!!agent), { ...base, action: 'stop', grace, agent });
    destination.drained();
  };
  return {
    machine, stop: (_, __, agent) => stop(agent), directory: directory => directory ?? cwd,
    async catalog() { return await call(await ready(), { ...base, action: 'models', pi: destination.machine.pi, cwd }) as Result<'models'>; },
    async title(_, agent, options) { return await call(await ready(), { ...base, action: 'title', agent, options }) as string | undefined; },
    async prepare(state) {
      const { cwd } = state;
      const openChannel = (link: Connection, wire: Wire) => {
        link.open(wire, { ...base, action: 'attach', persistent: true, cwd, profile, unused: state.unused, pi: destination.machine.pi, prompt: PROMPT });
        started = true; // Only now could there be a Pi to stop on this host.
      };
      // An explicit close of an unfinished conversation still needs Home for its interrupted handoff.
      return { start: events => attach(openChannel, events, ready, () => stop(conversation(state)), ssh) };
    },
  };
}

/** Only snapshots and reads can be retried. An RPC in flight when its wire disappears may already have run. */
function attach(openChannel: (link: Connection, wire: Wire) => void, events: WindowEvents, ready: () => Promise<Connection>, stop: () => Promise<void>,
  ssh: ReturnType<Remote['destination']>['ssh']): WindowSession {
  let wire: Wire | undefined, connecting: Promise<void> | undefined, connection: Connection | undefined;
  let detached = false, stopping = false, online = false, next = 0, running = false, completing = false;
  let release: (() => void) | undefined;
  const pending = new Map<number, PromiseWithResolvers<unknown>>();
  const busy = () => {
    if (running || completing || pending.size) release ??= connection?.hold();
    else { release?.(); release = undefined; }
  };
  const unsubscribe = ssh.onOnline(() => {
    if (!stopping && !online && !connecting) void connect().catch(() => events.offline());
  });
  const cancelled = Promise.withResolvers<void>();
  const detach = async () => { detached = true; cancelled.resolve(); unsubscribe(); wire?.destroy(); };
  async function open() {
    const link = await Promise.race([ready(), cancelled.promise]);
    if (!link || detached || stopping) throw disconnected();
    connection = link;
    const synced = Promise.withResolvers<void>();
    const stream: Wire = new WindowWire(frame => {
      if (detached || stream !== wire) return;
      if ('snapshot' in frame) {
        const { state } = frame.snapshot;
        running = state.status === 'running'; completing = !!state.completing;
        events.snapshot(frame.snapshot);
        online = true; synced.resolve(); events.synced();
      } else if ('record' in frame) {
        if (frame.record.type === 'agent_start') running = true;
        if (frame.record.type === 'agent_settled') running = false;
        events.record(frame.record);
      } else if ('id' in frame) {
        const answer = pending.get(frame.id);
        pending.delete(frame.id);
        if (frame.error) answer?.reject(new Error(frame.error)); else answer?.resolve(frame.data);
      } else if ('completing' in frame) {
        completing = frame.completing; events.completing(completing);
      } else {
        synced.reject(new Error(frame.error ?? 'Remote Pi exited.'));
        void detach(); events.exited(frame.error);
      }
      busy();
    });
    wire = stream;
    stream.once('close', () => {
      synced.reject(disconnected());
      for (const answer of pending.values()) answer.reject(disconnected());
      pending.clear(); release?.(); release = undefined;
      online = false; wire = undefined; connection = undefined;
      // Deliberate idle sleep wakes on the next request, not automatically.
      if (!detached && ssh.status.status !== 'disconnected') events.offline();
    });
    const attached = link.hold();
    try { openChannel(link, stream); await synced.promise; } finally { attached(); }
  }
  // A close can be the first request after SSH sleep. If it cannot reach Pi, offer the same offline choices.
  function failed(error: unknown): never {
    if (!detached && ssh.status.status === 'offline') events.offline();
    throw error;
  }
  function connect() {
    return connecting ??= open().catch(failed).finally(() => { connecting = undefined; });
  }
  return {
    get online() { return online; },
    async wake() { if (online) await ready(); else await connect(); },
    async request(command: PiRecord) {
      if (!online) await connect();
      if (detached || !online || !wire) throw disconnected();
      const id = ++next, result = Promise.withResolvers<unknown>();
      pending.set(id, result); busy(); wire.send({ id, command });
      return result.promise;
    },
    send(command) {
      if (detached || !online || !wire) throw disconnected();
      wire.send({ command });
    },
    detach,
    async stop() {
      stopping = true; // Waking SSH for the stop must not reattach and start another Pi.
      try { await stop().catch(failed); await detach(); } finally { stopping = false; }
    },
  };
}
