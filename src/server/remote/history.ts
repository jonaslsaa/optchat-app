import { parseImportedEntry, readConversation, scanClaudeMemories, scanLocal, type Conversation, type ImportedEntry, type Scan } from 'pi-optchat/files';
import type { HistoryChannel } from './mux.ts';
import { Transfer } from './transfer.ts';
import type { Transport } from './transport.ts';

export const sources = ['claude', 'claude-memory', 'codex', 'pi'] as const;
type Catalog = Record<typeof sources[number], Scan>;

function checkedWarnings(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(w => typeof w === 'string')) throw new Error('Invalid remote history warnings.');
  return value;
}

/** Only the desktop's scan descriptors travel back for parsing, never a path supplied by the page.
 * Even a single source or conversation can be huge: move one row or entry per record. */
export function serveHistory(action: HistoryChannel['action']) {
  const wire = new Transfer(), { signal } = wire;
  async function serve() {
    if (action === 'scan') {
      for (const source of sources) {
        const { conversations, warnings } = source === 'claude-memory' ? await scanClaudeMemories(undefined, signal) : await scanLocal(source, undefined, signal);
        for (const conversation of conversations) await wire.json(conversation);
        await wire.json({ warnings });
      }
    } else {
      const { count } = await wire.receive<{ count: number }>();
      for (let i = 0; i < count; i++) {
        const { entries, warnings } = await readConversation(await wire.receive<Conversation>(), signal);
        for (const entry of entries) await wire.json({ entry });
        await wire.json({ warnings });
      }
    }
  }
  void serve().catch(error => wire.json({ error: error instanceof Error ? error.message : String(error) }).catch(() => wire.channel.destroy()));
  return wire.channel;
}

async function transfer<T>(ssh: Transport, action: HistoryChannel['action'], receive: (wire: Transfer) => Promise<T>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const link = await ssh.connect();
  signal?.throwIfAborted();
  // Unknown requests are safe on an old v14 daemon; an unknown channel tears down the entire bridge.
  await link.history();
  signal?.throwIfAborted();
  const wire = new Transfer(), release = link.hold(), cancel = () => wire.channel.destroy();
  signal?.addEventListener('abort', cancel);
  try {
    link.open(wire.channel, { kind: 'history', action });
    return await receive(wire);
  } finally { signal?.removeEventListener('abort', cancel); cancel(); release(); }
}

export function scanHistory(ssh: Transport) {
  return transfer(ssh, 'scan', async wire => {
    const catalog = {} as Catalog;
    for (const source of sources) {
      const conversations: Conversation[] = [];
      for (;;) {
        const row = await wire.receive<Record<string, unknown>>();
        if ('warnings' in row) { catalog[source] = { conversations, warnings: checkedWarnings(row.warnings) }; break; }
        const { id, file, title, project, date, size } = row;
        if (row.source !== source || typeof id !== 'string' || typeof file !== 'string' || typeof title !== 'string'
          || typeof project !== 'string' || typeof date !== 'string' || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
          throw new Error('Invalid remote history conversation.');
        }
        conversations.push({ source, id, file, title, project, date, size });
      }
    }
    return catalog;
  });
}

export function readHistory(ssh: Transport, conversations: Conversation[], signal?: AbortSignal) {
  return transfer(ssh, 'read', async wire => {
    // Send ahead while reading, not one network round trip per conversation.
    const send = async () => {
      await wire.json({ count: conversations.length });
      for (const conversation of conversations) await wire.json(conversation);
    };
    const receive = async () => {
      const entries: ImportedEntry[] = [], warnings: string[] = [];
      for (const _ of conversations) {
        for (;;) {
          const item = await wire.receive<Record<string, unknown>>();
          if ('warnings' in item) { for (const warning of checkedWarnings(item.warnings)) warnings.push(warning); break; }
          const entry = parseImportedEntry(item.entry);
          if (!entry) throw new Error('Invalid remote history entry.');
          entries.push(entry);
        }
      }
      return { entries, warnings };
    };
    return (await Promise.all([receive(), send()]))[0];
  }, signal);
}
