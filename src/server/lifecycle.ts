import { working as unfinished } from '../agent.ts';
import type { WindowState } from '../protocol.ts';
import type { Agents } from './agents.ts';
import type { Imports } from './imports.ts';
import type { Windows } from './windows.ts';

/** A handoff can outlast the run that started it. Count the window only once. */
export const busy = ({ status, completing }: WindowState) => status === 'starting' || status === 'running' || completing === true;

/** What the app's Pis are doing, not everything the app can show. */
export function localWork(windows: Windows, agents: Agents, imports: Imports) {
  const importing = async (profile: string) => (await imports.status({ profile })).state === 'running';
  const running = async (profile: string) => {
    const count = agents.runs(profile).filter(run => run.state === 'running').length;
    return count > 0 && await agents.owned(profile) ? count : 0;
  };
  /** How much work quitting interrupts. Only a main Pi of our own takes its agents and import with it. */
  async function working() {
    const own = windows.list().windows.filter(w => w.status !== 'stopped' && w.status !== 'closed');
    const under = await Promise.all(own.filter(w => w.role === 'main').map(async ({ profile }) =>
      await running(profile).catch(() => 0) + Number(await importing(profile).catch(() => false))));
    return own.filter(busy).length + under.reduce((sum, count) => sum + count, 0);
  }
  /** Keep the computer awake for the same work. */
  const keepAwake = async () => await working() > 0;
  /** Even a paused or waiting agent prevents an automatic restart. Windows checks for starts and runs last, just before stopping. */
  const current = (profile: string) => windows.current(profile, async () =>
    !await importing(profile).catch(() => false) && !agents.runs(profile).some(unfinished));
  return { working, keepAwake, current };
}
