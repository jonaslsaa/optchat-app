import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { FollowUp, type WindowState } from '../protocol.ts';
import { profileDirectory } from './profiles.ts';

const Item = Type.Object({ id: Type.String(), ...FollowUp.properties });
const Saved = Type.Object({ window: Type.String({ pattern: '^[^/]+/(main|[1-9][0-9]*)$' }), cwd: Type.String(), items: Type.Array(Item, { minItems: 1 }), sending: Type.Optional(Type.String()) });
type Item = Static<typeof Item>;
export type SavedQueue = Static<typeof Saved>;

/** A profile name belongs to one OPTCHAT_HOME. Keep these in the app's own folder, never in the profile. */
export function queueDirectory(app: string, home: string) {
  return join(app, 'queues', createHash('sha256').update(home).digest('hex'));
}
const fileName = (id: string) => `${encodeURIComponent(id)}.json`;
/** A bad file must not prevent other windows from opening. Leave its bytes alone for manual recovery. */
export function* recovered(directory: string, home: string) {
  if (!existsSync(directory)) return;
  let names: string[];
  try { names = readdirSync(directory); } catch { console.warn(`Cannot read ${directory}`); return; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = join(directory, name);
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!Value.Check(Saved, saved) || fileName(saved.window) !== name) throw new Error('Invalid queue');
      profileDirectory(home, saved.window.split('/')[0]);
      yield saved;
    } catch { console.warn(`Cannot restore the queued messages in ${file}`); }
  }
}

/** Pi runs extension commands immediately, even while streaming. A /skill: is part of the prompt instead. */
export const command = (text: string) => text.startsWith('/') && !text.startsWith('/skill:') || text.trim() === '/complete';

/** Messages the app has not yet handed to Pi. An edit holds the queue, not the running agent. All changes of ownership
 * happen synchronously before any RPC. The page sees the text and image counts; only the editor gets image bytes. */
export class FollowUps {
  private readonly file: string;
  private readonly state: WindowState;
  private readonly changed: () => void;
  private items: Item[] = [];
  private edit?: { id: string; client: object };
  private sending?: string;
  private paused?: { reason: string; resumeOnPrompt: boolean };
  private withdrawing = false;

  constructor(directory: string, state: WindowState, changed: () => void, saved?: SavedQueue) {
    this.file = join(directory, fileName(state.id));
    this.state = state;
    this.changed = changed;
    if (saved) {
      this.items = saved.items;
      const reason = saved.sending ? 'Delivery interrupted. Check the chat before resuming.'
        : state.role === 'connected' ? 'Recovered messages. Resume starts a new conversation.' : 'Restored after restart.';
      this.pause(state.cwd === saved.cwd ? reason : `${reason} Original folder unavailable. This window now uses ${state.cwd}.`);
    }
  }
  get pending() { return this.items.length > 0; }
  get active() { return !!this.sending || this.pending && !this.paused; }
  get next() { return this.withdrawing || this.paused || this.sending || this.edit ? undefined : this.items[0]; }
  private show() {
    if (this.pending) this.state.queue = {
      items: this.items.map(({ id, text, images }) => ({ id, text, images: images?.length ?? 0 })),
      editing: this.edit?.id, sending: this.sending, paused: this.paused?.reason,
    };
    else { delete this.state.queue; this.paused = undefined; }
    this.changed();
  }
  private save(items: Item[], sending?: string) {
    if (items.length) {
      const { id: window, cwd } = this.state;
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.new`;
      writeFileSync(temp, JSON.stringify({ window, cwd, items, sending } satisfies Static<typeof Saved>), { mode: 0o600 });
      renameSync(temp, this.file);
    } else rmSync(this.file, { force: true });
    this.items = items;
    this.sending = sending;
  }
  add(message: FollowUp) {
    this.save([...this.items, { ...message, id: randomUUID() }], this.sending);
    this.show();
  }
  pause(reason: string, resumeOnPrompt = false) {
    if (!this.pending || (resumeOnPrompt && this.paused && !this.paused.resumeOnPrompt)) return;
    this.paused = { reason, resumeOnPrompt }; this.show();
  }
  /** A new turn resumes a stopped queue, not a recovered or unconfirmed one. A Stop during submission wins. */
  onNewPrompt() {
    const pause = this.paused;
    return () => {
      if (pause?.resumeOnPrompt && this.paused === pause) { this.paused = undefined; this.show(); }
    };
  }
  resume() { this.available(); this.paused = undefined; this.show(); }
  private available() {
    if (this.edit) throw new Error('Finish editing the queued message first.');
    if (this.withdrawing) throw new Error('Taking messages back into the composer.');
    if (this.sending) throw new Error('A queued message is being sent.');
  }
  private find(id: string) {
    this.available();
    const item = this.items.find(item => item.id === id);
    if (!item) throw new Error('That message is no longer queued.');
    return item;
  }
  editQueued(id: string, client: object) {
    const { text, images } = this.find(id);
    this.edit = { id, client }; this.show();
    return { text, images };
  }
  finishEdit(id: string, client: object, message?: FollowUp) {
    if (this.edit?.client !== client || this.edit.id !== id) throw new Error('That edit is no longer open.');
    if (message) {
      if (!message.text.trim() && !message.images?.length) throw new Error('A queued message cannot be empty.');
      if (command(message.text)) throw new Error('Send commands directly instead of queuing them.');
      this.save(this.items.map(item => item.id === id ? { ...message, id } : item));
    }
    this.edit = undefined; this.show();
  }
  disconnected(client: object) {
    if (this.edit?.client !== client) return;
    this.edit = undefined; this.pause('Editing interrupted.');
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
  /** Don't forget it until Pi confirms. An interrupted dispatch is recovered paused, never retried on its own. */
  async deliver(id: string, send: (message: FollowUp) => Promise<void>) {
    const item = this.find(id);
    try {
      this.save(this.items, id); this.show();
      await send(item);
      this.save(this.items.filter(other => other.id !== id));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.paused = { reason: `Check the chat before resuming. ${reason}`, resumeOnPrompt: false };
      throw error;
    } finally { this.sending = undefined; this.show(); }
  }
}
