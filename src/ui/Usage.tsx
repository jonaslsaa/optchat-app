import { RefreshCwIcon, XIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import type { Usage } from '../protocol.ts';
import { Mark } from './Mark.tsx';
import { Page, Section } from './Settings.tsx';
import { app, mainOf, profileName, type State } from './store.ts';
import { Button, Choice, cn } from './ui.tsx';
import { breakdown, chart, dollars, headline, limits, short } from './usage.ts';

/** The usage page, in place of the chat as the settings are: what the profile in front used in a range, from pi-optchat's
 * ledger ([ui.md](../../docs/ui.md#usage)). The layout is T3 Code's usage page (its totals, its share bar and its table),
 * without its providers and its prices; its limits are Claude's alone, with the percent left as T3 Code shows it. */

/** A figure with what it is over it, as in T3 Code's totals. */
const Metric = ({ label, value, more }: { label: string; value: string; more?: string }) => (
  <div className="flex min-w-0 flex-col gap-0.5">
    <dt className="text-muted-foreground text-xs">{label}</dt>
    <dd className="font-medium text-base tabular-nums">{value}{more && <span className="ms-1.5 font-normal text-muted-foreground text-xs">{more}</span>}</dd>
  </div>
);
type Rows = ReturnType<typeof breakdown>;
/** Whose the cost was, as one bar. The list under it has every figure: the bar's parts speak only when pointed at. */
function Shares({ rows }: { rows: Rows }) {
  // As shares of the whole, which fill the bar whatever the sum is: dollars as they are leave it part empty under one dollar.
  const total = rows.reduce((sum, row) => sum + row.dollars, 0);
  return (
    <>
      <div aria-hidden="true" className="flex h-2 gap-0.5">
        {rows.filter(row => row.dollars > 0).map(row => <div key={row.role} title={`${row.name} · ${row.cost} · ${row.share}`} className={cn('h-full min-w-1 rounded-xs first:rounded-l-full last:rounded-r-full', row.colour)} style={{ flex: `${100 * row.dollars / total} 1 0` }} />)}
      </div>
      <ul aria-label="Cost by role" className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {rows.map(row => (
          <li key={row.role} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('size-2 rounded-xs', row.colour)} /><span className="text-muted-foreground">{row.name}</span>
            <span className="tabular-nums">{row.cost}</span><span className="text-muted-foreground tabular-nums">{row.share}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
const POPOVER = 'rounded-lg border bg-popover text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]';
type Bar = ReturnType<typeof chart>['bars'][number];
/** A bar's figures, as T3 Code's usage chart has them when pointed at: the stretch, what each role cost, and the total. */
const Tip = ({ bar, ref }: { bar: Bar; ref: Ref<HTMLDivElement> }) => (
  <div ref={ref} aria-hidden="true" className={cn('pointer-events-none absolute top-0 z-50 min-w-44 px-2.5 py-2 text-xs', POPOVER)}>
    <div className="mb-1.5 flex justify-between gap-4 text-muted-foreground"><span className="font-medium text-foreground">{bar.span}</span><span className="tabular-nums">{bar.tokens}</span></div>
    {bar.parts.map(part => (
      <div key={part.role} className="flex items-center justify-between gap-4 py-px">
        <span className="flex items-center gap-1.5 text-muted-foreground"><span className={cn('size-2 rounded-xs', part.colour)} />{part.name}</span>
        <span className="tabular-nums">{part.cost}</span>
      </div>
    ))}
    <div className={cn('flex justify-between gap-4', bar.parts.length && 'mt-1 border-t pt-1')}>
      <span className="text-muted-foreground">{bar.parts.length ? 'Total' : 'Nothing spent'}</span><span className="font-medium tabular-nums">{bar.cost}</span>
    </div>
  </div>
);
const GAP = 8;
/** The cost over time: a bar for every stretch from the first spending to now, its parts in the roles' colours, over a round
 * scale. A bar pointed at, or reached with the arrow keys (one stop for Tab, as a toolbar is), is lit and says its figures beside it. */
function Bars({ usage }: { usage: Usage }) {
  const { bars, peak, ends, lines, axis } = chart(usage);
  const [hovered, setHovered] = useState<number>(), [focused, setFocused] = useState<number>(), [stop, setStop] = useState<string>();
  // The bar Tab stops at is kept by when it begins, and is the last (now) until one is reached: other bars come with another period.
  const found = bars.findIndex(bar => bar.start === stop), current = found < 0 ? bars.length - 1 : found;
  const shown = [hovered, focused].find(index => index !== undefined && index < bars.length), plot = useRef<HTMLDivElement>(null), tip = useRef<HTMLDivElement>(null);
  // Beside the bar, after it where there is room and else before it, and never past the chart's edges.
  useLayoutEffect(() => {
    const area = plot.current, box = tip.current;
    if (shown === undefined || !area || !box) return;
    const width = area.clientWidth, own = box.offsetWidth, after = (shown + 1) / bars.length * width + GAP, before = shown / bars.length * width - GAP - own;
    box.style.left = `${Math.max(0, Math.min(after + own <= width ? after : before, width - own))}px`;
  }, [shown, bars.length]);
  const walk = (event: KeyboardEvent<HTMLDivElement>) => {
    const to = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: bars.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    // The keys move the figures off a bar the pointer still rests on, until it moves onto another.
    setHovered(undefined);
    const next = Math.max(0, Math.min(to, bars.length - 1));
    event.currentTarget.querySelectorAll<HTMLElement>('[role=img]')[next]?.focus();
  };
  return (
    <figure aria-label={`Cost over time, ${ends[0]} to ${ends[1]}: at most ${peak} in one bar`}>
      <div className="flex gap-2">
        <div aria-hidden="true" className="relative w-10 shrink-0 text-[11px] text-muted-foreground tabular-nums">
          {[{ at: 0, mark: '$0' }, ...lines].map(line => <span key={line.mark} className="absolute end-0 translate-y-1/2 leading-none" style={{ bottom: `${line.at * 100}%` }}>{line.mark}</span>)}
        </div>
        <div ref={plot} className="relative h-36 min-w-0 flex-1" onPointerLeave={() => setHovered(undefined)}>
          {lines.map(line => <div key={line.mark} aria-hidden="true" className="pointer-events-none absolute inset-x-0 border-border/60 border-t" style={{ bottom: `${line.at * 100}%` }} />)}
          <div role="group" aria-label="Bars, one for each stretch: arrow keys move between them" onKeyDown={walk} className="relative flex h-full items-end gap-px border-border border-b">
            {bars.map((bar, index) => (
              <div key={bar.start} role="img" aria-label={bar.text} tabIndex={index === current ? 0 : -1}
                onPointerEnter={() => setHovered(index)}
                // Only a focus the keys gave shows the figures: a click leaves none behind once the pointer moves away.
                onFocus={event => { setStop(bar.start); if (event.currentTarget.matches(':focus-visible')) setFocused(index); }} onBlur={() => setFocused(undefined)}
                className={cn('flex h-full min-w-0 flex-1 flex-col justify-end rounded-t-xs outline-none transition-opacity duration-100 focus-visible:ring-2 focus-visible:ring-ring/50', index === shown && 'bg-foreground/6', shown !== undefined && index !== shown && 'opacity-55')}>
                {bar.height > 0 && (
                  <div className="flex min-h-px flex-col-reverse overflow-hidden rounded-t-xs" style={{ height: `${bar.height * 100}%` }}>
                    {bar.parts.map(part => <div key={part.role} className={part.colour} style={{ flex: `${part.share} 1 0` }} />)}
                  </div>
                )}
              </div>
            ))}
          </div>
          {shown !== undefined && <Tip ref={tip} bar={bars[shown]} />}
        </div>
      </div>
      {/* The first bar's label from the chart's left edge, the last's to its right, and the middle one's under its bar. */}
      <figcaption aria-hidden="true" className="relative ms-12 mt-1.5 h-4 text-muted-foreground text-xs tabular-nums">
        {axis.map(({ index, label }) => (
          <span key={index} className={cn('absolute whitespace-nowrap', index === 0 ? 'start-0' : index === bars.length - 1 ? 'end-0' : '-translate-x-1/2')}
            style={index && index !== bars.length - 1 ? { left: `${(index + 0.5) / bars.length * 100}%` } : undefined}>{label}</span>
        ))}
      </figcaption>
    </figure>
  );
}
const CELL = 'py-2 pl-5';
/** The terminal's table: each role with its models, what each cost and its share, the tokens that came out, and how much of
 * what went in was read from the cache. */
function Table({ rows }: { rows: Rows }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-border border-b text-right text-muted-foreground text-xs">
          <th className="w-full py-2 text-left font-normal">Model</th><th className={cn(CELL, 'font-normal')}>Cost</th><th className={cn(CELL, 'hidden font-normal sm:table-cell')}>Share</th>
          <th className={cn(CELL, 'font-normal')}>Output</th><th className={cn(CELL, 'font-normal')}>Cached</th>
        </tr>
      </thead>
      {rows.map(row => (
        <tbody key={row.role} className="text-right tabular-nums">
          <tr className="border-border/50 border-b">
            {/* A role with one model is one line, which names it: its model's line would say the same again. */}
            <th scope="rowgroup" title={row.only} className="w-full max-w-0 truncate py-2 text-left font-medium">
              <span aria-hidden="true" className={cn('me-2 inline-block size-2 rounded-xs', row.colour)} />{row.name}{row.only && <span className="ms-2 font-normal text-muted-foreground">{row.only}</span>}
            </th>
            <td className={CELL}>{row.cost}</td><td className={cn(CELL, 'hidden sm:table-cell')}>{row.share}</td><td className={CELL}>{row.out}</td><td className={CELL}>{row.cached}</td>
          </tr>
          {!row.only && row.models.map(model => (
            <tr key={model.model} className="border-border/50 border-b text-muted-foreground">
              {/* A cell that may be narrower than its text, so a long name is cut and the figures stay in sight. */}
              <th scope="row" title={model.model} className="w-full max-w-0 truncate py-2 ps-4 text-left font-normal">{model.model}</th>
              <td className={CELL}>{model.cost}</td><td className={cn(CELL, 'hidden sm:table-cell')}>{model.share}</td><td className={CELL}>{model.out}</td><td className={CELL}>{model.cached}</td>
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}
/** How much of the Claude subscription is left, whatever the period: a bar for each window it is counted in, filled to what
 * is left in Claude's own orange, with when it resets, and in plain words what cannot be missed (extra usage, a limit that is
 * reached, a request that was refused). Only Anthropic reports limits, so the section is Claude's by name and mark. The count
 * is the one that came with the latest answer, so it says how old it is, by a clock of the page's own: nothing is asked for it. */
function Limits({ saved }: { saved: Usage['limits'] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const title = <span className="flex items-center gap-1.5"><Mark provider="anthropic" className="size-3.5" />Claude limits</span>;
  if (!saved) return <Section title={title}><p className="text-muted-foreground text-sm">No data yet. Only a Claude subscription reports its limits (pi-optchat 0.11.15 or newer).</p></Section>;
  const { rows, notes, age } = limits(saved, now);
  return (
    <Section title={title} hint={age}>
      {notes.map(note => <p key={note} role="status" className="mb-3 rounded-md bg-warning-surface px-3 py-2 text-sm text-warning-foreground">{note}</p>)}
      <ul className="flex flex-col gap-3">
        {rows.map(row => (
          <li key={row.window}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span>{row.name}</span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {row.left && <><span className={cn('font-medium text-foreground text-sm', row.out === 'extra' && 'text-warning-foreground', row.out === 'reached' && 'text-error-foreground')}>{row.left}</span> · </>}{row.text}
              </span>
            </div>
            {/* A window that began again since is not counted: its bar is the track alone. */}
            <div aria-hidden="true" className={cn('mt-1.5 h-2 overflow-hidden rounded-full bg-foreground/10', row.out === 'extra' && 'bg-warning/25', row.out === 'reached' && 'bg-destructive/20')}>
              {row.fill !== undefined && <div className="h-full rounded-full bg-[#d97757]" style={{ width: `${row.fill}%` }} />}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
function Figures({ usage }: { usage: Usage }) {
  const total = usage.usage, rows = breakdown(usage);
  if (!rows.length) return <p className="py-8 text-center text-muted-foreground text-sm">No usage in this period.</p>;
  return (
    <>
      <section aria-label="Totals" className="border-b py-5">
        <p title={headline(usage)} className="font-medium text-3xl tabular-nums tracking-tight">{dollars(total.cost.total)}<span className="ms-2 font-normal text-muted-foreground text-sm tracking-normal">estimated</span></p>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-5">
          <Metric label="Tokens" value={short(total.totalTokens)} />
          <Metric label="New input" value={short(total.input)} />
          <Metric label="Cache read" value={short(total.cacheRead)} more={`${usage.cached}%`} />
          <Metric label="Cache write" value={short(total.cacheWrite)} />
          <Metric label="Output" value={short(total.output)} />
        </dl>
      </section>
      {total.cost.total > 0 && <Section title="Cost by role"><Shares rows={rows} /></Section>}
      {total.cost.total > 0 && usage.bars.length > 1 && <Section title="Cost over time"><Bars usage={usage} /></Section>}
      <Section title="Breakdown"><Table rows={rows} /></Section>
    </>
  );
}
export function UsagePage({ state, profile, onClose }: { state: State; profile: string; onClose: () => void }) {
  const usage = state.usage[profile], [range, setRange] = useState(usage?.range ?? 'Today');
  const main = mainOf(profile), window = state.windows.find(window => window.id === main), live = state.live[main];
  // What the server pushes of the main chat while its ledger grows: its Pi starting and stopping, each message of its run
  // (the ledger gets a line as each answer ends), and its status line, which counts its agents and the summaries to write.
  const pulse = [window?.status, live?.messages.length, live?.status.optchat, state.logs[profile]?.total, state.connection].join(' ');
  useEffect(() => { void app.readUsage(profile, range); }, [profile, range, pulse]);
  return (
    <Page title="Usage" action={<>
      <Button variant="ghost-muted" size="icon-sm" aria-label="Read the usage again" title="Read the usage again" onClick={() => void app.readUsage(profile, range)}><RefreshCwIcon /></Button>
      <Button variant="ghost-muted" size="icon-sm" aria-label="Close the usage" onClick={onClose}><XIcon /></Button>
    </>}>
      {usage && <Limits saved={usage.limits} />}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-5">
        <p className="min-w-0 truncate text-muted-foreground text-sm">What <span className="font-medium text-foreground">{profileName(state, profile)}</span> used</p>
        {usage && <Choice label="Period" name={`usage-${profile}`} options={usage.ranges.map(range => [range, range] as const)} value={range} onChange={setRange} />}
      </div>
      {/* Figures of another period than the one picked are on their way out, or stay if the server does not answer: dimmed, so they are not taken for it. */}
      {usage ? <div aria-busy={usage.range !== range} className={cn(usage.range !== range && 'opacity-50')}><Figures usage={usage} /></div> : <p className="py-8 text-center text-muted-foreground text-sm">Reading the ledger…</p>}
      <footer className="flex flex-col gap-1 pt-4 text-muted-foreground text-xs">
        <p>Estimated at API prices, not your subscription bill.</p>
        {window?.outside && <p>A Pi in a terminal has this chat and tells the app nothing as it goes: read the usage again for what it has used since.</p>}
        {usage?.warnings.map(warning => <p key={warning} role="status" className="text-warning-foreground">{warning}</p>)}
      </footer>
    </Page>
  );
}
