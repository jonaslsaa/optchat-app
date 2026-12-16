import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { chromium, type Page } from 'playwright-core';
import type { RunInfo } from 'pi-optchat/files';

/** Launches Playwright's bundled headless Chromium when installed (`npx playwright-core install chromium`), falling back to the
 * machine's installed Chrome so UI tests and screenshots do not contend with the user's browser. */
export async function launchBrowser(options?: Parameters<typeof chromium.launch>[0]) {
  if (options?.channel) return chromium.launch(options);
  try { return await chromium.launch(options); } catch (error) {
    if (error instanceof Error && /Executable doesn't exist/i.test(error.message)) return chromium.launch({ ...options, channel: 'chrome' });
    throw error;
  }
}

const homes = new Set<string>();
process.once('exit', () => { for (const home of homes) rmSync(home, { recursive: true, force: true }); });
/** A throwaway OPTCHAT_HOME under /tmp (a short path: profile sockets have a length limit), removed when the test process exits.
 * No test may touch the real ~/.optchat, nor the app's own folder: a server started without one gets a folder in here. */
export function temporaryHome() {
  const home = realpathSync(mkdtempSync('/tmp/optchat-app-test-'));
  process.env.OPTCHAT_APP_HOME = join(home, 'app'); // Whatever it was: never your own.
  homes.add(home);
  return home;
}
/** An item as GitHub's GraphQL answers for it, for the fake `gh` (`fake-gh.ts`): a pull request, with how its checks stand
 * and what its review came to, and an issue. */
export const pullRequest = (title: string, state: 'OPEN' | 'CLOSED' | 'MERGED', { isDraft = false, reviewDecision = null, checks }: { isDraft?: boolean; reviewDecision?: string | null; checks?: string } = {}) =>
  ({ __typename: 'PullRequest', title, state, isDraft, reviewDecision, commits: { nodes: [{ commit: { statusCheckRollup: checks ? { state: checks } : null } }] } });
export const issue = (title: string, state: 'OPEN' | 'CLOSED') => ({ __typename: 'Issue', title, state });
/** A profile as pi-optchat creates one. Cheap models, so a live turn costs next to nothing. */
export function createProfile(home: string, name: string) {
  const directory = join(home, 'profiles', name);
  mkdirSync(directory, { recursive: true });
  const model = { provider: 'anthropic', model: 'claude-haiku-5-5', thinking: 'off' };
  writeFileSync(join(directory, 'config.json'), JSON.stringify({ compactor: model, subagent: model }));
  writeFileSync(join(directory, 'AGENTS.md'), `# ${name}\n\nA test profile. Answer in one short sentence.\n`);
  return directory;
}
/** Fills a profile's memory with `count` messages and every summary node above them, as files. A message's own line of the
 * tree says what the message does, unless `line` has it say less. */
export function writeMemory(directory: string, count: number, text = (i: number) => `message ${i}`, line = text) {
  for (const sub of ['main', 'tree']) mkdirSync(join(directory, sub), { recursive: true });
  const entries: string[] = [], nodes: string[] = [];
  for (let i = 0; i < count; i++) entries.push(JSON.stringify({ i, kind: i % 2 ? 'talk' : 'user', date: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), text: text(i) }));
  for (let l = 0; count >> l > 0; l++) for (let i = 0; i < count >> l; i++) {
    const summary = l ? `summary of ${i * 2 ** l}+${2 ** l}` : `${i % 2 ? 'talk' : 'user'}: ${line(i)}`;
    nodes.push(JSON.stringify({ l, i, text: summary, size: Buffer.byteLength(summary) }));
  }
  writeFileSync(join(directory, 'main', '2026-01-01.jsonl'), entries.join('\n') + '\n');
  writeFileSync(join(directory, 'tree', '2026-01-01.jsonl'), nodes.join('\n') + '\n');
}
/** A subagent as pi-optchat keeps one: its record, and its chat in a Pi session file, a line a message. */
export function writeRun(directory: string, run: Pick<RunInfo, 'id' | 'state' | 'started'> & Partial<RunInfo>, messages: object[] = []) {
  const runs = join(directory, 'runs', run.machine ? 'remote' : ''), sessionFile = join(runs, `${run.id}.jsonl`);
  mkdirSync(runs, { recursive: true });
  writeFileSync(sessionFile, [{ type: 'session', version: 3, id: run.id }, ...messages.map(message => ({ type: 'message', message }))].map(line => JSON.stringify(line)).join('\n') + '\n');
  writeFileSync(join(runs, `${run.id}.optchat.json`), JSON.stringify({ task: 'Look into it.', cwd: '/tmp', model: 'anthropic/claude-haiku-5-5', thinking: 'off', parentSession: 'main', depth: 1, guidance: [], sessionFile, ...run } satisfies RunInfo));
}
type RGB = [red: number, green: number, blue: number];
/** A PNG `size` pixels a side, of one colour or of the colour `paint` gives each pixel: a picture to send, small enough to
 * read here. */
export function png(size: number, paint: RGB | ((x: number, y: number) => RGB)) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length); body.copy(framed, 4); framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13), row = (y: number) => Buffer.from([0, ...Array.from({ length: size }, (_, x) => typeof paint === 'function' ? paint(x, y) : paint).flat()]);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header.set([8, 2, 0, 0, 0], 8); // 8 bits a channel, RGB.
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, (_, y) => row(y))))), chunk('IEND', Buffer.alloc(0))]);
}
/** Files as a paste or a drop gives them to the composer of a page, with the `text` a clipboard may hold beside them by its
 * kind, and a `key` that is pressed next, before a file can have been read. */
export type Given = { name: string; type: string; data: Buffer };
export const give = (page: Page, how: 'paste' | 'drop', files: Given[], text: Record<string, string> = {}, key?: string) => page.getByRole('textbox', { name: 'Message' }).evaluate((area, { how, files, text, key }) => {
  const data = new DataTransfer();
  for (const file of files) data.items.add(new File([Uint8Array.from(atob(file.data), character => character.charCodeAt(0))], file.name, { type: file.type }));
  for (const [kind, value] of Object.entries(text)) data.setData(kind, value);
  const init = { bubbles: true, cancelable: true };
  area.dispatchEvent(how === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: data }) : new DragEvent('drop', { ...init, dataTransfer: data }));
  if (key) queueMicrotask(() => area.dispatchEvent(new KeyboardEvent('keydown', { ...init, key })));
}, { how, text, key, files: files.map(file => ({ ...file, data: file.data.toString('base64') })) });
