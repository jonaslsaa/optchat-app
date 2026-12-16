import { Duplex } from 'node:stream';
import { finished } from 'node:stream/promises';
import type { AgentChannel } from './agent.ts';
import type { FileChannel } from './files.ts';
import type { Transport } from './transport.ts';

type Connection = Awaited<ReturnType<Transport['connect']>>;

/** A one-way reply ends at the remote EOF. Listen on the mux sink itself: on older Node versions,
 * destroying one side of a duplexPair on disconnect leaves a reader on the other side waiting forever. */
export async function readReply(link: Pick<Connection, 'open' | 'hold'>, request: FileChannel | AgentChannel) {
  const release = link.hold(), chunks: Buffer[] = [];
  let size = 0;
  const sink = new Duplex({ read() {}, write(chunk: Buffer, _, done) {
    size += chunk.length;
    if (request.kind === 'files' && size > 11 * 1024 * 1024) return done(new Error('Remote file response too large.'));
    chunks.push(chunk); done();
  } });
  try {
    link.open(sink, request);
    await finished(sink, { readable: false });
    return Buffer.concat(chunks, size);
  } finally { sink.push(null); release(); }
}
