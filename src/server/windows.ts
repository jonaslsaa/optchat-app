import { existsSync } from 'node:fs';
import { generateWindowTitle, loadConfig, profileOwner, type WindowTitleOptions } from 'pi-optchat/files';
import { Type, type Static, type TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { methods, type FollowUp, type ModelChoice, type Params, type PiRecord, type Push, type Result, type WindowState } from '../protocol.ts';
import { busy, canComplete, command } from '../window.ts';
import { FollowUps, queueDirectory, recovered, type SavedQueue } from './follow-ups.ts';
import { chosen, offered } from './models.ts';
import { Pi, type PiRpc, reason } from './pi.ts';
import { hungUp, profileDirectory } from './profiles.ts';
import { MINIMUM_OPTCHAT, older } from './setup.ts';

export interface WindowsOptions {
  home: string;
  app: string;
  /** Where a window's Pi runs unless `open` names a directory. */
  cwd(): string;
  /** The Pi to run, and arguments to give it before `--optchat-profile <name> --mode rpc`. It fails when there is none. */
  pi(): Promise<{ command: string; args: readonly string[] }>;
  /** The versions of Pi and pi-optchat a Pi started now runs, where they are known. */
  versions(): Promise<Versions>;
  /** The models Pi can use and what it runs on by itself, for a window that has no Pi to ask. */
  catalog(): Promise<Result<'models'>>;
  /** How long a Pi asked to stop may take before it is killed, in milliseconds. */
  grace: number;
  push(push: Push): void;
}
interface Versions { pi?: string; optchat?: string }
/** What each of `Versions` is called on the page. */
const PARTS = { pi: 'Pi', optchat: 'pi-optchat' } as const satisfies Record<keyof Versions, string>;
interface Opened {
  followUps: FollowUps;
  native?: boolean;
  failed?: boolean;
  /** Direct prompts awaiting Pi acceptance, including the one that is starting Pi. Not slash commands or model lookups. */
  submitting: number;
  settled: number;
  state: WindowState; pi?: PiRpc; starting?: Promise<PiRpc>;
  /** A conversation gets one automatic attempt, after Pi has saved the user's message. */
  initialTitle?: 'waiting' | 'done';
  /** One request per conversation. Renaming or starting a new conversation invalidates its result. */
  generation?: symbol;
  /** The versions of Pi and pi-optchat its Pi started on: it keeps that code until it stops, whatever is installed since. */
  loaded?: Versions;
  /** Its Pi is being started again (`restart`). */
  restarting?: Promise<void>;
  /** What Pi wrote since the latest run began, less the streaming updates a later record made redundant. */
  records: { seq: number; record: PiRecord }[];
  /** The number of the last record that is no longer kept. */
  dropped: number;
  /** What Pi's extensions show now, by what it is: outside `records`, since a status set at startup still stands runs later. */
  ui: Map<string, PiRecord>;
  /** What an extension said went wrong as the session started: why pi-optchat has no profile, if it has none. */
  fault?: string;
  /** A connected window on its way out: it starts no Pi, and leaves the list once its Pi has exited. */
  closed?: boolean;
  /** Asked to stop while its start had no Pi yet: that start spawns none. */
  stopping?: boolean;
  /** Who a start under way is for, each as whether it still wants the Pi. A start nobody wants any more spawns none. */
  wanted?: (() => boolean)[];
  /** The model picked for it while it had no Pi: its Pi is given it as it starts, and it is kept until a Pi has taken it. */
  pick?: ModelChoice;
  /** The pick that is being made, which the next one waits for. */
  picking?: Promise<void>;
}
/** What the app asks of an agent it starts, on top of what pi-optchat tells it: handed to Pi with its own
 * `--append-system-prompt`, which puts it in the prompt as an `<addendum>`, and pi-optchat leaves that section alone. It
 * reaches the agent of a window the app started, not the agents those start, and not a chat that runs in a terminal.
 * The GitHub list finds an issue or pull request by its address, and an agent left to itself writes "#12". A reply draws a picture
 * on this machine by its path (`safe.ts`), and an agent that is not told so describes it instead. */
export const PROMPT = 'When you first mention a GitHub pull request or issue, give its full link. To show the user an image file (PNG, JPEG, GIF or WebP), write it as a Markdown image with its absolute path, like ![chart](/tmp/chart.png). If the path has spaces, wrap it in angle brackets: ![shot](</Users/me/Desktop/Screen Shot.png>). Images from the web show only as links.';
/** What pi-optchat says a Pi in RPC mode is to its profile: JSON in a `setStatus` with this key (its docs/connected-windows.md),
 * sent as the session starts, so before Pi's first answer; a Pi that has not sent it by then has no profile open. This is the
 * one place that reads it, and it reads only these fields. */
const ROLE_STATUS = 'optchat.role';
const Role = Type.Object({ profile: Type.String(), id: Type.Optional(Type.String()), completed: Type.Optional(Type.Boolean()), after: Type.Optional(Type.Number()) });
/** pi-optchat's role as it stands, or nothing: from another program, or a pi-optchat too old to say. */
function role(status: unknown) {
  try {
    const role: unknown = JSON.parse(String(status));
    return Value.Check(Role, role) ? role : undefined;
  } catch { return undefined; }
}
const opens = ({ ui, state }: Opened) => role(ui.get(`status ${ROLE_STATUS}`)?.statusText)?.profile === state.profile;
const DIALOGS = ['select', 'confirm', 'input', 'editor'];
/** What the profile's main chat was last on: pi-optchat keeps it in the profile, and starts the main chat's Pi on it. */
function kept(directory: string) { try { return loadConfig(directory).main; } catch { return undefined; } }
const same = (a?: ModelChoice, b?: ModelChoice) => a?.provider === b?.provider && a?.model === b?.model && a?.thinking === b?.thinking;
const mainId = (profile: string) => `${profile}/main`;
const isMain = ({ state }: Opened) => state.id === mainId(state.profile);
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
  private readonly directory: string;
  constructor(options: WindowsOptions) {
    this.options = options;
    this.directory = queueDirectory(options.app, options.home);
    for (const saved of recovered(this.directory, options.home)) {
      const [profile, number] = saved.window.split('/');
      const main = number === 'main';
      if (!main) this.connected = Math.max(this.connected, Number(number));
      // A deleted working folder must not strand the main chat. Keep its messages available for take-back.
      const cwd = existsSync(saved.cwd) ? saved.cwd : options.cwd();
      this.remember({ id: saved.window, profile, role: main ? 'main' : 'connected', cwd, status: 'stopped', seq: 0,
        ...!main && { name: 'Recovered queue' } }, saved);
    }
  }
  private remember(state: WindowState, saved?: SavedQueue) {
    const followUps = new FollowUps(this.directory, state, () => this.options.push({ push: 'window', window: { ...state } }), saved);
    const opened: Opened = { state, followUps, submitting: 0, settled: 0, records: [], dropped: state.seq, ui: new Map() };
    this.windows.set(state.id, opened);
    return opened;
  }

  list(): Result<'windows'> { return { windows: [...this.windows.values()].map(w => w.state) }; }
  /** A prompt waiting for Pi discovery is already work, even though the window stays stopped until Pi is spawned.
   * Only a main Pi we actually started can have agents and an import of ours. */
  activity() {
    const active: WindowState[] = [], owners: string[] = [];
    for (const opened of this.windows.values()) {
      if (opened.starting || opened.submitting || opened.followUps.active || busy(opened.state)) active.push(opened.state);
      if (opened.pi && isMain(opened)) owners.push(opened.state.profile);
    }
    return { active, owners };
  }
  async open({ profile, role = 'main', cwd }: Params<'open'>): Promise<Result<'open'>> {
    const opened = this.window(profile, role, cwd);
    if (isMain(opened)) await this.look(opened);
    return { window: opened.state };
  }
  async prompt({ window, text, images, whenBusy = 'steer' }: Params<'prompt'>): Promise<Result<'prompt'>> {
    const opened = this.get(window);
    if (opened.closed) throw new Error('This window was closed.');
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
  private async submit(opened: Opened, { text, images }: FollowUp, whenBusy: 'followUp' | 'steer'): Promise<Result<'prompt'>> {
    await opened.restarting?.catch(() => {}); // For the Pi it is started again as, not the one that is stopping.
    const pi = await this.started(opened);
    // It would steer the agent while it writes its handoff, and be part of neither conversation.
    if (opened.state.completing) {
      if (text.trim() === '/complete') return { disposition: 'handled' }; // Asked again: the one under way answers for both.
      throw new Error('This conversation is being handed to the main chat. Send your message once it is.');
    }
    // Always with a queueing behaviour, as T3 Code sends it: Pi then starts a run or queues the message, whichever is true by
    // the time it arrives, and a run that began meanwhile (a subagent's report) cannot make it fail.
    const send = () => pi.request({ type: 'prompt', message: text, ...images?.length && { images }, streamingBehavior: whenBusy });
    // pi-optchat's command, typed as a message, is Complete all the same.
    return answered('prompt', methods.prompt.result, await (text.trim() === '/complete' ? this.handingOff(opened, send, { disposition: 'handled' }) : send()));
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
    if (this.closing || opened.closed || opened.stopping || opened.submitting || state.completing || state.completed || state.status === 'running') return;
    if (followUps.next) void this.deliver(opened, followUps.next.id, 'followUp').catch(() => { /* The queue shows why it paused. */ });
  }
  private async deliver(opened: Opened, id: string, behavior: 'steer' | 'followUp') {
    const before = opened.settled;
    await opened.followUps.deliver(id, async message => {
      const answer = await this.submit(opened, message, behavior);
      if (answer.disposition === 'handled') throw new Error('Pi did not start a turn.');
    });
    if (opened.settled !== before) this.flush(opened);
  }
  private async native(opened: Opened): Promise<Result<'abort'>> {
    // clear_queue also clears extension messages. Leave those alone when Pi has no user input to return.
    // A steer can already be in the pipe before its queue_update comes back.
    const inFlight = opened.state.status === 'running' && (opened.submitting || opened.state.queue?.sending);
    if (!opened.native && !inFlight) return { steering: [], followUp: [] };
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
  async complete({ window, action }: Params<'complete'>): Promise<Result<'complete'>> {
    const opened = this.get(window);
    if (action === 'cancel') { this.cancelCompletion(opened); return {}; }
    // Two pages asking to queue are not a force click. A stale force click after cancellation does nothing.
    if (opened.state.completing || (action === 'force' && !opened.state.completionQueued)) return {};
    if (!canComplete(opened.state)) throw new Error('Complete hands a connected conversation to the main chat. This window has none to hand off.');
    if (!action && opened.state.status === 'running') {
      this.checkQueue(opened);
      opened.state.completionQueued = true;
      this.changed(opened);
      return {};
    }
    await this.handingOff(opened, () => this.running(window).request({ type: 'prompt', message: '/complete' }), undefined);
    return {};
  }
  async close({ window }: Params<'close'>): Promise<Result<'close'>> {
    const opened = this.get(window);
    if (!isMain(opened) && opened.followUps.pending) throw new Error('Send or remove the queued messages before closing this window.');
    if (!isMain(opened)) opened.closed = true;
    // A connected window with no Pi can be forgotten at once, even if its owner never answers the start.
    if (!opened.closed || opened.pi) await this.stop(opened);
    if (opened.closed && this.windows.delete(window)) { opened.state.status = 'closed'; this.changed(opened); }
    return {};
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
      if (options.mode === 'regenerate') { await this.owned(profile); await refresh?.(profile); }
      if (!current()) return;
      const title = await generateWindowTitle(profileDirectory(this.options.home, profile), agent, options).catch(hungUp());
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
    return answered('get_commands', methods.commands.result, await (await this.started(this.get(window))).request({ type: 'get_commands' }));
  }
  async models({ window }: Params<'models'>): Promise<Result<'models'>> {
    const opened = this.get(window);
    await opened.restarting?.catch(() => {});
    const { pi } = opened;
    return pi ? { models: await offered(pi) } : this.options.catalog();
  }
  async setModel({ window, model }: Params<'setModel'>): Promise<Result<'setModel'>> {
    const opened = this.get(window), { state } = opened;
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
    return main.restarting ??= (async () => { await this.stop(main); await this.look(main); if (!main.state.outside) await this.started(main); })().finally(() => { main.restarting = undefined; });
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
  /** Stops every Pi and starts no more. Connected windows go first: each hands its conversation to the profile's owner as it
   * leaves, so the owner has to be there still. */
  async shutdown() {
    this.closing = true;
    // A connected window without a Pi may itself be waiting for a silent owner to start. Stop those together.
    const { first = [], rest = [] } = Object.groupBy(this.windows.values(), opened => !isMain(opened) && opened.pi ? 'first' : 'rest');
    await Promise.all(first.map(opened => this.stop(opened)));
    await Promise.all(rest.map(opened => this.stop(opened)));
  }

  private checkQueue(opened: Opened) {
    if (opened.followUps.pending) throw new Error('Send or remove the queued messages before completing this window.');
  }
  /** Sends pi-optchat's `/complete`. Until Pi has answered it, the window takes no other message, and says it is `completing`.
   * One closed while it waited fails for that, which says nothing new: it answers `closed` instead. */
  private async handingOff<T, C>(opened: Opened, send: () => Promise<T>, closed: C) {
    this.checkQueue(opened);
    delete opened.state.completionQueued;
    opened.state.completing = true; this.changed(opened);
    try { return await send(); } catch (error) { if (opened.closed) return closed; throw error; } finally { delete opened.state.completing; this.changed(opened); }
  }
  /** The profile's main window, made the first time it is asked for, or a new connected window. */
  private window(profile: string, role: WindowState['role'] = 'main', cwd = this.options.cwd()) {
    if (this.closing) throw new Error('The server is closing.');
    profileDirectory(this.options.home, profile);
    const id = role === 'main' ? mainId(profile) : `${profile}/${++this.connected}`;
    let opened = this.windows.get(id);
    if (!opened) {
      if (!existsSync(cwd)) throw new Error(`No such directory: ${cwd}`);
      opened = this.remember({ id, profile, role, cwd, status: 'stopped', seq: 0 });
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
    const { pi } = this.get(id);
    if (!pi) throw new Error(`${id} has no Pi running: it starts on its first prompt.`);
    return pi;
  }
  private changed({ state }: Opened) { this.options.push({ push: 'window', window: { ...state } }); }
  /** The window's Pi, started first if it has none; a start under way is shared. `wanted`: whether the one that asks still
   * wants the Pi, which a start asks before it spawns one: a connected window that was closed no longer wants the main
   * window's. */
  private started(opened: Opened, wanted = () => true) {
    if (opened.pi && !opened.starting) return Promise.resolve(opened.pi);
    (opened.wanted ??= []).push(wanted);
    return opened.starting ??= this.start(opened).finally(() => { opened.starting = undefined; opened.stopping = false; opened.wanted = undefined; });
  }
  private async start(opened: Opened) {
    const { state } = opened, { home, grace } = this.options, joins = !isMain(opened), main = this.window(state.profile);
    // The first Pi on a profile owns it and a connected window is a later one, so the main window's Pi goes first. On a profile
    // a Pi outside the app holds, that one is the owner: a connected window joins it, and the main window does not start.
    // A window closed while its start was finding something out starts nothing: not its own Pi, and not the main window's,
    // whose start is for this window and spawns no Pi either once nobody else waits for it. A Pi that is spawned stays.
    const gone = () => this.closing || opened.closed === true || opened.stopping === true;
    const closed = () => { if (gone() || !opened.wanted?.some(wants => wants())) throw new Error(`${state.id} was closed before it started.`); };
    await this.look(main);
    closed();
    if (joins && !main.state.outside) await this.started(main, () => !gone()).catch(error => { closed(); throw error; });
    if (!joins && state.outside) throw new Error('This chat is running outside the app.');
    const [{ command, args }, loaded] = await Promise.all([this.options.pi(), this.options.versions()]);
    closed();
    Object.assign(opened, { records: [], dropped: state.seq, fault: undefined });
    opened.ui.clear();
    state.status = 'starting'; delete state.error; this.changed(opened);
    // pi-optchat's --optchat-connect: a connected window only ever joins the profile's owner, and the main window only ever is
    // the owner. Should a Pi outside the app take the profile just now, it fails with who that is, and never joins it unasked.
    const pi: Pi = new Pi({ command, args: [...args, '--append-system-prompt', PROMPT, '--optchat-profile', state.profile, '--optchat-connect', joins ? 'join' : 'off'], cwd: state.cwd, env: { ...process.env, OPTCHAT_HOME: home } },
      record => this.record(opened, record), error => this.exited(opened, pi, error));
    Object.assign(opened, { pi, loaded });
    try {
      // Pi answers once its extensions have started the session, so by now pi-optchat has the profile or has said why not.
      // Without its profile it takes every prompt and answers nothing, so such a Pi is stopped, not left looking idle.
      await pi.request({ type: 'get_state' });
      if (!opens(opened)) throw new Error(opened.fault ?? `pi-optchat did not open the profile. Is pi-optchat ${MINIMUM_OPTCHAT} or newer installed in this Pi? (pi install npm:pi-optchat)`);
      // The model picked before it ran. A Pi that cannot take it does not start, and says why; the pick is kept, so that the
      // next message does not go to another model unasked.
      await this.choose(opened, pi, opened.pick);
      opened.pick = undefined;
    } catch (error) {
      opened.fault = reason(error);
      await pi.stop(grace);
      if (!joins) await this.look(opened);
      throw error;
    }
    if (state.status === 'starting') { state.status = 'idle'; this.changed(opened); }
    return pi;
  }
  /** Gives a Pi the model `wanted`, if any, and takes its word for what it then runs on. Pi's `set_model` picks a thinking
   * level of its own for the model, so the level is set after it. */
  private async choose({ state }: Opened, pi: PiRpc, wanted?: ModelChoice) {
    if (wanted) {
      await pi.request({ type: 'set_model', provider: wanted.provider, modelId: wanted.model });
      await pi.request({ type: 'set_thinking_level', level: wanted.thinking });
    }
    state.model = await chosen(pi) ?? state.model;
  }
  /** Stops the window's Pi, one that is still starting too: it need not answer first. */
  private async stop(opened: Opened) {
    // With no Pi yet, a start is still finding out what to run (who holds the profile, which Pi, the main window's Pi for a
    // connected one): it is told to spawn none.
    if (opened.pi) await opened.pi.stop(this.options.grace);
    else if (opened.starting) opened.stopping = true;
    await opened.starting?.catch(() => {});
  }
  private exited(opened: Opened, pi: PiRpc, error?: string) {
    if (opened.pi !== pi) return;
    const { state } = opened, why = state.status === 'starting' ? opened.fault ?? error : error;
    opened.pi = undefined; opened.ui.clear(); opened.native = false;
    opened.followUps.pause('Pi stopped.');
    state.status = 'stopped'; delete state.completionQueued; delete state.completed; delete state.stale;
    if (why) state.error = why;
    this.changed(opened);
  }
  private record(opened: Opened, record: PiRecord) {
    const { state } = opened;
    // A run begins at the first agent_start since Pi settled: until agent_settled it may still retry, or go on with queued messages.
    const begins = record.type === 'agent_start' && state.status !== 'running';
    switch (record.type) {
      case 'queue_update': opened.native = [record.steering, record.followUp].some(list => Array.isArray(list) && list.length > 0); break;
      case 'agent_start': if (begins) { opened.failed = false; opened.records = []; opened.dropped = state.seq; } break;
      // A finished message or tool call carries all its streaming updates said, so those are no longer kept.
      case 'message_end': {
        const message = record.message;
        if (message && typeof message === 'object' && 'role' in message && message.role === 'assistant' && 'stopReason' in message)
          opened.failed = message.stopReason === 'error' || message.stopReason === 'aborted';
        opened.records = opened.records.filter(kept => kept.record.type !== 'message_update'); break;
      }
      case 'tool_execution_end': opened.records = opened.records.filter(kept => kept.record.type !== 'tool_execution_update' || kept.record.toolCallId !== record.toolCallId); break;
      case 'extension_error': if (record.event === 'session_start') opened.fault = typeof record.error === 'string' ? record.error : 'pi-optchat could not start.'; break;
      case 'extension_ui_request': this.shown(opened, record); break;
    }
    const seq = ++state.seq;
    opened.records.push({ seq, record });
    this.options.push({ push: 'record', window: state.id, seq, record });
    // The user message can still be on its way to disk at message_end. By the first assistant start (or
    // settlement without an answer) the owner can read it. Neither Pi nor the prompt waits for a title.
    if (!isMain(opened) && state.agent && opened.initialTitle !== 'done') {
      const { type, message } = record, role = message && typeof message === 'object' && 'role' in message && message.role;
      if (type === 'message_end' && role === 'user') opened.initialTitle = 'waiting';
      if (opened.initialTitle === 'waiting' && (type === 'message_start' && role === 'assistant' || type === 'agent_settled')) {
        opened.initialTitle = 'done';
        if (!state.name && !state.title && !state.titling) void this.generate(opened, { mode: 'initial' }).catch(() => {});
      }
    }
    if (begins) { state.status = 'running'; this.changed(opened); }
    if (record.type === 'agent_settled' && state.status === 'running') {
      opened.settled++;
      state.status = 'idle';
      // Only a successful settlement ends the work, not a tool boundary, retry or Stop.
      const queued = state.completionQueued;
      delete state.completionQueued;
      if (queued && !record.aborted && !opened.failed && !this.closing && !opened.closed) {
        void this.complete({ window: state.id }).catch(error => {
          if (!this.closing) this.options.push({ push: 'window', window: { ...state }, error: `Could not hand off: ${reason(error)}` });
        });
        return;
      }
      this.changed(opened);
      if (record.aborted || opened.failed) opened.followUps.pause(record.aborted ? 'Stopped.' : 'The last run failed.', true);
      else this.flush(opened);
    }
  }
  /** Keeps what an extension shows until it replaces or clears it, and a dialog until it is answered. */
  private shown(opened: Opened, record: PiRecord) {
    const { method, id, statusKey, statusText, widgetKey, widgetLines, timeout } = record;
    const keep = (key: string, shows = true) => { if (shows) opened.ui.set(key, record); else opened.ui.delete(key); };
    if (method === 'setTitle') keep('title');
    else if (method === 'setWidget') keep(`widget ${String(widgetKey)}`, widgetLines !== undefined);
    else if (method === 'setStatus') {
      keep(`status ${String(statusKey)}`, statusText !== undefined);
      if (statusKey === ROLE_STATUS) this.role(opened, statusText);
    } else if (typeof id === 'string' && typeof method === 'string' && DIALOGS.includes(method)) {
      keep(`dialog ${id}`);
      // Pi answers a dialog itself when its time is up.
      if (typeof timeout === 'number' && timeout > 0) setTimeout(() => opened.ui.delete(`dialog ${id}`), timeout).unref();
    }
  }
  /** `status` is pi-optchat's role as JSON, or nothing once its Pi has no profile open. All the app needs of it is whether a
   * connected window's conversation is handed off, where the one it is in began (`after`, which pi-optchat says once a
   * conversation goes on in a session that has one handed off: as your next message arrives, and before the run), and that
   * conversation's id in the main chat (`id`). Which Pi owns the profile and which is a window on it is the app's own doing.
   * The cut and the id outlive the Pi that said them, since the page still shows that Pi's messages, and the main chat its
   * conversation; a Pi started later says none, and all it says is later than the cut there was. */
  private role(opened: Opened, status: unknown) {
    const { state } = opened, { completed = false, after = state.since, id: agent = state.agent } = role(status) ?? {};
    if ((state.completed ?? false) === completed && state.since === after && state.agent === agent) return;
    if (completed) state.completed = true; else delete state.completed;
    if (after !== undefined) state.since = after;
    if (agent !== state.agent) {
      state.agent = agent;
      delete opened.initialTitle; delete opened.generation;
      delete state.title; delete state.titling;
    }
    this.changed(opened);
  }
}
