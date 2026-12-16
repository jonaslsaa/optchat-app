import type { Thinking } from '../models.ts';
import { SOURCES, type Found, type Machine, type ImportPreview, type ImportStatus, type Offered, type Params, type Result } from '../protocol.ts';
import { cost, dollars, written } from './cost.ts';
import { MACHINE } from './keys.ts';
import { short } from './usage.ts';

/** The Import page as data, with no DOM: which conversations a pick is, how projects are listed and filtered, and what the
 * footer and the progress say ([ui.md](../../docs/ui.md#import)). */

export type Source = typeof SOURCES[number];
export type Mode = Params<'importStart'>['mode'];
/** The sources a scan of this machine finds, in the order they are listed; a ChatGPT export is given, not found. */
export const LOCAL = SOURCES.filter(source => source !== 'chatgpt');
export const NAMES: Record<Source, string> = { claude: 'Claude Code', 'claude-memory': 'Claude Code memories', codex: 'Codex', pi: 'Pi / OMP', chatgpt: 'ChatGPT export' };
/** A source's things, as many: a memory of Claude Code's is one note, not a conversation. */
export const unit = (source: Source, n: number) => `${n.toLocaleString('en-US')} ${source === 'claude-memory' ? n === 1 ? 'memory' : 'memories' : n === 1 ? 'conversation' : 'conversations'}`;

/** How far back a pick reaches, in days; `All` has no end. */
export const RANGES = [['30 days', 30], ['3 months', 91], ['A year', 365], ['All', undefined]] as const;
export type Range = typeof RANGES[number][0];
const DAY = 86_400_000;
const within = (range: Range, now: number) => {
  const days = RANGES.find(([name]) => name === range)?.[1];
  return days === undefined ? () => true : (found: Found) => Date.parse(found.date) >= now - days * DAY;
};

/** What each source's scan found, once it has: `undefined` while it is read. */
export type Scans = Partial<Record<Source, Result<'importScan'> | { error: string }>>;
export const foundIn = (scans: Scans, source: Source) => { const scan = scans[source]; return scan && 'found' in scan ? scan.found : []; };
export type MachineScans = Record<string, { scans?: Result<'importMachine'>; error?: string }>;
/** A view, not another scan: in All machines one slow or failed host shouldn't hide good results. */
export function together(local: Scans | undefined, machines: readonly Machine[], remote: MachineScans = {}): Scans {
  if (!machines.length) return local ?? {};
  const scans = { ...local };
  for (const source of LOCAL) {
    const parts = machines.flatMap(({ id }) => remote[id]?.scans?.[source] ?? []);
    if (!parts.length) continue;
    const here = local?.[source];
    if (here && 'found' in here) parts.unshift(here);
    const warnings = parts.flatMap(part => part.warnings);
    if (here && 'error' in here) warnings.unshift(here.error);
    scans[source] = { found: parts.flatMap(part => part.found), warnings };
  }
  return scans;
}
/** How a source stands, for its row and its card: what it found and in how many projects, and `status` in place of a count
 * while it is looked for, when it could not be read and when it found nothing. */
export const standing = (scans: Scans, source: Source, remote = false) => {
  const scan = scans[source], found = foundIn(scans, source), groups = new Set(found.map(f => key(source, f.project, f.machine))).size;
  const status = !scan ? 'Looking…' : 'error' in scan ? 'Could not be read' : !found.length ? source === 'chatgpt' ? 'Not given yet' : remote ? 'None found' : `None on this ${MACHINE}` : undefined;
  return { scan, found, status, projects: `${groups} ${groups === 1 ? 'project' : 'projects'}` };
};
/** A conversation's name in a pick: ids are unique only within one source on one machine. */
export const key = (source: Source, id: string, machine = '') => `${machine}\n${source}\n${id}`;

export interface Project { key: string; machine?: string; source: Source; project: string; conversations: Found[]; latest: string; size: number }
/** The projects of the chosen sources, busiest first: each with its conversations in the range, newest first, and none that
 * has none. The filter keeps a project whose name has it, with all of them, or one with conversations whose title has it,
 * with those; it is plain text in any case. */
export function projects(scans: Scans, sources: readonly Source[], range: Range, now: number, filter = ''): Project[] {
  const shown = within(range, now), needle = filter.trim().toLowerCase(), rows: Project[] = [];
  for (const source of sources) {
    const by = new Map<string, Found[]>();
    for (const found of foundIn(scans, source)) {
      if (!shown(found)) continue;
      const group = key(source, found.project, found.machine), all = by.get(group);
      if (all) all.push(found); else by.set(group, [found]);
    }
    for (const [group, all] of by) {
      const { project, machine } = all[0];
      const conversations = !needle || project.toLowerCase().includes(needle) ? all : all.filter(found => found.title.toLowerCase().includes(needle));
      if (conversations.length) rows.push({ key: group, machine, source, project, conversations, latest: conversations.reduce((a, b) => a > b.date ? a : b.date, ''), size: conversations.reduce((sum, found) => sum + found.size, 0) });
    }
  }
  return rows.sort((a, b) => b.conversations.length - a.conversations.length || b.latest.localeCompare(a.latest) || a.project.localeCompare(b.project));
}
/** A box covers the conversations shown in one project or in the whole list. */
export function picked(rows: readonly Project[], picks: ReadonlySet<string>) {
  let selected = false, missing = false;
  for (const row of rows) for (const found of row.conversations) {
    if (picks.has(key(row.source, found.id, found.machine))) selected = true; else missing = true;
    if (selected && missing) return 'some';
  }
  return selected ? 'all' : 'none';
}
/** Pick everything shown, or, when all of it was picked, clear just that. */
export function toggled(rows: readonly Project[], picks: ReadonlySet<string>) {
  const next = new Set(picks), all = picked(rows, picks) === 'all';
  for (const row of rows) for (const found of row.conversations) next[all ? 'delete' : 'add'](key(row.source, found.id, found.machine));
  return next;
}
/** What is imported: what was picked of the chosen sources, in the range. The filter only hides: what it hides stays picked. */
export function chosen(scans: Scans, sources: readonly Source[], range: Range, now: number, picks: ReadonlySet<string>): Params<'importStart'>['picked'] {
  const shown = within(range, now);
  return sources.flatMap(source => foundIn(scans, source).filter(found => shown(found) && picks.has(key(source, found.id, found.machine))).map(({ id, machine }) => ({ source, id, ...machine && { machine } })));
}

const count = (n: number) => n.toLocaleString('en-US');
/** The model an import runs on, as the footer says it: by its name, with what Pi lists of it (its price and its levels) when
 * Pi lists it, and how hard it thinks. */
export interface Through { name: string; model?: Offered; thinking: Thinking }
/** What an import costs one way, in dollars (`cost.ts`), or for a model Pi has no price of, how many summaries it writes. */
function costs(preview: ImportPreview, mode: Mode, through: Through) {
  const range = cost(preview, mode, through.model, through.thinking), n = written(preview, mode);
  return range ? dollars(range) : `about ${short(n)} ${n === 1 ? 'summary' : 'summaries'}`;
}
/** What the footer's cost is, said under it: dollars at the model's API price, as the usage page says its own, which is not
 * what a subscription bills; and for a model Pi has no price of, that it has none, so the summaries are not taken for free. */
export function priced(preview: ImportPreview | undefined, through: Through) {
  if (!preview?.added) return undefined;
  return cost(preview, 'append', through.model, through.thinking) ? 'Estimated at API prices, not your subscription bill.' : `Pi lists no price for ${through.name}, so its cost is not known.`;
}
/** The footer's line: what is picked and what it brings, by pi-optchat's preview, and what the model would cost for it. */
export function summary(picks: number, preview: ImportPreview | undefined, mode: Mode, through: Through) {
  if (!picks) return ['Nothing picked yet'];
  if (!preview) return [`${count(picks)} picked`, 'Counting…'];
  return [
    `${count(preview.conversations)} ${preview.conversations === 1 ? 'conversation' : 'conversations'}`,
    `${count(preview.added)} new ${preview.added === 1 ? 'message' : 'messages'}`,
    ...preview.skipped ? [`${count(preview.skipped)} ${preview.skipped === 1 ? 'duplicate' : 'duplicates'} skipped`] : [],
    ...preview.added ? [`${costs(preview, mode, through)} with ${through.name}`] : [],
  ];
}
/** The two ways history joins a memory that has messages, each in one line with what it costs. */
export function modes(preview: ImportPreview, through: Through): { mode: Mode; name: string; line: string }[] {
  const { summaries } = preview.memory;
  return [
    { mode: 'append', name: 'Append', line: `${summaries ? `Keeps its ${count(summaries)} ${summaries === 1 ? 'summary' : 'summaries'}` : 'Keeps the memory as it is'} and summarizes only what is new · ${costs(preview, 'append', through)}` },
    { mode: 'rebuild', name: 'Rebuild from scratch', line: `Puts everything in order by when each conversation began and summarizes the whole memory again · ${costs(preview, 'rebuild', through)}` },
  ];
}
/** Whether to ask how the history joins the memory: only a profile that has messages has a choice. */
export const asks = (preview: ImportPreview | undefined): preview is ImportPreview => (preview?.memory.messages ?? 0) > 0;

/** An import that is not idle: running, paused or failed, with its numbers and the model it was given, if one was. */
export type Underway = Exclude<ImportStatus, { state: 'idle' }>;
/** An import that is under way, paused or failed: what takes the profile's chat. */
export const underway = (status: ImportStatus | undefined): Underway | undefined => status?.state === 'idle' ? undefined : status;
/** How far an import is: the messages indexed of all the memory will have, as a share and in words. */
export function progress(status: Underway) {
  const share = status.total ? Math.min(1, status.messages / status.total) : 0;
  return { share, text: `${count(status.messages)} / ${count(status.total)}`, percent: `${Math.floor(100 * share)}%` };
}
