import { randomUUID } from 'node:crypto';
import type { Remote } from './remote/remote.ts';
import { remoteHost } from './remote/window-host.ts';
import { savedWindows, saveWindow, suspended } from './window-files.ts';
import { endWindow, loadConfig, profileOwner, type WindowTitleOptions } from 'pi-optchat/files';
import type { Static, TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { methods, type FollowUp, type ModelChoice, type Params, type PiRecord, type Push, type Result, type WindowState } from '../protocol.ts';
import { busy, canComplete, command, conversation, dialogTimeout, disposable } from '../window.ts';
import { FollowUps, queueDirectory, recovered, remoteWindowId, type SavedQueue } from './follow-ups.ts';
import { chosen, chosenFrom, offered } from './models.ts';
import { type PiRpc, reason } from './pi.ts';
import { PERSIST_WINDOWS } from './versions.ts';
import { profileDirectory } from './profiles.ts';
import { MINIMUM_OPTCHAT, older } from './setup.ts';
import { localHost, type LocalOptions, type Target, type Versions, type WindowHost, type WindowSession } from './window-host.ts';
import { windowRequest, windowTool } from './window-tools.ts';
import { opens, project, restore, type Projection } from './window-records.ts';

export interface WindowsOptions extends LocalOptions {
  remote?: Remote;
  announce?(profile: string): Promise<void> | undefined;
  app: string;
  push(push: Push): void;
}
/** What each of `Versions` is called on the page. */
const PARTS = { pi: 'Pi', optchat: 'pi-optchat' } as const satisfies Record<keyof Versions, string>;
interface Opened extends Projection {
  host: WindowHost;
  /** The local Pi session to reopen. Never exposed to a client. */
  sessionFile?: string;
  /** Keep the original binding until Pi confirms this session still belongs to this conversation. */
  reclaim?: { agent: string; fork: boolean };
  followUps: FollowUps;
  /** Direct prompts awaiting Pi acceptance, including the one that is starting Pi. Not slash commands or model lookups. */
  submitting: number;
  settled: number;
  pi?: WindowSession;
  starting?: Promise<WindowSession>;
  /** The versions of Pi and pi-optchat its Pi started on: it keeps that code until it stops, whatever is installed since. */
  loaded?: Versions;
  /** Its Pi is being started again (`restart`). */
  restarting?: Promise<void>;
  /** A connected window on its way out: it starts no Pi, and leaves the list once its Pi has exited. */
  closed?: boolean;
  /** An explicit close under way, shared by concurrent callers. */
  closing?: Promise<void>;
  /** Asked to stop while its start had no Pi yet: that start spawns none. */
  stopping?: boolean;
  /** Who a start under way is for, each as whether it still wants the Pi. A start nobody wants any more spawns none. */
  wanted?: (() => boolean)[];
  /** The model picked for it while it had no Pi: its Pi is given it as it starts, and it is kept until a Pi has taken it. */
  pick?: ModelChoice;
  /** The pick that is being made, which the next one waits for. */
  picking?: Promise<void>;
}
/** What the profile's main chat was last on: pi-optchat keeps it in the profile, and starts the main chat's Pi on it. */
function kept(directory: string) { try { return loadConfig(directory).main; } catch { return undefined; } }
const same = (a?: ModelChoice, b?: ModelChoice) => a?.provider === b?.provider && a?.model === b?.model && a?.thinking === b?.thinking;
const mainId = (profile: string) => `${profile}/main`;
const cancelledComplete = 'Queued Complete was cancelled while disconnected. Check the conversation before trying again.';
const offline = () => new Error('This window is offline. Wait for it to reconnect.');
const isMain = ({ state }: Opened) => state.role === 'main';
/** Pi's answer to `command`, as the protocol promises it. */
function answered<S extends TSchema>(command: string, schema: S, data: unknown): Static<S> {
  if (!Value.Check(schema, data)) throw new Error(`Pi's answer to ${command} is not one this app knows. Update Pi or the app.`);
  return data;
}

/** The windows: one Pi in RPC mode each, started on a window's first prompt and kept when clients come and go. Pi and pi-optchat do
 * all the work; this only starts and stops them, passes commands in, and pushes out what Pi writes. */
export class Windows {
  private readonly windows = new Map<string, Opened>();
  private connected = 0;
  private closing = false;
  private readonly options: WindowsOptions;
  private readonly local: WindowHost;
  private readonly directory: string;
  constructor(options: WindowsOptions) {
    this.options = options;
    this.local = localHost(options);
    this.directory = queueDirectory(options.app, options.home);
    const queues = new Map(Array.from(recovered(this.directory, options.home), item => [item.window, item]));
    for (const { sessionFile, ...state } of savedWindows(this.directory)) {
      if (state.machine || !sessionFile || !state.agent) continue;
      try {
        const dir = profileDirectory(options.home, state.profile);
        // A crash can land between Pi accepting /complete and the app hearing its new role.
        if (!suspended(dir, state.agent)) {
          saveWindow(this.directory, { ...state, status: 'closed' });
          continue;
        }
        this.connected = Math.max(this.connected, Number(state.id.split('/')[1]));
        const original = state.cwd;
        state.cwd = this.local.directory(original, true);
        state.status = 'stopped';
        const opened = this.remember(state, this.local, queues.get(state.id));
        opened.reclaim = { agent: state.agent, fork: original !== state.cwd };
        opened.sessionFile = sessionFile;
        opened.initialTitle = 'done';
        queues.delete(state.id);
      } catch (error) { console.warn(`Cannot restore ${state.id}: ${reason(error)}`); }
    }
    for (const saved of queues.values()) {
      const [profile, number] = saved.window.split('/');
      const main = number === 'main';
      // Only local connected windows have numeric keys. Never restore a host's queue on this machine.
      if (!main && !/^[1-9][0-9]*$/.test(number)) continue;
      if (!main) this.connected = Math.max(this.connected, Number(number));
      const cwd = this.local.directory(saved.cwd, true);
      this.remember({ id: saved.window, profile, role: main ? 'main' : 'connected', cwd, status: 'stopped', seq: 0,
        ...!main && { name: 'Recovered queue' } }, this.local, saved);
    }
  }
  private remember(state: WindowState, host: WindowHost, saved?: SavedQueue) {
    const followUps = new FollowUps(this.directory, state, () => this.options.push({ push: 'window', window: { ...state } }), saved);
    const opened: Opened = { state, host, followUps, submitting: 0, settled: 0, records: [], dropped: state.seq, ui: new Map() };
    this.windows.set(state.id, opened);
    return opened;
  }

  /** Start only once the server is listening. Restored conversations may have reports waiting in their owner. */
  restoreLocal() {
    for (const opened of this.windows.values()) if (opened.sessionFile) {
      void this.started(opened).catch(error => {
        if (this.closing || opened.closed) return;
        opened.state.error = reason(error);
        this.changed(opened);
      });
    }
  }
  /** Run after machine configuration, before the first client. A never-used window still needs no SSH. */
  restoreRemote() {
    const { remote, home, grace } = this.options;
    if (!remote) return;
    const queues = new Map(Array.from(recovered(this.directory, home, 'remote'), item => [item.window, item]));
    for (const { sessionFile: _, ...state } of savedWindows(this.directory)) {
      if (!state.machine || this.windows.has(state.id)) continue;
      try {
        profileDirectory(home, state.profile);
        const saved = queues.get(state.id), attach = state.status !== 'stopped' || !!state.offline || !!saved || !!state.persistent && !!conversation(state);
        const host = remoteHost(remote, state.profile, state.machine, state.id.split('/')[1], grace, state.cwd, attach || !!state.agent);
        state.status = 'stopped';
        const opened = this.remember(state, host, saved);
        if (attach) {
          state.offline = true;
          opened.followUps.pauseForReconnect();
          void this.started(opened).catch(() => { /* The window shows the error. */ });
        } else {
          opened.pick = state.model;
          // An older binding has no unused flag. Without an attachment or agent it never joined a conversation.
          if (!state.agent) state.unused = true;
        }
      } catch (error) { console.warn(`Cannot restore ${state.id}: ${reason(error)}`); }
    }
  }
  list(): Result<'windows'> { return { windows: [...this.windows.values()].map(w => w.state) }; }
  /** A prompt waiting for Pi discovery is already work, even though the window stays stopped until Pi is spawned.
   * Only a main Pi we actually started can have agents and an import of ours. */
  activity() {
    const active: WindowState[] = [], owners: string[] = [];
    for (const opened of this.windows.values()) {
      if (opened.host.machine !== undefined) continue;
      if (opened.starting || opened.submitting || opened.followUps.active || busy(opened.state)) active.push(opened.state);
      if (opened.pi && isMain(opened)) owners.push(opened.state.profile);
    }
    return { active, owners };
  }
  async open({ profile, role = 'main', cwd, machine, replace }: Params<'open'>, target?: Target): Promise<Result<'open'>> {
    const previous = replace === undefined ? undefined : this.get(replace);
    if (previous && (role !== 'connected' || previous.state.profile !== profile || !previous.state.unused || previous.closed
      || previous.starting || previous.submitting || previous.state.offline || previous.state.completed || busy(previous.state))) throw new Error('Only an unused connected window can change destination.');
    if (machine !== undefined) {
      if (role !== 'connected' || !this.options.remote) throw new Error('Only connected windows can run remotely.');
      const key = `w-${randomUUID()}`;
      target = { key, host: remoteHost(this.options.remote, profile, machine, key, this.options.grace, cwd) };
    }
    // Local numbers and remote session keys aren't interchangeable. Validate the destination before
    // retiring the old binding; slash completion alone may already have started a Pi there.
    const opened = this.window(profile, role, cwd, target, previous?.state);
    if (previous) {
      try { await this.close({ window: previous.state.id }, opened.state.id); }
      catch (error) { await this.close({ window: opened.state.id }); throw error; }
    }
    if (isMain(opened)) await this.look(opened);
    return { window: opened.state };
  }
  /** Numeric app IDs are reusable after restart; a card must never open a different tab. */
  linkEmpty(id: string) {
    const opened = this.get(id);
    opened.state.emptyRef = randomUUID();
    this.changed(opened);
    return opened.state.emptyRef;
  }
  async prompt({ window, text, images, whenBusy = 'steer' }: Params<'prompt'>): Promise<Result<'prompt'>> {
    const opened = this.get(window);
    if (opened.closed) throw new Error('This window was closed.');
    // An intentionally sleeping connection is not offline. Wake it *before* dispatch: only a message
    // known not to have crossed the wire can become an automatic follow-up.
    if (!opened.state.offline && !opened.starting && opened.pi?.wake) {
      try { await opened.pi.wake(); } catch (error) { if (!opened.state.offline) throw error; }
      if (opened.closed) throw new Error('This window was closed.');
    }
    if (opened.state.offline) {
      if (command(text) || opened.state.completing || !opened.state.agent || opened.state.completed) throw offline();
      this.cancelCompletion(opened);
      opened.followUps.add({ text, images });
      return { disposition: 'queued' };
    }
    if (command(text) || opened.state.completing) return this.submit(opened, { text, images }, whenBusy);
    this.cancelCompletion(opened);
    const { followUps } = opened;
    if (whenBusy === 'followUp' && (opened.submitting || opened.state.status === 'running' || followUps.pending)) {
      followUps.add({ text, images });
      return { disposition: 'queued' };
    }
    const before = opened.settled, resume = followUps.onNewPrompt();
    opened.submitting++;
    try {
      const answer = await this.submit(opened, { text, images }, whenBusy);
      if (answer.disposition === 'started') resume();
      if (answer.disposition === 'handled') followUps.pause('Pi did not accept the message.');
      return answer;
    } catch (error) {
      followUps.pause('Pi did not accept the message.');
      throw error;
    } finally {
      opened.submitting--;
      if (opened.settled !== before) this.flush(opened);
    }
  }
  private async readyForPrompt(opened: Opened) {
    if (opened.restarting) await opened.restarting.catch(() => {}); // For the Pi it is started again as, not the one that is stopping.
    if (opened.closed) throw new Error('This window was closed.');
    const pi = await this.started(opened);
    if (opened.closed || opened.pi !== pi) throw new Error('This window was closed.');
    return pi;
  }
  private async dispatch(opened: Opened, pi: WindowSession, { text, images }: FollowUp, whenBusy: 'followUp' | 'steer'): Promise<Result<'prompt'>> {
    // It would steer the agent while it writes its handoff, and be part of neither conversation.
    if (opened.state.completing) {
      if (text.trim() === '/complete') return { disposition: 'handled' }; // Asked again: the one under way answers for both.
      throw new Error('This conversation is being handed to the main chat. Send your message once it is.');
    }
    // Always with a queueing behaviour, as T3 Code sends it: Pi then starts a run or queues the message, whichever is true by
    // the time it arrives, and a run that began meanwhile (a subagent's report) cannot make it fail.
    const send = () => {
      const { profile, machine } = opened.state;
      if (opened.state.unused) { delete opened.state.unused; delete opened.state.emptyRef; this.changed(opened); }
      if (machine && !command(text)) this.options.remote?.useMemory(profile, machine);
      return pi.request({ type: 'prompt', message: text, ...images?.length && { images }, streamingBehavior: whenBusy });
    };
    // pi-optchat's command, typed as a message, is Complete all the same.
    if (text.trim() === '/complete') this.checkQueue(opened);
    return answered('prompt', methods.prompt.result, await (text.trim() === '/complete' ? this.handingOff(opened, send, { disposition: 'handled' }) : send()));
  }
  private async submit(opened: Opened, message: FollowUp, whenBusy: 'followUp' | 'steer'): Promise<Result<'prompt'>> {
    return this.dispatch(opened, await this.readyForPrompt(opened), message, whenBusy);
  }
  editQueued({ window, id }: Params<'editQueued'>, client: object) { return this.get(window).followUps.editQueued(id, client); }
  disconnected(client: object) { for (const opened of this.windows.values()) opened.followUps.disconnected(client); }
  finishEdit({ window, id, message }: Params<'finishEdit'>, client: object) {
    const opened = this.get(window);
    opened.followUps.finishEdit(id, client, message);
    this.flush(opened);
    return {};
  }
  async queueAction(params: Params<'queueAction'>) {
    const opened = this.get(params.window);
    if (opened.state.offline && params.action !== 'remove') throw offline();
    if (params.action === 'send') await this.deliver(opened, params.id, 'steer');
    else {
      if (params.action === 'remove') opened.followUps.remove(params.id);
      else opened.followUps.resume();
      this.flush(opened);
    }
    return {};
  }
  /** Start at most one follow-up per successful settlement. A report can start a turn first; in that case Pi owns
   * this one as a native follow-up. Even a run which settles before its RPC answer must wake the next item. */
  private flush(opened: Opened) {
    const { state, followUps } = opened;
    if (this.closing || opened.closed || opened.stopping || state.offline || (opened.pi?.online === false && !opened.pi.wake) || opened.submitting || state.completing || state.completed || state.status === 'running') return;
    if (followUps.next) void this.deliver(opened, followUps.next.id, 'followUp').catch(() => { /* The queue shows why it paused. */ });
  }
  private async deliver(opened: Opened, id: string, behavior: 'steer' | 'followUp') {
    const before = opened.settled;
    let pi: WindowSession;
    await opened.followUps.deliver(id, async message => {
      const answer = await this.dispatch(opened, pi, message, behavior);
      if (answer.disposition === 'handled') throw new Error('Pi did not start a turn.');
    }, {
      auto: behavior === 'followUp',
      prepare: async () => {
        pi = await this.readyForPrompt(opened);
        // An intentionally sleeping host can wake with a different conversation. Check after replay.
        await pi.wake?.();
        if (opened.closed || opened.pi !== pi) throw new Error('The window closed before the message could be sent.');
        if (!pi.online) { opened.followUps.pauseForReconnect(); throw new Error('Waiting for reconnect.'); }
        if (opened.state.completing) throw new Error('This conversation is being handed to the main chat. Send your message once it is.');
      },
    });
    if (opened.settled !== before) this.flush(opened);
  }
  private async native(opened: Opened): Promise<Result<'abort'>> {
    // clear_queue also clears extension messages. Leave those alone when Pi has no user input to return.
    // A steer can already be in the pipe before its queue_update comes back.
    const inFlight = opened.state.status === 'running' && (opened.submitting || opened.state.queue?.sending);
    if (opened.state.offline || !opened.native && !inFlight) return { steering: [], followUp: [] };
    return answered('clear_queue', methods.abort.result, await this.running(opened.state.id).request({ type: 'clear_queue' }));
  }
  async dequeue({ window }: Params<'dequeue'>): Promise<Result<'dequeue'>> {
    const opened = this.get(window);
    const { items, native } = await opened.followUps.takeBack(() => this.native(opened));
    this.flush(opened);
    const images = items.flatMap(item => item.images ?? []);
    return { steering: native.steering, followUp: [...native.followUp, ...items.map(item => item.text)], ...images.length && { images } };
  }
  async abort({ window }: Params<'abort'>): Promise<Result<'abort'>> {
    const opened = this.get(window), pi = this.running(window);
    this.cancelCompletion(opened);
    opened.followUps.pause('Stopped.', true);
    const queued = await this.native(opened);
    await pi.request({ type: 'abort' });
    return queued;
  }
  private cancelCompletion(opened: Opened) {
    if (!opened.state.completionQueued) return;
    delete opened.state.completionQueued;
    this.changed(opened);
  }
  async complete(params: Params<'complete'>): Promise<Result<'complete'>> {
    await this.requestCompletion(params, 'wait');
    return {};
  }
  /** The tool acknowledges dispatch, not the outcome of a potentially minutes-long handoff. */
  async requestCompletion({ window, action }: Params<'complete'>, mode: 'wait' | 'start') {
    const opened = this.get(window);
    if (opened.state.offline) throw offline();
    if (action === 'cancel') { this.cancelCompletion(opened); return; }
    // Waking an idle host can replay another run or even a different conversation. Decide
    // whether to queue only after that replay; never force the run a tool could not see.
    if (opened.pi?.wake && (action || opened.state.status === 'idle')) {
      const { agent } = opened.state;
      await opened.pi.wake();
      if (opened.state.agent !== agent) throw new Error('The connected conversation changed. Check it before completing.');
    }
    // Two pages asking to queue are not a force click. A stale force click after cancellation does nothing.
    if (opened.state.completing || (action === 'force' && !opened.state.completionQueued)) return;
    if (!canComplete(opened.state)) throw new Error('Complete hands a connected conversation to the main chat. This window has none to hand off.');
    this.checkQueue(opened);
    if (!action && opened.state.status === 'running') {
      opened.state.completionQueued = true;
      this.changed(opened);
      return 'queued';
    }
    const pi = this.running(window);
    const handoff = this.handingOff(opened, () => pi.request({ type: 'prompt', message: '/complete' }), undefined);
    if (mode === 'wait') await handoff;
    else this.watchHandoff(opened, handoff);
    return 'started';
  }
  private watchHandoff({ state }: Opened, handoff: Promise<unknown>) {
    void handoff.catch(error => {
      if (!this.closing) this.options.push({ push: 'window', window: { ...state }, error: `Could not hand off: ${reason(error)}` });
    });
  }
  /** Retire bindings before their destination goes away. Check the entire set before stopping a single Pi. */
  async release(machine: string, profiles: string[], requireStop = false) {
    const affected = [...this.windows.values()].filter(({ state }) => state.machine === machine && profiles.includes(state.profile));
    const safe = (w: Opened) => disposable(w.state) && !w.starting && !w.submitting && !w.native && !w.followUps.active;
    const blocked = affected.filter(w => !safe(w));
    if (blocked.length) {
      const names = blocked.map(({ state: w }) => `${w.name ?? w.title ?? w.agent ?? w.id} (${w.profile})`);
      throw new Error(`Close ${names.join(', ')} on ${machine} first.`);
    }
    const offlineHint = () => new Error(`Reconnect to ${machine} to close its windows and delete the offline copies, or choose “Remove only”.`);
    if (requireStop && affected.some(w => w.state.offline)) throw offlineHint();
    const results = await Promise.allSettled(affected.map(async opened => {
      const { state } = opened, window = state.id;
      try { await this.close({ window, forget: state.offline || undefined }); }
      catch (error) {
        // A sleeping connection may only discover that the host is gone when asked to stop.
        if (requireStop && (state.offline || state.closeFailed)) throw offlineHint();
        if (requireStop || !safe(opened) || !(state.offline || state.closeFailed)) throw error;
        await this.close({ window, forget: true });
      }
    }));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
  async close({ window, forget }: Params<'close'>, replacement?: string): Promise<Result<'close'>> {
    const opened = this.get(window);
    // Never turn a stale confirmation into a stop if the connection came back.
    if (forget && !(opened.state.machine && (opened.state.offline || opened.state.closeFailed))) throw new Error('Only an offline remote window can be forgotten.');
    if (!forget && opened.state.offline) throw offline();
    if (!isMain(opened) && opened.followUps.pending) throw new Error('Send or remove the queued messages before closing this window.');
    await (opened.closing ??= (async () => {
      if (!isMain(opened)) opened.closed = true;
      if (opened.starting && !opened.pi) opened.stopping = true;
      try {
        if (forget) await this.end(opened, 'detach');
        else if (opened.host.machine !== undefined && !opened.pi) {
          // Another host can have a Pi even without an attachment here.
          if (!opened.host.stop) throw new Error(`Cannot confirm that ${window} stopped.`);
          await opened.host.stop(window.split('/')[1], this.options.grace, conversation(opened.state));
        } else {
          if (opened.pi || isMain(opened)) await this.end(opened, 'stop');
          const { profile } = opened.state, agent = conversation(opened.state);
          if (opened.sessionFile && agent) {
            const directory = profileDirectory(this.options.home, profile);
            if (suspended(directory, agent)) await this.endLocal(profile, directory, agent);
          }
        }
      } catch (error) {
        if (!isMain(opened)) delete opened.closed;
        // A stopped window has no connection listener. Offer Forget without making the
        // composer queue messages for a reconnect that isn't coming.
        if (!opened.pi && opened.state.machine) {
          opened.state.closeFailed = true;
          this.changed(opened);
        }
        throw error;
      }
      if (opened.closed && this.windows.delete(window)) { opened.state.status = 'closed'; this.changed(opened, undefined, replacement); }
    })().finally(() => { opened.closing = undefined; }));
    return {};
  }
  private async endLocal(profile: string, directory: string, agent: string) {
    await this.owned(profile);
    const main = this.get(mainId(profile));
    // A downgrade, or a still-running older Main after an upgrade. Older owners end on disconnect.
    if (!main.state.outside && main.loaded?.optchat && older(main.loaded.optchat, PERSIST_WINDOWS)) return;
    try { await endWindow(directory, agent); }
    catch (error) {
      // An external Pi has no known version. Its only answer to an unknown action is to hang up.
      if (!main.state.outside || reason(error) !== 'Connection to the original Pi window was lost') throw error;
    }
  }
  rename({ window, name }: Params<'rename'>): Result<'rename'> {
    const opened = this.get(window), { state } = opened, named = name.trim();
    if (isMain(opened)) throw new Error('The main chat keeps its name.');
    delete opened.generation; delete state.titling;
    if (named) state.name = named; else delete state.name;
    this.changed(opened);
    return {};
  }
  async regenerateTitle({ window }: Params<'regenerateTitle'>, refresh: (profile: string) => Promise<void>): Promise<Result<'regenerateTitle'>> {
    const opened = this.get(window), { state } = opened;
    if (opened.state.offline) throw offline();
    await this.generate(opened, { mode: 'regenerate', previousTitle: state.name ?? state.title }, refresh);
    return {};
  }
  private async generate(opened: Opened, options: WindowTitleOptions, refresh?: (profile: string) => Promise<void>) {
    const { state } = opened, { agent, profile } = state;
    // Looking up slash commands starts Pi and gives it an id before the first message.
    if (!agent || !opened.initialTitle) throw new Error('There is no connected conversation to name yet.');
    if (opened.generation) throw new Error('Already generating a title for this conversation.');
    const generation = opened.generation = Symbol();
    const current = () => opened.generation === generation && !opened.closed;
    state.titling = true; this.changed(opened);
    try {
      // The owner can name a completed conversation even after the window's own Pi has exited.
      if (opened.host.machine === undefined && options.mode === 'regenerate') { await this.owned(profile); await refresh?.(profile); }
      if (!current()) return;
      const title = await opened.host.title(profile, agent, options);
      if (!title) throw new Error('Could not generate a title from this conversation.');
      if (current()) {
        state.title = title;
        if (options.mode === 'regenerate') delete state.name;
      }
    } catch (error) {
      if (options.mode === 'regenerate' && current()) throw error;
    } finally {
      if (current()) {
        delete opened.generation; delete state.titling; this.changed(opened);
      }
    }
  }
  records({ window, after = 0 }: Params<'records'>): Result<'records'> {
    const { state, records, dropped, ui } = this.get(window);
    return { seq: state.seq, records: records.filter(r => r.seq > after), complete: after >= dropped, ui: [...ui.values()] };
  }
  async command({ window, command }: Params<'command'>): Promise<Result<'command'>> {
    if (command.type === 'extension_ui_response') throw new Error('Pi does not answer an extension_ui_response. Send it with `answer`.');
    if (['prompt', 'steer', 'follow_up'].includes(command.type)) throw new Error('Send a message with `prompt`, which knows when a window takes one.');
    return { data: await this.running(window).request(command) };
  }
  async commands({ window }: Params<'commands'>): Promise<Result<'commands'>> {
    if (this.get(window).state.offline) throw offline();
    return answered('get_commands', methods.commands.result, await (await this.started(this.get(window))).request({ type: 'get_commands' }));
  }
  async models({ window }: Params<'models'>): Promise<Result<'models'>> {
    const opened = this.get(window);
    if (opened.state.offline) throw offline();
    await opened.restarting?.catch(() => {});
    const { pi } = opened;
    return pi ? { models: await offered(pi) } : opened.host.catalog();
  }
  async setModel({ window, model }: Params<'setModel'>): Promise<Result<'setModel'>> {
    const opened = this.get(window), { state } = opened;
    if (state.offline) throw offline();
    // One pick at a time. A model and its level are two commands to Pi, which takes the next command while it still sets a
    // model: two picks at once could leave it on the model of one with the level of the other.
    const picking = (opened.picking ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (state.outside) throw new Error('This chat is running outside the app. Its model is picked there.');
      // A Pi that is starting is waited for, so the pick it starts with (`start`) is made before this one too.
      const pi = await (opened.starting ?? opened.pi);
      if (pi) await this.choose(opened, pi, model); else state.model = opened.pick = model;
      this.changed(opened);
    });
    opened.picking = picking;
    await picking;
    return {};
  }
  answer({ window, ...response }: Params<'answer'>): Result<'answer'> {
    this.running(window).send({ type: 'extension_ui_response', ...response });
    this.get(window).ui.delete(`dialog ${response.id}`);
    return {};
  }
  /** A Pi has the profile open once this answers: one outside the app, or else the main window's, started if it has none. A
   * profile's agents live in that Pi, and are reached through it. */
  async owned(profile: string) {
    const main = this.window(profile);
    await main.restarting?.catch(() => {});
    await this.look(main);
    if (this.closing) throw new Error('The server is closing.');
    if (!main.state.outside) await this.started(main);
  }
  /** Starts the profile's main chat's Pi again, so that it runs the Pi and pi-optchat installed now. What it was doing stops, as it
   * does when the app quits: the chat is in the profile's memory, and the new Pi reads it from there. */
  restart(profile: string) {
    const main = this.window(profile);
    if (main.state.outside) throw new Error('This chat is running outside the app: start that Pi again where it runs.');
    // What asks for its Pi meanwhile waits for the new one (`restarting`), so the new one is started here, not through `owned`.
    return main.restarting ??= (async () => { await this.end(main, 'stop'); await this.look(main); if (!main.state.outside) await this.started(main); })().finally(() => { main.restarting = undefined; });
  }
  /** Keeps the app's Pi on a profile on the Pi and pi-optchat that are installed. One that started on an older one of either (an
   * install or a patch update of Pi here, a pull in a checkout of pi-optchat) is started again if it
   * has nothing to do: no window of the profile is starting, in a run or completing a handoff, and `idle` says nothing else
   * is at work in it (its agents, a background handoff, an import). A Pi at work is never stopped unasked: it is marked
   * `stale`, and the page offers to start it again. */
  async current(profile: string, idle: () => Promise<boolean>) {
    const main = this.windows.get(mainId(profile));
    if (main?.restarting) return main.restarting;
    const loaded = main?.pi && !main.starting ? main.loaded : undefined, now = loaded && await this.options.versions();
    const part = now && (['pi', 'optchat'] as const).find(part => { const was = loaded[part], is = now[part]; return was !== undefined && is !== undefined && older(was, is); });
    if (!main || !part) return;
    const installed = `${PARTS[part]} ${now[part]}`;
    // At work is looked at last, after what is asked, so nothing can start in between and be stopped by the restart.
    if (await idle() && !this.activity().active.some(window => window.profile === profile)) return this.restart(profile);
    if (main.state.stale !== installed) { main.state.stale = installed; this.changed(main); }
  }
  /** Detach connected windows first so the owner can suspend them (or finish an ongoing handoff). */
  async shutdown() {
    this.closing = true;
    // A connected window without a Pi may itself be waiting for a silent owner to start. Stop those together.
    const { first = [], rest = [] } = Object.groupBy(this.windows.values(), opened => !isMain(opened) && opened.pi ? 'first' : 'rest');
    // A lost host must neither strand local owners nor let them exit before the last local handoff.
    await Promise.allSettled(first.map(opened => this.end(opened, 'detach')));
    await Promise.allSettled(rest.map(opened => this.end(opened, 'detach')));
  }

  private checkQueue(opened: Opened) {
    if (opened.followUps.pending) throw new Error('Send or remove the queued messages before completing this window.');
  }
  /** Sends pi-optchat's `/complete`. Until Pi has answered it, the window takes no other message, and says it is `completing`.
   * One closed while it waited fails for that, which says nothing new: it answers `closed` instead. */
  private async handingOff<T, C>(opened: Opened, send: () => Promise<T>, closed: C) {
    delete opened.state.completionQueued;
    opened.state.completing = true; this.changed(opened);
    try { return await send(); } catch (error) { if (opened.closed) return closed; throw error; } finally { delete opened.state.completing; this.changed(opened); }
  }
  /** The profile's main window, made the first time it is asked for, or a new connected window. */
  private window(profile: string, role: WindowState['role'] = 'main', cwd?: string, target?: Target, previous?: WindowState) {
    if (this.closing) throw new Error('The server is closing.');
    profileDirectory(this.options.home, profile);
    const id = role === 'main' ? mainId(profile) : `${profile}/${target?.key ?? ++this.connected}`;
    if (target && (!target.host.machine || !remoteWindowId.test(id))) throw new Error('Expected a distinct connected window key.');
    const host = target?.host ?? this.local;
    let opened = this.windows.get(id);
    if (opened && opened.host !== host) throw new Error(`Window ${id} belongs to a different host.`);
    if (!opened) {
      opened = this.remember({ id, profile, role, cwd: host.directory(cwd), status: 'stopped', seq: 0, ...target && { machine: host.machine } }, host);
      if (role === 'connected') opened.state.unused = true;
      if (previous?.emptyRef) opened.state.emptyRef = previous.emptyRef;
      if (previous?.name) opened.state.name = previous.name;
      if (previous?.model && previous.machine === host.machine) opened.pick = opened.state.model = previous.model;
      this.changed(opened);
    }
    return opened;
  }

  /** Whether a Pi outside the app holds a main window's profile, as it is now: one in a terminal, which the app never joins
   * unasked. It is looked at when the window is opened (which is what the page's "Check again" does) and before a Pi starts
   * on the profile, and at no other time. */
  private async look(main: Opened) {
    const { state } = main, directory = profileDirectory(this.options.home, state.profile);
    if (main.pi || this.closing) return; // The app's own Pi holds it, or soon will.
    // A holder that does not say who it is still holds the profile.
    const outside = await profileOwner(directory).then(owner => owner && { pid: owner.pid, host: owner.host, cwd: owner.cwd }, () => 'unknown' as const);
    if (main.pi || this.closing) return;
    // The model is looked at with it: a Pi in a terminal changes the one the profile keeps, and the page says which it is.
    // A model picked here before that Pi came is not what that chat runs on: it waits for a Pi of the app's.
    const before = state.outside, model = (outside ? undefined : main.pick) ?? kept(directory) ?? state.model;
    if (same(model, state.model) && (outside === before || typeof outside === 'object' && typeof before === 'object' && outside.pid === before.pid && outside.host === before.host && outside.cwd === before.cwd)) return;
    if (outside) state.outside = outside; else delete state.outside;
    state.model = model;
    this.changed(main);
  }
  private get(id: string) {
    const opened = this.windows.get(id);
    if (!opened) throw new Error(`No window ${id}.`);
    return opened;
  }
  private running(id: string) {
    const { pi, state } = this.get(id);
    if (state.offline) throw offline();
    if (!pi) throw new Error(`${id} has no Pi running: it starts on its first prompt.`);
    return pi;
  }
  private changed({ state, sessionFile, reclaim }: Opened, error?: string, replacement?: string) {
    if (sessionFile && (!reclaim || state.status === 'closed') || state.machine && this.options.remote) saveWindow(this.directory, state, sessionFile);
    this.options.push({ push: 'window', window: { ...state }, ...replacement && { replacement }, ...error && { error } });
  }
  /** The window's Pi, started first if it has none; a start under way is shared. `wanted`: whether the one that asks still
   * wants the Pi, which a start asks before it spawns one: a connected window that was closed no longer wants the main
   * window's. */
  private started(opened: Opened, wanted = () => true) {
    if (opened.pi && !opened.starting) return Promise.resolve(opened.pi);
    (opened.wanted ??= []).push(wanted);
    return opened.starting ??= this.start(opened).finally(() => { opened.starting = undefined; opened.stopping = false; opened.wanted = undefined; });
  }
  private async start(opened: Opened) {
    const { state, host } = opened, joins = !isMain(opened), restoring = state.offline;
    // The first Pi on a profile owns it and a connected window is a later one, so the main window's Pi goes first. On a profile
    // a Pi outside the app holds, that one is the owner: a connected window joins it, and the main window does not start.
    // A window closed while its start was finding something out starts nothing: not its own Pi, and not the main window's,
    // whose start is for this window and spawns no Pi either once nobody else waits for it. A Pi that is spawned stays.
    const gone = () => this.closing || opened.closed === true || opened.stopping === true;
    const closed = () => { if (gone() || !opened.wanted?.some(wants => wants())) throw new Error(`${state.id} was closed before it started.`); };
    if (host.machine === undefined) {
      const main = this.window(state.profile);
      await this.look(main);
      closed();
      if (joins && !main.state.outside) await this.started(main, () => !gone()).catch(error => { closed(); throw error; });
      if (!joins && state.outside) throw new Error('This chat is running outside the app.');
    }
    const prepared = await host.prepare(state, opened.sessionFile, opened.reclaim?.fork);
    closed();
    const synced = () => {
      if (opened.pi !== pi || !pi.online) return;
      if (opened.followUps.onReconnected()) {
        delete state.offline; delete state.error;
        this.changed(opened);
      }
      if (state.status === 'idle') this.flush(opened);
    };
    let snapshotModel: ModelChoice | undefined, snapshotModelKnown = false;
    const pi: WindowSession = prepared.start({
      offline: () => {
        if (opened.pi !== pi || state.offline) return;
        state.offline = true;
        opened.followUps.pauseForReconnect();
        this.changed(opened);
      },
      completing: active => {
        if (opened.pi !== pi || !!state.completing === active) return;
        state.completing = active || undefined; this.changed(opened);
      },
      snapshot: view => {
        if (opened.pi !== pi) return;
        snapshotModel = view.state.model;
        snapshotModelKnown = view.modelKnown === true;
        restore(opened, view);
        if (!opened.starting && view.modelKnown !== undefined) {
          if (view.state.model) state.model = view.state.model; else delete state.model;
        }
        opened.followUps.refresh(view.failed ? 'The last run failed.' : undefined);
        const cancelled = state.completionQueued && state.status !== 'running';
        if (cancelled) delete state.completionQueued;
        for (const [key, record] of opened.ui) {
          const timeout = dialogTimeout(record.timeout);
          if (key.startsWith('dialog ') && timeout) setTimeout(() => { if (opened.ui.get(key) === record) opened.ui.delete(key); }, timeout).unref();
        }
        this.changed(opened, cancelled ? cancelledComplete : undefined);
      },
      record: record => { if (opened.pi === pi) this.record(opened, record, 'live'); },
      replay: (records, conversation) => {
        if (opened.pi !== pi) return;
        for (const record of records) this.record(opened, record, 'replay');
        if (conversation && state.agent === conversation) opened.initialTitle = 'done';
      },
      synced: () => {
        // The initial replay can finish during get_state. Wait for a successful attachment before delivery.
        if (opened.starting) void opened.starting.then(synced, () => {});
        else synced();
      },
      exited: error => this.exited(opened, pi, error),
    });
    Object.assign(opened, { pi, loaded: prepared.loaded, records: [], dropped: state.seq, fault: undefined });
    opened.ui.clear();
    state.status = 'starting'; delete state.error; delete state.closeFailed; this.changed(opened);
    const before = state.model;
    const attached = () => {
      if (opened.closed || opened.pi !== pi) throw new Error(`${state.id} was closed while starting.`);
    };
    try {
      // Pi answers once its extensions have started the session, so by now pi-optchat has the profile or has said why not.
      // Without its profile it takes every prompt and answers nothing, so such a Pi is stopped, not left looking idle.
      // A remote host runs get_state inside the daemon before sending the initial snapshot, avoiding an extra SSH round trip.
      const local = pi.wake ? await pi.wake() : await pi.request({ type: 'get_state' });
      const initial = pi.wake ? { known: snapshotModelKnown, model: snapshotModel } : { known: true, model: chosenFrom(local) };
      attached();
      if (!opens(opened)) throw new Error(opened.fault ?? `pi-optchat did not open the profile. Is pi-optchat ${MINIMUM_OPTCHAT} or newer installed in this Pi? (pi install npm:pi-optchat)`);
      if (prepared.persistent) {
        // Only Pi can see a handoff marker written just before a crash or while the owner was offline.
        if (opened.reclaim && (state.agent !== opened.reclaim.agent || state.completed)) {
          await this.retire(opened, pi);
          throw new Error('The saved conversation ended. Resume starts a new conversation.');
        }
        if (!local || typeof local !== 'object' || !('sessionFile' in local) || typeof local.sessionFile !== 'string') throw new Error('This Pi did not provide a session file.');
        opened.sessionFile = local.sessionFile;
        if (opened.reclaim) {
          delete opened.reclaim;
          saveWindow(this.directory, state, opened.sessionFile);
        }
      }
      if (!joins) await this.options.announce?.(state.profile);
      attached();
      // The model picked before it ran. A Pi that cannot take it does not start, and says why; the pick is kept, so that the
      // next message does not go to another model unasked.
      await this.choose(opened, pi, opened.pick, initial);
      attached();
      opened.pick = undefined;
    } catch (error) {
      opened.fault = reason(error);
      // Keep a restored window subscribed for its snapshot and queue. A fresh start must instead
      // go through choose() on retry: a background snapshot alone would skip the user's pick.
      if (opened.pi === pi && restoring && !gone()) {
        state.status = 'stopped'; state.error = opened.fault;
        this.changed(opened);
        throw error;
      }
      // Preserve the attach error even if the link fails during cleanup. A replay may already have
      // put the window into a run; reset it just as on Pi exit, even if detach never reports one.
      if (opened.pi === pi) {
        try { await pi.detach(); } catch { /* The original error explains why we could not attach. */ }
      }
      this.exited(opened, pi, opened.fault);
      if (!joins) await this.look(opened);
      throw error;
    }
    if (state.status === 'starting') { state.status = 'idle'; this.changed(opened); }
    else if (!same(before, state.model)) this.changed(opened);
    return pi;
  }
  /** A fresh ID is not a continuation. Drop the retired binding, but keep any recovered queue paused. */
  private async retire(opened: Opened, pi: WindowSession) {
    const { state, followUps } = opened;
    await pi.detach();
    this.exited(opened, pi);
    saveWindow(this.directory, { ...state, status: 'closed' });
    delete opened.reclaim; delete opened.sessionFile;
    if (followUps.pending) {
      delete state.agent; delete state.completed; delete state.since; delete state.title;
      state.name = 'Recovered queue';
      followUps.pause('Recovered messages. Resume starts a new conversation.');
    } else {
      opened.closed = true;
      this.windows.delete(state.id);
      state.status = 'closed'; this.changed(opened);
    }
  }
  /** Gives a Pi the model `wanted`, if any, and takes its word for what it then runs on. Pi's `set_model` picks a thinking
   * level of its own for the model, so the level is set after it. */
  private async choose(opened: Opened, pi: Pick<PiRpc, 'request'>, wanted?: ModelChoice, current?: { known: boolean; model?: ModelChoice }) {
    const { state } = opened, known = current?.known ? current.model : undefined;
    if (wanted && (isMain(opened) || !current?.known || !same(wanted, known))) {
      if (!current?.known || !known || known.provider !== wanted.provider || known.model !== wanted.model) {
        await pi.request({ type: 'set_model', provider: wanted.provider, modelId: wanted.model });
      }
      await pi.request({ type: 'set_thinking_level', level: wanted.thinking });
      current = undefined;
    }
    if (current?.known) {
      if (current.model) state.model = current.model; else delete state.model;
    } else {
      const model = await chosen(pi);
      if (model) state.model = model; else delete state.model;
    }
  }
  /** Ends this attachment, including one still starting: it need not answer first. */
  private async end(opened: Opened, action: 'stop' | 'detach') {
    // With no Pi yet, a start is still finding out what to run (who holds the profile, which Pi, the main window's Pi for a
    // connected one): it is told to spawn none.
    const { pi } = opened;
    if (pi) {
      if (action === 'stop') await pi.stop();
      else await pi.detach().catch(() => {});
      if (opened.pi === pi) opened.pi = undefined;
    } else if (opened.starting) opened.stopping = true;
    await opened.starting?.catch(() => {});
  }
  private exited(opened: Opened, pi: WindowSession, error?: string) {
    if (opened.pi !== pi) return;
    const { state } = opened, why = state.status === 'starting' ? opened.fault ?? error : error;
    const completed = state.completed === true;
    opened.pi = undefined; opened.ui.clear(); opened.native = false;
    state.status = 'stopped'; delete state.offline; delete state.completionQueued; delete state.stale;
    // A saved session keeps its handoff marker until Pi starts a new conversation.
    if (!opened.sessionFile && !state.persistent && (!state.machine || why)) delete state.completed;
    if (why) state.error = why;
    opened.followUps.onExit(completed);
    this.changed(opened);
  }
  private record(opened: Opened, record: PiRecord, source: 'live' | 'replay') {
    if (windowRequest(record)) {
      // The daemon may replay a dialog after a disconnect. Never perform a side effect twice.
      const pi = opened.pi;
      if (source === 'live' && pi && !this.closing && !opened.closed) {
        void windowTool(this, opened.state, record).catch(error => `Error: ${reason(error)}`).then(value => {
          if (opened.pi === pi && pi.online) pi.send({ type: 'extension_ui_response', id: record.id, value });
        });
      }
      return;
    }
    const { state } = opened, change = project(opened, record);
    const { dialog, settled } = change;
    if (change.changed) opened.followUps.refresh(settled === 'stopped' ? 'Stopped.' : settled === 'failed' ? 'The last run failed.' : undefined);
    this.options.push({ push: 'record', window: state.id, seq: state.seq, record });
    if (dialog) setTimeout(() => {
      if (opened.ui.get(dialog.key) === record) opened.ui.delete(dialog.key);
    }, dialog.timeout).unref();
    if (source === 'replay') {
      if (change.changed) this.changed(opened, settled === 'complete' ? cancelledComplete : undefined);
      return;
    }
    if (change.title) void this.generate(opened, { mode: 'initial' }).catch(() => {});
    if (settled) opened.settled++;
    if (settled === 'complete' && !this.closing && !opened.closed) {
      this.watchHandoff(opened, this.complete({ window: state.id }));
      return;
    }
    if (change.changed) this.changed(opened);
    if (settled === 'success') this.flush(opened);
  }
}
