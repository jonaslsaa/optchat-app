import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isMime } from 'pi-optchat/core';
import { attachAgent, placement, profileOwner, readRun, resumeCutOff, type AttachedAgent, type RunInfo } from 'pi-optchat/files';
import { working } from '../agent.ts';
import type { Agent, Params, Result } from '../protocol.ts';
import { agentRun, AgentSessions, isObject, type Message } from './agent-session.ts';
import { workspaceKey } from './remote/machines.ts';
import { readReply } from './remote/reply.ts';
import type { Remote } from './remote/remote.ts';
import { hungUp, profileDirectory } from './profiles.ts';
import { MINIMUM_OPTCHAT } from './setup.ts';

const SHOWN = 30, RUN_SUFFIX = '.optchat.json';
type CachedRun = { size: bigint; mtimeNs: bigint; ctimeNs: bigint; ino: bigint; run?: RunInfo };
/** Only work in the local owner depends on it keeping the profile open. A machine's last reported state stands without it. */
const workingHere = (run: RunInfo) => placement(run) === 'here' && working(run);
/** A connected window whose handoff the main chat has not had yet (pi-optchat's `isHandingOff`): its conversation ended
 * (Complete, or its Pi went) and the main chat's Pi is writing the handoff, or will once it starts. Its record says so after a
 * restart too, when the app has nothing left of the window but its line in the chat. */
const handingOff = (run: RunInfo) => run.connected === true && placement(run) === 'here' && !working(run) && run.handoff !== undefined && !run.handoff.delivered;
/** The runs that `under` started, and the runs those started, all the way down. */
function below(runs: readonly RunInfo[], under: string): Set<string> {
  const ids = new Set([under]);
  for (let grew = true; grew;) {
    grew = false;
    for (const { id, parentId } of runs) if (parentId !== undefined && ids.has(parentId) && !ids.has(id)) { ids.add(id); grew = true; }
  }
  ids.delete(under);
  return ids;
}
/** The tool calls of an agent's last reply that have no result yet. */
function pending(messages: Message[]): Agent['doing'] {
  const at = messages.findLastIndex(message => message.role === 'assistant'), content = messages[at]?.content;
  const done = new Set(messages.slice(at + 1).map(message => message.toolCallId));
  return (Array.isArray(content) ? content : []).flatMap(block => isObject(block) && block.type === 'toolCall' && !done.has(block.id)
    ? [{ name: String(block.name), args: isObject(block.arguments) ? block.arguments : {} }] : []);
}

/** Use Home's projection for the list and actions. An open chat reads the machine's session until Pi has pulled
 * the finished transcript home. Resuming clears that pointer; the previous finish is not the new live chat. */
export class Agents {
  private readonly sessions = new AgentSessions();
  private readonly runCache = new Map<string, Map<string, CachedRun>>();
  private readonly home: string;
  private readonly remote?: Remote;
  private readonly start?: (profile: string) => Promise<void>;
  constructor(home: string, panel?: { remote: Remote; start: (profile: string) => Promise<void> }) {
    this.home = home; this.remote = panel?.remote; this.start = panel?.start;
  }

  /** A read can wake a sleeping transport but never defeats its backoff or retries an SSH login failure. */
  private async readAgent(profile: string, machine: string, request: { id: string } & ({ after: number } | { index: number })): Promise<unknown> {
    const destination = this.remote?.destination(profile, machine);
    if (!destination || destination.ssh.status.status === 'offline') return;
    const bytes = await readReply(await destination.ssh.connect(), { kind: 'agent', key: workspaceKey(destination.identity, profile), ...request });
    return JSON.parse(bytes.toString());
  }

  async image(profile: string, id: string, index: number) {
    const run = agentRun(profileDirectory(this.home, profile), id);
    if (!run) return;
    const image = run.machine && !run.sessionFile
      ? await this.readAgent(profile, run.machine, { id, index }) : this.sessions.image(run, index);
    if (isObject(image) && typeof image.data === 'string' && typeof image.type === 'string' && isMime(image.type)) return { type: image.type, data: Buffer.from(image.data, 'base64') };
  }
  /** Cache parsed run metadata by (file, size, mtime, ctime, inode) so 2 s polls only parse changed records. */
  private allRuns(directory: string) {
    const root = join(directory, 'runs'), prev = this.runCache.get(directory), next = new Map<string, CachedRun>();
    const runs: RunInfo[] = [], seenLocal = new Set<string>();
    for (const folder of [root, join(root, 'remote')]) {
      let entries: string[];
      try { entries = readdirSync(folder); } catch { continue; }
      const remote = folder !== root;
      for (const file of entries) {
        if (!file.endsWith(RUN_SUFFIX)) continue;
        const id = file.slice(0, -RUN_SUFFIX.length);
        if (remote && seenLocal.has(id)) continue;
        const path = join(folder, file), info = statSync(path, { bigint: true, throwIfNoEntry: false });
        if (!info?.isFile()) continue;
        if (!remote) seenLocal.add(id);
        const cached = prev?.get(path);
        if (cached && cached.size === info.size && cached.mtimeNs === info.mtimeNs && cached.ctimeNs === info.ctimeNs && cached.ino === info.ino) {
          next.set(path, cached);
          if (cached.run) runs.push(cached.run);
          continue;
        }
        let run: RunInfo | undefined;
        try { run = readRun(directory, id); } catch { /* Unreadable or invalid metadata. */ }
        if (run && !!run.machine !== remote) run = undefined;
        next.set(path, { size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, ino: info.ino, run });
        if (run) runs.push(run);
      }
    }
    if (next.size) this.runCache.set(directory, next); else this.runCache.delete(directory);
    return runs;
  }
  /** The profile's agents: connected windows are runs to pi-optchat too, and are windows here. */
  private runs(profile: string) { return this.allRuns(profileDirectory(this.home, profile)).filter(run => !run.connected); }
  /** Whether a Pi has the profile open, the app's or one in a terminal. A holder that does not answer is there all the same. */
  private owned(profile: string) { return profileOwner(profileDirectory(this.home, profile)).then(owner => owner !== undefined, () => true); }

  /** Work in the owner's Pi, excluding handoffs already counted by their live window. */
  async running(profile: string, completing: ReadonlySet<string>) {
    const count = this.allRuns(profileDirectory(this.home, profile)).filter(run => run.connected
      ? handingOff(run) && !completing.has(run.id) : placement(run) === 'here' && run.state === 'running').length;
    return count > 0 && await this.owned(profile) ? count : 0;
  }
  /** Stopping the owner would also cut off agents that are paused or waiting. */
  atWork(profile: string) {
    return this.allRuns(profileDirectory(this.home, profile)).some(run => run.connected ? handingOff(run) : workingHere(run));
  }

  async list({ profile, limit = SHOWN, under }: Params<'agents'>): Promise<Result<'agents'>> {
    // A connected window's list is its own agents and theirs. Its handoff is the main chat's to write, so the profile's list has those.
    const all = this.allRuns(profileDirectory(this.home, profile)), own = under === undefined ? undefined : below(all, under);
    const runs = all.filter(run => !run.connected && (own?.has(run.id) ?? true)).sort((a, b) => b.started - a.started), handing = own ? [] : all.filter(handingOff);
    // A local run saved as working is at work only if a Pi has the profile open, the app's or one in a terminal: a Pi that died
    // corrects its runs' records only when the profile is next opened. A handoff, too, is only being written by a Pi that has it.
    const owned = !runs.some(workingHere) && !handing.length || await this.owned(profile);
    const agents = runs.map((run): Agent => {
      const { id, title, task, model, machine, started, ended, parentId, report } = run, state = !owned && workingHere(run) ? 'interrupted' : run.state;
      const headline = report?.split('\n').find(line => line.trim())?.trim().slice(0, 200);
      return { id, ...title && { title }, task, model, ...machine && { machine, offline: this.remote?.offline(profile, machine) ?? true }, state, started, ...ended !== undefined && { ended }, ...parentId && { parent: parentId },
        doing: working({ state }) ? pending(this.sessions.chat(run)?.messages ?? []) : [], ...headline && { headline } };
    });
    const ended = agents.filter(agent => !working(agent));
    const handoffs = owned ? handing.map(({ id, task }) => ({ id, task })) : [];
    return { agents: [...agents.filter(working), ...ended.slice(0, limit)], more: Math.max(0, ended.length - limit), ...handoffs.length && { handing: handoffs } };
  }
  /** What each of `ids` is called, of the profile's runs, agents and connected windows alike: the title it was started under, or
   * else the first line of its task. Every run is read, not only the newest the list has. */
  titles({ profile, runs: ids }: Pick<Params<'refs'>, 'profile' | 'runs'>): Result<'refs'>['runs'] {
    const wanted = new Set(ids);
    return this.allRuns(profileDirectory(this.home, profile)).flatMap(({ id, title, task }) => {
      const called = title?.trim() || task.trim().split('\n')[0]?.trim();
      return wanted.has(id) && called ? [{ id, title: called }] : [];
    });
  }
  async one({ profile, id, after = 0 }: Params<'agent'>): Promise<Result<'agent'>> {
    // A report in the chat outlives its agent's record, and a click on it asks for that agent: it has no chat, which is no error.
    const run = agentRun(profileDirectory(this.home, profile), id);
    if (!run) return { total: 0, messages: [] };
    const page = run.machine && !run.sessionFile
      ? await this.readAgent(profile, run.machine, { id, after }).catch(() => undefined)
      : this.sessions.page(run, after);
    // What you told it and it has not read: pi-optchat keeps that in the record, and the chat has it once it is read.
    const queued = run.guidance.flatMap(({ state, from, text }) => state === 'queued' && from === 'user' ? [text] : []);
    // If SSH is down, Home can still deliver the report. Preserve the reader’s existing cursor.
    const chat = isObject(page) && typeof page.total === 'number' && Array.isArray(page.messages)
      ? { total: page.total, messages: page.messages } : { total: after, messages: [] };
    return { ...chat, ...run.report !== undefined && { report: run.report }, ...run.ended !== undefined && { ended: run.ended }, ...queued.length && { queued } };
  }

  /** The main chat's own agents that their Pi's close or crash cut off: pi-optchat marks them `cutOff`, but only once the
   * profile is opened again, so before that they are the ones saved as running or waiting, in a profile no Pi has open. Paused
   * and stopping ones were not working, and pi-optchat does not resume them. The agents of a cut-off agent go on through it. */
  async cutOff(profile: string): Promise<Result<'cutOff'>['profiles'][number]['agents']> {
    const own = this.runs(profile).filter(run => placement(run) === 'here' && run.parentId === undefined);
    const left = (run: RunInfo) => run.state === 'running' || run.state === 'waiting';
    const owned = !own.some(left) || await this.owned(profile);
    return own.filter(run => run.cutOff || !owned && left(run)).map(({ id, started }) => ({ id, started }));
  }
  /** Has the Pi that has the profile open resume its cut-off agents. */
  async resume(profile: string) { await resumeCutOff(profileDirectory(this.home, profile)).catch(hungUp(MINIMUM_OPTCHAT)); }

  /** One of the profile's agents, in the Pi that has the profile open: only that Pi reaches its agents, and pi-optchat's
   * `attachAgent` asks it. The app's own Pi or one in a terminal alike, and nothing is kept open: an agent is read from its files. */
  private async reach<T>(request: Params<'stopAgent'> | Params<'tellAgent'>, act: (agent: AttachedAgent, run?: RunInfo) => Promise<T>) {
    const { profile, id } = request;
    // A message can resume an agent; read its state after Home starts and recovers its runs.
    const telling = 'text' in request;
    if (telling) await this.start?.(profile);
    const run = agentRun(profileDirectory(this.home, profile), id);
    if (run?.machine) this.remote?.destination(profile, run.machine);
    // A remote agent can still be at work after the local Pi closes. Local interrupt and stop start nothing.
    if (run?.machine && !telling) await this.start?.(profile);
    const agent = await attachAgent(profileDirectory(this.home, profile), id, () => {});
    try { return await act(agent, run); } finally { agent.close(); }
  }
  /** Your message to an agent. One at work is told (`say`), which pi-optchat does not wake an ended one with; an ended one is
   * resumed with it (`resume`), which pi-optchat refuses for one at work. Which it is, is read from pi-optchat's record of the
   * agent as it is now. Should the agent end or go on in the moment between, pi-optchat refuses and says so. */
  async tell(agent: Params<'tellAgent'>): Promise<Result<'tellAgent'>> {
    return this.reach(agent, async (reached, run) => {
      const resumed = run !== undefined && !working(run);
      if (resumed) await reached.resume(agent.text); else await reached.say(agent.text);
      return { resumed };
    });
  }
  async interrupt(agent: Params<'interruptAgent'>): Promise<Result<'interruptAgent'>> { await this.reach(agent, reached => reached.interrupt()); return {}; }
  async stop(agent: Params<'stopAgent'>): Promise<Result<'stopAgent'>> { await this.reach(agent, reached => reached.stop()); return {}; }
}
