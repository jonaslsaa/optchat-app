import type { Agents } from './agents.ts';
import type { Imports } from './imports.ts';
import type { Windows } from './windows.ts';

/** What the app's Pis are doing, not everything the app can show. */
export function localWork(windows: Windows, agents: Agents, imports: Imports) {
  const importing = async (profile: string) => (await imports.status({ profile })).state === 'running';
  /** How much work quitting interrupts. Only a main Pi of our own takes its agents and import with it. */
  async function working() {
    const { active, owners } = windows.activity();
    const under = await Promise.all(owners.map(async profile => {
      const completing = new Set(active.flatMap(w => w.profile === profile && w.completing && w.agent ? [w.agent] : []));
      return await agents.running(profile, completing).catch(() => 0) + Number(await importing(profile).catch(() => false));
    }));
    return under.reduce((sum, count) => sum + count, active.length);
  }
  /** Keep the computer awake for the same work. */
  const keepAwake = async () => await working() > 0;
  /** Even a paused or waiting agent prevents an automatic restart. Windows checks for starts and runs last, just before stopping. */
  const current = (profile: string) => windows.current(profile, async () =>
    !await importing(profile).catch(() => false) && !agents.atWork(profile));
  return { working, keepAwake, current };
}
