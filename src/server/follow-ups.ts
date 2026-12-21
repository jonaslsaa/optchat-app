import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { FollowUp, type WindowState } from '../protocol.ts';
import { command } from '../window.ts';
import { profileDirectory } from './profiles.ts';

const Item = Type.Object({ id: Type.String(), ...FollowUp.properties });
const contents = {
  items: Type.Array(Item, { minItems: 1 }), sending: Type.Optional(Type.String()),
  paused: Type.Optional(Type.Enum(['manual', 'uncertain'])),
};
// A remote window has its own stable id, outside the local main/number namespace. Its conversation changes on Complete.
export const remoteWindowId = /^[^/]+\/(?!main$|[0-9]+$)[a-z0-9][a-z0-9._-]*$/;
const Remote = Type.Object({
  window: Type.String({ pattern: remoteWindowId.source }), cwd: Type.String({ minLength: 1 }),
  machine: Type.String({ minLength: 1 }), conversation: Type.String({ minLength: 1 }),
});
const LocalId = Type.String({ pattern: '^[^/]+/(main|[1-9][0-9]*)$' });
const LocalQueue = Type.Object({ window: LocalId, cwd: Type.String(), ...contents }, { additionalProperties: false });
const RemoteQueue = Type.Object({ ...Remote.properties, ...contents });
const Saved = Type.Union([LocalQueue, RemoteQueue]);
type Item = Static<typeof Item>;
export type SavedQueue = Static<typeof Saved>;

/** A profile name belongs to one OPTCHAT_HOME. Keep these in the app's own folder, never in the profile. */
export function queueDirectory(app: string, home: string) {
  return join(app, 'queues', createHash('sha256').update(home).digest('hex'));
}
const fileName = (id: string) => `${encodeURIComponent(id)}.json`;
/** A bad file must not prevent other windows from opening. Leave its bytes alone for manual recovery.
 * Remote queues are opt-in: the local restorer would replace an unknown remote path with a local one. */
export function recovered(directory: string, home: string, scope?: 'local'): Generator<Static<typeof LocalQueue>>;
export function recovered(directory: string, home: string, scope: 'remote'): Generator<Static<typeof RemoteQueue>>;
export function recovered(directory: string, home: string, scope: 'local' | 'remote' | 'all'): Generator<SavedQueue>;
export function* recovered(directory: string, home: string, scope: 'local' | 'remote' | 'all' = 'local') {
  if (!existsSync(directory)) return;
  let names: string[];
  try { names = readdirSync(directory); } catch { console.warn(`Cannot read ${directory}`); return; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = join(directory, name);
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!Value.Check(Saved, saved) || fileName(saved.window) !== name) throw new Error('Invalid queue');
      if (new Set(saved.items.map(item => item.id)).size !== saved.items.length) throw new Error('Duplicate item ID');
      const [profile, key] = saved.window.split('/');
      if (!('machine' in saved) && key !== 'main' && !Number.isSafeInteger(Number(key))) throw new Error('Invalid window ID');
      if (scope !== 'all' && ('machine' in saved ? 'remote' : 'local') !== scope) continue;
      profileDirectory(home, profile);
      yield saved;
    } catch { console.warn(`Cannot restore the queued messages in ${file}`); }
  }
}

/** Messages the app has not yet handed to Pi. An edit holds the queue, not the running agent. All changes of ownership
 * happen synchronously before any RPC. The page sees the text and image counts; only the editor gets image bytes. */
export class FollowUps {
  private readonly file: string;
  private readonly state: WindowState;
  private remote?: Static<typeof Remote>;
  private offline = false;
  private readonly changed: () => void;
  private items: Item[] = [];
  private edit?: { id: string; client: object };
  private sending?: string;
  private preparing = false;
  private invalidated = false;
  private paused?: { reason: string; kind: 'manual' | 'prompt' | 'uncertain' };
  private withdrawing = false;

  constructor(directory: string, state: WindowState, changed: () => void, saved?: SavedQueue) {
    this.file = join(directory, fileName(state.id));
    this.state = state;
    this.changed = changed;
    if (saved) {
      this.items = saved.items;
      if ('machine' in saved) {
        const { window, machine, conversation, cwd } = saved;
        this.remote = { window, machine, conversation, cwd };
        this.offline = true;
      }
      if (saved.sending || saved.paused === 'uncertain') {
        this.paused = { kind: 'uncertain', reason: 'Delivery interrupted. Check the chat before resuming.' };
      } else if (!this.remote || saved.paused) {
        const reason = !this.remote && state.role === 'connected' && !state.agent ? 'Recovered messages. Resume starts a new conversation.' : 'Restored after restart.';
        this.paused = { kind: 'manual', reason };
      }
      if (!this.remote && this.paused && state.cwd !== saved.cwd) this.paused.reason += ` Original folder unavailable. This window now uses ${state.cwd}.`;
      this.show();
    }
  }
  /** A transport outage must not replace a Stop or a lost acknowledgement. Once the host has refreshed the window's
   * identity it can call onReconnected and run its usual flush. A changed conversation permits take-back, not delivery. */
  pauseForReconnect() { this.offline = true; this.refresh(); }
  onReconnected() {
    const wasOffline = this.offline;
    this.offline = false;
    this.refresh();
    return wasOffline;
  }
  /** Window lifecycle changes are published by Windows together with its saved binding, not by the queue. */
  refresh(failure?: string) {
    if (failure) this.storePause(failure, true);
    if (this.pending) this.sync();
  }
  /** A confirmed exit needs a restart, not a reconnect. Remember a completed destination even
   * after the window has cleared its role, and never overwrite uncertain delivery. */
  onExit(completed: boolean) {
    this.offline = false;
    if (completed && this.remote) this.invalidated = true;
    this.storePause('Pi stopped.', false);
    this.refresh();
  }
  private get wrongDestination() {
    const { id, machine, agent, cwd, completed } = this.state;
    const to = this.remote;
    if (to && (this.invalidated || id !== to.window || machine !== to.machine || agent !== to.conversation || cwd !== to.cwd || completed)) {
      return 'The remote conversation changed. Take back the queued messages.';
    }
  }
  private get blocked() { return this.offline ? 'Waiting for reconnect.' : this.wrongDestination; }
  private get pauseReason() {
    const wrong = !this.offline && this.wrongDestination;
    if (!wrong) return this.paused?.reason;
    return this.paused?.kind === 'uncertain' ? `${wrong} ${this.paused.reason}` : wrong;
  }
  get pending() { return this.items.length > 0; }
  get active() { return !!this.sending || this.preparing || this.pending && !this.paused && !this.blocked; }
  get next() { return this.withdrawing || this.paused || this.blocked || this.preparing || this.sending || this.edit ? undefined : this.items[0]; }
  private sync() {
    if (this.pending) this.state.queue = {
      items: this.items.map(({ id, text, images }) => ({ id, text, images: images?.length ?? 0 })),
      editing: this.edit?.id, sending: this.sending, paused: this.pauseReason,
    };
    else { delete this.state.queue; this.paused = undefined; this.remote = undefined; this.invalidated = false; }
  }
  private show() { this.sync(); this.changed(); }
  private save(items: Item[], { sending, remote = this.remote, editing = !!this.edit }: {
    sending?: string; remote?: Static<typeof Remote>; editing?: boolean;
  } = {}) {
    if (items.length) {
      const to = remote ?? { window: this.state.id, cwd: this.state.cwd };
      // An editor cannot survive a restart. Keep the original paused without replacing a lost acknowledgement.
      const paused = this.paused?.kind === 'uncertain' ? 'uncertain' : this.paused || editing ? 'manual' : undefined;
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.new`;
      writeFileSync(temp, JSON.stringify({ ...to, items, sending, paused } satisfies SavedQueue), { mode: 0o600 });
      renameSync(temp, this.file);
    } else rmSync(this.file, { force: true });
    this.items = items;
    this.sending = sending;
    this.remote = remote;
  }
  add(message: FollowUp) {
    if (command(message.text)) throw new Error('Send commands directly instead of queuing them.');
    if (this.wrongDestination) throw new Error(this.wrongDestination);
    let remote = this.remote;
    if (!this.pending) {
      const { id: window, cwd, machine, agent: conversation, completed } = this.state;
      if (machine !== undefined || !Value.Check(LocalId, window)) {
        const to = { window, cwd, machine, conversation };
        if (completed || !Value.Check(Remote, to)) throw new Error('Missing remote queue destination.');
        remote = to;
      }
    }
    this.save([...this.items, { ...message, id: randomUUID() }], { sending: this.sending, remote });
    this.show();
  }
  private unpause() {
    this.paused = undefined;
    if (this.pending) this.save(this.items, { sending: this.sending });
    this.show();
  }
  private storePause(reason: string, resumeOnPrompt: boolean) {
    if (!this.pending || this.paused?.kind === 'uncertain' || (resumeOnPrompt && this.paused?.kind === 'manual')) return false;
    this.paused = { reason, kind: resumeOnPrompt ? 'prompt' : 'manual' };
    this.save(this.items, { sending: this.sending });
    return true;
  }
  pause(reason: string, resumeOnPrompt = false) {
    if (this.storePause(reason, resumeOnPrompt)) this.show();
  }
  /** A new turn resumes a stopped queue, not a recovered or unconfirmed one. A Stop during submission wins. */
  onNewPrompt() {
    const pause = this.paused;
    return () => {
      if (pause?.kind === 'prompt' && this.paused === pause) this.unpause();
    };
  }
  resume() {
    this.available();
    if (this.wrongDestination) throw new Error(this.wrongDestination);
    this.unpause();
  }
  private available() {
    if (this.edit) throw new Error('Finish editing the queued message first.');
    if (this.withdrawing) throw new Error('Taking messages back into the composer.');
    if (this.preparing || this.sending) throw new Error('A queued message is being sent.');
  }
  private find(id: string) {
    this.available();
    const item = this.items.find(item => item.id === id);
    if (!item) throw new Error('That message is no longer queued.');
    return item;
  }
  editQueued(id: string, client: object) {
    const { text, images } = this.find(id);
    this.save(this.items, { editing: true });
    this.edit = { id, client }; this.show();
    return { text, images };
  }
  finishEdit(id: string, client: object, message?: FollowUp) {
    if (this.edit?.client !== client || this.edit.id !== id) throw new Error('That edit is no longer open.');
    if (message) {
      if (!message.text.trim() && !message.images?.length) throw new Error('A queued message cannot be empty.');
      if (command(message.text)) throw new Error('Send commands directly instead of queuing them.');
    }
    const items = message ? this.items.map(item => item.id === id ? { ...message, id } : item) : this.items;
    this.save(items, { editing: false });
    this.edit = undefined; this.show();
  }
  disconnected(client: object) {
    if (this.edit?.client !== client) return;
    this.edit = undefined;
    if (this.paused?.kind === 'uncertain') this.show();
    else this.pause('Editing interrupted.');
  }
  remove(id: string) {
    this.find(id);
    this.save(this.items.filter(item => item.id !== id)); this.show();
  }
  async takeBack<T>(takeNative: () => Promise<T>) {
    this.available();
    this.withdrawing = true;
    const items = this.items;
    try {
      const native = await takeNative();
      // A new follow-up may have arrived while Pi returned its steers. Only take the original ones.
      if (items.length) { this.save(this.items.slice(items.length)); this.show(); }
      return { items, native };
    } catch (error) {
      this.pause('Could not take back the messages.');
      throw error;
    } finally { this.withdrawing = false; }
  }
  /** Don't forget it until Pi confirms. An interrupted dispatch is recovered paused, never retried on its own.
   * When `prepare` is supplied, it runs before marking the item in-flight so destination changes, reconnect waits,
   * start failures, or a new Stop/failure pause abort without writing an uncertain send marker. */
  async deliver(id: string, send: (message: FollowUp) => Promise<void>, { prepare, auto = false }: {
    prepare?: () => Promise<void>;
    auto?: boolean;
  } = {}) {
    const item = this.find(id);
    if (this.blocked) throw new Error(this.blocked);
    if (prepare) {
      const pauseBefore = this.paused;
      this.preparing = true;
      try {
        await prepare();
      } catch (error) {
        this.preparing = false;
        if (this.blocked) this.show();
        else if (!this.paused || this.paused === pauseBefore) {
          this.pause((error instanceof Error ? error.message : String(error)) || 'Could not send queued message.');
        }
        throw error;
      } finally { this.preparing = false; }
      if (this.blocked) { this.show(); throw new Error(this.blocked); }
      if (this.paused && (auto || this.paused !== pauseBefore)) { this.show(); throw new Error(this.paused.reason); }
    }
    try {
      this.save(this.items, { sending: id }); this.show();
      await send(item);
      this.save(this.items.filter(other => other.id !== id));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.paused = { kind: 'uncertain', reason: `Check the chat before resuming. ${reason}` };
      if (this.sending) this.save(this.items);
      throw error;
    } finally { this.sending = undefined; this.show(); }
  }
}
