import { PassThrough } from 'node:stream';
import { agentRun, AgentSessions } from '../agent-session.ts';

export type AgentChannel = { kind: 'agent'; key: string; id: string } & ({ after: number } | { index: number });
const sessions = new AgentSessions();

/** Read one page or one tool image. Neither the worker's file path nor the first prompt's memory view goes over SSH.
 * A page can exceed the control-frame limit, so the response travels on a credit-controlled byte stream. */
export function agentStream(directory: string, request: AgentChannel) {
  const stream = new PassThrough();
  let result;
  try {
    const run = agentRun(directory, request.id);
    if (run && !run.machine) result = 'after' in request ? sessions.page(run, request.after) : sessions.image(run, request.index);
  } catch { /* The record or its session can be deleted while the panel is open. */ }
  stream.end(JSON.stringify(result ?? null));
  return stream;
}
