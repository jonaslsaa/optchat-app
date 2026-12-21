/** What keeps the Mac from sleeping: Electron's `powerSaveBlocker`, as far as it is used. */
export interface Blocker { start(mode: 'prevent-display-sleep' | 'prevent-app-suspension'): number; stop(id: number): void }
export interface Awake {
  /** Whether the Mac is to be kept awake at all: the app's setting. */
  wanted(): boolean;
  /** Whether the server has work to keep this computer awake for. */
  busy(): Promise<boolean | 'display'>;
  blocker: Blocker;
}
/** How many looks in a row have to find nothing at work before the Mac may sleep again: one is not believed. Between an
 * agent's end and the turn its report starts, nothing works for a moment (about 10 ms with a real Pi). A Mac let go by a look
 * in that moment may fall asleep before the next one, when you have not touched it for long, and the turn dies with it. */
const IDLE = 2;
/** Keeps the Mac awake while agents work. What it gives is for a timer: a look, which holds the Mac awake from the first one
 * that finds an agent at work until `IDLE` in a row found none, or the setting is turned off, which lets go at that look. It
 * is held once however often it is looked. Nothing lets go as the app quits: macOS does, when the process is gone. */
export function awake({ wanted, busy, blocker }: Awake) {
  let held: { id: number; display: boolean } | undefined, idle = 0;
  return async () => {
    // A check that fails is nothing at work: the Mac is not kept awake for what cannot be seen.
    const on = wanted(), active = on && await busy().catch(() => false);
    idle = active ? 0 : idle + 1;
    if (!on || idle >= IDLE) {
      if (held) blocker.stop(held.id);
      held = undefined;
    } else if (active || held) {
      // The idle grace protects the job, not the screen. Acquire the new hold before releasing the old one.
      const display = active === 'display';
      if (held?.display === display) return;
      const id = blocker.start(display ? 'prevent-display-sleep' : 'prevent-app-suspension');
      if (held) blocker.stop(held.id);
      held = { id, display };
    }
  };
}
