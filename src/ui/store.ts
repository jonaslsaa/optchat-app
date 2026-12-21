import { useSyncExternalStore } from 'react';
import { connect, type Client } from '../client.ts';
import { PIECE, REFS, type Agent, type Command, type Config, type FollowUp, type ImportPreview, type ImportStatus, type Line, type Machine, type MachineCheck, type Method, type ModelChoice, type Params, type PiRecord, type Push, type Result, type Settings, type Setup, type Updating, type Usage, type WindowState, type Handing } from '../protocol.ts';
import { command, current, dialogTimeout } from '../window.ts';
import { needsCheck } from './machines.ts';
import type { Image } from './images.ts';
import { asTyped, yours, type Place } from './cite.ts';
import type { MachineScans, Scans, Source } from './imports.ts';
import { parseTheme, type Theme, type Unread } from './themes.ts';
import { updates } from './updates.ts';
import { calling, key, NO_TREE, path, read, toggled, type Tree } from './memory.ts';
import { agentOpened, appended, apply, idle, isMessage, isObject, merged, quiet, replay, stopped, without, words, type Live, type Names, type PiMessage, type Span, type Wanted } from './transcript.ts';
import { named } from './agents.ts';

/** Everything the page knows, kept outside React: the connection to the server, and what it said. Components read it with
 * `useApp` and change it through `app`'s methods. */
export interface State {
  connection: 'connecting' | 'open' | 'lost' | 'refused';
  /** The profiles on disk, the ones open as tabs, and the one in front. */
  profiles: string[];
  tabs: string[];
  profile?: string;
  /** Every window, a profile's main chat before its connected windows, those in the order they were opened. */
  windows: WindowState[];
  /** The window shown for each profile. */
  selected: Record<string, string>;
  /** Each open profile's log, as far back as it has been read. */
  logs: Record<string, Result<'history'> & { loading?: boolean }>;
  /** Each window's latest run and what its Pi shows. */
  live: Record<string, Live>;
  /** A connected window's conversation, which only its Pi has. */
  sessions: Record<string, PiMessage[]>;
  /** Each profile's agents as last read from its files, by `listOf` (a connected window's own under the profile and its
   * conversation), and the chats of those that were opened, by profile and agent (`work/1a2b3c4d`): the messages read so far,
   * of the `total` the server counted them from. */
  agents: Record<string, Result<'agents'>>;
  /** Each profile's issues and pull requests, as last read. */
  github: Record<string, Result<'github'>>;
  /** The models each window's agent can run on, as last read, with what Pi starts on by itself where the window had no Pi. */
  models: Record<string, Result<'models'>>;
  /** The commands each window's Pi knows, once the list a `/` opens has asked for them. */
  commands: Record<string, Command[]>;
  chats: Record<string, { total: number; messages: PiMessage[]; report?: string; ended?: number; queued?: string[] }>;
  /** What the chat's tool calls and reports name by number, as the server read it out (`refs`), by profile: when the messages of a
   * line (`id+n`) were said, and what a run is called. `null`: the profile has none such. Neither changes, so each is asked once. */
  refs: Record<string, Refs>;
  /** Each profile's memory view, once it was looked at, with the lines that were opened in it. */
  memory: Record<string, Tree>;
  /** Each profile's settings and instructions as pi-optchat keeps them, once the settings page has shown them. */
  config: Record<string, Config>;
  /** What each profile used, as last read: in the range that was last asked for. */
  usage: Record<string, Usage>;
  /** What a scan of this machine found of each source's history, once it was asked for (`undefined` while it reads), and the
   * ChatGPT export on its way to the server. */
  scans: Scans;
  history?: MachineScans;
  uploading?: { name: string; sent: number; size: number };
  /** How each open profile's import stands, as last read, and the import it last finished while the page looked. */
  imports: Record<string, ImportStatus>;
  imported: Record<string, { added: number }>;
  /** The images that go with what is typed in each window, kept while you look at another one; not when the page is opened again. */
  attached: Record<string, Image[]>;
  /** A queued message held for editing by this page, separate from the window's ordinary draft. */
  edits: Record<string, FollowUp & { id: string }>;
  /** Why the last thing you asked for failed. */
  error?: string;
  /** The app's settings, and what a chat needs with whether it is there, once the server has said. */
  settings?: Settings;
  /** Your own themes, as the files in the app's themes folder (`folder`) are read (`themes.ts`), once the server has said. */
  themes?: { folder: string; files: (Theme | Unread)[] };
  setup?: Setup;
  /** The machines set up for this home and the aliases your SSH config names, the latter only once Settings has read them. */
  machines?: Machine[];
  connections?: Result<'machines'>['connections'];
  versions?: Result<'machines'>['versions'];
  sshHosts?: string[];
  /** Checking and installing continue even when Settings is closed. No check ever grants access. */
  machineChecks?: Record<string, MachineCheck | 'checking' | 'installing'>;
  /** What the desktop app's updater is doing, where the app updates itself: the update button shows it. */
  update?: Updating;
  /** The provider you are signing in to in a terminal, while the page waits for Pi to say it is done. */
  signingIn?: Provider;
  connectedProvider?: { provider: Provider; machine?: string };
  /** The profiles whose agents a close or crash of their Pi cut off, as the server last found them, and for each profile the
   * latest start among those you dismissed: only an agent started after it brings the profile's line back. */
  cutOff: Result<'cutOff'>['profiles'];
  dismissed: Record<string, number>;
  /** Which of the sidebar's shelves are open (`shelf`), for every profile. */
  shelves: Record<Shelf, boolean>;
  /** Whether the sidebar stands beside the chat in a wide window, for every profile and the pages that stand in a chat's place. */
  sidebar: boolean;
  sidebarWidth: number;
}
type Provider = Params<'signedIn'>['provider'];
export type Challenge = Extract<Push, { push: 'challenge' }>;
export interface Refs { lines: Record<string, Span | null>; runs: Record<string, string | null> }
/** What the page knows of what a profile's rows name by number (`Names`): a run is called by its connected window's name
 * or title, its title in the agents' list, or else what the server read out of its record; a line's dates are the server's. */
export function naming({ windows, agents, refs }: { windows: readonly WindowState[]; agents?: readonly Agent[]; refs?: Refs }, profile: string): Pick<Names, 'run' | 'span'> {
  return {
    run: id => {
      const window = windows.find(window => window.profile === profile && window.agent === id);
      return window?.name ?? window?.title ?? agentName(agents, id) ?? refs?.runs[id] ?? undefined;
    },
    span: ({ id, n }) => refs?.lines[`${id}+${n}`] ?? undefined,
  };
}
export const agentName = (agents: readonly Agent[] | undefined, id: string) => { const agent = agents?.find(agent => agent.id === id); return agent && named(agent); };
const PAGE = 200, SAVED = 'optchat-app', DRAFTS = 'optchat-app-drafts', DISMISSED = 'optchat-app-cut-off', SIGN_IN_ASKS = 100;
export const mainOf = (profile: string) => `${profile}/main`;
/** A stopped Pi with no error is normal: the first message starts it. No guesses while setup or the import is unknown. */
export function askProfile({ connection, profile, windows, setup, imports }: State) {
  if (connection !== 'open' || !profile || imports[profile]?.state !== 'idle') return;
  if (setup?.pi.state !== 'ok' || setup.optchat.state !== 'ok' || setup.login.state !== 'ok') return;
  const main = windows.find(window => window.id === mainOf(profile));
  if (main && !main.error && main.status !== 'closed' && main.outside !== 'unknown') return profile;
}

/** Where a list of agents is kept: the profile's, or a connected window's own, `under` its conversation (`work/1a2b3c4d`). */
export const listOf = (profile: string, under?: string) => under === undefined ? profile : `${profile}/${under}`;
const ordered = (windows: WindowState[]) => windows.toSorted((a, b) => a.profile.localeCompare(b.profile) || Number(b.role === 'main') - Number(a.role === 'main') || a.id.localeCompare(b.id, undefined, { numeric: true }));
export const UNTITLED = 'Untitled window';
/** The shelves at the foot of the sidebar, as T3 Code's are (MIT, see THIRD_PARTY_NOTICES.md): the connected windows being
 * handed to the main chat, and those it has. A window is on the one its state says, and on none while it is open. */
export const SHELVES = ['completing', 'completed'] as const;
export type Shelf = typeof SHELVES[number];
/** `handing`: the handoffs the main chat's Pi writes in the background (`handing` of the agents list), as for a window whose Pi
 * died: one of the window's conversation puts it on the Handing off shelf. What the window says goes first: one that has
 * completed since was handed off, and the list, read every two seconds, has not caught up yet. */
export const shelf = ({ completing, completed, agent }: WindowState, handing: readonly Handing[] = []): Shelf | undefined =>
  completing ? 'completing' : completed ? 'completed' : handing.some(({ id }) => id === agent) ? 'completing' : undefined;
/** A profile's sidebar: its windows on top, then each shelf that has any, with all of them while it is open, and only the window
 * shown (`selected`) while it is closed, so the chat you are in never leaves the sidebar. `handing`: the handoffs the main chat's
 * Pi writes in the background (the agents list's), by the agent id of the conversation. A window the app still has with it is
 * where `shelf` puts it, the Handing off shelf unless it said it was done; one it does not (after a restart it has none left)
 * is on that shelf as a row of its own while it is open (`background`), with nothing to pick. */
export function shelved(windows: WindowState[], open: Record<Shelf, boolean>, selected: string, handing: readonly Handing[] = []) {
  const on = (name?: Shelf) => windows.filter(window => shelf(window, handing) === name);
  const left = handing.filter(({ id }) => !windows.some(window => window.agent === id));
  const shelves = SHELVES.map(name => ({ name, all: on(name), open: open[name], background: name === 'completing' ? left : [] })).filter(({ all, background }) => all.length + background.length)
    .map(({ all, background, ...rest }) => ({ ...rest, count: all.length + background.length, rows: rest.open ? all : all.filter(window => window.id === selected), background: rest.open ? background : [] }));
  // `rows`: what the sidebar shows, top to bottom, which is what ⌥ and a digit pick from.
  const top = on(undefined);
  return { top, shelves, rows: [...top, ...shelves.flatMap(({ rows }) => rows)] };
}
/** The profiles the bar over the page offers to resume: cut off, and not dismissed since. */
export const cutOffShown = ({ cutOff, dismissed }: Pick<State, 'cutOff' | 'dismissed'>) =>
  cutOff.filter(({ profile, agents }) => agents.some(({ started }) => started > (Object.hasOwn(dismissed, profile) ? dismissed[profile] : -Infinity)));
/** The name you gave a profile (`names` in the settings), if you gave it one: only its own, as an id may be `constructor`. */
export const givenName = ({ settings }: Pick<State, 'settings'>, profile: string) => settings?.names && Object.hasOwn(settings.names, profile) ? settings.names[profile] : undefined;
export const machineName = (state: Pick<State, 'machines'>, id: string) => state.machines?.find(machine => machine.id === id)?.name ?? id;
/** What a profile is called: the name you gave it, else its id, which is pi-optchat's and its folder's. */
export const profileName = (state: Pick<State, 'settings'>, profile: string) => givenName(state, profile) ?? profile;
/** The profiles in the order of the names they are shown by, as the list of profiles has them. */
export const byName = (state: Pick<State, 'profiles' | 'settings'>) => state.profiles.toSorted((one, other) => profileName(state, one).localeCompare(profileName(state, other), 'en', { sensitivity: 'base' }));
/** Letters NFKD leaves whole, as English spells them. */
const SPELLED: Record<string, string> = { æ: 'ae', ø: 'o', œ: 'oe', ß: 'ss', đ: 'd', ð: 'd', ł: 'l', þ: 'th', ı: 'i' };
/** The id a profile named `name` gets unless you type one, by pi-optchat's rule for an id: 1–64 lowercase letters, digits,
 * hyphens and underscores, the first a letter or a digit. Accents are dropped, and whatever else is between words is a
 * hyphen: `Kahoot Work` is `kahoot-work`, `Ålesund` `alesund`. A name with no letter or digit in it gives none. */
export function slug(name: string) {
  const plain = name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[æøœßđðłþı]/g, letter => SPELLED[letter]);
  return plain.replace(/[^a-z0-9_]+/g, '-').replace(/^[-_]+/, '').slice(0, 64).replace(/-+$/, '');
}
/** What a window is called: the main chat, or a connected window by the name you gave it (`rename`), its generated title, or the first message of
 * the conversation it is in, once it has one. */
export function title(window: WindowState, state: State) {
  if (window.role === 'main') return 'Main chat';
  return window.name ?? automaticTitle(window, state);
}
/** A manual name can be given before a conversation exists. */
export function automaticTitle(window: WindowState, state: State) {
  if (window.title) return window.title;
  const first = current(window, [...state.sessions[window.id] ?? [], ...state.live[window.id]?.messages ?? []]).find(message => message.role === 'user');
  return first ? called(words(first.content)) : UNTITLED;
}
/** A message in a line: its first. One that only cites something is called by its first comment or what it cites, one that
 * runs a skill as it was typed, and an agent-opened first prompt without its attribution header. */
export function called(text: string) {
  const said = yours(agentOpened(text)?.text ?? text);
  return (asTyped({ ...said, cites: [] }) || said.cites[0]?.comment || said.cites[0]?.text || '').split('\n')[0];
}

/** Records that rewrite or inject into Pi's projected conversation so `live.messages` is no longer strictly append-only. */
function mutatesSession(record: PiRecord): boolean {
  switch (record.type) {
    case 'compaction_start':
    case 'compaction_end':
    case 'auto_retry_start':
    case 'auto_retry_end':
    case 'context_edit':
      return true;
    case 'agent_end':
      return record.willRetry === true;
    case 'entry_appended': {
      const kind = isObject(record.entry) ? record.entry.type : undefined;
      return kind === 'context_edit' || kind === 'compaction' || kind === 'branch_summary' || kind === 'custom_message';
    }
    default:
      return false;
  }
}

/** What went wrong, in the words it was said in. */
export const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

export class App {
  state: State = { connection: 'connecting', profiles: [], tabs: [], windows: [], selected: {}, logs: {}, live: {}, sessions: {}, agents: {}, github: {}, models: {}, commands: {}, chats: {}, refs: {}, memory: {}, config: {}, usage: {}, attached: {}, edits: {}, cutOff: [], dismissed: {}, scans: {}, imports: {}, imported: {}, shelves: { completing: true, completed: false }, sidebar: true, sidebarWidth: 256 };
  private client?: Client;
  private retrying?: ReturnType<typeof setTimeout>;
  private closed = false;
  private readonly listeners = new Set<() => void>();
  private readonly loading = new Map<string, { seq: number }>();
  private readonly staleSessions = new Set<string>();
  private readonly sessionRequests = new Map<string, symbol>();
  private readonly deadlines = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly storage: () => Pick<Storage, 'getItem' | 'setItem'>;
  private readonly retry: number;
  private readonly poll: number;
  /** Which sign-in is being waited for: a later one, or a cancel, ends the wait of the one before. */
  private waiting = 0;

  /** `storage` keeps which profiles are open and what is typed and not sent, across reloads; `retry` is how long to wait before connecting again, and `poll`
   * between asking whether a sign-in is done. */
  constructor({ storage = () => localStorage, retry = 1000, poll = 3000 }: { storage?: () => Pick<Storage, 'getItem' | 'setItem'>; retry?: number; poll?: number } = {}) {
    this.storage = storage;
    this.retry = retry;
    this.poll = poll;
  }
  /** Connects, and again a while after the connection is lost: windows live in the server, so nothing is lost with it. A socket
   * that never opened closes too, so its closing is the one place that tries again, with one timer. A server that refused the
   * token started again since this page was opened (it has a new one), so trying again would never end. */
  async start(url: string) {
    const lost = (refused: boolean) => {
      this.client = undefined;
      this.set({ connection: refused ? 'refused' : 'lost', edits: {} });
      if (!this.closed && !refused) this.retrying ??= setTimeout(() => { this.retrying = undefined; void this.start(url); }, this.retry);
    };
    try {
      this.client = await connect(url, push => this.receive(push), lost);
      await this.sync();
    } catch (error) {
      if (this.client) this.set({ error: reason(error) });
    }
  }
  /** Leaves the server, for good. */
  close() {
    this.closed = true;
    clearTimeout(this.retrying);
    for (const deadline of this.deadlines.values()) clearTimeout(deadline);
    this.client?.close();
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(patch: Partial<State>) {
    const before = this.state, next = { ...before, ...patch };
    // A lost connection is said once, for as long as it lasts: whatever fails meanwhile fails for that reason.
    this.state = next.connection === 'lost' || next.connection === 'refused' ? { ...next, error: undefined } : next;
    const { tabs, profile, selected, shelves, sidebar, sidebarWidth } = this.state;
    if (tabs !== before.tabs || profile !== before.profile || selected !== before.selected || shelves !== before.shelves || sidebar !== before.sidebar || sidebarWidth !== before.sidebarWidth) this.storage().setItem(SAVED, JSON.stringify({ tabs, profile, selected, shelves, sidebar, sidebarWidth }));
    for (const listener of this.listeners) listener();
  }
  private request<M extends Method>(method: M, params: Params<M>) {
    if (!this.client) throw new Error('Not connected to the server.');
    return this.client.request(method, params);
  }
  /** A request to the server; one that fails is shown, not thrown. */
  private async ask<M extends Method>(method: M, params: Params<M>): Promise<Result<M> | undefined> {
    try { return await this.request(method, params); } catch (error) {
      const message = reason(error);
      // A window that failed to start says so itself, above its composer, where that is in sight.
      if (!this.state.windows.some(window => window.error === message && (this.state.selected[window.profile] ?? mainOf(window.profile)) === window.id)) this.set({ error: message });
    }
  }
  private async sync() {
    const [profiles, windows] = await Promise.all([this.client!.request('profiles', {}), this.client!.request('windows', {})]);
    const names = profiles.profiles.map(p => p.name), saved: unknown = JSON.parse(this.storage().getItem(SAVED) ?? '{}');
    const before = isObject(saved) && Array.isArray(saved.tabs) ? saved.tabs.filter((tab): tab is string => names.includes(tab)) : [];
    const tabs = before.length ? before : names.slice(0, 1);
    const profile = isObject(saved) && typeof saved.profile === 'string' && tabs.includes(saved.profile) ? saved.profile : tabs[0];
    this.files.clear(); // The same window number may now name a different folder.
    // A restarted server can reuse a window number. A stale selection would mount the new window on its first push,
    // before the answer to open lets newWindow put the draft in place.
    const picks = isObject(saved) && isObject(saved.selected) ? saved.selected : {};
    const selected = Object.fromEntries(windows.windows.filter(w => picks[w.profile] === w.id).map(w => [w.profile, w.id]));
    // A server that started again numbers its windows' records from one: what was kept of a window it does not have is let go.
    const here = (id: string) => windows.windows.some(window => window.id === id);
    const kept = <T>(by: Record<string, T>) => Object.fromEntries(Object.entries(by).filter(([id]) => here(id)));
    // So is what was typed in one, and its images, or a new window with its number would have them. A main chat is the same
    // one whenever it is opened, so what was typed in it stays.
    const typed = <T>(by: Record<string, T>) => Object.fromEntries(Object.entries(by).filter(([id]) => here(id) || names.some(name => mainOf(name) === id)));
    this.keepAll(typed(this.drafts()));
    const open = isObject(saved) && isObject(saved.shelves) ? saved.shelves : {}, shelves = { ...this.state.shelves };
    for (const name of SHELVES) { const was = open[name]; if (typeof was === 'boolean') shelves[name] = was; }
    const sidebar = isObject(saved) && typeof saved.sidebar === 'boolean' ? saved.sidebar : this.state.sidebar;
    const sidebarWidth = isObject(saved) && typeof saved.sidebarWidth === 'number' ? saved.sidebarWidth : this.state.sidebarWidth;
    for (const id of this.staleSessions) if (!here(id)) this.staleSessions.delete(id);
    for (const id of this.sessionRequests.keys()) if (!here(id)) this.sessionRequests.delete(id);
    const sessions = kept(this.state.sessions);
    for (const window of windows.windows) {
      if (window.role !== 'connected') continue;
      // Sequence zero means this server saw no records, not that a running Pi has no history.
      if (window.seq > 0 || window.status !== 'stopped') this.invalidateSession(window.id);
      else { sessions[window.id] ??= []; this.staleSessions.delete(window.id); }
    }
    this.set({ connection: 'open', profiles: names, tabs, profile, selected, shelves, sidebar, sidebarWidth, windows: ordered(windows.windows),
      live: kept(this.state.live), sessions, models: kept(this.state.models), commands: kept(this.state.commands), attached: typed(this.state.attached), error: undefined });
    // None is waited for: looking for Pi takes a moment, and the chat does not need it to show.
    void this.ask('machines', {}).then(result => result && this.set({ ...result, versions: result.versions, history: undefined }));
    void this.ask('settings', {}).then(settings => settings && this.set({ settings }));
    void this.readThemes();
    void this.ask('update', {}).then(said => said && this.set({ update: said.update }));
    void this.checkSetup();
    void this.findCutOff();
    await Promise.all([...tabs.map(tab => this.opened(tab)), ...windows.windows.map(window => this.replayed(window.id))]);
  }
  /** A profile's tab needs its main window to exist, and the end of its log. */
  private async opened(profile: string) {
    // The server tells of a window only when it changes: one that another page opened first is known from this answer.
    await Promise.all([this.ask('open', { profile }).then(opened => { if (opened) this.put(opened.window); }), this.read(profile)]);
  }
  /** A window as the server has it now; a closed one is gone, and the profile shows its main chat instead. */
  private put(window: WindowState, replacement?: string) {
    const others = this.state.windows.filter(w => w.id !== window.id), gone = window.status === 'closed';
    // So does one whose Complete began, at once: the handoff is on its way to the main chat, and that is where it arrives.
    const was = this.window(window.id), handing = window.completing && was && !was.completing;
    const selected = (gone || handing) && this.state.selected[window.profile] === window.id ? { ...this.state.selected, [window.profile]: replacement ?? mainOf(window.profile) } : this.state.selected;
    if (!gone) {
      // The conversation's title outlives the window. Replace a cached first line, never with a manual name.
      const { profile, agent, title } = window, known = this.state.refs[profile];
      const refs = agent && title && title !== was?.title && known
        ? { ...this.state.refs, [profile]: { ...known, runs: { ...known.runs, [agent]: title } } } : this.state.refs;
      let sessions = this.state.sessions;
      if (!was && window.role === 'connected' && window.seq === 0 && !sessions[window.id]) {
        sessions = { ...sessions, [window.id]: [] };
        this.staleSessions.delete(window.id);
      } else if (was?.role === 'connected' && was.status === 'stopped' && window.status !== 'stopped' && sessions[window.id]?.length) {
        this.invalidateSession(window.id);
      }
      this.set({ windows: ordered([...others, window]), selected, refs, sessions }); return;
    }
    // A changed destination gets a new window ID. Move the unsent message before mounting its composer.
    const { [window.id]: draft, ...drafts } = this.drafts(), { [window.id]: images, ...attached } = this.state.attached;
    if (replacement && draft) drafts[replacement] = draft;
    if (replacement && images) attached[replacement] = images;
    this.keepAll(drafts);
    const { [window.id]: _run, ...live } = this.state.live, { [window.id]: _conversation, ...sessions } = this.state.sessions;
    this.staleSessions.delete(window.id);
    this.sessionRequests.delete(window.id);
    for (const [key, deadline] of this.deadlines) if (key.startsWith(`${window.id} `)) { clearTimeout(deadline); this.deadlines.delete(key); }
    this.set({ windows: others, selected, live, sessions, attached });
  }
  /** Reads a page of a profile's log into what is read of it already: the newest page, or the one before entry `before`. */
  private async read(profile: string, before?: number) {
    const page = await this.ask('history', { profile, limit: PAGE, ...before !== undefined && { before } });
    if (page) this.set({ logs: { ...this.state.logs, [profile]: { ...this.state.logs[profile], ...merged(this.state.logs[profile], page) } } });
  }
  /** The app's own Update: it offers the one it has (or looks for one), and says so itself. */
  update() { return this.ask('updateNow', {}); }
  /** Check for updates: what Pi and pi-optchat are out (the setup, looked at again), and, where the app updates itself, a look
   * for its own, which says what it found in the update button alone. */
  checkUpdates() { return Promise.all([this.checkSetup(true), this.state.update && this.ask('updateNow', { look: true })]); }
  async upgradeMachine(params: Params<'upgradeMachine'>) {
    const result = await this.ask('upgradeMachine', params);
    return !!result && !this.state.versions?.[params.id]?.error;
  }
  /** Update all: start the requested machines alongside the local installs. Only then, if local installs succeeded,
   * ask for the app's own update, which can restart the app. Remote failures stay on their own rows and never block
   * the app's update. Never force a remote restart here. */
  async updateAll() {
    const { installs, lines, remote } = updates(this.state);
    const local = installs ? this.install('all', true).then(result => !!result?.done) : Promise.resolve(true);
    const [ok] = await Promise.all([local, ...remote.flatMap(({ upgrade }) => upgrade ? [this.upgradeMachine(upgrade)] : [])]);
    if (ok && lines.some(line => line.action && line.action.kind !== 'install')) await this.update();
  }
  /** Changes the settings it names; every page gets them all as the server kept them. */
  saveSettings(change: Params<'setSettings'>) { return this.ask('setSettings', change); }
  /** Your own themes as their files are now: read when the page connects and when the settings show them. */
  async readThemes() {
    const found = await this.ask('themes', {});
    if (found) this.set({ themes: { folder: found.folder, files: found.files.map(({ file, text, error }) => text === undefined ? { id: file, error: error ?? 'It could not be read.' } : parseTheme(file, text)) } });
  }
  /** Opens the folder your themes are in. */
  openThemes() { return this.ask('openThemes', {}); }
  /** The machines, and the aliases of your SSH config to start a new one from, as they are now. */
  async readMachines() {
    await Promise.all([
      this.ask('machines', {}).then(snapshot => snapshot && this.machinesChanged(snapshot.machines, snapshot)),
      this.ask('sshHosts', {}).then(ssh => ssh && this.set({ sshHosts: ssh.hosts })),
    ]);
  }
  private machinesChanged(machines: Machine[], { connections, versions }: Pick<State, 'connections' | 'versions'> = this.state) {
    // Don't show an old install offer or readiness result after the destination has changed in another page.
    const machineChecks = { ...this.state.machineChecks }, history = { ...this.state.history };
    for (const old of this.state.machines ?? []) {
      const next = machines.find(machine => machine.id === old.id);
      if (!next || needsCheck(old, next)) { delete machineChecks[old.id]; delete history[old.id]; }
    }
    this.set({ machines, machineChecks, history, connections, versions });
  }
  async packages(machine?: Machine, change?: Params<'packages'>['change']) {
    if (machine) {
      // An install-all can outlive the Settings page. Never continue it on a replacement destination.
      const current = this.state.machines?.find(m => m.id === machine.id);
      if (!current || needsCheck(machine, current)) throw new Error('This machine changed. Refresh its packages.');
    }
    return (await this.request('packages', { machine: machine?.id, change })).packages;
  }
  async checkMachine(id: string, plan?: string) {
    const pending = plan ? 'installing' : 'checking';
    this.set({ machineChecks: { ...this.state.machineChecks, [id]: pending } });
    let result: MachineCheck;
    try { result = await (plan ? this.request('installMachine', { id, plan }) : this.request('checkMachine', { id })); }
    catch (error) { result = { status: 'error', message: reason(error) }; }
    if (this.state.machineChecks?.[id] === pending) this.set({ machineChecks: { ...this.state.machineChecks, [id]: result } });
  }
  /** Challenges go directly to the open sign-in panel. Never put one in State or a window's records. */
  private login?: { attempt: string; show: (challenge: Challenge) => void };
  async providerLogin(params: Params<'providerLogin'>, show: (challenge: Challenge) => void) {
    if (this.state.connectedProvider) this.set({ connectedProvider: undefined });
    this.login = { attempt: params.attempt, show };
    try {
      const result = await this.request('providerLogin', params);
      if (result.status === 'done' && params.provider) {
        await this.refreshProviders(params.machine);
        const connectedProvider = { provider: params.provider, machine: params.machine };
        this.set({ connectedProvider });
        setTimeout(() => { if (this.state.connectedProvider === connectedProvider) this.set({ connectedProvider: undefined }); }, 6000);
      }
      return result;
    } catch { return { status: 'failed', terminal: false, command: '' } as const; }
    finally { if (this.login?.attempt === params.attempt) this.login = undefined; }
  }
  providerReply(attempt: string, code?: string) {
    if (this.login?.attempt !== attempt) return;
    if (!code) this.login = undefined;
    void this.client?.request('providerReply', { attempt, code }).catch(() => {});
  }
  async refreshProviders(machine?: string) {
    if (machine) await this.checkMachine(machine);
    else {
      const setup = await this.ask('setup', { providers: true });
      if (setup) this.set({ setup });
    }
    for (const window of this.state.windows) {
      if (window.machine === machine && !window.offline && this.state.models[window.id]) void this.readModels(window.id);
    }
  }
  async terminalLogin(machine?: string, provider?: Provider) {
    try {
      if (machine) await this.request('signInMachine', { id: machine, provider });
      else if (provider) return this.signIn(provider);
      else await this.request('signIn', {});
      return 'open' as const;
    } catch { return 'failed' as const; }
  }
  async machineMemory(method: 'machineMemory' | 'deleteMachineMemory', params: Params<'machineMemory'>): Promise<Result<'machineMemory'>> {
    try { return await this.request(method, params); }
    catch (error) { return { state: 'failed', error: reason(error) }; }
  }
  /** Adds, changes or removes a machine, or turns a profile's use of it on or off. Why not, when the server refuses: that is
   * said beside the machine, and not above the page. */
  async editMachine<M extends 'addMachine' | 'updateMachine' | 'removeMachine' | 'enableMachine'>(method: M, params: Params<M>) {
    try { this.machinesChanged((await this.request(method, params)).machines); } catch (error) { return reason(error); }
  }
  probeComputer() { return this.request('probeComputer', {}); }
  enableChrome(pid?: number) { return this.request('enableChrome', { pid }); }

  /** A profile's settings and instructions as its files have them now. */
  async readConfig(profile: string) {
    const config = await this.ask('config', { profile });
    if (config) this.set({ config: { ...this.state.config, [profile]: config } });
  }
  /** Changes one of a profile's settings, or one of its models. Why not, when pi-optchat refuses: that is said beside the
   * field it is about, which keeps what you typed, and not above the page. */
  async configure(profile: string, key: string, value: Params<'configure'>['value']) {
    try {
      const config = await this.request('configure', { profile, key, value });
      this.set({ config: { ...this.state.config, [profile]: config } });
    } catch (error) { return reason(error); }
  }
  /** The editors a file can open in here, and the one it opens in now. */
  editors() { return this.ask('editors', {}); }
  /** Opens a profile's instructions in your editor: in `editor`, which is then the one files open in, when one is picked. */
  async openInstructions(profile: string, editor?: string) {
    if (editor && !await this.saveSettings({ editor })) return;
    await this.ask('openInstructions', { profile });
  }
  /** Keeps a profile's instructions, or says why not. */
  async instruct(profile: string, text: string) {
    try {
      await this.request('instruct', { profile, text });
      const config = this.state.config[profile];
      if (config) this.set({ config: { ...this.state.config, [profile]: { ...config, instructions: text } } });
    } catch (error) { return reason(error); }
  }
  /** What a chat needs and whether it is there: as the server last found it, or looked for again now. */
  async checkSetup(fresh = false) {
    const setup = await this.ask('setup', { fresh });
    if (setup) this.set({ setup });
  }
  /** Makes a profile with id `name`, shown by `shown` if that is given, which is then there to open. Why not, when pi-optchat
   * will not make it (an id that will not do, or one there is already): that is said where it was typed, not over the page. */
  async createProfile(name: string, shown?: string) {
    try { await this.request('createProfile', { name }); } catch (error) { return reason(error); }
    // Named before it is there to open, so its tab never shows the id first.
    const settings = shown && shown !== name ? await this.saveSettings({ names: { [name]: shown } }) : undefined;
    // The list may have found it on disk meanwhile (`findProfiles`): it is there once.
    this.set({ profiles: [...new Set([...this.state.profiles, name])].sort(), ...settings && { settings } });
  }
  /** The profiles as they are now. Once there is one, it is opened. */
  async findProfiles() {
    const names = (await this.ask('profiles', {}))?.profiles.map(profile => profile.name);
    if (!names) return;
    this.set({ profiles: names });
    if (names.length && !this.state.profile) await this.openProfile(names[0]);
  }
  /** Which profiles' agents were cut off, and which of those you dismissed, which the browser keeps. */
  private async findCutOff() {
    const found = await this.ask('cutOff', {}), saved: unknown = JSON.parse(this.storage().getItem(DISMISSED) ?? '{}');
    const dismissed = isObject(saved) ? Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, number] => typeof entry[1] === 'number')) : {};
    if (found) this.set({ cutOff: found.profiles, dismissed });
  }
  /** Opens the profile and resumes its cut-off agents, through its Pi, which is started for it. */
  async resumeAgents(profile: string) {
    await Promise.all([this.openProfile(profile), this.ask('resumeAgents', { profile })]);
    await this.findCutOff();
  }
  /** Starts the Pi of a profile's main chat again, on the pi-optchat installed now. */
  async restartPi(profile: string) { await this.ask('restart', { profile }); }
  /** Takes a profile's line off the bar until an agent of it that started later is cut off. Its agents are still in its list. */
  dismissCutOff(profile: string) {
    const latest = Math.max(...this.state.cutOff.find(cut => cut.profile === profile)?.agents.map(agent => agent.started) ?? []);
    const dismissed = { ...this.state.dismissed, [profile]: latest };
    try { this.storage().setItem(DISMISSED, JSON.stringify(dismissed)); } catch {}
    this.set({ dismissed });
  }
  /** Has the server open a terminal where Pi signs you in, then asks whether Pi can use the provider until it can: a hundred
   * times at most (five minutes, and what the answers take), and no more once you cancel, the answer fails, or the page is gone. The page learns that the
   * sign-in is done, and nothing else about it. */
  async signIn(provider: Provider) {
    const mine = ++this.waiting, over = () => this.closed || mine !== this.waiting;
    this.set({ signingIn: provider });
    try {
      try { await this.request('signIn', { provider }); }
      catch { return 'failed' as const; }
      for (let asked = 0; !over() && asked < SIGN_IN_ASKS; asked++) {
        await new Promise(resolve => setTimeout(resolve, this.poll));
        if (over()) return;
        const answer = await this.ask('signedIn', { provider });
        if (over()) return;
        if (!answer) return 'unchecked' as const;
        if (answer.status === 'ready') {
          await this.refreshProviders();
          return 'done' as const;
        }
      }
      if (!over()) return 'timeout' as const;
    } finally { if (!over()) this.set({ signingIn: undefined }); }
  }
  cancelSignIn() { this.waiting++; this.set({ signingIn: undefined }); }
  /** Installs or updates Pi or pi-optchat, or `all` that can be; how it goes is pushed as the setup. `wait`: the answer comes
   * once it has ended, with whether it worked. */
  install(what: Params<'install'>['what'], wait = false) { return this.ask('install', { what, ...wait && { wait } }); }
  /** Reads the page before the oldest one read. */
  async older(profile: string) {
    const log = this.state.logs[profile];
    if (!log?.start || log.loading) return;
    this.set({ logs: { ...this.state.logs, [profile]: { ...log, loading: true } } });
    await this.read(profile, log.start);
    const { loading: _, ...read } = this.state.logs[profile];
    this.set({ logs: { ...this.state.logs, [profile]: read } });
  }
  /** Changes one window's run. */
  private live(id: string, change: (live: Live) => Live) {
    const live = change(this.state.live[id] ?? idle());
    this.set({ live: { ...this.state.live, [id]: live } });
    // Pi stops waiting after a dialog's `timeout` and says nothing when it does: the dialog goes then, in whichever window.
    for (const { id: dialog, timeout } of live.dialogs) {
      const key = `${id} ${dialog}`, delay = dialogTimeout(timeout);
      if (delay && !this.deadlines.has(key)) this.deadlines.set(key, setTimeout(() => this.expire(id, String(dialog)), delay));
    }
  }
  private window(id: string) { return this.state.windows.find(window => window.id === id); }
  /** Mark a connected window's cached session stale and invalidate any in-flight `get_messages` so an older response
   * cannot overwrite newer state or clear a newer invalidation. */
  private invalidateSession(id: string) {
    this.staleSessions.add(id);
    this.sessionRequests.delete(id);
  }
  /** Replay the latest run, catching up to any pushes that overtook the snapshot. Even a push covered by the
   * snapshot may have ended a turn since we read the log. */
  private async replayed(id: string, missed = 0) {
    const pending = this.loading.get(id);
    if (pending) { pending.seq = Math.max(pending.seq, missed); return; }
    const latest = { seq: missed };
    this.loading.set(id, latest);
    try {
      for (;;) {
        const kept = await this.ask('records', { window: id }), window = this.window(id);
        if (!kept || !window) return;
        if (kept.seq < latest.seq) continue;
        // A Pi that died in its run never said the run was over.
        const live = replay(kept, kept.seq);
        if (window.role === 'connected' && (live.running || kept.seq > 0)) this.invalidateSession(id);
        this.live(id, () => window.status === 'stopped' ? stopped(live) : live);
        break;
      }
    } finally { this.loading.delete(id); }
    if (latest.seq) await this.said(id); else await this.session(id);
  }
  /** What a window's runs said is in the profile's log, or for a connected window in its Pi's conversation. */
  private async said(id: string) {
    const window = this.window(id);
    if (window?.role === 'connected') await this.session(id); else if (window) await this.read(window.profile);
  }
  private async session(id: string) {
    const window = this.window(id);
    if (window?.role !== 'connected' || window.offline || window.status === 'stopped') return;
    const token = Symbol(id);
    this.sessionRequests.set(id, token);
    const answer = await this.client?.request('command', { window: id, command: { type: 'get_messages' } }).catch(() => undefined);
    if (this.sessionRequests.get(id) !== token) return;
    this.sessionRequests.delete(id);
    const messages = isObject(answer?.data) && Array.isArray(answer.data.messages) ? answer.data.messages.filter(isMessage) : undefined;
    const current = this.window(id);
    if (!messages || !current) return;
    // A snapshot fetched mid-run is authoritative only up to that point; keep the window stale until it settles so
    // the end of the turn still fetches once at the idle boundary instead of stitching onto a mid-run snapshot.
    if (!this.state.live[id]?.running && current.status !== 'stopped') this.staleSessions.delete(id);
    this.set({ sessions: { ...this.state.sessions, [id]: messages } });
  }
  /** What the server pushes: the settings or the setup when they change, a window that changed, or one of Pi's records. Records are numbered; when one is missing, the
   * window's run is asked for again. */
  receive(push: Push) {
    if (push.push === 'challenge') { if (this.login?.attempt === push.attempt) this.login.show(push); return; }
    if (push.push === 'settings') { this.set({ settings: push.settings }); return; }
    if (push.push === 'setup') { this.set({ setup: push.setup }); return; }
    if (push.push === 'connections') { this.set({ connections: push.connections, versions: push.versions }); return; }
    if (push.push === 'machines') { this.machinesChanged(push.machines); return; }
    if (push.push === 'update') { this.set({ update: push.update }); return; }
    if (push.push === 'window') {
      const { window } = push, was = this.window(window.id), outside = was?.outside, live = this.state.live[window.id];
      this.put(window, push.replacement);
      if (push.error) this.set({ error: push.error });
      // A restored Pi can wake after the page replayed an empty buffer. Remote history is available after its snapshot.
      const waking = window.machine ? (was?.status === 'stopped' || was?.status === 'starting') && (window.status === 'idle' || window.status === 'running')
        : was?.status === 'stopped' && window.status === 'starting';
      if (waking && window.role === 'connected' && was?.agent && !was.offline && !window.offline) {
        this.invalidateSession(window.id);
        void this.session(window.id);
      }
      // The remote Pi may have finished whole turns without this page seeing a record.
      if (was?.offline && !window.offline && window.status !== 'closed') {
        if (window.role === 'connected') this.invalidateSession(window.id);
        void this.replayed(window.id, window.seq);
      }
      // A Pi outside the app had the chat and let it go: what it wrote meanwhile is in the log.
      if (outside && !window.outside) void this.read(window.profile);
      // A Pi that died in a run never says the run is over; what it had logged by then is in the log.
      // Nor does it take the message you sent it a moment before it died. A window that was stopped already is only said
      // again (its model was looked at before its Pi starts): the message is still on its way.
      if (window.status === 'stopped' && (live?.running || live?.sent && was?.status !== 'stopped')) { this.live(window.id, stopped); void this.read(window.profile); }
      return;
    }
    if (push.push !== 'record') return;
    const { window, seq, record } = push, last = this.state.live[window]?.seq ?? 0;
    const loading = this.loading.get(window);
    if (loading) { loading.seq = Math.max(loading.seq, seq); return; }
    if (seq <= last) return;
    // Records were missed, a run's end perhaps among them: the run is read again, and what it said.
    if (seq !== last + 1) {
      if (this.window(window)?.role === 'connected') this.invalidateSession(window);
      void this.replayed(window, seq);
      return;
    }
    const before = this.state.live[window], next = apply(before ?? idle(), record, seq);
    if (this.window(window)?.role === 'connected' && mutatesSession(record)) this.invalidateSession(window);
    if (record.type === 'agent_settled') {
      const target = this.window(window), existing = target?.role === 'connected' ? this.state.sessions[window] : undefined;
      if (target?.role === 'connected' && before?.running && existing !== undefined && !this.staleSessions.has(window)) {
        this.sessionRequests.delete(window); // An older snapshot cannot include this turn.
        this.set({ live: { ...this.state.live, [window]: next }, sessions: { ...this.state.sessions, [window]: appended(existing, next.messages) } });
        return;
      }
      this.live(window, () => next);
      void this.said(window);
      return;
    }
    this.live(window, () => next);
  }

  async openProfile(profile: string) {
    this.set({ tabs: this.state.tabs.includes(profile) ? this.state.tabs : [...this.state.tabs, profile], profile });
    await this.opened(profile);
  }
  closeTab(profile: string) {
    const tabs = this.state.tabs.filter(tab => tab !== profile);
    this.set({ tabs, profile: this.state.profile === profile ? tabs[0] : this.state.profile });
  }
  /** A tab dragged to another place among the tabs (`to`, counted as they are once it is taken out), kept as they are. */
  moveTab(profile: string, to: number) {
    const tabs = this.state.tabs.filter(tab => tab !== profile);
    if (tabs.length === this.state.tabs.length || this.state.tabs.indexOf(profile) === to) return;
    tabs.splice(Math.max(0, Math.min(to, tabs.length)), 0, profile);
    this.set({ tabs });
  }
  select(window: string) {
    const profile = this.window(window)?.profile;
    if (profile) this.set({ profile, selected: { ...this.state.selected, [profile]: window } });
  }
  /** An import may have started in a terminal since the draft was offered. Check again before opening it. */
  async askAgent(draft: string) {
    const profile = askProfile(this.state);
    if (!profile) return;
    const status = await this.ask('importStatus', { profile });
    if (!status) return;
    this.importing(profile, status);
    if (askProfile(this.state) === profile) return this.newWindow(profile, { draft });
  }
  async remoteFolders(params: Params<'remoteFolders'>) {
    try { return await this.request('remoteFolders', params); } catch (error) { return { error: reason(error) }; }
  }
  changeDestination(window: WindowState, machine?: string, cwd?: string) {
    return this.ask('open', { profile: window.profile, role: 'connected', replace: window.id, machine, cwd });
  }
  /** A new connected window beside the profile's main chat. */
  async newWindow(profile: string, { draft, machine, cwd }: { draft?: string; machine?: string; cwd?: string } = {}) {
    const opened = await this.ask('open', { profile, role: 'connected', machine, cwd });
    if (!opened) return;
    if (draft) this.keep(opened.window.id, draft);
    this.put(opened.window);
    this.set({ selected: { ...this.state.selected, [profile]: opened.window.id } });
    return opened.window;
  }
  /** A profile's agents as its files have them now: those at work, and the newest `limit` of the others; a connected window's
   * own, `under` its conversation. */
  async readAgents(profile: string, limit?: number, under?: string) {
    const agents = await this.ask('agents', { profile, limit, ...under !== undefined && { under } }), key = listOf(profile, under);
    // It is asked for every two seconds while an agent works: the page is drawn again only when something changed.
    if (agents && JSON.stringify(agents) !== JSON.stringify(this.state.agents[key])) this.set({ agents: { ...this.state.agents, [key]: agents } });
  }
  /** What is still to be asked of each profile's refs, and what was asked or is being asked (`line:` and `run:` keys). */
  private readonly referring = new Map<string, { asked: Set<string>; lines: Place[]; runs: string[] }>();
  /** Looks up what the chat names by number (`Refs`): what every row drawn at once wants is asked together, once. One that fails
   * is asked again by the next row that wants it. */
  refer(profile: string, { lines, runs }: Wanted) {
    const at = this.referring.get(profile) ?? { asked: new Set<string>(), lines: [], runs: [] }, waiting = at.lines.length + at.runs.length;
    this.referring.set(profile, at);
    const known = this.state.refs[profile];
    for (const line of lines) if (!at.asked.has(`line:${line.id}+${line.n}`) && known?.lines[`${line.id}+${line.n}`] === undefined) { at.asked.add(`line:${line.id}+${line.n}`); at.lines.push(line); }
    for (const run of runs) if (!at.asked.has(`run:${run}`) && known?.runs[run] === undefined) { at.asked.add(`run:${run}`); at.runs.push(run); }
    if (!waiting && at.lines.length + at.runs.length) setTimeout(() => void this.looked(profile));
  }
  /** Asks for what is waiting to be, at most as much as one `refs` takes, and the rest next. An answer about a memory the
   * profile no longer has (`renumbered`) is not kept. */
  private async looked(profile: string) {
    const at = this.referring.get(profile);
    if (!at || !at.lines.length && !at.runs.length) return;
    const lines = at.lines.splice(0, REFS), runs = at.runs.splice(0, REFS);
    if (at.lines.length || at.runs.length) setTimeout(() => void this.looked(profile));
    try {
      const found = await this.request('refs', { profile, lines, runs });
      if (this.referring.get(profile) !== at) return;
      const known = this.state.refs[profile] ?? { lines: {}, runs: {} };
      const spans = new Map(found.lines.map(({ id, n, from, to }) => [`${id}+${n}`, { from, to }])), titles = new Map(found.runs.map(({ id, title }) => [id, title]));
      this.set({ refs: { ...this.state.refs, [profile]: {
        lines: { ...known.lines, ...Object.fromEntries(lines.map(({ id, n }) => [`${id}+${n}`, spans.get(`${id}+${n}`) ?? null])) },
        runs: { ...known.runs, ...Object.fromEntries(runs.map(id => [id, titles.get(id) ?? null])) },
      } } });
    } catch {
      // Nothing to say of it: the rows say what they did without it, and the next that wants it asks again.
      if (this.referring.get(profile) !== at) return;
      for (const { id, n } of lines) at.asked.delete(`line:${id}+${n}`);
      for (const run of runs) at.asked.delete(`run:${run}`);
    }
  }
  /** The messages of a profile are numbered again (another memory): when they were said is asked again, and what agents are
   * called is still known. */
  private renumbered(profile: string) {
    const runs = this.state.refs[profile]?.runs ?? {};
    this.referring.delete(profile);
    if (this.state.refs[profile]) this.set({ refs: { ...this.state.refs, [profile]: { lines: {}, runs } } });
  }
  /** The issues and pull requests a profile's main chat named, and what GitHub says of them by now. */
  async readGitHub(profile: string, limit?: number, fresh?: boolean) {
    const github = await this.ask('github', { profile, limit, fresh });
    if (github && JSON.stringify(github) !== JSON.stringify(this.state.github[profile])) this.set({ github: { ...this.state.github, [profile]: github } });
  }
  /** What a profile used in `range`, from its ledger as it is now. */
  async readUsage(profile: string, range?: string) {
    const usage = await this.ask('usage', { profile, range });
    if (usage && JSON.stringify(usage) !== JSON.stringify(this.state.usage[profile])) this.set({ usage: { ...this.state.usage, [profile]: usage } });
  }
  /** What a source's scan finds: the server keeps it, and `fresh` has it look again. */
  async scan(source: Source, fresh = false) {
    this.set({ scans: { ...this.state.scans, [source]: undefined } });
    try {
      const scan = await this.request('importScan', { source, fresh });
      this.set({ scans: { ...this.state.scans, [source]: scan } });
    } catch (error) { this.set({ scans: { ...this.state.scans, [source]: { error: reason(error) } } }); }
  }
  async scanMachine(machine: string) {
    const reading = {};
    this.set({ history: { ...this.state.history, [machine]: reading } });
    let result: MachineScans[string];
    try { result = { scans: await this.request('importMachine', { machine }) }; }
    catch (error) { result = { error: reason(error) }; }
    if (this.state.history?.[machine] === reading) this.set({ history: { ...this.state.history, [machine]: result } });
  }
  cancelPreview(profile: string) { void this.client?.request('importCancel', { profile }).catch(() => {}); }
  /** Sends a ChatGPT export to the server a piece at a time, and has it read. Why not, when it was refused. */
  async upload(file: File) {
    // Base64 is four characters for three bytes: a piece is as much of the file as the server takes in one.
    const piece = PIECE / 4 * 3;
    this.set({ uploading: { name: file.name, sent: 0, size: file.size } });
    try {
      for (let offset = 0; offset === 0 || offset < file.size; offset += piece) {
        const bytes = new Uint8Array(await file.slice(offset, offset + piece).arrayBuffer());
        let data = '';
        for (let at = 0; at < bytes.length; at += 0x8000) data += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
        await this.request('importUpload', { name: file.name, offset, data: btoa(data) });
        this.set({ uploading: { name: file.name, sent: Math.min(file.size, offset + piece), size: file.size } });
      }
    } catch (error) { return reason(error); }
    finally { this.set({ uploading: undefined }); }
    await this.scan('chatgpt', true);
  }
  /** What importing the picked conversations would bring, or why it cannot be said. */
  async preview(profile: string, picked: Params<'importPreview'>['picked']): Promise<{ preview?: ImportPreview; error?: string }> {
    try { return { preview: await this.request('importPreview', { profile, picked }) }; } catch (error) { return { error: reason(error) }; }
  }
  /** Keeps how a profile's import stands. One the page saw under way finished when pi-optchat's last finished import ended
   * after it began (a clock that stands still, as the screenshots' does, ends it when it began), and not when it was
   * discarded, here or anywhere: then the profile has another memory, which the chat and the
   * memory view read again. */
  private importing(profile: string, status: ImportStatus) {
    const before = this.state.imports[profile];
    if (JSON.stringify(status) === JSON.stringify(before)) return;
    const finished = before && before.state !== 'idle' && status.state === 'idle' && status.last && Date.parse(status.last.completed) >= Date.parse(before.created) ? status.last : undefined;
    // One that started and ended while the page looked elsewhere changed the memory too, though it is not said as done.
    const ended = status.state === 'idle' ? status.last?.completed : undefined;
    const renewed = finished || (before?.state === 'idle' && ended !== undefined && before.last?.completed !== ended);
    this.set({ imports: { ...this.state.imports, [profile]: status }, ...finished && { imported: { ...this.state.imported, [profile]: { added: finished.added } } } });
    // The messages are numbered again in the memory the import made: what was read of the one before goes, not merged in.
    if (renewed) {
      const { [profile]: _, ...logs } = this.state.logs;
      this.set({ logs });
      this.renumbered(profile);
      void this.read(profile);
      if (this.state.memory[profile]) void this.readMemory(profile);
    }
  }
  async readImport(profile: string) {
    const status = await this.client?.request('importStatus', { profile }).catch(() => undefined);
    if (status) this.importing(profile, status);
  }
  /** Starts, pauses, resumes or discards a profile's import, or says why not, in pi-optchat's words. */
  async startImport(profile: string, picked: Params<'importStart'>['picked'], mode: Params<'importStart'>['mode'], model?: ModelChoice) {
    try {
      const { [profile]: _, ...imported } = this.state.imported;
      this.set({ imported });
      this.importing(profile, await this.request('importStart', { profile, picked, mode, ...model && { model } }));
    } catch (error) { return reason(error); }
  }
  async controlImport(profile: string, action: Params<'importControl'>['action']) {
    try { this.importing(profile, await this.request('importControl', { profile, action })); } catch (error) { return reason(error); }
  }
  /** Forgets that an import finished, once its page has said so. */
  seenImport(profile: string) { const { [profile]: _, ...imported } = this.state.imported; this.set({ imported }); }
  /** Reads the commands a window's Pi knows, which starts that Pi: they are its extensions', its prompt templates and its skills. */
  async readCommands(window: string) {
    const answer = await this.client?.request('commands', { window }).catch(() => ({ commands: [] }));
    if (answer) this.set({ commands: { ...this.state.commands, [window]: answer.commands } });
  }
  /** The models a window's agent can run on. Asked quietly, and none where Pi cannot be asked: the page already says what
   * is missing then. */
  async readModels(window: string) {
    const models = await this.client?.request('models', { window }).catch(() => ({ models: [] }));
    if (models) this.set({ models: { ...this.state.models, [window]: models } });
  }
  /** Picks the model of a window's agent, or says why not: that is said in the list it was picked from. The window then
   * says what it runs on. */
  async setModel(window: string, model: ModelChoice) {
    try { await this.request('setModel', { window, model }); } catch (error) { return reason(error); }
  }
  /** An agent's chat: what was written of it since it was last read. */
  async readAgent(profile: string, id: string) {
    const key = `${profile}/${id}`, after = this.state.chats[key]?.total ?? 0, read = await this.ask('agent', { profile, id, after });
    const had = this.state.chats[key], total = had?.total ?? 0;
    // Asked twice at once, two answers start at the same message: of each, only what goes on from what is here is added, and
    // one with nothing new changes nothing.
    if (!read || read.total < total || (had && read.total === total && read.report === had.report && JSON.stringify(read.queued) === JSON.stringify(had.queued))) return;
    this.set({ chats: { ...this.state.chats, [key]: { total: read.total, messages: [...had?.messages ?? [], ...read.messages.slice(total - after).filter(isMessage)], report: read.report, ended: read.ended, queued: read.queued } } });
  }
  /** Tells an agent, interrupts it or stops it, and answers why not when it was refused: those are pi-optchat's words, to be
   * read whole where the agent is, so they are handed back and not shown as other failures are. What it did is then in the
   * profile's files, which the panel reads. */
  async act<M extends 'tellAgent' | 'interruptAgent' | 'stopAgent'>(method: M, params: Params<M>): Promise<string | undefined> {
    try {
      if (!this.client) throw new Error('Not connected to the server.');
      await this.client.request(method, params);
      // An agent resumed from its chat is no longer cut off.
      if (method === 'tellAgent') void this.findCutOff();
    } catch (error) { return reason(error); }
  }
  private tree(profile: string, change: (tree: Tree) => Tree) { this.set({ memory: { ...this.state.memory, [profile]: change(this.state.memory[profile] ?? NO_TREE) } }); }
  /** A profile's memory view as its files have it now. The lines that are open stay open, unless it is another memory by
   * now (the profile was moved to one, or its log is shorter): then nothing read of the old one holds. */
  async readMemory(profile: string) {
    const view = await this.ask('view', { profile }), before = this.state.memory[profile]?.view;
    // It is read again whenever the chat moves: the page is drawn again only when the view did.
    if (!view || JSON.stringify(view) === JSON.stringify(before)) return;
    const same = !before || view.memory === before.memory && view.total >= before.total;
    if (!same) this.renumbered(profile);
    this.tree(profile, tree => ({ ...same ? tree : NO_TREE, view }));
    // A tool call read before it had printed may have by now.
    await Promise.all(calling(this.state.memory[profile] ?? NO_TREE).map(id => this.original(profile, id)));
  }
  /** Which memory the page has the view of: an answer about another one, which came too late, is not kept. */
  private memoryOf(profile: string) { return this.state.memory[profile]?.view?.memory; }
  private async original(profile: string, id: number) {
    const of = this.memoryOf(profile), original = await this.ask('original', { profile, id });
    if (original && of === this.memoryOf(profile)) this.tree(profile, tree => ({ ...tree, originals: { ...tree.originals, [id]: original.messages } }));
  }
  /** What is under a line, read once: it is the same for as long as the memory is. */
  private async under(profile: string, line: Pick<Line, 'id' | 'n'>) {
    if (read(this.state.memory[profile] ?? NO_TREE, line)) return;
    if (line.n === 1) return this.original(profile, line.id);
    const of = this.memoryOf(profile), halves = await this.ask('zoom', { profile, id: line.id, n: line.n });
    if (halves && of === this.memoryOf(profile)) this.tree(profile, tree => ({ ...tree, under: { ...tree.under, [key(line)]: halves.lines } }));
  }
  /** Opens a line of the memory view into the two lines under it, or a line of one message into that message; or closes it. */
  async toggleLine(profile: string, line: Line) {
    this.tree(profile, tree => toggled(tree, line));
    await this.under(profile, line);
  }
  /** Searches the profile's memory for `text`, as its agent would: the messages that say it stand in the tree's place, newest
   * first. No text ends the search, and the tree is as it was. An answer that comes after other text was typed is not kept. */
  async search(profile: string, text: string) {
    this.tree(profile, ({ search, found, ...tree }) => text ? { ...tree, search: { ...search, text } } : tree);
    const page = text ? await this.ask('search', { profile, text }) : undefined;
    if (page) this.tree(profile, tree => tree.search?.text === text ? { ...tree, search: { text, answer: { of: text, ...page } } } : tree);
  }
  /** Asks for the messages older than those the search has, and adds them. Not while the answer for other text is on its way,
   * and asked for twice they are added once. */
  async moreFound(profile: string) {
    const { text, answer } = this.state.memory[profile]?.search ?? {}, before = answer?.hits.at(-1)?.id;
    if (text === undefined || answer?.of !== text || before === undefined) return;
    const page = await this.ask('search', { profile, text, before });
    if (page) this.tree(profile, tree => tree.search?.answer !== answer ? tree : { ...tree, search: { text, answer: { of: text, hits: [...answer.hits, ...page.hits], more: page.more } } });
  }
  /** Shows message `id` in the tree, or the line of `n` messages from it on: every line from the view down to it is opened,
   * and it is the one that was `found`. With no message, what the search found is shown again. */
  async find(profile: string, id?: number, n = 1) {
    if (id === undefined) return this.tree(profile, ({ found, ...tree }) => tree);
    const reach = () => path(this.state.memory[profile]?.view?.lines ?? [], id, n);
    // The search reads the log as it is now, which can be longer than the view the page has.
    if (!reach().length) await this.readMemory(profile);
    const down = reach(), last = down.at(-1);
    if (!last) return;
    this.tree(profile, tree => ({ ...tree, open: [...new Set([...tree.open, ...down.map(key)])] }));
    const text = this.state.memory[profile]?.search?.text;
    await Promise.all(down.map(line => this.under(profile, line)));
    // Unless the search was ended or is for other text by now: then the tree is open down to the message, and that is all.
    this.tree(profile, tree => tree.search?.text === text ? { ...tree, found: key(last) } : tree);
  }
  /** What is typed in a window and not sent yet. It is kept where the open profiles are, so it is there when the page is
   * opened again, and until it is sent or its window is gone. */
  draft(window: string) { return this.drafts()[window] ?? ''; }
  keep(window: string, text: string) { this.keepAll({ ...this.drafts(), [window]: text }); }
  private drafts() {
    const saved: unknown = JSON.parse(this.storage().getItem(DRAFTS) ?? '{}');
    return isObject(saved) ? Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
  }
  private keepAll(drafts: Record<string, string>) {
    // A browser with no room left keeps nothing more: the text is in the box, and is lost only to a reload.
    try { this.storage().setItem(DRAFTS, JSON.stringify(Object.fromEntries(Object.entries(drafts).filter(([, text]) => text)))); } catch {}
  }
  attach(window: string, images: Image[]) { this.set({ attached: { ...this.state.attached, [window]: images } }); }
  /** Sends your message, with its images. In a run it steers the agent, or with `later` waits until the agent has stopped. */
  async send(window: string, text: string, later = false, images: Image[] = []) {
    this.quiet(window);
    // It is in the chat at once, as Pi will have it (`Live.sent`). Not a command, which is no message (a skill is one), and not in a run, where
    // it waits under the chat until the agent reads it (`queued`).
    const isCommand = command(text), target = this.window(window);
    const shown = !isCommand && !target?.offline && target?.status !== 'running' && !(later && target?.queue);
    if (shown) this.live(window, live => ({ ...live, sent: { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text }, ...images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))] } }));
    const answer = await this.ask('prompt', { window, text, images, whenBusy: target?.offline || later ? 'followUp' : 'steer' });
    // Taken back unless it began a run, whose first record is Pi's copy of it: it was refused, it failed, or a run that began
    // meanwhile has it waiting.
    if (shown && answer?.disposition !== 'started') this.live(window, live => ({ ...live, sent: undefined }));
    // A message an extension answered itself (`handled`) was not sent, unless it is a command: pi-optchat refused it, and its
    // notice says why. So it is not lost, it counts as not sent.
    return answer !== undefined && (answer.disposition !== 'handled' || isCommand);
  }
  /** Takes a notice off the page, or all of a window's: they stand until they are dismissed or the next message is sent. */
  quiet(window: string, text?: string) { this.live(window, live => quiet(live, text)); }
  /** Only the page that asked for an edit gets the images and can save it. Switching windows keeps the edit;
   * losing the connection releases it on the server, so this page drops its copy too. */
  async editQueued(window: string, id: string) {
    const message = await this.ask('editQueued', { window, id });
    if (message) this.set({ edits: { ...this.state.edits, [window]: { id, ...message } } });
  }
  changeEdit(window: string, id: string, change: Partial<FollowUp>) {
    const edit = this.state.edits[window];
    if (edit?.id === id) this.set({ edits: { ...this.state.edits, [window]: { ...edit, ...change } } });
  }
  async finishEdit(window: string, id: string, message?: FollowUp) {
    if (!await this.ask('finishEdit', { window, id, message })) return;
    const { [window]: done, ...edits } = this.state.edits;
    if (done?.id === id) this.set({ edits });
  }
  queueAction(params: Params<'queueAction'>) { return this.ask('queueAction', params); }
  /** Aborting returns Pi's waiting messages but pauses app follow-ups. ⌥↑ takes both back, including follow-up images. */
  async takeBack(window: string, method: 'abort' | 'dequeue') {
    const queued: Result<'dequeue'> | undefined = await this.ask(method, { window });
    if (queued?.images?.length) this.attach(window, [...queued.images, ...this.state.attached[window] ?? []]);
    return queued ? [...queued.steering, ...queued.followUp] : [];
  }
  async regenerateTitle(window: string) { await this.ask('regenerateTitle', { window }); }
  async rename(window: string, name: string) { await this.ask('rename', { window, name }); }
  async complete(window: string, action?: Params<'complete'>['action']) { await this.ask('complete', { window, action }); }
  private files = new Map<string, Promise<boolean>>();
  /** Whether a path the chat named is a file in the window's folder: asked once a path and window, so a component can wait on
   * it with `use`. A file made since is a link once the page is opened again. */
  isFile(window: string, path: string, run?: string) {
    const key = `${window}\n${run ?? ''}\n${path}`;
    let file = this.files.get(key);
    // A request that failed (the server was away) is asked again the next time, not remembered as no file.
    if (!file) this.files.set(key, file = Promise.resolve().then(() => this.request('isFile', { window, path, run })).then(({ file }) => file, () => { this.files.delete(key); return false; }));
    return file;
  }
  /** The files and folders of the window's folder a message's `@` can name, for what is typed after it; none when the server
   * cannot say. */
  async mentions(window: string, query: string) {
    return (await this.client?.request('mentions', { window, query }).catch(() => undefined))?.mentions ?? [];
  }
  async openFile(window: string, path: string, line?: number, run?: string) { await this.ask('openFile', { window, path, line, run }); }
  async closeWindow(window: string) { await this.ask('close', { window }); }
  async forgetWindow(window: string) { await this.ask('close', { window, forget: true }); }
  resizeSidebar(sidebarWidth: number) { this.set({ sidebarWidth }); }
  toggleSidebar() { this.set({ sidebar: !this.state.sidebar }); }
  toggleShelf(shelf: Shelf) { this.set({ shelves: { ...this.state.shelves, [shelf]: !this.state.shelves[shelf] } }); }
  /** Answers a dialog, which then goes; one whose answer did not arrive stays to be answered again. */
  async answer(window: string, response: Omit<Params<'answer'>, 'window'>) {
    if (await this.ask('answer', { window, ...response })) this.expire(window, response.id);
  }
  /** Takes a dialog off the page: it was answered, or its time ran out and Pi went on without an answer. */
  private expire(window: string, id: string) {
    const key = `${window} ${id}`;
    clearTimeout(this.deadlines.get(key));
    this.deadlines.delete(key);
    this.live(window, live => without(live, id));
  }
  dismiss() { this.set({ error: undefined }); }
}
export const app = new App();
export const useApp = () => useSyncExternalStore(app.subscribe, () => app.state);
