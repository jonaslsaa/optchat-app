import type { Params, Setup, Updating } from '../protocol.ts';

/** What the update button and its popover say, read from what the server last said (no DOM, tested): the app's own updater
 * (`update`, where the app updates itself), and Pi and pi-optchat from the setup. One line for each, with what it can do
 * now: nothing is updated until you ask. */

type What = Exclude<Params<'install'>['what'], 'all'>;
/** What a line's button does: install or update Pi or pi-optchat (`install`), restart into the app's update that is ready, or
 * open the page of one you download yourself. */
export type Action = { kind: 'install'; what: What; label: 'Install' | 'Update' } | { kind: 'restart' } | { kind: 'download' };
export interface Line {
  name: 'OptChat' | 'Pi' | 'pi-optchat';
  /** Where it stands, in a few words: "1.5.2 → 1.6.0", "Up to date", "Downloading 1.4.0 · 40%". */
  says: string;
  /** A line under it: how an install goes or why it failed (`failed`), or what you do yourself. */
  note?: string;
  failed?: boolean;
  busy?: boolean;
  /** How far a download has come, in percent. */
  percent?: number;
  action?: Action;
}

function app(update: Updating): Line {
  const name = 'OptChat';
  switch (update.state) {
    case 'idle': return { name, says: update.looked ? 'Up to date' : 'Not checked yet' };
    case 'looking': return { name, says: 'Checking…', busy: true };
    case 'downloading': return { name, says: `Downloading ${update.version} · ${update.percent}%`, busy: true, percent: update.percent };
    case 'ready': return { name, says: `${update.version} is ready`, action: { kind: 'restart' } };
    case 'manual': return { name, says: `${update.version} is out`, note: 'This copy cannot replace itself: download the new one.', action: { kind: 'download' } };
    case 'failed': return { name, says: 'Could not check', note: update.error, failed: true };
  }
}
/** The job Setup and Updates still show. A failed install might have been put right in a terminal since. */
export function currentJob(setup?: Setup) {
  if (!setup?.job || setup.job.state === 'done') return;
  const { job } = setup, need = setup[job.what];
  if (job.state === 'running' || need.state !== 'ok' || need.latest) return job;
}

function piece(what: What, need: Setup[What], job: Setup['job']): Line {
  const name = what === 'pi' ? 'Pi' : 'pi-optchat', { state, version, latest, installable, checked } = need;
  const says = state === 'missing' ? 'Not installed'
    : state === 'unknown' ? 'Not known yet'
    : latest ? installable ? `${version} → ${latest}` : `${version} · ${latest} is out`
    : state === 'old' ? `${version} · too old for this app`
    // Up to date only once the app has heard what is out: offline from the start, it does not know.
    : checked ? `${version} · Up to date` : `${version} · not checked yet`;
  // Only what the app can change has a button; a pi-optchat that is a folder of yours, or pinned, is told of, quietly.
  const line: Line = { name, says, ...installable && { action: { kind: 'install', what, label: state === 'missing' ? 'Install' : 'Update' } } };
  if (!installable && (latest || state === 'old')) line.note = need.message;
  if (job?.what !== what) return line;
  // Under way, it keeps its action, which waits (`busy`), so Update all still counts it.
  if (job.state === 'running') return { ...line, busy: true, note: job.line };
  return { ...line, failed: true, note: job.line };
}

/** Every line, and what the button says of them all: how many can be updated now (`available`), how many Update all does
 * (`all`, with those under way), whether it installs any (`installs`: Pi and pi-optchat, which go first), and whether
 * something is under way (`busy`) or failed. */
export function updates({ setup, update }: { setup?: Setup; update?: Updating }) {
  const job = currentJob(setup);
  const lines = [...update ? [app(update)] : [], ...setup ? (['pi', 'optchat'] as const).map(what => piece(what, setup[what], job)) : []];
  return {
    lines,
    all: lines.filter(line => line.action).length,
    installs: lines.some(({ action, busy }) => action?.kind === 'install' && !busy),
    available: lines.filter(line => line.action && !line.busy).length,
    busy: lines.some(line => line.busy),
    failed: lines.some(line => line.failed),
    installing: job?.state === 'running',
  };
}
export type Updates = ReturnType<typeof updates>;
/** The button's name, which its tooltip says too. */
export function summary({ available, busy, failed }: Pick<Updates, 'available' | 'busy' | 'failed'>) {
  const more = available ? `${available} available` : undefined;
  return busy ? 'Updates: updating…' : failed ? `Updates: one failed${more ? `, ${more}` : ''}` : more ? `Updates: ${more}` : 'Updates';
}
