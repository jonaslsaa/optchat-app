import { ArrowLeftIcon, ServerIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type Ref } from 'react';
import { working } from '../agent.ts';
import type { Agent } from '../protocol.ts';
import { controls, doing, handingOff, listed, named, ownAtWork, polled, stood, transcript } from './agents.ts';
import { dragRun } from './drop.ts';
import { SendButton } from './Composer.tsx';
import { Queued } from './Queued.tsx';
import { DesktopBadge, Mark, Took, TONES } from './Rows.tsx';
import { escapes } from './keys.ts';
import { app, listOf, machineName, type State } from './store.ts';
import { FilesOffline, InRun } from './Markdown.tsx';
import { Timeline } from './Timeline.tsx';
import { idle } from './transcript.ts';
import { Button, cn, More, Section, StatusDot } from './ui.tsx';

/** `SHOWN` is how many agents that ended are listed until more are asked for: few, because the GitHub list is under them. */
const NOTHING = idle(), SHOWN = 8, EVERY = 2000;
function Machine({ state, agent }: { state: State; agent: Agent }) {
  if (!agent.machine) return null;
  const name = machineName(state, agent.machine);
  return <span title={`On ${name}`} className="flex max-w-1/3 items-center gap-1 text-2xs text-muted-foreground"><ServerIcon className="size-3 shrink-0" /><span className="truncate">{name}</span></span>;
}
/** An agent in the list: what it is called, how long it has worked, and under that what it is doing now or how it ended.
 * `back`: its chat was open until now, so the focus comes back to it. */
function Row({ state, profile, agent, depth, back, onOpen }: { state: State; profile: string; agent: Agent; depth: number; back: boolean; onOpen: () => void }) {
  return (
    <li style={{ paddingInlineStart: `${Math.min(depth, 4) * 0.875}rem` }}>
      <button type="button" autoFocus={back} onClick={onOpen} draggable title="Drag into the message to reference this agent"
        onDragStart={event => dragRun(event.dataTransfer, profile, { kind: 'agent', run: agent.id })}
        className="flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/70">
        <span className="flex min-w-0 items-center gap-2">
          <Mark agent={agent} />
          <span className="min-w-0 flex-1 truncate font-medium text-sm">{named(agent)}</span>
          {agent.computer && <DesktopBadge />}
          <Machine state={state} agent={agent} />
          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums"><Took agent={agent} /></span>
        </span>
        <span className={cn('truncate ps-5.5 text-muted-foreground text-xs', agent.state === 'failed' && 'text-destructive-foreground')}>{doing(agent)}</span>
      </button>
    </li>
  );
}

/** What stands at the top of the panel while an agent's chat is open in it: the way back to the list, and what it is called.
 * The row that was opened is gone, and the focus it had is on the way back. `under`: the list is a connected window's own. */
export function AgentHead({ state, profile, under, id, onAgent }: { state: State; profile: string; under?: string; id: string; onAgent: (id?: string) => void }) {
  const agent = state.agents[listOf(profile, under)]?.agents.find(agent => agent.id === id);
  return (
    <>
      <Button autoFocus variant="ghost-muted" size="icon-sm" aria-label="Back to the lists" title="Back (Esc)" onClick={() => onAgent()}><ArrowLeftIcon /></Button>
      <h2 title={id} className="min-w-0 flex-1 truncate font-medium text-sm">{agent ? named(agent) : state.refs[profile]?.runs[id] ?? `Agent ${id}`}</h2>
      {agent?.computer && <DesktopBadge />}
      {agent && <Machine state={state} agent={agent} />}
    </>
  );
}
/** What you were typing to each agent, and why pi-optchat refused the last thing you asked of it, kept while you look at
 * another: an answer can come after you have left. A refusal is about the agent as it stood (`state`), and is said no longer
 * than it stands so. */
const drafts = new Map<string, string>(), refusals = new Map<string, { why: string; state: Agent['state'] }>();
/** Under an agent's chat: how it stands, and what you can do to it from here, which is only what its state allows (`controls`).
 * A message reaches an agent at work and starts one that has ended again: the server picks, so there is one box and one
 * button. Interrupt and Stop are there while they would do something. What pi-optchat refuses is said here in its words.
 * A message stays in the box until it is taken, so one that is refused is still where it was typed.
 * Esc in here is this agent's while it can be interrupted, as in Pi's view of an agent: the panel, whose Esc is the way
 * back to the lists, does not hear it then. `owner`: what the agent that started this one is called, where only that one can
 * resume it and the list knows it. `onDone`: something was asked, so the agent is worth reading again. */
function Control({ profile, agent, owner, onDone }: { profile: string; agent: Agent; owner?: string; onDone: () => Promise<unknown> }) {
  const key = `${profile}/${agent.id}`, can = controls(agent), { word, tone } = stood(agent), ended = !working(agent);
  const [text, setText] = useState(drafts.get(key) ?? ''), [asking, setAsking] = useState(false);
  const refusal = refusals.get(key), refused = refusal?.state === agent.state ? refusal.why : undefined;
  const stands = useRef(agent.state);
  useEffect(() => { stands.current = agent.state; });
  const change = (value: string) => { drafts.set(key, value); setText(value); };
  const ask = async (...asked: Parameters<typeof app.act>) => {
    setAsking(true);
    const why = await app.act(...asked);
    // It is read again first: a refusal is often that the agent had just ended, and it is kept for how it stands by now.
    await onDone();
    if (why === undefined) refusals.delete(key); else refusals.set(key, { why, state: stands.current });
    setAsking(false);
    return why === undefined;
  };
  const send = async () => {
    const message = text.trim();
    if (message && !asking && await ask('tellAgent', { profile, id: agent.id, text: message })) change('');
  };
  const interrupt = () => { if (can.interrupt && !asking) void ask('interruptAgent', { profile, id: agent.id }); };
  return (
    <fieldset disabled={agent.offline} className="flex min-w-0 shrink-0 flex-col gap-2 border-border/70 border-t px-3 pt-2.5 pb-3" onKeyDown={event => { if (can.interrupt && !agent.offline) escapes(event, interrupt); }}>
      {refused && <p role="alert" className="whitespace-pre-wrap rounded-xl border border-error/24 bg-error-surface px-3 py-2 text-foreground/80 text-xs [overflow-wrap:anywhere]">{refused}</p>}
      {can.message && (
        <div className="relative isolate flex items-end gap-2 rounded-2xl bg-card py-1.5 ps-3.5 pe-1.5 shadow-composer after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border after:border-black/8 dark:bg-(--surface-raised) dark:shadow-none dark:after:border-white/8">
          <textarea value={text} rows={1} readOnly={asking} aria-label="Tell the agent" placeholder={agent.offline ? 'Reconnect to message this agent' : can.message === 'ended' ? 'A message starts this agent again' : agent.state === 'paused' ? 'Tell it how to go on' : 'Tell this agent'}
            onChange={event => change(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}
            className="field-sizing-content block max-h-40 min-h-[1lh] w-full resize-none self-center overflow-y-auto bg-transparent text-foreground text-sm leading-relaxed placeholder:text-placeholder focus:outline-none" />
          <SendButton steer={can.message === 'work'} disabled={!text.trim() || asking} onClick={() => void send()} />
        </div>
      )}
      <div className="flex min-h-6 min-w-0 items-center gap-1 ps-1 text-muted-foreground text-xs">
        {/* How long it has worked is said in its chat while it works, and here once it has ended. */}
        <p className="min-w-0 flex-1 truncate tabular-nums">
          {agent.offline && 'Offline'}{agent.offline && ended && ' · '}
          {(!agent.offline || ended) && <span className={tone && TONES[tone]}>{word}</span>}
          {ended && <> · <Took agent={agent} /></>} · {agent.model.split('/').at(-1)}
        </p>
        {can.interrupt && <Button variant="ghost-muted" size="xs" disabled={asking} title="Cut what it is doing now: it goes on with your messages, or waits for one (Esc)" onClick={interrupt}>Interrupt</Button>}
        {can.stop && <Button variant="ghost-muted" size="xs" disabled={asking} title="End it, and the agents it started. A message starts it again" onClick={() => void ask('stopAgent', { profile, id: agent.id })}>Stop</Button>}
      </div>
      {can.owner !== undefined && <p className="ps-1 text-muted-foreground text-xs [overflow-wrap:anywhere]">{owner ? `${owner} started this agent, so only it can resume it.` : 'Another agent started this one, so only that agent can resume it.'}</p>}
    </fieldset>
  );
}
/** The agents working for the profile's main chat, or for a connected window (`under` its conversation: its own agents and
 * theirs), read from the profile's files: a list of them (nothing, where there are none), and the chat of the one that is
 * opened in its place.
 * It is read again when the chat changes (`pulse`: that is when an agent starts or reports), and every two
 * seconds while one of them works, or while a Pi outside the app has the chat (`outside`), which tells the app nothing of what
 * it starts, and while a handoff is written (for the sidebar's shelf). Under an agent's chat is where you tell it, interrupt it and stop it (`Control`).
 * `timeline` is the opened agent's chat, for its find. */
export function Agents({ state, profile, under, agent: id, pulse, outside, onAgent, timeline }: { state: State; profile: string; under?: string; agent?: string; pulse: string; outside: boolean; onAgent: (id?: string) => void; timeline?: Ref<ComponentRef<typeof Timeline>> }) {
  const [limit, setLimit] = useState(SHOWN);
  const list = state.agents[listOf(profile, under)], agents = list?.agents ?? [], active = polled(agents, outside) || handingOff(undefined, list);
  const agent = agents.find(agent => agent.id === id), chat = id === undefined ? undefined : state.chats[`${profile}/${id}`];
  const items = useMemo(() => chat ? transcript(chat, !agent || !working(agent)) : [], [chat, agent?.state]);
  const machineConnection = agent?.machine ? state.connections?.[agent.machine] : undefined;
  const machineEnabled = agent?.machine ? state.machines?.find(m => m.id === agent.machine)?.profiles.includes(profile) : undefined;
  const read = () => Promise.all([app.readAgents(profile, limit, under), id !== undefined && app.readAgent(profile, id)]);
  // Again once the server is back, too: what was asked while it was away got no answer.
  useEffect(() => { if (state.connection === 'open') void read(); }, [profile, under, id, limit, pulse, state.connection]);
  // Connection and machine opt-in changes are pushed live, so finished remote agents need no 2 s poll.
  // Only refresh the list on sleep/disconnect so a finished run without a local transcript never wakes a sleeping transport;
  // refetch its chat only on an actual reconnect to online.
  const prevMachine = useRef<{ id?: string; connection?: typeof machineConnection; enabled?: boolean }>({});
  useEffect(() => {
    const prev = prevMachine.current;
    prevMachine.current = { id: agent?.machine, connection: machineConnection, enabled: machineEnabled };
    if (state.connection !== 'open' || !agent?.machine || prev.id !== agent.machine) return;
    if (prev.connection === machineConnection && prev.enabled === machineEnabled) return;
    void app.readAgents(profile, limit, under);
    if (id !== undefined && machineConnection === 'online' && prev.connection !== 'online') void app.readAgent(profile, id);
  }, [state.connection, agent?.machine, machineConnection, machineEnabled, profile, limit, under, id]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(read, EVERY);
    return () => clearInterval(timer);
  }, [active, profile, under, id, limit]);
  const running = agents.filter(agent => working(agent) && !agent.offline).length;
  // What the agent that started one is called: another in the list, or the window's own agent, which only resumes its agents.
  const owner = ({ parent }: Agent) => { const started = agents.find(other => other.id === parent); return started ? `"${named(started)}"` : parent !== undefined && parent === under ? 'This window\'s agent' : undefined; };
  // The agent whose chat was open until now, for the focus on the way back: once, as the list is drawn again.
  const opened = useRef(id);
  useEffect(() => { opened.current = id; }, [id]);
  if (id === undefined) return agents.length === 0 ? null : (
    <Section title={running ? `Agents · ${running} running` : 'Agents'}>
      <ul className="flex flex-col gap-0.5">{listed(agents).map(({ agent, depth }) => <Row key={agent.id} state={state} profile={profile} agent={agent} depth={depth} back={agent.id === opened.current} onOpen={() => onAgent(agent.id)} />)}</ul>
      {list && list.more > 0 && <More more={list.more} step={SHOWN} onMore={() => setLimit(limit + SHOWN)} />}
    </Section>
  );
  const machine = agent?.machine && machineName(state, agent.machine);
  const queue = chat?.queued?.length ? <Queued messages={chat.queued} /> : null;
  return (
    <>
      {items.length > 0 || queue ? <InRun value={id}><FilesOffline value={!!agent?.offline}><Timeline ref={timeline} key={id} narrow items={items} agents={agents} live={NOTHING} running={agent !== undefined && working(agent) && !agent.offline && agent.state !== 'paused'} profile={profile} onAgent={onAgent} footer={queue} /></FilesOffline></InRun>
        : <p className="flex-1 px-6 pt-16 text-center text-muted-foreground text-sm">{!chat ? '' : agent?.offline && working(agent) ? `The chat will update when ${machine ?? 'the machine'} reconnects.` : agent && working(agent) ? 'It has not said anything yet.' : 'There is no chat to show for this agent.'}</p>}
      {agent ? <Control key={`control:${id}`} profile={profile} agent={agent} owner={owner(agent)} onDone={read} />
        : <p className="shrink-0 truncate border-border/70 border-t px-4 py-2.5 text-center text-muted-foreground text-xs">{under === undefined ? 'An agent of the main chat' : 'An agent of this window'}</p>}
    </>
  );
}
/** The chat's agents while the panel is closed: read when the chat changes (`pulse`), as the open panel reads them, and
 * every two seconds while the status line counts agents at work or a Pi in a terminal has the chat (`busy`, by the panel's rule), for the lines under the calls that started them and
 * the line over the composer, and the handoffs on the sidebar's shelf, which a connected window has too. While the panel is open
 * it is the one that reads them. `under`: a connected window's own, by its conversation. */
export function useAgents(profile: string, { under, closed, pulse, busy, connected }: { under?: string; closed: boolean; pulse: string; busy: boolean; connected: boolean }) {
  useEffect(() => { if (closed && connected) void app.readAgents(profile, SHOWN, under); }, [profile, under, closed, pulse, connected]);
  useEffect(() => {
    if (!closed || !busy || !connected) return;
    const timer = setInterval(() => void app.readAgents(profile, SHOWN, under), EVERY);
    return () => clearInterval(timer);
  }, [profile, under, closed, busy, connected]);
}
/** Over the composer while the chat's own agents work and the panel is closed (a connected window's, `under` its conversation):
 * how many, and each one's title and how long it has worked, on one line, cut short where it is full. A click opens the panel's
 * list. Quiet, as the line under the box is. */
export function AtWork({ agents, under, onOpen }: { agents: readonly Agent[]; under?: string; onOpen: () => void }) {
  const shown = ownAtWork(agents, under);
  if (!shown.length) return null;
  const offline = shown.every(agent => agent.offline);
  return (
    <div data-no-find className="shrink-0 px-3 sm:px-12">
      <button type="button" title="Open the agents" onClick={onOpen}
        className="enter mx-auto flex h-6 w-full min-w-0 max-w-(--chat-content-max-width) cursor-pointer items-center gap-2 rounded-md px-2 text-left text-muted-foreground text-xs outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70">
        {offline ? <Mark agent={shown[0]} /> : <StatusDot tone="working" pulse={shown.some(agent => !agent.offline && agent.state !== 'paused')} />}
        <span className="min-w-0 flex-1 truncate tabular-nums">
          <span className="text-secondary-label">{shown.length === 1 ? '1 agent' : `${shown.length} agents`} {offline ? 'offline' : 'working'}</span>
          {shown.map(agent => <span key={agent.id}> · {named(agent)} <Took agent={agent} /></span>)}
        </span>
      </button>
    </div>
  );
}
