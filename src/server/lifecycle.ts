import type { Agents } from './agents.ts';
import type { Imports } from './imports.ts';
import type { Windows } from './windows.ts';

/** What the app's Pis are doing, not everything the app can show. */
export function localWork(windows: Windows, agents: Agents, imports: Imports) {
  const importing = async (profile: string) => (await imports.status({ profile })).state === 'running';
  /** How much work quitting interrupts. Only a main Pi of our own takes its agents and import with it. */
  async function activity() {
    const { active, owners } = windows.activity();
    const under = await Promise.all(owners.map(async profile => {
      const completing = new Set(active.flatMap(w => w.profile === profile && w.completing && w.agent ? [w.agent] : []));
      const runs = await agents.running(profile, completing).catch(() => undefined);
      return { count: (runs?.count ?? 0) + Number(await importing(profile).catch(() => false)), display: runs?.display };
    }));
    return { count: under.reduce((sum, work) => sum + work.count, active.length), display: under.some(work => work.display) };
  }
  const working = async () => (await activity()).count;
  const keepAwake = async () => {
    const { count, display } = await activity();
    return display ? 'display' as const : count > 0;
  };
  /** Even a paused or waiting agent prevents an automatic restart. Windows checks for starts and runs last, just before stopping. */
  const current = (profile: string) => windows.current(profile, async () =>
    !await importing(profile).catch(() => false) && !agents.atWork(profile));
  return { working, keepAwake, current };
}
