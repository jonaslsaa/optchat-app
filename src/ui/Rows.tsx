import { ArrowRightIcon, BotIcon, CheckIcon, ChevronRightIcon, CircleSlashIcon, EyeIcon, GlobeIcon, HistoryIcon, MessagesSquareIcon, MonitorIcon, SearchIcon, SquarePenIcon, StickyNoteIcon, TerminalIcon, WifiOffIcon, WrenchIcon, XIcon, type LucideIcon } from 'lucide-react';
import { createContext, memo, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { working as agentWorks } from '../agent.ts';
import type { Agent, WindowState } from '../protocol.ts';
import { among, doing, named, stood } from './agents.ts';
import { CiteButton, CiteGroup, type CiteMessage } from './Cite.tsx';
import { asTyped, inlined, previewed, written, type Cite, type Place } from './cite.ts';
import { lookupText } from './memory.ts';
import { Markdown, useImageFailure } from './Markdown.tsx';
import { act, NOTHING_WANTED, openedWindow, started, thoughtLine, took, wanted, worked, type Names, type OpenedWindow, type Part, type Step, type Thinking, type Tool, type Wanted } from './transcript.ts';
import { Button, cn, CopyButton, Spinner, StatusDot } from './ui.tsx';
import { token } from './safe.ts';
import { Picture } from './Picture.tsx';
import { KnownSkills, Skills, Typed } from './Skill.tsx';
import { app, called, mainOf, naming, UNTITLED } from './store.ts';
import { WindowMachine } from './WindowPicker.tsx';
import { WorkLogDetails, WorkLogRow } from './WorkLog.tsx';

/** The rows of the chat. They only draw: what a row says is worked out in `parts` (transcript.ts). Each is drawn again only when
 * its part changed, so a reply that streams does not redraw the chat above it. Their class strings are T3 Code's timeline rows
 * (MIT, see THIRD_PARTY_NOTICES.md). */

type Of<T extends Part['type']> = Extract<Part, { type: T }>;
const clock = (date: string) => new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const Time = ({ date }: { date: string }) => <time dateTime={date} title={new Date(date).toLocaleString()} className="select-none text-muted-foreground text-xs tabular-nums">{clock(date)}</time>;
/** The line that something is folded under, which opens it. */
function Fold({ open, toggle, children }: { open: boolean; toggle: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-expanded={open} onClick={toggle} className="flex max-w-full select-none items-center gap-1 rounded-md px-1 text-muted-foreground text-sm tabular-nums leading-relaxed transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70">
      <ChevronRightIcon className={cn('size-3.5 transition-transform duration-200', open && 'rotate-90')} />{children}
    </button>
  );
}
/** Shows long text a few lines high (`short`: fewer), with a button for the rest. Find in the chat opens it at once
 * (`beforematch`, find.ts) when what it found is in the part that is cut off. */
export function Clamp({ text, lines, short = false, children }: { text: string; lines: number; short?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (text.length <= lines * 100 && text.split('\n').length <= lines) return children;
  return (
    <>
      <div data-clamp={open ? undefined : ''} ref={cut => { const found = () => flushSync(() => setOpen(true)); cut?.addEventListener('beforematch', found); return () => cut?.removeEventListener('beforematch', found); }}
        className={cn(!open && 'overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]', !open && (short ? 'max-h-28' : 'max-h-44'))}>{children}</div>
      <Button variant="ghost-muted" size="xs" className="-ms-1.5 mt-1" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show full message'}</Button>
    </>
  );
}

/** A live image, a named picture in the profile, or a subagent's saved tool result (`run/index`). */
function source(profile: string, image: string) {
  if (image.startsWith('data:')) return image;
  const path = `/images/${profile}/${image}`;
  return image.includes('/') ? `${path}?token=${encodeURIComponent(token)}` : path;
}
/** The cite card, and the images of a message that is only images, sit 6px in from the bubble's edges they meet, so their 10px
 * corners follow the bubble's 16px ones (16 = 10 + 6). Images with words keep to the words' 12px edge, and their corners to
 * 4px (16 = 4 + 12). A message that only cites is its card, which the bubble hugs. */
const BLEED = '-mx-1.5 first:-mt-1.5 last:-mb-1.5';
/** Your message: a bubble on the right, with the images you sent, and what it cites, whose quotes go to what they quote
 * (`onFollow`). Where it can be cited (`onCite`), it is cited as what you wrote (`written`): what it cites itself the agent
 * finds where the citation sends it. */
export const UserRow = memo(function UserRow({ part, profile, onPlace, onFollow, onCite }: { part: Of<'user'>; profile: string; onPlace?: (at: Place) => void; onFollow?: (cite: Cite) => void; onCite?: CiteMessage }) {
  // The message as it was sent: copied, it is pasted into the box as it was, with what it cites and the skill as it was typed.
  const sent = asTyped(part), typed = written(part), alone = !part.text && !part.skills.length && part.cites.length === 0, known = useContext(KnownSkills);
  // Until Pi's copy is here, a skill it lists is shown as it will be sent; after, only the skills Pi did send are.
  const shown = part.pending ? previewed(part, known) : part, { pieces, above } = inlined(shown.text, shown.skills);
  return (
    <div className="group flex flex-col items-end gap-1 pt-2 pb-1">
      <div data-gallery="" className="relative min-w-0 max-w-[80%] rounded-2xl bg-message p-3 text-message-foreground">
        {part.images.length > 0 && <div className={cn(alone ? BLEED : 'mb-2', 'flex flex-wrap gap-2')}>{part.images.map((image, at) => <Picture key={at} src={source(profile, image)} className={cn('max-h-48', alone ? 'rounded-[10px]' : 'rounded-sm')} />)}</div>}
        <Skills skills={above} className={cn((shown.text || part.cites.length > 0) && 'mb-1')} />
        {part.cites.length > 0 && <CiteGroup cites={part.cites} onOpen={onPlace} onFollow={onFollow} className={cn(BLEED, shown.text && 'mb-2')} />}
        {shown.text && <Clamp text={shown.text} lines={12}><Typed pieces={pieces} data-cite={part.key} className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]" /></Clamp>}
      </div>
      <div className="flex max-w-[80%] items-center gap-1.5 pe-1 opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover:opacity-100">{sent && <CopyButton text={sent} label="Copy message" />}{onCite && typed && <CiteButton label="Cite message" onCite={anchor => onCite(typed, { id: part.key, n: 1 }, anchor)} />}<Time date={part.date} /></div>
    </div>
  );
});
/** An opening prompt sent by another agent (Main chat or a sibling connected window), never a user bubble: left-aligned
 * card with clear sender attribution, Markdown body, and Copy/Cite controls. */
export const AgentPromptRow = memo(function AgentPromptRow({ part, profile, onWindow, onCite }: { part: Of<'prompt'>; profile: string; onWindow?: (window: string) => void; onCite?: CiteMessage }) {
  const { by } = part;
  const wants = useMemo(() => by.kind === 'window' ? { lines: [], runs: [by.agent] } : NOTHING_WANTED, [by]);
  const names = useNames(profile, wants), known = by.kind === 'window' ? names.run?.(by.agent) : undefined;
  const target = useSyncExternalStore(onWindow ? app.subscribe : UNFOLLOWED, () => !onWindow ? undefined
    : (by.kind === 'main' ? app.state.windows.find(w => w.id === mainOf(profile)) : app.state.windows.find(w => w.profile === profile && w.agent === by.agent))?.id);
  const label = by.kind === 'main' ? 'Main chat agent'
    : known ? `“${known}” agent`
    : <>connected window <span className="font-mono">{by.agent}</span> agent</>;
  const tip = by.kind === 'main' ? (target ? 'Open Main chat' : undefined)
    : target ? `Open ${known ? `“${known}”` : 'source window'} (${by.agent})` : `Connected window ${by.agent}`;
  const sender = target && onWindow
    ? <button type="button" title={tip} onClick={() => onWindow(target)} className="cursor-pointer rounded-sm font-medium text-foreground/85 outline-none hover:text-foreground hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring/70">{label}</button>
    : <span title={tip} className="font-medium text-foreground/85">{label}</span>;
  return (
    <div data-gallery="" className="group pt-2 pb-4">
      <div className="rounded-xl border border-border/70 bg-card px-3.5 py-3 dark:bg-card/60">
        <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-secondary-label text-xs">
          <BotIcon className="size-3.5 shrink-0 text-info-foreground" />
          <span className="min-w-0 truncate">Opened by {sender}</span>
          <span className="flex-1" />
          <span className="-my-1 flex items-center opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover:opacity-100">
            {part.text && <CopyButton text={part.text} label="Copy opening prompt" />}
            {onCite && part.text && <CiteButton label="Cite opening prompt" onCite={anchor => onCite(part.text, { id: part.key, n: 1 }, anchor)} />}
          </span>
          <Time date={part.date} />
        </div>
        <Skills skills={part.skills} className={cn((part.text || part.images.length > 0) && 'mb-2')} />
        {part.images.length > 0 && <div className={cn(part.text && 'mb-2', 'flex flex-wrap gap-2')}>{part.images.map((image, at) => <Picture key={at} src={source(profile, image)} className="max-h-48 rounded-sm" />)}</div>}
        {part.text && <div data-cite={part.key}><Clamp text={part.text} lines={14}><Markdown text={part.text} /></Clamp></div>}
      </div>
    </div>
  );
});
export const NoteRow = memo(function NoteRow({ part }: { part: Of<'note'> }) {
  return (
    <div className="flex gap-2 pb-4 text-secondary-label">
      <StickyNoteIcon className="mt-0.5 size-4 shrink-0" />
      <Clamp text={part.text} lines={6}><Markdown text={part.text} className="text-secondary-label" /></Clamp>
    </div>
  );
});

const ICONS: [RegExp, LucideIcon][] = [[/bash|shell|exec/, TerminalIcon], [/read|view|cat/, EyeIcon], [/write|edit|patch/, SquarePenIcon], [/grep|find|search|ls|glob/, SearchIcon], [/web|fetch|http/, GlobeIcon], [/window/, MessagesSquareIcon], [/^computer$/, MonitorIcon], [/spawn|tell|agent/, BotIcon], [/zoom|date/, HistoryIcon]];
/** A tool's icon, by its name: the chat's rows and the memory's lines have the same. */
export const toolIcon = (name: string) => ICONS.find(([pattern]) => pattern.test(name))?.[1] ?? WrenchIcon;
const Output = ({ children, className }: { children: ReactNode; className?: string }) => <pre className={cn('max-h-64 cursor-text select-text overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-secondary px-2.5 py-2 font-mono text-2xs text-secondary-label leading-relaxed dark:border-transparent dark:bg-input/32', className)}>{children}</pre>;
/** A line of a diff, or of what an edit was given, in the colour of its change. */
const CHANGES = { removed: 'bg-destructive/8 text-destructive-foreground dark:bg-destructive/14', added: 'bg-success-foreground/8 text-success-foreground dark:bg-success-foreground/12' };
/** A picture a tool returned, small (T3 Code's 16rem), and in its place a word that it is gone when the profile no longer has it. */
function ToolImage({ src }: { src: string }) {
  const { gone, onError } = useImageFailure(src);
  if (gone) return <p className="text-2xs text-secondary-label">Image unavailable</p>;
  return <Picture src={src} alt="What the tool returned" className="max-h-64 max-w-full rounded-md border border-border/60" onError={onError} />;
}
/** Whether a chat's rows are numbered as the profile's log is (the main chat, the memory view), so that how far back a call
 * looked can be counted in messages. */
export const InLog = createContext(false);
/** What the page knows of what a row names by number, to say it in words (`Names`): it looks up what the row `wants` and does
 * not know yet, and the row is drawn again when that comes. A row that names nothing does not follow the store; one drawn
 * while the server is away asks once it is back. */
export function useNames(profile: string, wants: Wanted): Names {
  const logged = useContext(InLog), any = wants.lines.length > 0 || wants.runs.length > 0, subscribe = any ? app.subscribe : UNFOLLOWED;
  const refs = useSyncExternalStore(subscribe, () => any ? app.state.refs[profile] : undefined), open = useSyncExternalStore(subscribe, () => any && app.state.connection === 'open');
  const windows = useSyncExternalStore(subscribe, () => any ? app.state.windows : NO_WINDOWS), agents = useSyncExternalStore(subscribe, () => any ? app.state.agents[profile]?.agents : undefined);
  const asked = JSON.stringify(wants);
  // Asked again when what is known changes: what a renumbered memory no longer knows is asked for anew.
  useEffect(() => { if (open) app.refer(profile, wants); }, [profile, asked, open, refs]);
  return useMemo(() => ({ ...naming({ windows, agents, refs }, profile), logged }), [windows, agents, refs, profile, logged]);
}
const UNFOLLOWED = () => () => {}, NO_WINDOWS: readonly WindowState[] = [];
/** A tool call as one line saying what it did. Opened, the line is there whole and can be selected, with under it what it does
 * not say of the call (the lines an edit changed, the text of a file), the pictures it returned and what it printed. `live`: the agent is still at work; `running` is the call's output so far, while Pi runs it. */
function ToolRow({ step, live, running, profile }: { step: Tool; live: boolean; running?: string; profile: string }) {
  const [open, setOpen] = useState(false);
  const Icon = toolIcon(step.name), printed = step.output ?? running, { verb, subject, detail, stat, hint } = act(step, live, useNames(profile, wanted(step)));
  return (
    <WorkLogRow
      role="button" tabIndex={0} aria-expanded={open}
      // Selecting the opened line, to copy a command, is no click on the row.
      onClick={event => { const selected = document.getSelection(); if (!selected || selected.isCollapsed || !event.currentTarget.contains(selected.anchorNode)) setOpen(!open); }}
      onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setOpen(!open); } }}
      icon={<span className={cn('flex size-4 items-center justify-center', step.failed ? 'text-tool-error-icon/40' : 'text-icon-muted')}><Icon className="block size-4 shrink-0 stroke-2" /></span>}
      label={<><span className="font-medium">{verb}</span> <span title={hint} className={cn('opacity-80', step.name === 'bash' && 'font-mono')}>{subject}</span>
        {stat && <span className="ms-1.5 font-mono text-xs tabular-nums">{stat.added > 0 && <span className="me-1 text-success-foreground">+{stat.added}</span>}{stat.removed > 0 && <span className="text-destructive-foreground">−{stat.removed}</span>}</span>}</>}
      trailing={<span className="flex h-6 items-center gap-1 self-start">
        {running !== undefined && step.output === undefined && <Spinner className="text-icon-muted" />}
        {step.failed && <XIcon aria-label="Failed" className="size-3 shrink-0 text-tool-error-icon/60" />}
        <ChevronRightIcon className={cn('size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200', open && 'rotate-90')} />
      </span>}
    >
      {open && (
        <WorkLogDetails followLive={step.output === undefined}>
          {/* What the line says in words, the call named by number. */}
          {hint && step.name !== 'zoom' && <p className="font-mono text-2xs text-secondary-label">{hint}</p>}
          {/* A diff has the whole box to scroll in, its wrapped lines under their text, and what Pi printed under it ("Successfully
              replaced…") says nothing the line does not. */}
          {detail.length > 0 && <Output className={cn(stat && 'max-h-none shrink-0')}>{detail.map((shown, index) => <span key={index} className={cn('-mx-2.5 block px-2.5', stat && 'ps-[calc(0.625rem+2ch)] -indent-[2ch]', shown.change && CHANGES[shown.change])}>{shown.text}</span>)}</Output>}
          {step.images && <div className="flex flex-wrap gap-2">{step.images.map((image, at) => <ToolImage key={at} src={source(profile, image)} />)}</div>}
          {stat ? null : printed ? <Output>{step.name === 'zoom' && !step.failed ? lookupText(step.args, printed) : printed}</Output> : step.images ? null : <p className="text-2xs text-secondary-label">{live && step.output === undefined ? 'No output yet.' : 'No output.'}</p>}
        </WorkLogDetails>
      )}
    </WorkLogRow>
  );
}
export function StepRow({ step, tools, profile }: { step: Step; tools?: Record<string, string>; profile: string }) {
  if (step.type === 'talk') return <div className="px-1 py-1"><Markdown text={step.text} streaming={step.streaming} /></div>;
  if (step.type === 'fault') return <p className="px-1 py-0.5 text-destructive-foreground text-sm">{step.text}</p>;
  const ids = started(step);
  return <><ToolRow step={step} live={tools !== undefined} running={step.call !== undefined ? tools?.[step.call] : undefined} profile={profile} />{ids.length > 0 && <Spawned ids={ids} />}</>;
}
/** Counts the seconds since `from` while the agent works. */
export function Timer({ from }: { from: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  return <>{took(from, new Date(now).toISOString())}</>;
}
const iso = (time: number) => new Date(time).toISOString();
export function DesktopBadge() {
  return <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 text-2xs text-secondary-label"><MonitorIcon className="size-3" />Desktop</span>;
}
/** How long an agent has worked, counting while it does. */
export const Took = ({ agent }: { agent: Agent }) => agentWorks(agent) ? <Timer from={iso(agent.started)} /> : agent.ended !== undefined ? <>{took(iso(agent.started), iso(agent.ended))}</> : null;
/** The colours an agent's state is said in, and the only ones it has: at work (the dot's blue), done, failed. */
export const TONES = { working: 'text-info-foreground', done: 'text-success-foreground', failed: 'text-error-foreground' };
/** How an agent stands: a dot while it works, a mark for how it ended. */
export function Mark({ agent }: { agent: Pick<Agent, 'state' | 'offline'> }) {
  if (agentWorks(agent) && agent.offline) return <WifiOffIcon aria-label="Offline" className="size-3.5 shrink-0 text-muted-foreground" />;
  if (agentWorks(agent)) return <StatusDot tone="working" pulse={agent.state !== 'paused'} />;
  const Icon = agent.state === 'completed' ? CheckIcon : agent.state === 'failed' ? XIcon : CircleSlashIcon, { tone } = stood(agent);
  return <Icon role="img" aria-label={agent.state} className={cn('size-3.5 shrink-0 text-muted-foreground/70', tone && TONES[tone])} />;
}
/** The profile's agents as the panel's list has them, for the chat that started them, and the way to open one (`onAgent`). A
 * chat without them (the memory view's) has an empty list. */
export const ListedWindows = createContext<ReadonlySet<string>>(new Set());
export const AgentsInChat = createContext<{ agents: readonly Agent[]; onAgent?: (agent: string) => void }>({ agents: [] });
/** Under a `spawn` call, the agents it started, a line each, as the panel's list has them: how each stands, what it is called,
 * what it is doing now or how it ended, and how long it has worked. Where agents can be opened, a line opens its chat. An agent
 * the list does not have is not here, and the call says what it started as before. `folded`: the reply is folded shut, and
 * they are shown under it only while one of them works. They are the page's words, which find leaves out. */
function Spawned({ ids, folded = false }: { ids: readonly string[]; folded?: boolean }) {
  const { agents, onAgent } = useContext(AgentsInChat), shown = among(ids, agents);
  if (!shown.length || folded && !shown.some(agentWorks)) return null;
  return (
    <ul data-no-find aria-label="The agents it started" className={cn('ms-3 mb-1 flex flex-col border-border/70 border-s ps-2', folded && 'mt-1.5')}>
      {shown.map(agent => {
        const line = <>
          <Mark agent={agent} />
          <span className="max-w-1/2 shrink-0 truncate text-secondary-label">{named(agent)}</span>
          {agent.computer && <DesktopBadge />}
          <span className={cn('min-w-0 flex-1 truncate text-muted-foreground', agent.state === 'failed' && 'text-destructive-foreground')}>{doing(agent)}</span>
          <span className="shrink-0 text-muted-foreground tabular-nums"><Took agent={agent} /></span>
        </>, look = 'flex h-6 w-full min-w-0 select-none items-center gap-2 rounded-md px-1.5 text-left text-xs';
        return <li key={agent.id}>{onAgent
          ? <button type="button" title="Open this agent's chat" onClick={() => onAgent(agent.id)} className={cn(look, 'cursor-pointer outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/70')}>{line}</button>
          : <span className={look}>{line}</span>}</li>;
      })}
    </ul>
  );
}
/** What the agent is doing while it works, beside the reply itself: what it thinks, what Pi does (retrying, compacting), and
 * what its tools have printed so far, by call. */
export interface Working { thinking?: Thinking; activity?: string; tools: Record<string, string> }
/** "Working for 12s", as one phrase. A light passes over it only when Pi is doing something out of the ordinary (`activity`).
 * While the agent thinks it says the last line of its thought; once it has thought anything, it opens to all of it so far. The
 * chat draws it in one place, under your message and then under the reply, so what is open stays open, scrolled where it was. */
export function Doing({ from, activity, thinking }: { from: string; activity?: string; thinking?: Thinking }) {
  const [open, setOpen] = useState(false), thought = thinking?.text;
  const line = <>
    <span className={cn('shrink-0', activity && 'shimmer')}>{activity ?? (thinking?.now ? 'Thinking' : 'Working')} for <Timer from={from} /></span>
    {thinking?.now && !open && thought && <span className="min-w-0 flex-1 truncate opacity-70">{thoughtLine(thought)}</span>}
  </>;
  // The line is the page's, not the chat's: find leaves it out (`data-no-find`, find.ts), as it leaves out the button it is below.
  if (!thought) return <div data-no-find className="flex h-6 min-w-0 items-baseline gap-2 px-1 text-muted-foreground text-sm tabular-nums leading-relaxed">{line}</div>;
  return (
    <>
      <Fold open={open} toggle={() => setOpen(!open)}><span className="flex min-w-0 items-baseline gap-2 text-start">{line}</span></Fold>
      {open && <WorkLogDetails followLive><Markdown text={thought} streaming={thinking.now} className="chat-markdown-quiet text-secondary-label text-xs" /></WorkLogDetails>}
    </>
  );
}
/** The agent's reply: its work, folded once it is done, and then its answer. While it works (`working`) the steps stay open, and
 * the chat says under them what it is doing (`Doing`). The chat's `latest` reply always shows what can be done with it; the others on hover.
 * An answer cited whole (`onCite`) is all of it, at the place of its first message. */
export const ReplyRow = memo(function ReplyRow({ part, working, latest, profile, onCite, onWindow }: { part: Of<'reply'>; working?: Working; latest: boolean; profile: string; onCite?: CiteMessage; onWindow?: (window: string) => void }) {
  const [open, setOpen] = useState(false);
  const { steps, answer } = part, tools = steps.filter(step => step.type === 'tool'), failed = tools.filter(step => step.failed).length;
  // Why a reply failed is said outside the fold too, or a failed turn would look like one that answered nothing.
  const faults = part.stopped ? [] : steps.filter(step => step.type === 'fault'), spawned = steps.flatMap(started);
  const opened = tools.map(openedWindow).filter(item => item !== undefined);
  return (
    <div data-gallery="" className="group/reply pb-2">
      {!working && steps.length > 0 && (
        <div className="border-border/60 border-b pt-1 pb-2">
          <Fold open={open} toggle={() => setOpen(!open)}>
            {worked(part)}{tools.length > 0 && ` · ${tools.length} tool ${tools.length === 1 ? 'call' : 'calls'}`}
            {failed > 0 && <span className="text-destructive-foreground">· {failed} failed</span>}
          </Fold>
        </div>
      )}
      {(working || open) && steps.length > 0 && <div className={cn('flex min-w-0 flex-col py-1', !working && 'enter')}>{steps.map(step => <StepRow key={step.key} step={step} tools={working?.tools} profile={profile} />)}</div>}
      {!working && !open && spawned.length > 0 && <Spawned ids={spawned} folded />}
      {!working && !open && faults.map(step => <StepRow key={step.key} step={step} profile={profile} />)}
      {/* An answer in several blocks is a message of the log each: what is cited from one is cited as that message. */}
      {answer && <div className="relative flex min-w-0 flex-col gap-[0.65rem] px-1 py-0.5 pt-2">{answer.said.map((block, at) => <div key={block.key} data-cite={block.key}><Markdown text={block.text} streaming={answer.streaming && at === answer.said.length - 1} /></div>)}</div>}
      {!working && answer && (
        <div className={cn('-ms-0.5 flex items-center gap-1.5 px-1 pt-1 transition-opacity duration-200', !latest && 'opacity-0 focus-within:opacity-100 group-hover/reply:opacity-100')}>
          <CopyButton text={answer.text} label="Copy reply" />{onCite && <CiteButton label="Cite reply" onCite={anchor => onCite(answer.text, { id: answer.said[0].key, n: 1 }, anchor)} />}<Time date={part.to} />
        </div>
      )}
      {opened.length > 0 && (
        <div className="mt-2 mb-1.5 flex flex-col gap-1.5 empty:hidden">
          {opened.map(item => <OpenedWindowCard key={item.kind === 'agent' ? `agent:${item.agent}` : `empty:${item.ref}`} item={item} profile={profile} onWindow={onWindow} />)}
        </div>
      )}
    </div>
  );
});
/** Complete's handoff, under the conversation it ends: what a connected window's agent wrote for the main chat. It is no answer
 * to you, so it stays folded. `writing`: the agent is at it. */
export const HandoffRow = memo(function HandoffRow({ part, writing }: { part: Of<'handoff'>; writing: boolean }) {
  const [open, setOpen] = useState(false);
  if (writing) return <div className="pb-4"><Doing from={part.items[0].date} activity="Writing the handoff" /></div>;
  // Without one of its own, the main chat writes the handoff from the conversation.
  if (!part.body) return <p className="px-1 pb-4 text-muted-foreground text-sm leading-relaxed">Handed to the main chat</p>;
  return (
    <div className="pb-4">
      <Fold open={open} toggle={() => setOpen(!open)}>Handed to the main chat</Fold>
      {open && <div className="enter mt-2 rounded-xl border border-border/70 bg-card px-3.5 py-3 dark:bg-card/60"><Markdown text={part.body} /></div>}
    </div>
  );
});
const CARD = 'group/card @container flex min-w-0 items-center gap-1.5 rounded-xl border border-border/70 bg-card px-3 py-1 text-xs transition-colors dark:bg-card/60';
const CARD_ROW = 'flex min-h-9 min-w-0 flex-1 select-none items-center gap-2 rounded-lg text-left outline-none';
const CARD_ARROW = 'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/card:translate-x-0.5 group-hover/card:text-foreground';

/** Card shown in the originating chat right after a successful `open_window` tool call (without expanding the tool call).
 * Reads only its own window from the store so unrelated replies in history never rerender on window updates.
 * A separate window notice in Main takes the place of the matching tool card. */
function OpenedWindowCard({ item, profile, onWindow }: { item: OpenedWindow; profile: string; onWindow?: (window: string) => void }) {
  const wants = useMemo(() => item.kind === 'agent' ? { lines: [], runs: [item.agent] } : NOTHING_WANTED, [item]);
  const names = useNames(profile, wants), known = item.kind === 'agent' ? names.run?.(item.agent) : undefined;
  const window = useSyncExternalStore(app.subscribe, () => item.kind === 'agent'
    ? app.state.windows.find(w => w.profile === profile && w.role === 'connected' && w.agent === item.agent && w.status !== 'closed')
    : app.state.windows.find(w => w.profile === profile && w.emptyRef === item.ref && w.role === 'connected' && w.status !== 'closed'));
  const writing = useSyncExternalStore(item.kind === 'agent' ? app.subscribe : UNFOLLOWED, () =>
    item.kind === 'agent' && !!app.state.agents[profile]?.handing?.some(({ id }) => id === item.agent));
  const listed = useContext(ListedWindows);
  if (item.kind === 'agent' && listed.has(item.agent)) return null;
  const completed = !!window?.completed, handingOff = !completed && !!(window?.completing || writing);
  const working = !completed && !handingOff && !window?.offline && (window?.status === 'running' || window?.status === 'starting');
  const go = window && onWindow ? () => onWindow(window.id) : undefined;
  const label = window?.name ?? window?.title ?? known ?? (item.label ? <span className="text-foreground/80">“{called(item.label)}”</span> : UNTITLED);
  const status = completed ? 'Handed off' : handingOff ? 'Handing off' : window?.offline ? 'Offline' : working ? 'Working' : window ? (item.kind === 'empty' ? 'Ready' : 'Open') : undefined;
  const body = <>
    {completed ? <CheckIcon role="img" aria-label="Handed off" className="size-3.5 shrink-0 text-muted-foreground" />
      : working || handingOff ? <StatusDot tone="working" pulse />
      : <MessagesSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />}
    <span className="shrink-0 font-medium text-foreground/85 @max-md:sr-only">Connected window</span>
    <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>
    {window?.machine && <WindowMachine machine={window.machine} cwd={window.cwd} />}
    {status && <span data-no-find className={cn('shrink-0 text-muted-foreground tabular-nums', (working || handingOff) && 'text-info-foreground')}>{status}</span>}
    {go && <ArrowRightIcon aria-hidden="true" className={CARD_ARROW} />}
  </>;
  return (
    <div className={cn(CARD, go && 'hover:border-border hover:bg-accent/40')}>
      {go ? <button type="button" onClick={go} title="Open this window" className={cn(CARD_ROW, 'cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/70')}>{body}</button>
        : <div className={CARD_ROW}>{body}</div>}
    </div>
  );
}
/** A connected window opened in Main. A click opens it while the app still has it. The chevron reveals what
 * pi-optchat told the main agent. Its handoff comes as a report of its own, further down.
 * `handing`: its record says the main chat's Pi is writing the handoff, which outlives the window: after a restart, the app
 * has no other word of it. */
export const WindowRow = memo(function WindowRow({ part, window, handing: writing = false, onWindow }: { part: Of<'window'>; window?: WindowState; handing?: boolean; onWindow?: (window: string) => void }) {
  const [open, setOpen] = useState(false), toggle = () => setOpen(!open);
  const go = window && onWindow ? () => onWindow(window.id) : undefined, byAgent = part.by === 'agent';
  const handing = !part.ended && (writing || window?.completing || window?.completed);
  const working = !part.ended && !window?.offline && (window?.status === 'running' || window?.status === 'starting');
  const status = part.ended ? 'Handed off' : handing ? 'Handing off' : window?.offline ? 'Offline' : working ? 'Working' : window?.status === 'idle' ? 'Open' : undefined;
  const Icon = part.ended ? CheckIcon : byAgent ? BotIcon : MessagesSquareIcon;
  return (
    <div className="group pt-0.5 pb-3.5">
      <div className={cn(CARD, go && 'hover:border-border hover:bg-accent/40')}>
        <button type="button" onClick={go ?? toggle} title={go ? 'Open this window' : 'What the main chat was told'} aria-expanded={go ? undefined : open} tabIndex={go ? undefined : -1}
          className={cn(CARD_ROW, 'cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/70')}>
          {working || handing ? <StatusDot tone="working" pulse /> : <Icon className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="shrink-0 text-muted-foreground @max-md:sr-only">{byAgent ? 'Opened by agent' : 'Window'}</span>
          <span className="min-w-0 flex-1 truncate font-medium text-foreground/85">{window?.name ?? window?.title ?? `“${called(part.task)}”`}</span>
          {window?.machine && <WindowMachine machine={window.machine} cwd={window.cwd} />}
          {status && <span data-no-find title={part.ended ? `Open for ${took(part.date, part.ended)}` : undefined} className={cn('shrink-0 text-muted-foreground', (working || handing) && 'text-info-foreground')}>{status}</span>}
          {go && <ArrowRightIcon aria-hidden="true" className={CARD_ARROW} />}
        </button>
        <button type="button" onClick={toggle} aria-expanded={open} aria-label="What the main chat was told" title="What the main chat was told"
          className="flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-muted-foreground opacity-0 outline-none transition hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/70 group-hover:opacity-100 aria-expanded:opacity-100">
          <ChevronRightIcon className={cn('size-3 transition-transform duration-200', open && 'rotate-90')} />
        </button>
        <Time date={part.date} />
      </div>
      {open && <div data-cite={part.key} className="enter ms-4 mt-1.5 cursor-text select-text whitespace-pre-wrap rounded-lg border border-border/60 bg-secondary px-2.5 py-2 text-muted-foreground text-xs leading-relaxed [overflow-wrap:anywhere] dark:border-transparent dark:bg-input/32">{part.items[0].text}</div>}
    </div>
  );
});
