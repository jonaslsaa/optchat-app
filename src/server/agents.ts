import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { isMime, type Mime } from 'pi-optchat/core';
import { attachAgent, placement, profileOwner, readRuns, resumeCutOff, type AttachedAgent, type RunInfo } from 'pi-optchat/files';
import { working } from '../agent.ts';
import type { Agent, Params, Result } from '../protocol.ts';
import { hungUp, profileDirectory } from './profiles.ts';
import { MINIMUM_OPTCHAT } from './setup.ts';

type Message = Record<string, unknown>;
const SHOWN = 30, KEPT = 20;
const isObject = (value: unknown): value is Message => typeof value === 'object' && value !== null;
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

/** Index just the pictures in tool results. A chat sent to the page (and kept here) never carries their base64. */
function session(file: string, { id, task }: RunInfo) {
  const bytes = readFileSync(file), messages: Message[] = [], images: { start: number; length: number; type: Mime }[] = [];
  for (let start = 0, end; start < bytes.length; start = end + 1) {
    end = bytes.indexOf('\n', start);
    if (end < 0) end = bytes.length;
    let entry: unknown;
    try { entry = JSON.parse(bytes.toString('utf8', start, end)); } catch { continue; } // Pi may still be writing this line.
    if (!isObject(entry) || entry.type !== 'message' || !isObject(entry.message) || entry.message.role === 'system') continue;
    const message = entry.message;
    let cursor = start;
    if (!messages.length && message.role === 'user') message.content = task;
    else if (Array.isArray(message.content)) message.content = message.content.map(part => {
      if (!isObject(part) || part.type !== 'image') return part;
      const { data, mimeType } = part;
      if (message.role !== 'toolResult' || typeof data !== 'string' || !data || typeof mimeType !== 'string' || !isMime(mimeType)) return { type: 'image' };
      // Pi writes JSON.stringify: base64 is verbatim, so even a result with several pictures needs one read per picture.
      const offset = bytes.subarray(cursor, end).indexOf(data);
      if (offset < 0) return { type: 'image' };
      const ref = `${id}/${images.length}`;
      cursor += offset;
      images.push({ start: cursor, length: data.length, type: mimeType });
      cursor += data.length;
      return { type: 'image', ref };
    });
    messages.push(message);
  }
  return { file, messages, images };
}

/** A profile's subagents, as pi-optchat keeps them on disk: a record of each (`readRuns`), and each one's chat in a Pi session
 * file, which Pi appends to as every message ends. Nothing is asked of a Pi and nothing is written, so an agent can be followed
 * from here while it works: by message, not by word. */
export class Agents {
  /** Session files as last read, the latest few: one is read again only when it has grown. */
  private readonly read = new Map<string, ReturnType<typeof session> & { print: string }>();
  private readonly home: string;
  constructor(home: string) { this.home = home; }

  /** An agent's chat: what its session file has of the conversation, with its task alone as the first message (it was sent
   * under a view of the profile's memory, which is the main chat's and long) and images named but not carried. */
  private chat(profile: string, run: RunInfo) {
    const file = run.sessionFile, key = `${profile}/${run.id}`;
    if (!file) return;
    // A session file can go at any moment (a run deleted in a terminal): then there is no chat, as when it never was.
    try {
      const { size, mtimeMs } = statSync(file), read = this.read.get(key), print = `${size}|${mtimeMs}`;
      if (read?.file === file && read.print === print) return read;
      const chat = { ...session(file, run), print };
      this.read.delete(key);
      this.read.set(key, chat);
      for (const oldest of this.read.keys()) { if (this.read.size <= KEPT) break; this.read.delete(oldest); }
      return chat;
    } catch { return; }
  }
  /** A picture from a tool call the page opened. Pi appends, so its bytes stay put even as the agent goes on. */
  image(profile: string, id: string, index: number) {
    let chat = this.read.get(`${profile}/${id}`);
    if (!chat) {
      const run = this.runs(profile).find(run => run.id === id);
      if (run) chat = this.chat(profile, run);
    }
    const image = chat?.images[index];
    if (!chat || !image) return;
    const bytes = Buffer.allocUnsafe(image.length), fd = openSync(chat.file, 'r');
    try {
      if (readSync(fd, bytes, 0, image.length, image.start) !== image.length) return;
      return { type: image.type, data: Buffer.from(bytes.toString('ascii'), 'base64') };
    } finally { closeSync(fd); }
  }
  /** The profile's agents: connected windows are runs to pi-optchat too, and are windows here. */
  private runs(profile: string) { return readRuns(profileDirectory(this.home, profile)).filter(run => !run.connected); }
  /** Whether a Pi has the profile open, the app's or one in a terminal. A holder that does not answer is there all the same. */
  private owned(profile: string) { return profileOwner(profileDirectory(this.home, profile)).then(owner => owner !== undefined, () => true); }

  /** Work in the owner's Pi, excluding handoffs already counted by their live window. */
  async running(profile: string, completing: ReadonlySet<string>) {
    const count = readRuns(profileDirectory(this.home, profile)).filter(run => run.connected
      ? handingOff(run) && !completing.has(run.id) : placement(run) === 'here' && run.state === 'running').length;
    return count > 0 && await this.owned(profile) ? count : 0;
  }
  /** Stopping the owner would also cut off agents that are paused or waiting. */
  atWork(profile: string) {
    return readRuns(profileDirectory(this.home, profile)).some(run => run.connected ? handingOff(run) : workingHere(run));
  }

  async list({ profile, limit = SHOWN, under }: Params<'agents'>): Promise<Result<'agents'>> {
    // A connected window's list is its own agents and theirs. Its handoff is the main chat's to write, so the profile's list has those.
    const all = readRuns(profileDirectory(this.home, profile)), own = under === undefined ? undefined : below(all, under);
    const runs = all.filter(run => !run.connected && (own?.has(run.id) ?? true)).sort((a, b) => b.started - a.started), handing = own ? [] : all.filter(handingOff);
    // A local run saved as working is at work only if a Pi has the profile open, the app's or one in a terminal: a Pi that died
    // corrects its runs' records only when the profile is next opened. A handoff, too, is only being written by a Pi that has it.
    const owned = !runs.some(workingHere) && !handing.length || await this.owned(profile);
    const agents = runs.map((run): Agent => {
      const { id, title, task, model, machine, started, ended, parentId, report } = run, state = !owned && workingHere(run) ? 'interrupted' : run.state;
      const headline = report?.split('\n').find(line => line.trim())?.trim().slice(0, 200);
      return { id, ...title && { title }, task, model, ...machine && { machine }, state, started, ...ended !== undefined && { ended }, ...parentId && { parent: parentId },
        doing: working({ state }) ? pending(this.chat(profile, run)?.messages ?? []) : [], ...headline && { headline } };
    });
    const ended = agents.filter(agent => !working(agent));
    const handoffs = owned ? handing.map(({ id, task }) => ({ id, task })) : [];
    return { agents: [...agents.filter(working), ...ended.slice(0, limit)], more: Math.max(0, ended.length - limit), ...handoffs.length && { handing: handoffs } };
  }
  /** What each of `ids` is called, of the profile's runs, agents and connected windows alike: the title it was started under, or
   * else the first line of its task. Every run is read, not only the newest the list has. */
  titles({ profile, runs: ids }: Pick<Params<'refs'>, 'profile' | 'runs'>): Result<'refs'>['runs'] {
    const wanted = new Set(ids);
    return readRuns(profileDirectory(this.home, profile)).flatMap(({ id, title, task }) => {
      const called = title?.trim() || task.trim().split('\n')[0]?.trim();
      return wanted.has(id) && called ? [{ id, title: called }] : [];
    });
  }
  one({ profile, id, after = 0 }: Params<'agent'>): Result<'agent'> {
    // A report in the chat outlives its agent's record, and a click on it asks for that agent: it has no chat, which is no error.
    const run = this.runs(profile).find(run => run.id === id), messages = run ? this.chat(profile, run)?.messages ?? [] : [];
    // What you told it and it has not read: pi-optchat keeps that in the record, and the chat has it once it is read.
    const queued = run?.guidance.flatMap(({ state, from, text }) => state === 'queued' && from === 'user' ? [text] : []) ?? [];
    return { total: messages.length, messages: messages.slice(after), ...run?.report !== undefined && { report: run.report }, ...run?.ended !== undefined && { ended: run.ended }, ...queued.length && { queued } };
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
  private async reach<T>({ profile, id }: Params<'stopAgent'>, act: (agent: AttachedAgent) => Promise<T>) {
    const agent = await attachAgent(profileDirectory(this.home, profile), id, () => {});
    try { return await act(agent); } finally { agent.close(); }
  }
  /** Your message to an agent. One at work is told (`say`), which pi-optchat does not wake an ended one with; an ended one is
   * resumed with it (`resume`), which pi-optchat refuses for one at work. Which it is, is read from pi-optchat's record of the
   * agent as it is now. Should the agent end or go on in the moment between, pi-optchat refuses and says so. */
  async tell({ text, ...agent }: Params<'tellAgent'>): Promise<Result<'tellAgent'>> {
    const run = this.runs(agent.profile).find(run => run.id === agent.id), resumed = run !== undefined && !working(run);
    await this.reach(agent, reached => resumed ? reached.resume(text) : reached.say(text));
    return { resumed };
  }
  async interrupt(agent: Params<'interruptAgent'>): Promise<Result<'interruptAgent'>> { await this.reach(agent, reached => reached.interrupt()); return {}; }
  async stop(agent: Params<'stopAgent'>): Promise<Result<'stopAgent'>> { await this.reach(agent, reached => reached.stop()); return {}; }
}
