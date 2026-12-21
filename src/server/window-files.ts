import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { placement, readRun } from 'pi-optchat/files';
import { WindowState } from '../protocol.ts';

/** An older owner ends its windows on disconnect even when the joining Pi has been updated.
 * A missing record is different: the window may still be queued offline, waiting for its first owner. */
export function suspended(directory: string, agent: string) {
  try {
    const run = readRun(directory, agent);
    return placement(run) === 'window' && run.window?.persistent && !run.handoff && !run.window.completing;
  } catch { return true; }
}

/** Only the binding belongs here. Pi owns session history, and FollowUps owns queued text and images. */
const file = (directory: string, id: string) => join(directory, 'windows', `${encodeURIComponent(id)}.json`);
const Binding = Type.Object({ ...WindowState.properties, sessionFile: Type.Optional(Type.String()) });
export function saveWindow(directory: string, state: WindowState, sessionFile?: string) {
  const target = file(directory, state.id);
  if (state.status === 'closed' || !state.machine && (state.completed || state.unused)) return rmSync(target, { force: true });
  const { id, profile, role, machine, cwd, unused, emptyRef, name, title, agent, model, status, offline, persistent, completed, since } = state;
  mkdirSync(join(directory, 'windows'), { recursive: true });
  const temp = `${target}.${process.pid}.new`;
  writeFileSync(temp, JSON.stringify({ id, profile, role, machine, cwd, unused, emptyRef, name, title, agent, model, status, offline, persistent, completed, since, sessionFile, seq: 0 } satisfies Static<typeof Binding>), { mode: 0o600 });
  renameSync(temp, target);
}

export function* savedWindows(directory: string) {
  let names: string[];
  try { names = readdirSync(join(directory, 'windows')); } catch { return; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const state: unknown = JSON.parse(readFileSync(join(directory, 'windows', name), 'utf8'));
      if (!Value.Check(Binding, state) || state.role !== 'connected' || state.status === 'closed'
        || !state.id.startsWith(`${state.profile}/`) || file(directory, state.id) !== join(directory, 'windows', name)) throw new Error('Invalid window');
      if (state.machine) {
        if (!/^[^/]+\/w-[a-f0-9-]{36}$/.test(state.id)) throw new Error('Invalid remote window');
      } else if (!/^[^/]+\/[1-9][0-9]*$/.test(state.id) || !Number.isSafeInteger(Number(state.id.split('/')[1]))
        || !state.agent || !state.sessionFile || !isAbsolute(state.sessionFile)) throw new Error('Invalid local window');
      yield state;
    } catch { console.warn(`Cannot restore window ${name}`); }
  }
}
