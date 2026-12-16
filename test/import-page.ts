import type { Page } from 'playwright-core';
import type { Params, Result } from '../src/protocol.ts';

/** Two SSH accounts with copies of some local sessions. Reuse the fixture server's real scans and preview
 * so choosing two copies exercises receipt deduplication without ever starting SSH in the browser suite. */
export async function importPage(page: Page) {
  let offline = true;
  const reads: string[] = [], pending = new Map<number, string>();
  await page.routeWebSocket('**/*', socket => {
    const server = socket.connectToServer();
    socket.onMessage(data => {
      const { id, method, params } = JSON.parse(String(data));
      if (method === 'machines') return socket.send(JSON.stringify({ id, result: { connections: {}, machines: [
        { id: 'lab', host: 'lab', profiles: [] }, { id: 'studio', name: 'Studio Mac', host: 'studio', profiles: [] },
      ] } }));
      if (method === 'importMachine') {
        const { machine } = params as Params<'importMachine'>;
        reads.push(machine);
        if (machine === 'studio' && offline) {
          offline = false;
          return socket.send(JSON.stringify({ id, error: 'SSH connection timed out.' }));
        }
        pending.set(id, machine);
        return server.send(JSON.stringify({ id, method: 'importScan', params: { source: 'codex' } }));
      }
      if (method === 'importPreview') {
        const { profile, picked } = params as Params<'importPreview'>;
        return server.send(JSON.stringify({ id, method, params: { profile, picked: picked.map(({ source, id }) => ({ source, id })) } }));
      }
      server.send(data);
    });
    server.onMessage(data => {
      const { id, result } = JSON.parse(String(data)), machine = pending.get(id);
      if (!machine) return socket.send(data);
      pending.delete(id);
      const found = (result as Result<'importScan'>).found.slice(0, machine === 'lab' ? 33 : 13)
        .map(row => ({ ...row, machine, project: row.project.replace('~', machine === 'lab' ? '/home/dev' : '/Users/dev') }));
      const none = { found: [], warnings: [] }, scans: Result<'importMachine'> = { codex: { found, warnings: [] }, claude: none, 'claude-memory': none, pi: none };
      socket.send(JSON.stringify({ id, result: scans }));
    });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Open a profile' }).click();
  await page.getByRole('button', { name: 'Import history…' }).click();
  await page.getByRole('navigation', { name: 'Sources' }).getByText('Codex', { exact: true }).click();
  return { reads, origin: page.getByRole('combobox', { name: 'Import from' }), retry: page.getByRole('button', { name: 'Retry', exact: true }) };
}
