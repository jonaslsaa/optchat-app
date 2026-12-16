import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Value } from 'typebox/value';
import { WindowState } from '../../protocol.ts';

/** Only the binding belongs here. Pi owns session history, and FollowUps owns queued text and images. */
const file = (directory: string, id: string) => join(directory, 'windows', `${encodeURIComponent(id)}.json`);
export function saveWindow(directory: string, state: WindowState) {
  const target = file(directory, state.id);
  if (state.status === 'closed') return rmSync(target, { force: true });
  const { id, profile, role, machine, cwd, unused, emptyRef, name, title, agent, model, status, offline, completed, since } = state;
  mkdirSync(join(directory, 'windows'), { recursive: true });
  const temp = `${target}.${process.pid}.new`;
  writeFileSync(temp, JSON.stringify({ id, profile, role, machine, cwd, unused, emptyRef, name, title, agent, model, status, offline, completed, since, seq: 0 } satisfies WindowState), { mode: 0o600 });
  renameSync(temp, target);
}

export function* savedWindows(directory: string) {
  let names: string[];
  try { names = readdirSync(join(directory, 'windows')); } catch { return; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const state: unknown = JSON.parse(readFileSync(join(directory, 'windows', name), 'utf8'));
      if (!Value.Check(WindowState, state) || state.role !== 'connected' || !state.machine || state.status === 'closed'
        || !state.id.startsWith(`${state.profile}/`) || !/^[^/]+\/w-[a-f0-9-]{36}$/.test(state.id)
        || file(directory, state.id) !== join(directory, 'windows', name)) throw new Error('Invalid remote window');
      yield state;
    } catch { console.warn(`Cannot restore remote window ${name}`); }
  }
}
