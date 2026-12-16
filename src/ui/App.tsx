import { ChartColumnIcon, CircleCheckIcon, PanelLeftIcon, PanelRightIcon, SettingsIcon, XIcon } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentRef, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { canComplete, current } from '../window.ts';
import { busy, handingOff, polled } from './agents.ts';
import { AtWork, useAgents } from './Agents.tsx';
import type { Cite, Place } from './cite.ts';
import type { CiteAnchor } from './Cite.tsx';
import { Complete, useCompletionMenu } from './Complete.tsx';
import { Composer } from './Composer.tsx';
import { Queued } from './Queued.tsx';
import { CutOff, Stale } from './CutOff.tsx';
import type { MenuAction } from '../menu.ts';
import { keysOf, label, NEW_WINDOW_SHORTCUT, useMenu, useOverlay, useShortcuts } from './keys.ts';
import { FilesOffline, InWindow } from './Markdown.tsx';
import { MemoryView } from './Memory.tsx';
import { NO_TREE } from './memory.ts';
import { Outside } from './Outside.tsx';
import { Conversations } from './Reference.tsx';
import { Rename } from './Rename.tsx';
import { BESIDE, Panel, panelLabel, type Shown } from './Panel.tsx';
import { NewProfileDialog, ProfileName, Tabs } from './Profiles.tsx';
import { Settings, Welcome } from './Settings.tsx';
import { missing } from './Setup.tsx';
import { Sidebar, SidebarFrame } from './Sidebar.tsx';
import { KnownSkills } from './Skill.tsx';
import { skillsOf } from './commands.ts';
import { UpdateButton } from './Update.tsx';
import { updates } from './updates.ts';
import { app, listOf, mainOf, profileName, shelved, title, UNTITLED, useApp, type State } from './store.ts';
import { Timeline } from './Timeline.tsx';
import { chat, idle, logged, spoken } from './transcript.ts';
import { Button, Choice, cn, Spinner, useMedia } from './ui.tsx';
import { WindowMachine, WindowPicker } from './WindowPicker.tsx';
import { UsagePage } from './Usage.tsx';
import { ImportLine, ImportPage, useImport } from './Import.tsx';
import { underway, type Source } from './imports.ts';

/** A window that has not run yet. */
const NOTHING = idle();
const openWindow = (window: string) => app.select(window);
const SHOWS = [['Chat', false], ['Memory', true]] as const;

/** What the desktop app's menu bar asks of a profile's page, which its own shortcuts run too. */
type InProfile = Record<Exclude<MenuAction, Page | 'newProfile'>, () => void>;
/** The pages that stand in the chat's place, each one a thing the menu bar asks for. */
const PAGES = ['settings', 'usage', 'import'] as const satisfies readonly MenuAction[];
type Page = typeof PAGES[number];
const isPage = (action: MenuAction): action is Page => PAGES.some(page => page === action);
/** One profile: its windows on the left, the selected window's chat, and beside it its agents (and beside the main chat what
 * it named on GitHub), when they are opened. */
function Profile({ state, profile, onSettings, onMachines, onUsage, onNewProfile, onImport, ref }: { state: State; profile: string; onSettings: () => void; onMachines: () => void; onUsage: () => void; onNewProfile: () => void; onImport: () => void; ref: Ref<InProfile> }) {
  // The sidebar stands beside the chat in a wide window. In a narrow one it lies over the chat and is opened for one pick: a
  // window picked, a new one, Esc and a press beside it close it (`useOverlay`), and it is closed again whenever the window
  // is narrow anew. Its top row is then not what the desktop app's window is dragged by: Electron goes by the order in the
  // page, not by what is on top, and the sidebar's buttons would drag instead of being pressed. Beside the chat it is the
  // app's (`state.sidebar`): closed, it stays closed in another profile, after Settings and when the page is opened again.
  const wide = useMedia('(min-width: 48rem)'), [over, setOver] = useState(false);
  const sidebar = wide ? state.sidebar : over, covered = sidebar && !wide, toggle = () => wide ? app.toggleSidebar() : setOver(shown => !shown);
  const drawer = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null), panelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (wide) setOver(false); }, [wide]);
  useCompletionMenu();
  useOverlay(covered, () => setOver(false), drawer, opener);
  // The main chat as the agent reads its memory, in the chat's place. A message sent from there is answered in the chat.
  const [remembering, setMemory] = useState(false), toChat = useCallback(() => setMemory(false), []);
  const windows = state.windows.filter(window => window.profile === profile);
  const window = windows.find(w => w.id === state.selected[profile]) ?? windows.find(w => w.id === mainOf(profile));
  // What the sidebar shows, and in its order what ⌥ and a digit pick.
  const list = shelved(windows, state.shelves, window?.id ?? '', state.agents[profile]?.handing), ids = list.rows.map(window => window.id).join(' ');
  const live = (window && state.live[window.id]) ?? NOTHING, log = state.logs[profile], session = window && state.sessions[window.id];
  // The main chat is the profile's log. A connected window's conversation is only in its Pi until it is handed off.
  const own = window?.role === 'connected', memory = remembering && !own;
  // Whose agents this chat has: the profile's, beside the main chat; a connected window's own, by its conversation (its
  // subagents run in the main chat's Pi with it as their parent), once it has one. A window with none yet has no panel.
  const parent = own ? window.agent : undefined, delegates = !own || parent !== undefined;
  // What the panel beside each window shows, while it is open there: `agent` is the agent whose chat is open in it. A connected
  // window's next conversation (after Complete, or a new Pi) has agents of its own, so it is kept by conversation too.
  const shown = listOf(window?.id ?? '', parent);
  const [panels, setPanels] = useState<Record<string, Shown | undefined>>({}), panel = panels[shown];
  const setPanel = useCallback((open?: Shown) => setPanels(panels => ({ ...panels, [shown]: open })), [shown]);
  const openAgent = useCallback((agent?: string) => setPanel({ agent }), [setPanel]);
  // What the update button has to say, which keeps it in the top row while the sidebar is closed.
  const heard = updates(state);
  const since = window?.since, run = useMemo(() => current({ since }, live.messages), [since, live.messages]);
  const before = useMemo(() => own ? spoken(current({ since }, session ?? [])) : logged(log?.messages ?? []), [own, since, session, log?.messages]);
  const next = own ? undefined : log?.total;
  const items = useMemo(() => chat(before, { ...live, messages: run }, next), [before, run, live.streaming, live.sent, next]);
  // The skills the window's Pi lists, once it was asked: a message it has not read yet names them by their chips already.
  const commands = window && state.commands[window.id], known = useMemo(() => skillsOf(commands ?? []).map(({ name }) => name), [commands]);
  const name = window && title(window, state), composer = useRef<ComponentRef<typeof Composer>>(null), [renaming, setRenaming] = useState(false);
  // What is cited, in the chat or in the memory view, goes into the message under it. A chat that a Pi outside the app has
  // takes no message. Switching between chat and memory view closes any open citation comment popover without losing its chip.
  const cite = window?.outside ? undefined : (cite: Cite, anchor?: CiteAnchor) => composer.current?.cite(cite, anchor);
  useEffect(() => { composer.current?.closeComment(); }, [memory]);
  // ⇧⌘F searches the memory, from the chat too: the view is on the page before the keys go to its search box, with `text` in it
  // when the chat's find hands on what it looked for. Not from the panel, whose keys are its own: as a sheet it lies over the
  // view, and the box under it cannot take them. The memory is the main chat's: asked for from a connected window, it is shown there.
  const main = () => { if (own) app.select(mainOf(profile)); };
  const box = useRef<HTMLInputElement>(null), timeline = useRef<ComponentRef<typeof Timeline>>(null);
  const search = (text?: string) => { setOver(false); flushSync(() => { main(); setMemory(true); }); if (text) void app.search(profile, text); box.current?.focus(); box.current?.select(); };
  // ⌘F finds in what is shown: in the chat (`Find`), and in the memory view with its search. A chat with nothing said has nothing to find in.
  const find = () => { if (memory) return search(); setOver(false); timeline.current?.find(); };
  // What a message cites is shown where it is in the memory view.
  const recall = useCallback((at: Place) => { setOver(false); if (own) app.select(mainOf(profile)); setMemory(true); void app.find(profile, at.id, at.n); }, [profile, own]);
  const newWindow = () => { setOver(false); void app.newWindow(profile); }, remember = () => { main(); setMemory(shown => own || !shown); };
  useShortcuts(() => ({ 'mod+f': find, 'mod+shift+f': () => search() }), [profile, own, memory], 'chat', 'memory');
  useShortcuts(() => ({
    [NEW_WINDOW_SHORTCUT]: newWindow,
    'mod+b': toggle,
    'alt+m': remember,
    ...Object.fromEntries(ids.split(' ').slice(0, 9).map((id, index) => [`alt+${index + 1}`, () => { setOver(false); app.select(id); }])),
  }), [profile, ids, own, wide]);
  // The menu bar runs the same, from wherever the focus is. The panel as a sheet lies over all of it, and is closed first.
  const sheet = !useMedia(BESIDE), under = (run: () => void) => () => { if (sheet) setPanel(undefined); run(); };
  // Its Find is the panel's while the keys are, with an agent's chat open there.
  const agentChat = useRef<ComponentRef<typeof Timeline>>(null);
  const findHere = () => keysOf(document.activeElement) === 'panel' && agentChat.current ? agentChat.current.find() : under(find)();
  useImperativeHandle(ref, () => ({ newWindow: under(newWindow), sidebar: under(toggle), memory: under(remember), find: findHere, search: under(search) }));
  // What of the main chat says its agents changed: its Pi started or stopped, an agent was started or ended, a report came.
  const pulse = [window?.status, live.status.optchat, live.messages.length, log?.total].join(' ');
  // What says a turn of it began or ended, for what reads the whole log: that is too much to do at every message.
  const turn = [window?.status, log?.total, state.connection].join(' ');
  // A Pi that has stopped counts nothing: its last status line still stands, and is about agents that went with it.
  // A connected window's status line counts none of its agents, which run in the main chat's Pi: its own list, read every two
  // seconds while one works, says.
  const agents = delegates ? state.agents[listOf(profile, parent)]?.agents : undefined;
  const agentsWork = busy(window?.status === 'stopped' || own ? undefined : live.status.optchat, panel || own ? agents : undefined);
  // An import takes the profile's chat: pi-optchat takes no message until it is over. A new session after it is a new log.
  useImport(profile, turn);
  const importing = underway(state.imports[profile]);
  // The connected windows whose handoff the main chat's Pi is writing, which are read for until it is done, as agents at work are,
  // and from a connected window too, whose sidebar has them: by what the owner says, whichever window is shown. Its status line
  // counts them; a Pi in a terminal says nothing, so then they are looked for.
  const handing = state.agents[profile]?.handing, owner = windows.find(({ id }) => id === mainOf(profile));
  const owns = owner?.status === 'stopped' ? undefined : owner && state.live[owner.id]?.status.optchat, outside = owner?.outside !== undefined;
  useAgents(profile, { closed: own || !panel, pulse: `${pulse} ${owns}`, busy: handingOff(owns, state.agents[profile]) || polled(own ? [] : agents ?? [], outside) || !own && agentsWork, connected: state.connection === 'open' });
  // A connected window's own chat says when its agents start and report, so only one of them at work has it read again and again.
  useAgents(profile, { under: parent, closed: own && parent !== undefined && !panel, pulse, busy: polled(agents ?? [], window?.outside !== undefined), connected: state.connection === 'open' });
  const [resumeSlot, setResumeSlot] = useState<HTMLSpanElement | null>(null);
  if (!window) return <p className="m-auto text-muted-foreground text-sm">Opening {profileName(state, profile)}…</p>;
  const more = !own && log?.start;
  const queued = [...live.queued.steering, ...live.queued.followUp];
  const queue = (queued.length > 0 || !!window.queue?.items.length) && <Queued resumeSlot={setResumeSlot} messages={queued} later={live.queued.followUp.length} window={window} />;
  // Nothing has been said here, as far as is known: a window that may have a conversation waits for it rather than say so.
  const fresh = items.length === 0 && !queue && (own ? window.status === 'stopped' || session !== undefined : log !== undefined);
  // A file the chat names is looked for in the folder this window runs in (the panel and the memory view are the main chat's).
  return (
    <InWindow value={window.id}><FilesOffline value={!!window.offline}><Conversations value={{ profile, state, agents, openAgent: delegates ? openAgent : undefined }}><div className="flex min-h-0 flex-1">
      {sidebar && <SidebarFrame ref={drawer} wide={wide} panel={!!panel && delegates && !sheet} width={state.sidebarWidth}>
        <Sidebar state={state} profile={profile} list={list} selected={window.id} onMachines={onMachines} onPick={() => setOver(false)} />
      </SidebarFrame>}
      {sidebar && <button type="button" aria-label="Close the sidebar" onClick={() => setOver(false)} className="enter fixed inset-0 z-30 bg-black/20 md:hidden dark:bg-black/60" />}
      {/* The keys in this column are the chat's, or the memory view's while that stands in its place (keys.ts): its top row
          too, where the focus is right after the memory view is chosen. */}
      <main data-keys={memory ? 'memory' : 'chat'} className="flex min-w-0 flex-1 flex-col bg-background">
        <header className={cn('@container flex h-(--topbar-height) shrink-0 items-center gap-2 px-3 sm:px-5', !covered && 'window-bar', sidebar ? 'max-md:window-start' : 'window-start', !(panel && delegates && !sheet) && 'window-end')}>
          <Button ref={opener} variant="ghost-muted" size="icon-sm" aria-label="Toggle the sidebar" aria-pressed={sidebar} onClick={toggle}><PanelLeftIcon /></Button>
          {/* The update button is at the sidebar's foot. With the sidebar closed it is here, while it has something to say; on a
              narrow page, where the row is full, only while that is for you to act on, and not while something looks or installs. */}
          {!sidebar && (heard.available || heard.failed || heard.busy) && <UpdateButton state={state} below className={cn('-ms-1', !heard.available && !heard.failed && 'max-md:hidden')} />}
          {state.tabs.length === 1 && <><ProfileName state={state} profile={profile} onNew={onNewProfile} onImport={onImport} /><span aria-hidden="true" className="-ms-1.5 text-muted-foreground/50 text-sm">/</span></>}
          {/* A connected window's name is renamed with a double-click, as its row in the sidebar is: so in the desktop app it is
              not what drags the window, whose title bar would take the double-click. A box is for the window it was opened on. */}
          <div className="flex min-w-0 items-center gap-2 @max-xl:flex-col @max-xl:items-stretch @max-xl:gap-0">
            {own && renaming ? <Rename key={window.id} window={window.id} name={name ?? ''} done={() => setRenaming(false)} className="h-7 w-64 max-w-full font-medium" />
              : <h1 onDoubleClick={own ? () => setRenaming(true) : undefined} className={cn('min-w-0 truncate font-medium text-sm', window.titling && 'opacity-55', name === UNTITLED && 'text-muted-foreground', own && '[-webkit-app-region:no-drag]')}>{name}</h1>}
            {window.machine && <WindowMachine machine={window.machine} cwd={window.cwd} className="max-w-40 shrink-0 [-webkit-app-region:no-drag] @max-xl:max-w-full @max-xl:border-0 @max-xl:p-0" />}
          </div>
          <span className="flex-1" />
          {!own && (
            <Choice label="What the page shows" name={`shows-${profile}`} title={`Chat or memory view (${label('alt+m')})`} options={SHOWS} value={memory} onChange={setMemory} />
          )}
          {window.completed ? <span title="Handed to the main chat" className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground [-webkit-app-region:no-drag]">
            <CircleCheckIcon className="size-3.5" /><span className="@max-xl:sr-only">Completed</span>
          </span> : window.completing ? <Button variant="outline" disabled><Spinner />Handing off…</Button>
            : canComplete(window) && <Complete key={`complete:${window.id}`} window={window} compact={!!window.machine && !wide} />}
          {delegates && (
            <Button ref={panelButton} variant="ghost-muted" size="icon-sm" aria-label={panelLabel(parent)} title={agentsWork ? `${panelLabel(parent)}: agents are working` : panelLabel(parent)} aria-pressed={panel !== undefined}
              className="aria-pressed:bg-accent aria-pressed:text-foreground" onClick={() => setPanel(panel ? undefined : {})}>
              <PanelRightIcon />{agentsWork && <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-sky-500 dark:bg-sky-300/80" />}
            </Button>
          )}
          <Button variant="ghost-muted" size="icon-sm" aria-label="Usage" title="Usage: what this profile cost" onClick={onUsage}><ChartColumnIcon /></Button>
          <Button variant="ghost-muted" size="icon-sm" aria-label="Settings" title="Settings" onClick={onSettings}><SettingsIcon /></Button>
        </header>
        <KnownSkills key={window.id} value={known}>
          {/* An empty window says what it is, with the composer under it in the middle of the page, as T3 Code's new thread does. */}
          {memory ? <MemoryView tree={state.memory[profile] ?? NO_TREE} profile={profile} window={window} pulse={turn} box={box} onCite={cite} onImport={onImport} /> : fresh ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-end gap-2 px-6 pb-7 text-center">
              <h2 className="max-w-full truncate font-normal text-2xl tracking-tight sm:text-3xl">{!own ? profileName(state, profile) : window.completed ? 'Completed' : 'New connected window'}</h2>
              <p className="max-w-xl text-balance text-muted-foreground text-sm">
                {!own ? <>One chat that remembers everything. <button type="button" onClick={onImport} className="rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">Import your history</button> from Claude Code, Codex, Pi or ChatGPT.</> : window.completed ? 'The main chat has this conversation. Your next message starts a new one.' : 'Its own conversation, with this profile\'s memory. Complete hands it to the main chat.'}
              </p>
              {window.unused && !window.completed && !window.offline && <WindowPicker state={state} profile={profile} window={window} onMachines={onMachines} />}
            </div>
          ) : <Timeline ref={timeline} items={items} live={live} running={!window.offline && window.status === 'running'} starting={!window.offline && window.status === 'starting'} profile={profile} loading={log?.loading} older={more ? () => void app.older(profile) : undefined} onAgent={delegates ? openAgent : undefined} onCite={cite} logged={own ? undefined : log?.messages.at(-1)?.i} onPlace={recall} onMemory={search} agents={agents} windows={windows} handing={handing} onWindow={openWindow} footer={queue} />}
          {!panel && agentsWork && agents && (
            // The line goes when the panel opens: the focus goes first to the panel's button, where closing the panel brings it back.
            <AtWork agents={agents} under={parent} onOpen={() => { panelButton.current?.focus(); setPanel({}); }} />
          )}
          {importing && !own ? <ImportLine status={importing} onShow={onImport} /> : window.outside ? <Outside window={window} outside={window.outside} models={state.models[window.id]} /> : <Composer key={state.edits[window.id]?.id} ref={composer} resumeSlot={resumeSlot} state={state} window={window} live={live} chat={items} onMachines={onMachines} onSend={toChat} />}
          {fresh && !memory && <div className="flex-[1.6]" />}
        </KnownSkills>
      </main>
      {panel && delegates && <Panel key={shown} state={state} profile={profile} under={parent} shown={panel} pulse={pulse} turn={turn} outside={outside} chat={agentChat} onShow={setPanel} />}
    </div></Conversations></FilesOffline></InWindow>
  );
}
export function App() {
  // The page in the chat's place, if one is: the settings, or what the profile in front used.
  const state = useApp(), [page, setPage] = useState<Page | 'machines'>(), settings = page === 'settings' || page === 'machines', needs = missing(state);
  // The New Profile dialog, and the sources its second step picked for the Import page.
  const [naming, setNaming] = useState<{ made?: string }>(), name = () => setNaming({}), [from, setFrom] = useState<Source[]>([]);
  const toImport = (sources: Source[] = []) => { setFrom(sources); setPage('import'); };
  const toSettings = () => setPage(settings ? undefined : 'settings'), chat = useRef<InProfile>(null);
  // The first profile, made on the first page or in the settings: the chat takes their place, and is asked what history it
  // brings once the setup has what a chat needs (before, nothing could be imported).
  const first = (made: string) => { if (needs) return; setPage(undefined); setNaming({ made }); };
  // Such a page is in place of the chat, so Esc there closes it: a run is stopped from the chat, where it can be seen. None
  // is opened under the New Profile dialog, which ends on the new chat.
  useShortcuts(() => naming ? {} : { 'mod+,': toSettings, ...page && { escape: () => setPage(undefined) } }, [page, naming]);
  // The desktop app's menu bar. What it asks of a profile's page is done there, with that page in front, once the profile's
  // chat is there to do it in: the menu may have opened the window to ask. Without a profile there is nothing to do it to:
  // the first page is put in front, with the focus where a profile is named.
  const connecting = state.connection === 'connecting', opening = state.profile !== undefined && !state.windows.some(window => window.profile === state.profile);
  useMenu(action => {
    if (connecting) return false;
    if (naming) return;
    // The menu's Settings… opens them and never closes them, as its key does.
    if (action === 'settings') return setPage('settings');
    // A profile after the first is named in a dialog. The first is named on the first page, as below.
    if (action === 'newProfile' && state.profile) return name();
    if (opening) return false;
    if (action === 'import' && state.profile) return toImport();
    if (isPage(action) && state.profile) return setPage(action);
    flushSync(() => setPage(undefined));
    if (!isPage(action) && action !== 'newProfile' && chat.current) chat.current[action](); else document.querySelector<HTMLElement>('[aria-label="Profile name"]')?.focus();
  }, [connecting, opening, state.profile, naming]);
  return (
    <div className="flex h-dvh flex-col">
      {state.tabs.length > 1 && <Tabs state={state} onNew={name} onImport={() => toImport()} />}
      {/* The new profile is opened in the chat's place: a page that stood there gives way to it. Started empty, the keys go to the new profile's chat, which was opened behind the dialog. */}
      {naming && <NewProfileDialog state={state} made={naming.made} onMade={() => setPage(undefined)} onImport={toImport}
        onClose={made => { setNaming(undefined); if (made) document.querySelector<HTMLElement>('[aria-label="Message"]')?.focus(); }} />}
      {/* What the app has to tell you (`notice`). The desktop app has them at the foot: its window's buttons are in the top row. */}
      {state.connection === 'lost' && <p role="status" className="notice enter shrink-0 bg-warning-surface px-4 py-1.5 text-center text-warning-foreground text-xs">The server is not answering. Trying again…</p>}
      {state.connection === 'refused' && <p role="status" className="notice enter shrink-0 bg-warning-surface px-4 py-1.5 text-center text-warning-foreground text-xs">This page's address has no token, or one from before the server started again. Open the address the server printed.</p>}
      {state.error && (
        <p role="alert" className="notice enter flex shrink-0 items-center justify-center gap-2 bg-error-surface px-4 py-1.5 text-error-foreground text-xs">
          <span className="min-w-0 truncate">{state.error}</span><button type="button" aria-label="Dismiss" onClick={() => app.dismiss()} className="rounded-sm p-0.5 hover:bg-foreground/10"><XIcon className="size-3" /></button>
        </p>
      )}
      <CutOff state={state} />
      <Stale state={state} />
      {needs && !settings && state.profile && (
        <p role="status" className="notice enter flex shrink-0 items-center justify-center gap-2 bg-warning-surface px-4 py-1.5 text-warning-foreground text-xs">
          {needs}.<button type="button" onClick={() => setPage('settings')} className="rounded-sm font-medium underline underline-offset-2">Set up</button>
        </p>
      )}
      {settings ? <Settings state={state} initial={page === 'machines' ? 'machines' : undefined} onClose={() => setPage(undefined)} onMade={first} />
        : page === 'import' && state.profile ? <ImportPage key={state.profile} state={state} profile={state.profile} from={from} onClose={() => setPage(undefined)} onChat={() => setPage(undefined)}
          onMemory={() => { flushSync(() => setPage(undefined)); chat.current?.memory(); }} />
        : page && state.profile ? <UsagePage key={state.profile} state={state} profile={state.profile} onClose={() => setPage(undefined)} />
        : state.profile ? <Profile ref={chat} key={state.profile} state={state} profile={state.profile} onSettings={() => setPage('settings')} onMachines={() => setPage('machines')} onUsage={() => setPage('usage')} onNewProfile={name} onImport={() => toImport()} />
        : state.connection === 'connecting' ? <p className="m-auto text-muted-foreground text-sm">Connecting…</p>
        : <Welcome state={state} onMade={first} />}
    </div>
  );
}
