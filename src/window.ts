import type { WindowState } from './protocol.ts';

/** What a window's Pi said in the conversation the window is in. A connected window's Pi keeps the conversations it completed
 * too, and those are the main chat's by then. `since` is pi-optchat's own cut (`after` in its `optchat.role`), and this is how
 * it cuts what the agent reads, so the window shows the conversation the agent has. */
export const current = <M extends { timestamp: number }>({ since }: Pick<WindowState, 'since'>, messages: M[]) =>
  since === undefined ? messages : messages.filter(message => message.timestamp >= since);
/** A handoff can outlast the run that started it. Count the window only once. */
export const busy = ({ status, completing }: WindowState) => status === 'starting' || status === 'running' || completing === true;
/** An owner has nothing to end for an empty window or one already handed off. */
export const conversation = ({ completed, unused, agent }: WindowState) => completed || unused ? undefined : agent;
/** A failed reconnect can show a stopped Pi even though its conversation is still live on the machine. */
export const disposable = (window: WindowState) => !busy(window) && !window.completionQueued && !window.queue
  && (window.completed || window.unused || (window.status === 'stopped' && !window.offline && !window.persistent));
/** Whether Complete has something to hand to the main chat: a connected window whose Pi is up, with a conversation that is not
 * handed off yet, nor being handed off. The server refuses Complete by this, and the UI offers it by this. */
export const canComplete = ({ role, status, completed, completing }: WindowState) => role === 'connected' && (status === 'idle' || status === 'running') && !completed && !completing;
/** Pi runs extension commands immediately, even while streaming. A /skill: is part of the prompt instead. */
export const command = (text: string) => text.startsWith('/') && !text.startsWith('/skill:') || text.trim() === '/complete';

/** Pi answers timed dialogs itself. Longer delays overflow the signed 32-bit timer in both Node and the page. */
export const dialogTimeout = (timeout: unknown) => typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0
  ? Math.min(timeout, 2_147_483_647) : undefined;
