import { randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Conversation, ImportedEntry, ParsedImport } from 'pi-optchat/files';
import type { Found, Machine, Params, Result } from '../protocol.ts';
import { importWarnings } from './imports.ts';
import { readHistory, scanHistory, sources } from './remote/history.ts';
import { reason } from './pi.ts';
import type { Remote } from './remote/remote.ts';

type Picks = Params<'importPreview'>['picked'];
type Snapshot = { conversations: Conversation[]; path: string; staging?: boolean };
const endpoint = ({ host, user, port }: Machine) => JSON.stringify([host, user, port]);

/** Remote scans belong to a saved SSH account, not to any of its enabled profiles. Only a conversation
 * from the current scan can be sent back to that account, and never as a local file for Pi to read. */
export class ImportHistory {
  private readonly machines: () => Machine[];
  private readonly remote: Remote;
  private readonly app: string;
  private readonly latest = new Map<string, symbol>();
  private readonly scans = new Map<string, { endpoint: string; index: Map<string, Conversation> }>();
  private readonly snapshots = new Map<string, Snapshot>();
  constructor(app: string, machines: () => Machine[], remote: Remote) {
    this.app = app; this.machines = machines; this.remote = remote;
    // A crash can leave private preview files behind. They are never reused across server runs.
    try {
      for (const file of readdirSync(app)) if (/^import-.+\.jsonl$/.test(file)) {
        try { rmSync(join(app, file)); } catch { /* best effort */ }
      }
    } catch { /* the app folder may not exist yet */ }
  }
  async scan({ machine: id }: Params<'importMachine'>): Promise<Result<'importMachine'>> {
    const machine = this.machines().find(m => m.id === id);
    if (!machine) throw new Error(`No machine named ${id}.`);
    const token = Symbol(id);
    this.latest.set(id, token);
    const scan = await this.remote.history(machine, scanHistory), index = new Map<string, Conversation>();
    if (this.latest.get(id) !== token) throw new Error(`A newer scan of ${id} has started.`);
    const result = {} as Result<'importMachine'>;
    for (const source of sources) {
      const { conversations, warnings } = scan[source];
      const found = conversations.map(({ id: key, project, title, date, size, file }): Found => {
        index.set(`${source}:${key}`, { id: key, source, file, title, date, size, project: `${id}:${project}` });
        return { machine: id, id: key, title, project, date, size };
      });
      result[source] = { found, warnings: importWarnings(warnings, conversations).map(w => `${id}: ${w}`) };
    }
    this.scans.set(id, { endpoint: endpoint(machine), index });
    return result;
  }
  private groups(picks: Picks) {
    const machines = this.machines();
    if (picks.some(p => !machines.some(m => m.id === p.machine))) throw new Error('A selected machine was removed. Scan again.');
    return machines.flatMap(machine => {
      const scan = this.scans.get(machine.id);
      const conversations = picks.filter(p => p.machine === machine.id).map(({ source, id }) => {
        const c = scan?.index.get(`${source}:${id}`);
        if (!c || scan?.endpoint !== endpoint(machine)) throw new Error(`A conversation on ${machine.id} is no longer where it was found. Scan again.`);
        return c;
      });
      return conversations.length ? [{ machine, conversations }] : [];
    });
  }
  /** Keep just the current preview's remote input per profile, on disk, not an unbounded cache of transcripts.
   * Pi stages this same snapshot, even if SSH drops or more messages are written after the cost was shown. */
  async prepare(profile: string, picks: Picks, signal: AbortSignal): Promise<ParsedImport> {
    const entries: ImportedEntry[] = [], warnings: string[] = [], selected: Conversation[] = [];
    for (const { machine, conversations } of this.groups(picks)) {
      signal.throwIfAborted();
      const batch = await this.remote.history(machine, ssh => readHistory(ssh, conversations, signal), signal).catch(error => {
        signal.throwIfAborted();
        throw new Error(`${machine.name ?? machine.id}: ${reason(error)}`);
      });
      for (const entry of batch.entries) entries.push(entry);
      for (const warning of importWarnings(batch.warnings, conversations)) warnings.push(`${machine.id}: ${warning}`);
      for (const c of conversations) selected.push(c);
    }
    const path = join(this.app, `import-${randomUUID()}.jsonl`);
    mkdirSync(this.app, { recursive: true, mode: 0o700 });
    function* lines() { for (const entry of entries) yield JSON.stringify(entry) + '\n'; }
    try {
      await pipeline(lines(), createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal });
      signal.throwIfAborted();
      this.discard(profile);
      this.snapshots.set(profile, { conversations: selected, path });
    } catch (error) { rmSync(path, { force: true }); throw error; }
    return { entries, warnings, conversations: selected.length };
  }
  /** Claim the preview before starting Pi. Closing the page can't take the file away while Pi reads it;
   * a busy Pi leaves it available for another attempt. */
  async stage<T>(profile: string, picks: Picks, start: (path: string) => Promise<T>) {
    const snapshot = this.snapshots.get(profile), selected = this.groups(picks).flatMap(g => g.conversations);
    if (!snapshot || snapshot.conversations.length !== selected.length || selected.some((c, i) => snapshot.conversations[i] !== c)) {
      throw new Error('The remote selection changed. Refresh the preview before importing.');
    }
    if (snapshot.staging) throw new Error('An import is already starting.');
    snapshot.staging = true;
    try {
      const result = await start(snapshot.path);
      if (this.snapshots.get(profile) === snapshot) this.snapshots.delete(profile);
      return result;
    } finally {
      snapshot.staging = false;
      if (this.snapshots.get(profile) !== snapshot) rmSync(snapshot.path, { force: true });
    }
  }
  discard(profile: string) {
    const snapshot = this.snapshots.get(profile);
    if (snapshot && !snapshot.staging) rmSync(snapshot.path, { force: true });
    this.snapshots.delete(profile);
  }
  close() { for (const profile of this.snapshots.keys()) this.discard(profile); }
}
