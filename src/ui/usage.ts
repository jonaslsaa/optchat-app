import type { Usage } from '../protocol.ts';

/** What the usage page says, with no DOM: the words and the numbers for what the server read of a profile's ledger
 * ([server.md](../../docs/server.md#usage)). The figures are written as pi-optchat writes them in a terminal (`/optchat usage`,
 * its `inspector.ts`), so the two can be held beside each other: `test/usage.test.ts` does. */
type Used = Pick<Usage, 'usage' | 'cached'>;
export type Role = Usage['roles'][number]['role'];
/** The roles in the order they are listed, with what each is called (`short` in a terminal) and its colour in the bars. */
export const ROLES = [
  { role: 'main', name: 'Main chat', short: 'main', colour: 'bg-sky-500 dark:bg-sky-400/90' },
  { role: 'subagent', name: 'Subagents', short: 'subagents', colour: 'bg-violet-500 dark:bg-violet-400/90' },
  { role: 'compactor', name: 'Compactor', short: 'compactor', colour: 'bg-amber-500 dark:bg-amber-400/90' },
  { role: 'import', name: 'Import', short: 'import', colour: 'bg-zinc-400 dark:bg-zinc-500' },
] as const satisfies readonly { role: Role; name: string; short: string; colour: string }[];

export const dollars = (n: number) => `$${n.toFixed(2)}`;
const UNITS = ['', 'k', 'M', 'B'];
/** 950, 12.3k, 164k, 2.4M: a value that rounds to 1000 moves up a unit. */
export function short(n: number) {
  let unit = 0, value = n;
  const round = (v: number) => v >= 100 || !unit ? Math.round(v) : Number(v.toFixed(1));
  while (unit < UNITS.length - 1 && round(value) >= 1000) { value /= 1000; unit++; }
  return `${round(value)}${UNITS[unit]}`;
}
/** The one line that says it all, as the terminal has it. */
export const headline = ({ usage, cached }: Used) => `${dollars(usage.cost.total)} estimated · ${short(usage.totalTokens)} tokens · ${cached}% cached`;
/** A line of the table: what it cost, its share of the whole, the tokens that came out and how much of what went in was cached. */
const figures = ({ usage, cached }: Used, total: number) => ({ cost: dollars(usage.cost.total), share: `${total ? Math.round(100 * usage.cost.total / total) : 0}%`, out: short(usage.output), cached: `${cached}%` });
/** The table: the roles that used something, in their order, each with its models, the dearest first, and the model's name
 * where a role has `only` one: its line and the role's are then the same. */
export function breakdown({ usage: { cost: { total } }, roles }: Pick<Usage, 'usage' | 'roles'>) {
  return ROLES.flatMap(names => roles.filter(({ role }) => role === names.role).map(role => ({
    ...names, dollars: role.usage.cost.total, ...figures(role, total), only: role.models.length === 1 ? role.models[0].model : undefined,
    models: role.models.toSorted((a, b) => b.usage.cost.total - a.usage.cost.total).map(model => ({ model: model.model, ...figures(model, total) })),
  })));
}

/** When a bar begins, as its label: the time for a bar of minutes or an hour, with the day where the bars are of more than one;
 * the day, or the month, for longer ones. In the words of `locale` and by the clock of `timeZone`: the reader's, unless said. */
export function when(start: string, step: Usage['step'], many = false, locale?: string, timeZone?: string) {
  const time = { hour: '2-digit', minute: '2-digit' } as const, day = { day: 'numeric', month: 'short' } as const;
  const format: Intl.DateTimeFormatOptions = step === 'month' ? { month: 'short', year: 'numeric' } : step === 'day' ? day : many ? { ...day, ...time } : time;
  return new Date(start).toLocaleString(locale, { ...format, timeZone });
}
/** How long a bar of minutes or an hour lasts, for where the last one ends: the server's (`server/usage.ts`). */
const LASTS = { minutes: 5 * 60_000, hour: 60 * 60_000 } as const;
/** A round top for `peak` and the lines up to it, about `count` of them: 1, 2 or 5 of a power of ten apart, as T3
 * Code's usage chart has them, and never less than a cent, so a peak of a fraction of one still has a line to stand under. */
function scale(peak: number, count = 3) {
  if (!peak) return { top: 0, lines: [] };
  // In whole cents, so a line is never 0.6000000000000001 and a peak that is a line is not a step under it.
  const cents = peak * 100, raw = cents / count, power = 10 ** Math.floor(Math.log10(raw));
  const apart = raw < 1 ? 1 : (raw / power > 5 ? 10 : raw / power > 2 ? 5 : raw / power > 1 ? 2 : 1) * power, steps = Math.ceil(cents / apart - 1e-6);
  return { top: steps * apart / 100, lines: Array.from({ length: steps }, (_, i) => (i + 1) * apart / 100) };
}
/** A figure on the scale: whole dollars as they are ("$5", "$200"), and cents as cents ("$0.50", "$2.50"). */
const mark = (n: number) => Number.isInteger(n) ? `$${n}` : dollars(n);
/** The bars over time: each bar's height as a share of the scale's round `top`, its parts by role from the bottom up, and what
 * it says when pointed at: the stretch it covers (`span`: "11:00–12:00", "Thu 12 Nov", "November 2026"), its cost and tokens,
 * and its cost by role. `lines` are the scale's, from the bottom up, each as a share of the height with its figure; `axis` the
 * bars named under the chart, the first, the middle and the last; `ends` the labels of the first and the last bar. */
export function chart({ bars, step }: Pick<Usage, 'bars' | 'step'>, locale?: string, timeZone?: string) {
  const whole = (bar: Usage['bars'][number]) => ROLES.reduce((total, { role }) => total + bar.cost[role], 0), peak = Math.max(0, ...bars.map(whole));
  const label = (start: string, many: boolean) => when(start, step, many, locale, timeZone);
  // Bars of minutes or hours that go past midnight say which day each is of.
  const days = new Set(bars.map(bar => when(bar.start, 'day', false, locale, timeZone))).size > 1;
  const span = (start: string, next?: string) => step === 'day' ? new Date(start).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone })
    : step === 'month' ? new Date(start).toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone })
    : `${label(start, days)}–${when(next ?? new Date(Date.parse(start) + LASTS[step]).toISOString(), step, false, locale, timeZone)}`;
  const { top, lines } = scale(peak), middle = Math.floor((bars.length - 1) / 2);
  return {
    peak: dollars(peak), ends: bars.length ? [label(bars[0].start, days), label(bars.at(-1)!.start, days)] : [],
    lines: lines.map(line => ({ at: line / top, mark: mark(line) })),
    axis: [...new Set([0, middle, bars.length - 1])].filter(index => index >= 0 && index < bars.length).map(index => ({ index, label: label(bars[index].start, days) })),
    bars: bars.map((bar, index) => {
      const cost = whole(bar), parts = ROLES.flatMap(({ role, name, colour }) => bar.cost[role] > 0 ? [{ role, name, colour, cost: dollars(bar.cost[role]), share: bar.cost[role] / cost }] : []);
      const said = span(bar.start, bars[index + 1]?.start);
      return {
        start: bar.start, span: said, cost: dollars(cost), tokens: `${short(bar.tokens)} tokens`, height: top ? cost / top : 0, parts,
        // All of it in words, for a screen reader on the bar.
        text: `${said}: ${dollars(cost)}${parts.length ? ` (${parts.map(part => `${part.name} ${part.cost}`).join(', ')})` : ''}, ${short(bar.tokens)} tokens`,
      };
    }),
  };
}

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
type Window = NonNullable<Usage['limits']>['limits'][number]['window'];
/** What a window of a subscription is called on its row (`name`) and in a sentence (`noun`). `overage` is the extra usage a
 * month may spend once the others are passed, which an account on a spending cap alone is counted in. */
const WINDOWS = {
  '5h': { name: '5-hour limit', noun: '5-hour limit' },
  '7d': { name: 'Weekly limit', noun: 'weekly limit' },
  overage: { name: 'Monthly spend', noun: 'monthly spend limit' },
} as const satisfies Record<Window, { name: string; noun: string }>;
/** How long ago: "just now", "3 min ago", "2 h ago", "4 days ago". */
export function ago(ms: number) {
  const [count, unit] = ms < MINUTE ? [0, ''] : ms < HOUR ? [ms / MINUTE, 'min'] : ms < DAY ? [ms / HOUR, 'h'] : [ms / DAY, ms < 2 * DAY ? 'day' : 'days'];
  return unit ? `${Math.floor(count)} ${unit} ago` : 'just now';
}
/** The share of a window that is left, as a percent from 0 to 100: one used past all of it has none left. */
const remaining = (used: number) => Math.min(100, Math.max(0, 100 * (1 - used)));
/** What is left in words: whole percents, and "<1%" for what rounds to none but is not. */
const share = (used: number) => { const left = remaining(used); return left > 0 && left < 0.5 ? '<1%' : `${Math.round(left)}%`; };
/** A subscription's limits in words, at `now`: a row for each window with what is `left` (the bar's `fill` and its words) and
 * when it resets, how old the count is, and what has to be said plainly. A window that has reset since it was counted has no
 * figure: its count began again and nothing has said how far it is. The notes: that requests go through as extra usage (while
 * the monthly spend has room), that a limit is reached, or, in place of both, that a request was refused. */
export function limits({ at: counted, limits, overage, refused }: NonNullable<Usage['limits']>, now: number, locale?: string, timeZone?: string) {
  const time = (date: string) => new Date(date).toLocaleString(locale, { hour: '2-digit', minute: '2-digit', timeZone });
  const day = (date: string) => new Date(date).toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone });
  // The time alone for today, and the day with it for another day.
  const at = (date: string) => day(date) === day(new Date(now).toISOString()) ? time(date) : `${day(date)}, ${time(date)}`;
  // A window is out when the provider says it is reached or all of it is used, not when what is left rounds to none. Past the
  // monthly spend there is no extra usage left to run on, so every window that is out is then only reached.
  const current = limits.filter(limit => Date.parse(limit.resets) > now), isOut = (limit: typeof limits[number]) => limit.reached || limit.used >= 1;
  const spent = current.some(limit => limit.window === 'overage' && isOut(limit)), extra = overage && !spent;
  const rows = limits.map(limit => {
    const reset = !current.includes(limit), out = !reset && isOut(limit);
    return {
      ...limit, ...WINDOWS[limit.window], reset, fill: reset ? undefined : remaining(limit.used), left: reset ? undefined : `${share(limit.used)} left`,
      out: !out ? undefined : extra && limit.window !== 'overage' ? 'extra' as const : 'reached' as const,
      text: reset ? `Reset ${at(limit.resets)}, not counted since` : `resets ${at(limit.resets)}`,
    };
  });
  // What was said of a window is over once it has begun again. A refusal is said alone: the windows, and whether requests went
  // through as extra usage, were counted before it. The fullest window is named with it, unless it had begun again by then.
  const reached = rows.filter(row => row.out), fullest = rows.toSorted((a, b) => b.used - a.used).at(0);
  const notes = refused
    ? [`A request was refused for a rate limit at ${at(refused)}.${fullest && Date.parse(fullest.resets) > Date.parse(refused) ? ` The ${fullest.noun} had ${share(fullest.used)} left and ${fullest.reset ? 'reset' : 'resets'} ${at(fullest.resets)}.` : ''}`]
    : [
      ...reached.map(row => row.out === 'extra' ? `Past the ${row.noun}: running on extra usage until it resets ${at(row.resets)}.` : `The ${row.noun} is reached: it resets ${at(row.resets)}.`),
      ...extra && !reached.length && rows.every(row => !row.reset) ? ['Running on extra usage.'] : [],
    ];
  return { rows, notes, age: `As of ${ago(now - Date.parse(counted))}` };
}
