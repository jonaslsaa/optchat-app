import { ChevronDownIcon } from 'lucide-react';
import { useCallback, useImperativeHandle, useMemo, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { ChatPages } from './ChatPages.tsx';
import { CiteSelection, type CiteAnchor, type CiteMessage } from './Cite.tsx';
import { cite, type Cite, type Place } from './cite.ts';
import { Find } from './Find.tsx';
import { jump, located } from './find.ts';
import type { Agent, Handing, WindowState } from '../protocol.ts';
import { AgentPromptRow, AgentsInChat, Doing, HandoffRow, InLog, NoteRow, ReplyRow, UserRow, WindowRow, type Working } from './Rows.tsx';
import { ReportRow } from './Reports.tsx';
import { openedWindow, parts, quoting, thinking, type Item, type Live, type Part, type Report } from './transcript.ts';
import { useTimelineScroll } from './useTimelineScroll.ts';
import { Button, cn } from './ui.tsx';

/** Which of the reports that came together (`reports`, drawn as `shown`, each saying which it is) a quote is of: the one that
 * is it whole, as it is copied, or has its words as the page draws them, where only one does. */
function only(reports: readonly Report[], shown: readonly HTMLElement[], quote: string) {
  const drawn = new Map(shown.map(element => [Number(element.dataset.report), element]));
  const of = new Set([...quoting(reports, quote), ...[...drawn].flatMap(([at, element]) => located(element, quote) ? [at] : [])]);
  return of.size === 1 ? drawn.get([...of][0]) : undefined;
}

const NONE: readonly Agent[] = [], NO_WINDOWS: readonly WindowState[] = [], NO_HANDOFFS: readonly Handing[] = [];

/** The chat, oldest at the top. It stays at the end while you are there, and stays where you are while you read back; older
 * pages of the log are read as you reach the top. `running` says the agent is in a run, and `live` what it is doing in it.
 * `onAgent` opens the agent a report is from; `narrow` is for a chat in a panel, which has no room for wide margins. Where
 * there is a composer to cite into (`onCite`), a "Cite" button stands by what is selected in a message, a reply or a report,
 * and one by its Copy button cites it whole;
 * `logged` is the last message of the chat that the profile's log has, where the chat is the log. `onPlace` shows what a
 * message cites in the memory view; a click on a quote in your message goes to what it quotes (`follow`), here where the chat
 * has it, and else there. `ref.find` shows the bar that finds in the chat (`Find`), with the way on to a search of
 * the memory where it can be searched from (`onMemory`). `agents` are the profile's as the panel lists them, which the calls that started them show
 * under them, and `windows` its windows, which the lines that say a connected window was opened open (`onWindow`), and say
 * when its handoff is being written (`handing`). */
export function Timeline({ items, live, running, starting = false, profile, older, loading, onAgent, onCite, logged, onPlace, onMemory, ref, narrow = false, agents = NONE, windows = NO_WINDOWS, handing = NO_HANDOFFS, onWindow, footer }: { items: Item[]; live: Live; running: boolean; starting?: boolean; profile: string; older?: () => void; loading?: boolean; onAgent?: (agent: string) => void; onCite?: (cite: Cite, anchor?: CiteAnchor) => void; logged?: number; onPlace?: (at: Place) => void; onMemory?: (text: string) => void; ref?: Ref<{ find: () => void }>; narrow?: boolean; agents?: readonly Agent[]; windows?: readonly WindowState[]; handing?: readonly Handing[]; onWindow?: (window: string) => void; footer?: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null);
  // Find scrolls the chat to what it found (`found` is where it put it), which is not you reading back to the top: no older
  // page is read for it.
  // Following a citation scrolls it too (`moving`, while the chat goes there).
  const [finding, setFinding] = useState(0), found = useRef(NaN), moving = useRef(false);
  const pages = useRef<ComponentRef<typeof ChatPages>>(null);
  useImperativeHandle(ref, () => ({ find: () => { pages.current?.all(); setFinding(asked => asked + 1); } }), []);
  // The parts drawn last time are kept where their items did not change, so their rows are not drawn again.
  const drawn = useRef<Part[]>([]);
  const blocks = useMemo(() => drawn.current = parts(items, drawn.current), [items]);
  // A handoff is said to the main chat: the latest thing said to you is what is above it.
  const last = blocks.at(-1), latest = last?.type === 'handoff' ? blocks.at(-2) : last;
  const scroll = useTimelineScroll(scroller, content, items[0]?.key, last?.type === 'user' ? last.key : undefined);
  const inChat = useMemo(() => ({ agents, onAgent }), [agents, onAgent]);
  const listed = useMemo(() => new Set(blocks.flatMap(part => part.type === 'window' ? [part.agent] : [])), [blocks]);
  const working = useMemo((): Working => ({ thinking: thinking(live), activity: live.activity, tools: live.tools }), [live]);
  // A message cited whole keeps its place only where the log has it, as a selection does. The rows are drawn again only when
  // their part changes, so they are given one function for good, which reads what is current when it is pressed.
  const now = useRef({ onCite, logged, onPlace, blocks });
  now.current = { onCite, logged, onPlace, blocks };
  const whole = useCallback<CiteMessage>((text, at, anchor) => { const { onCite, logged = -1 } = now.current; onCite?.(cite(text, at.id + at.n - 1 <= logged ? at : undefined), anchor); }, []);
  const citeWhole = onCite && whole;
  // A quote of one message goes to it where the chat has it on the page, where the chat is the log (a connected window's rows
  // are numbered in its own conversation): lit up, and the words it quotes in it. The reports that came together are one
  // message: a quote goes to the one it is of, cited whole (as it is copied) or by words found in it, only where that is one
  // of them; words that more than one of them has, whole or in part, are in the memory view, as is a line of several and a
  // message the chat does not show (further back than it has read, a tool call).
  const followed = useCallback(({ text, at }: Cite) => {
    const { logged, onPlace, blocks } = now.current, element = scroller.current;
    if (!at || !element) return;
    if (at.n !== 1 || logged === undefined || at.id > logged || at.id < blocks[0]?.key) return onPlace?.(at);
    const selector = `[data-cite="${at.id}"]`;
    if (!content.current?.querySelector(selector)) pages.current?.all();
    const shown = [...content.current?.querySelectorAll<HTMLElement>(selector) ?? []];
    const part = shown.length ? blocks.find(part => part.key === at.id) : undefined;
    const target = part?.type === 'work' && part.reports.length > 1 ? only(part.reports, shown, text) : shown.length === 1 ? shown[0] : undefined;
    if (!target) return onPlace?.(at);
    jump(target, element, text, { away: () => { scroll.following.current = false; }, moving: on => { moving.current = on; } });
  }, []);
  const follow = onPlace && followed;

  const scrolled = () => {
    const element = scroller.current!;
    scroll.scrolled(element);
    if (element.scrollTop < 200 && !loading && !moving.current && element.scrollTop !== found.current) older?.();
    found.current = NaN;
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onWheel={scroll.wheel} onScroll={scrolled} tabIndex={-1} className={cn('h-full overflow-y-auto overflow-x-hidden overscroll-y-contain px-3 [mask-image:linear-gradient(to_bottom,transparent,black_1.5rem,black_calc(100%-2.5rem),transparent)] [overflow-anchor:none] focus:outline-none', narrow ? 'px-4' : 'sm:px-12')}>
        {/* The chat fades out under the header and above the composer (as T3 Code's does under its top bar), so no line is cut
            through; the room under the last line lets it be read clear of the fade. */}
        <div ref={content} className="relative mx-auto w-full min-w-0 max-w-(--chat-content-max-width) pt-6 pb-10">
          {older && (
            <button type="button" disabled={loading} onClick={older} className="mb-4 flex w-full items-center gap-3 py-1.5 text-muted-foreground text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default">
              <span className="h-px flex-1 bg-border/70" />{loading ? 'Loading earlier messages…' : 'Load earlier messages'}<span className="h-px flex-1 bg-border/70" />
            </button>
          )}
          {/* The main chat is the log (`logged`); a connected window's rows and an agent's are numbered in their own conversation. */}
          <InLog value={logged !== undefined}><AgentsInChat value={inChat}>
            {blocks.length > 0 && <ChatPages blocks={blocks} scroller={scroller} ref={pages}>{part => part.type === 'user' ? <UserRow key={part.key} part={part} profile={profile} onPlace={onPlace} onFollow={follow} onCite={citeWhole} />
              : part.type === 'prompt' ? <AgentPromptRow key={part.key} part={part} profile={profile} onWindow={onWindow} onCite={citeWhole} />
              : part.type === 'work' ? <ReportRow key={part.key} part={part} profile={profile} onAgent={onAgent} onCite={citeWhole} />
              : part.type === 'note' ? <NoteRow key={part.key} part={part} />
              : part.type === 'window' ? <WindowRow key={part.key} part={part} window={windows.find(window => window.agent === part.agent)} handing={handing.some(({ id }) => id === part.agent)} onWindow={onWindow} />
              : part.type === 'handoff' ? <HandoffRow key={part.key} part={part} writing={running && part === last} />
              : <ReplyRow key={part.key} part={part} working={running && part === last ? working : undefined} latest={part === latest} profile={profile} onCite={citeWhole} onWindow={onWindow}
                  skipWindows={listed.size ? part.steps.flatMap(step => { const made = openedWindow(step); return made?.kind === 'agent' && listed.has(made.agent) ? [made.agent] : []; }).join(' ') || undefined : undefined} />}</ChatPages>}
          </AgentsInChat></InLog>
          {/* What the agent is doing: under your message until it says something, and then under its reply, as one line. Your
              message is in the chat before Pi has it (`live.sent`), and the agent is at work on it from then: its Pi may still be
              starting. */}
          {(running || live.sent) && last && last.type !== 'handoff' && <div className="pb-4"><Doing from={last.type === 'reply' ? last.from : last.items[0].date} activity={live.activity ?? (starting ? 'Starting Pi' : undefined)} thinking={working.thinking} /></div>}
          {footer}
          {onCite && <CiteSelection content={content} logged={logged} onCite={onCite} />}
        </div>
      </div>
      {finding > 0 && <Find asked={finding} content={content} scroller={scroller} onClose={() => setFinding(0)} onMemory={onMemory} onMoved={() => { found.current = scroller.current?.scrollTop ?? NaN; }} />}
      {scroll.away && (
        <div className="enter enter-from-below pointer-events-none absolute inset-x-0 bottom-0 z-30 flex justify-center py-1.5">
          <Button size="xs" variant="glass" className="pointer-events-auto" onClick={scroll.toEnd}><ChevronDownIcon className="size-3.5" />Scroll to end</Button>
        </div>
      )}
    </div>
  );
}
