import { conversation, disposable } from '../../window.ts';
import { readFileSync } from 'node:fs';
import { older, PERSIST_WINDOWS } from '../versions.ts';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { endWindow, generateWindowTitle } from 'pi-optchat/files';
import type { PiRecord } from '../../protocol.ts';
import { catalog, chosenFrom } from '../models.ts';
import { Pi, reason } from '../pi.ts';
import { opens, project, type Projection } from '../window-records.ts';
import { packages } from './probe.ts';
import type { Targets } from './mux.ts';
import { stale } from './workers.ts';
import { WindowWire, type FromPi, type ToPi, type WindowChannel } from './window-wire.ts';

type Wire = WindowWire<ToPi, FromPi>;
const MODEL_COMMANDS = new Set(['set_model', 'set_thinking_level', 'cycle_model', 'cycle_thinking_level']);
const path = (name: string) => resolve(homedir(), name === '~' ? '' : name.replace(/^~\//, ''));
const command = (pi?: string) => pi?.includes('/') ? path(pi) : pi || 'pi';

/** A running worker may still be on the old extension after an update. */
function supportsPersistence(dir: string) {
  try {
    const { optchat }: Targets = JSON.parse(readFileSync(join(dir, 'worker.json'), 'utf8'));
    return optchat && !older(optchat, PERSIST_WINDOWS);
  } catch { return false; }
}

/** The daemon owns the Pi and its pipes. A bridge owns only an attachment to that Pi. */
export class WindowService {
  private readonly sessions = new Map<string, Hosted>();
  get active() { return this.sessions.size > 0; }
  get keys() { return [...this.sessions.keys()].map(id => id.split('/')[0]); }
  get unfinished() { return [...this.sessions.values()].some(session => !session.disposable); }
  async stopAll() { await Promise.all([...this.sessions.values()].map(session => session.pi.stop(10_000))); }
  /** An idle conversation is not disposable. Stopping its Pi can trigger a handoff;
   * only an explicit Restart now may do that. Sessions live exactly as long as this daemon. */
  async restart(keys: string[], disk: Targets, force: boolean) {
    for (const [id, session] of this.sessions) {
      if (!keys.includes(id.split('/')[0]) || !stale(await session.loaded, disk)) continue;
      if (!force) return true;
      await session.pi.stop(10_000);
    }
    return false;
  }
  open(root: string, spec: WindowChannel, changed: () => void) {
    const { window, key } = spec, id = `${key}/${window}`, dir = join(root, key);
    if (!/^[0-9a-f]{16}$/.test(key) || !/^w-[a-f0-9-]{36}$/.test(window)) throw new Error('Invalid remote window');
    let session = this.sessions.get(id);
    const wire: Wire = new WindowWire(frame => session?.receive(wire, frame));
    if (spec.action === 'attach') {
      if (!session) {
        session = new Hosted(dir, spec, () => { this.sessions.delete(id); changed(); });
        this.sessions.set(id, session);
      }
      session.attach(wire);
    } else {
      const action = async () => {
        switch (spec.action) {
          case 'stop': {
            const agent = session?.agent ?? spec.agent;
            await session?.pi.stop(spec.grace);
            if (agent && supportsPersistence(dir)) await endWindow(dir, agent);
            return;
          }
          case 'title': return generateWindowTitle(dir, spec.agent, spec.options);
          case 'models': return catalog({ command: command(spec.pi), args: [] }, path(spec.cwd), AbortSignal.timeout(30_000));
        }
      };
      void action().then(data => wire.send({ id: 0, data }), error => wire.send({ id: 0, error: reason(error) }));
    }
    return wire;
  }
}

class Hosted {
  readonly pi: Pi;
  readonly loaded: Promise<Targets & { pid?: number }>;
  private wire?: Wire;
  private ready = false;
  private modelKnown = false;
  private readonly view: Projection;
  private readonly deadlines = new Map<string, number>();
  constructor(dir: string, { window, cwd, profile, pi, prompt, unused, persistent }: Extract<WindowChannel, { action: 'attach' }>, exited: () => void) {
    this.view = { state: { id: window, role: 'connected', profile, unused, cwd: path(cwd), seq: 0, status: 'idle' }, ui: new Map(), records: [], dropped: 0 };
    const args = ['--append-system-prompt', prompt, '--optchat-profile', profile, '--optchat-worker-window', dir, '--session', join(dir, `${window}.jsonl`)];
    if (persistent && supportsPersistence(dir)) {
      args.push('--optchat-persist-window');
      this.view.state.persistent = true;
    }
    this.pi = new Pi({ command: command(pi), cwd: path(cwd), args, env: process.env }, record => this.record(record), error => {
      this.wire?.send({ exited: true, error: this.view.fault ?? error }); exited();
    });
    this.loaded = packages(pi).then(({ pi, optchat }) => ({ pid: this.pi.pid, pi: pi?.version, optchat: optchat?.version }));
    // A Pi that couldn't join must not sit accepting prompts without a profile.
    void this.pi.request({ type: 'get_state' }).then(state => {
      if (!opens(this.view)) {
        this.view.fault ??= 'Pi did not open the remote workspace.';
        void this.pi.stop(2000);
      } else {
        this.applyState(state);
        this.ready = true;
        if (this.wire) this.snapshot(this.wire);
      }
    }, () => void this.pi.stop(2000));
  }
  get agent() { return conversation(this.view.state); }
  get disposable() { return this.ready && disposable(this.view.state); }
  private applyState(state: unknown) {
    const model = chosenFrom(state);
    if (model) this.view.state.model = model; else delete this.view.state.model;
    this.modelKnown = true;
  }
  private record(record: PiRecord) {
    const { dialog } = project(this.view, record);
    if (dialog) {
      const { key, timeout } = dialog;
      this.deadlines.set(key, Date.now() + timeout);
      setTimeout(() => {
        if (this.view.ui.get(key) === record) { this.view.ui.delete(key); this.deadlines.delete(key); }
      }, timeout).unref();
    }
    if (this.ready) this.wire?.send({ record });
  }
  attach(wire: Wire) {
    this.wire?.destroy(); this.wire = wire;
    wire.once('close', () => { if (this.wire === wire) this.wire = undefined; });
    if (this.ready) this.snapshot(wire);
  }
  private snapshot(wire: Wire) {
    const ui: [string, PiRecord][] = [];
    for (const [key, record] of this.view.ui) {
      const deadline = this.deadlines.get(key);
      ui.push([key, deadline ? { ...record, timeout: Math.max(1, deadline - Date.now()) } : record]);
    }
    wire.send({ snapshot: { ...this.view, ui, modelKnown: this.modelKnown } });
  }
  receive(wire: Wire, { command, id }: ToPi) {
    if (this.wire !== wire) return;
    if (id === undefined) {
      if (command.type === 'extension_ui_response') {
        const key = `dialog ${command.id}`;
        this.view.ui.delete(key); this.deadlines.delete(key);
      }
      this.pi.send(command);
      return;
    }
    if (command.type === 'prompt') delete this.view.state.unused;
    const complete = command.type === 'prompt' && typeof command.message === 'string' && command.message.trim() === '/complete';
    if (complete) this.view.state.completing = true;
    if (typeof command.type === 'string' && MODEL_COMMANDS.has(command.type)) {
      this.modelKnown = false;
      delete this.view.state.model;
    }
    void this.pi.request(command).then(data => {
      if (command.type === 'get_state') this.applyState(data);
      wire.send({ id, data });
    }, error => wire.send({ id, error: reason(error) })).finally(() => {
      if (complete) { delete this.view.state.completing; this.wire?.send({ completing: false }); }
    });
  }
}
