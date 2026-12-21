import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { windowRequest } from './window-tools.ts';
import { dialogTimeout } from '../window.ts';
import type { PiRecord, WindowState } from '../protocol.ts';

export interface Projection {
  native?: boolean;
  failed?: boolean;
  state: WindowState;
  /** A conversation gets one automatic attempt, after Pi has saved the user's message. */
  initialTitle?: 'waiting' | 'done';
  /** One request per conversation. Renaming or starting a new conversation invalidates its result. */
  generation?: symbol;
  /** What Pi wrote since the latest run began, less the streaming updates a later record made redundant. */
  records: { seq: number; record: PiRecord }[];
  /** The number of the last record that is no longer kept. */
  dropped: number;
  /** What Pi's extensions show now, by what it is: outside `records`, since a status set at startup still stands runs later. */
  ui: Map<string, PiRecord>;
  /** What an extension said went wrong as the session started: why pi-optchat has no profile, if it has none. */
  fault?: string;
}

/** What pi-optchat says a Pi in RPC mode is to its profile: JSON in a `setStatus` with this key (its docs/connected-windows.md),
 * sent as the session starts, so before Pi's first answer; a Pi that has not sent it by then has no profile open. This is the
 * one place that reads it, and it reads only these fields. */
const ROLE_STATUS = 'optchat.role';
const Role = Type.Object({ profile: Type.String(), id: Type.Optional(Type.String()), completed: Type.Optional(Type.Boolean()), after: Type.Optional(Type.Number()) });
/** pi-optchat's role as it stands, or nothing: from another program, or a pi-optchat too old to say. */
function role(status: unknown) {
  try {
    const role: unknown = JSON.parse(String(status));
    return Value.Check(Role, role) ? role : undefined;
  } catch { return undefined; }
}
export const opens = ({ ui, state }: Projection) => role(ui.get(`status ${ROLE_STATUS}`)?.statusText)?.profile === state.profile;
const DIALOGS = ['select', 'confirm', 'input', 'editor'];

interface Change {
  changed?: boolean;
  title?: boolean;
  dialog?: { key: string; timeout: number };
  settled?: 'stopped' | 'failed' | 'complete' | 'success';
}

/** Fold one record into the window. No IO, timers or delivery here: a host can replay the same transitions
 * to restore the view without acting on historical events. */
export function project(opened: Projection, record: PiRecord) {
  const { state } = opened, change: Change = {};
  // A run begins at the first agent_start since Pi settled: until agent_settled it may still retry, or go on with queued messages.
  const begins = record.type === 'agent_start' && state.status !== 'running';
  switch (record.type) {
    case 'queue_update': opened.native = [record.steering, record.followUp].some(list => Array.isArray(list) && list.length > 0); break;
    case 'agent_start': if (begins) { opened.failed = false; opened.records = []; opened.dropped = state.seq; } break;
    // A finished message or tool call carries all its streaming updates said, so those are no longer kept.
    case 'message_end': {
      const message = record.message;
      if (message && typeof message === 'object' && 'role' in message && message.role === 'assistant' && 'stopReason' in message)
        opened.failed = message.stopReason === 'error' || message.stopReason === 'aborted';
      opened.records = opened.records.filter(kept => kept.record.type !== 'message_update'); break;
    }
    case 'tool_execution_end': opened.records = opened.records.filter(kept => kept.record.type !== 'tool_execution_update' || kept.record.toolCallId !== record.toolCallId); break;
    case 'extension_error': if (record.event === 'session_start') opened.fault = typeof record.error === 'string' ? record.error : 'pi-optchat could not start.'; break;
    case 'extension_ui_request': shown(opened, record, change); break;
  }
  const seq = ++state.seq;
  opened.records.push({ seq, record });
  // The user message can still be on its way to disk at message_end. By the first assistant start (or
  // settlement without an answer) the owner can read it. Neither Pi nor the prompt waits for a title.
  if (state.role === 'connected' && state.agent && opened.initialTitle !== 'done') {
    const { type, message } = record, role = message && typeof message === 'object' && 'role' in message && message.role;
    if (type === 'message_end' && role === 'user') opened.initialTitle = 'waiting';
    if (opened.initialTitle === 'waiting' && (type === 'message_start' && role === 'assistant' || type === 'agent_settled')) {
      opened.initialTitle = 'done';
      if (!state.name && !state.title && !state.titling) change.title = true;
    }
  }
  if (begins) { state.status = 'running'; change.changed = true; }
  if (record.type === 'agent_settled' && state.status === 'running') {
    state.status = 'idle'; change.changed = true;
    change.settled = record.aborted ? 'stopped' : opened.failed ? 'failed' : state.completionQueued ? 'complete' : 'success';
    delete state.completionQueued;
  }
  return change;
}

/** Keeps what an extension shows until it replaces or clears it, and a dialog until it is answered. */
function shown(opened: Projection, record: PiRecord, change: Change) {
  const { method, id, statusKey, statusText, widgetKey, widgetLines, timeout } = record;
  const keep = (key: string, shows = true) => { if (shows) opened.ui.set(key, record); else opened.ui.delete(key); };
  if (method === 'setTitle') keep('title');
  else if (method === 'setWidget') keep(`widget ${String(widgetKey)}`, widgetLines !== undefined);
  else if (method === 'setStatus') {
    keep(`status ${String(statusKey)}`, statusText !== undefined);
    if (statusKey === ROLE_STATUS) updateRole(opened, statusText, change);
  } else if (typeof id === 'string' && typeof method === 'string' && DIALOGS.includes(method)) {
    keep(`dialog ${id}`);
    const delay = dialogTimeout(timeout);
    if (delay) change.dialog = { key: `dialog ${id}`, timeout: delay };
  }
}
/** `status` is pi-optchat's role as JSON, or nothing once its Pi has no profile open. All the app needs of it is whether a
 * connected window's conversation is handed off, where the one it is in began (`after`, which pi-optchat says once a
 * conversation goes on in a session that has one handed off: as your next message arrives, and before the run), and that
 * conversation's id in the main chat (`id`). Which Pi owns the profile and which is a window on it is the app's own doing.
 * The cut and the id outlive the Pi that said them, since the page still shows that Pi's messages, and the main chat its
 * conversation; a Pi started later says none, and all it says is later than the cut there was. */
function updateRole(opened: Projection, status: unknown, change: Change) {
  const next = role(status);
  if (status !== undefined && !next) return; // A malformed update isn't a cleared status.
  const { state } = opened, { completed = false, after = state.since, id: agent = state.agent } = next ?? {};
  if ((state.completed ?? false) === completed && state.since === after && state.agent === agent) return;
  if (completed) state.completed = true; else delete state.completed;
  if (after !== undefined) state.since = after;
  if (agent !== state.agent) {
    state.agent = agent;
    delete opened.initialTitle; delete opened.generation;
    delete state.title; delete state.titling;
  }
  change.changed = true;
}

export type Snapshot = Omit<Projection, 'generation' | 'ui'> & { ui: [string, PiRecord][]; modelKnown?: boolean };

/** Replace a view without playing its last run twice. Keep local sequence numbers monotone across Pi restarts. */
export function restore(opened: Projection, snapshot: Snapshot) {
  const { state } = opened, offset = state.seq + 1, fresh = snapshot.state;
  if (state.agent !== fresh.agent) { delete state.title; delete opened.generation; delete state.titling; }
  Object.assign(state, { status: fresh.status, cwd: fresh.cwd, agent: fresh.agent, persistent: fresh.persistent,
    since: fresh.since, completed: fresh.completed, completing: fresh.completing, seq: offset + fresh.seq });
  opened.ui = new Map(snapshot.ui.filter(([, record]) => !windowRequest(record)));
  opened.records = snapshot.records.filter(({ record }) => !windowRequest(record)).map(({ seq, record }) => ({ seq: offset + seq, record }));
  opened.dropped = offset + snapshot.dropped;
  opened.initialTitle = snapshot.initialTitle; opened.native = snapshot.native; opened.failed = snapshot.failed; opened.fault = snapshot.fault;
}
