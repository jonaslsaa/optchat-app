import { homedir } from 'node:os';
import { posix, resolve } from 'node:path';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { ModelChoice, NAME, type PiRecord, type WindowState } from '../protocol.ts';
import { reason } from './pi.ts';
import type { Windows } from './windows.ts';

/** pi-optchat reserves this Pi input request for the desktop, which already owns both the
 * local and SSH-backed RPC pipes. The source (including its profile) is always that pipe. */
export const windowRequest = (record: PiRecord) => record.type === 'extension_ui_request' && record.method === 'input' && record.title === 'optchat.window';
const Request = Type.Union([
  Type.Object({ action: Type.Literal('complete'), id: Type.Optional(Type.String()) }),
  Type.Object({ action: Type.Literal('open'), title: Type.Optional(Type.String({ maxLength: NAME })), prompt: Type.Optional(Type.String()),
    machine: Type.Optional(Type.String({ minLength: 1 })), cwd: Type.Optional(Type.String({ minLength: 1 })),
    model: Type.Optional(Type.String({ pattern: '^[^/]+/.+$' })), thinking: Type.Optional(ModelChoice.properties.thinking) }),
]);

export async function windowTool(windows: Windows, origin: WindowState, record: PiRecord) {
  const args: unknown = JSON.parse(String(record.placeholder));
  if (!Value.Check(Request, args)) throw new Error('Invalid window request. Use provider/id for a model.');
  const { profile, agent } = origin;
  if (args.action === 'complete') {
    const matches = (w: WindowState) => w.profile === profile && w.role === 'connected' && w.agent === args.id;
    const target = origin.role === 'connected' ? origin : args.id && windows.list().windows.find(matches);
    if (!target) throw new Error('No matching connected window in this profile. Use the current conversation ID.');
    if (args.id && !matches(target)) throw new Error('A connected window can only complete itself. Omit id.');
    const status = await windows.requestCompletion({ window: target.id }, 'start');
    if (status === 'queued') return 'Complete queued after this run succeeds. A new message or stop cancels it.';
    return status === 'started' ? 'Handoff started.' : 'Handoff already in progress.';
  }

  const machine = args.machine === '@local' ? undefined : args.machine ?? origin.machine;
  const base = machine === origin.machine ? origin.cwd : undefined;
  let cwd = args.cwd ?? base;
  if (args.cwd && machine && base && !posix.isAbsolute(args.cwd) && !/^~(?:\/|$)/.test(args.cwd)) cwd = posix.join(base, args.cwd);
  if (args.cwd && !machine) cwd = resolve(base ?? homedir(), args.cwd.replace(/^~(?=$|\/)/, homedir()));
  const pick = machine === origin.machine || args.model || args.thinking;
  const { model } = origin;
  if (pick && !model) throw new Error('Cannot determine the current model.');
  const [provider, ...parts] = args.model?.split('/') ?? [];
  const { window } = await windows.open({ profile, role: 'connected', cwd, machine });
  const id = window.id;
  if (args.title) windows.rename({ window: id, name: args.title });
  if (pick && model) await windows.setModel({ window: id, model: {
    provider: provider ?? model.provider, model: args.model ? parts.join('/') : model.model,
    thinking: args.thinking ?? model.thinking,
  } });
  if (!args.prompt?.trim()) return `Opened empty tab (app window reference: ${windows.linkEmpty(id)}). No conversation to complete yet.`;
  const from = agent ? `connected window ${agent}` : 'Main chat';
  try {
    const { disposition } = await windows.prompt({ window: id, text: `[Opened by ${from} agent, not the user]\n\n${args.prompt}` });
    if (disposition === 'handled') throw new Error('Pi did not start a turn.');
    if (!window.agent) throw new Error('Pi did not identify the conversation.');
    return `Opened conversation ${window.agent}. Opening message ${disposition}.`;
  } catch (error) {
    throw new Error(`Opened a tab (app window ID: ${id}), but could not confirm the first message: ${reason(error)}`);
  }
}
