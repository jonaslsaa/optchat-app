import { importPage } from './import-page.ts';
import { machinePage, updatePage } from './machine-page.ts';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import type { Browser, Locator, Page } from 'playwright-core';
import { build } from 'vite';
import { agents, BUILD_WINDOW, CHANGES, DELEGATED, FILES, FORMULAS, GONE, grouped, GROUPED, GROUPED_REPORTS, handing, HANDING, LATENCY, NAMED, PICTURED, recalled, remember, seed, SEEN, SEEN_IMAGE, TEAM, windowAgents } from '../scripts/seed.ts';
import type { Launch } from '../src/server/files.ts';
import { connect } from '../src/client.ts';
import { ROW_EVENT, TAB_EVENT } from '../src/menu.ts';
import type { Agent, Method } from '../src/protocol.ts';
import { startServer } from '../src/server/server.ts';
import { cite, cited, citing, named } from '../src/ui/cite.ts';
import { copied } from '../src/ui/transcript.ts';
import { describeOwner, lockProfile } from 'pi-optchat/files';
import { writeHistories } from './histories.ts';
import { remotePage } from './remote-page.ts';
import { createProfile, give, launchBrowser, png, temporaryHome, writeMemory, writeRun, type Given } from './support.ts';

/** `npm run test:ui`: whose a key is and where the focus goes, which only a browser decides. The page is built and driven in
 * Playwright's headless Chromium (falling back to your installed Chrome), against the fake Pi and throwaway profiles under /tmp:
 * no model, no network, nothing of yours is read. Each test has a profile of its own, with the agents and the chat of the
 * screenshots' `team`. */
const home = temporaryHome(), pi = { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] };
// A machine that is set up: Pi with pi-optchat in it and two providers logged in, so there are models to pick.
process.env.FAKE_PI_HOME = join(home, 'pi');
mkdirSync(join(home, 'pi', 'pi-optchat'), { recursive: true });
writeFileSync(join(home, 'pi', 'pi-optchat', 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
writeFileSync(join(home, 'pi', 'state.json'), JSON.stringify({ version: '1.5.2', providers: ['anthropic', 'openai'], packages: { 'npm:pi-optchat': join(home, 'pi', 'pi-optchat') } }));
seed(createProfile(home, 'remote-window'), 1, Date.now(), [[['work', BUILD_WINDOW]]]);
createProfile(home, 'destinations');
createProfile(home, 'remote-agent');
for (const name of ['diagnostics', 'bar', 'cold', 'colder', 'chat', 'beside', 'sheet', 'memory', 'rows', 'menus', 'fields', 'asks', 'windows', 'importing', 'into', 'keys', 'spend', 'chart', 'commands', 'arrows', 'mute', 'said', 'whole', 'images', 'gallery', 'tabs', 'slow', 'inline', 'held', 'unread', 'backlog', 'editing', 'paused', 'finish', 'queue-complete', 'renames', 'queues', 'picker', 'front', 'back', 'agent-finds']) {
  const profile = createProfile(home, name);
  if (['bar', 'cold', 'colder', 'memory', 'windows', 'keys', 'spend', 'chart', 'arrows', 'unread', 'backlog', 'editing', 'paused', 'queues'].includes(name)) { writeMemory(profile, 16); continue; }
  seed(profile, TEAM.length, Date.now(), TEAM);
  agents(profile, Date.now());
  // More that ended than the list shows at first.
  for (let i = 0; i < 6; i++) writeRun(profile, { id: `e000000${i}`, title: `An older agent ${i}`, state: 'completed', started: Date.now() - 9_000_000 - i * 1000, ended: Date.now() - 8_000_000, report: 'Done.' });
}
seed(createProfile(home, 'diffs'), CHANGES.length, Date.now(), CHANGES);
// A chat that looked back over nine days, read an agent's chat and told an agent something, with its summaries.
const recall = createProfile(home, 'recalled');
recalled(recall, Date.now());
remember(recall, 20);

// A chat with agents of its own, and the agents a connected window of it starts when asked to "delegate".
for (const name of ['window-agents', 'window-conversations', 'drag-runs']) {
  const delegating = createProfile(home, name);
  seed(delegating, TEAM.length, Date.now(), TEAM);
  agents(delegating, Date.now());
  windowAgents(delegating, Date.now());
}
writeFileSync(join(home, 'fake-pi.json'), JSON.stringify({ replies: { delegate: DELEGATED } }));
process.env.FAKE_PI_SCRIPT = join(home, 'fake-pi.json');
// A connected window whose handoff the main chat's Pi writes in the background, as after a restart.
const handoff = createProfile(home, 'handoff');
seed(handoff, 1, Date.now(), HANDING);
handing(handoff, Date.now());
// The same chat, with no handoff yet: one comes while a connected window is shown.
seed(createProfile(home, 'handoff-later'), 1, Date.now(), HANDING);
// Four agents that reported together, and their records.
const together = createProfile(home, 'grouped');
seed(together, 1, Date.now(), GROUPED);
grouped(together, Date.now());
// Two cards of reports that came together: one whose reports begin alike, and one whose second report is only that it was stopped.
const STOPPED_BY_YOU = 'Stopped by the user. They ended it on purpose, so it did not fail: do not redo or delegate this task again unless they ask. Its chat is kept, so tell resumes it where it stopped.';
const together2 = (reports: [string, string, string][]) => reports.map(([id, title, body]) => `[${id} · ${title}] ${body}\n\nFull chat: zoom("${id}")`).join('\n\n');
seed(createProfile(home, 'groups-alike'), 2, Date.now(), [
  [['user', 'Review it twice.'], ['talk', 'Started two reviews.'], ['work', together2([['a1a1a1a1', 'Review A', 'LGTM'], ['b2b2b2b2', 'Review B', 'LGTM for release. No issues.']])]],
  [['user', 'Run both checks.'], ['talk', 'Started two checks.'], ['work', together2([['c3c3c3c3', 'Finish', 'Completed normally.'], ['d4d4d4d4', 'Stop me', STOPPED_BY_YOU]])]],
]);
// The same, for following the quotes of a message that cites them.
const groupedFollow = createProfile(home, 'grouped-follow');
seed(groupedFollow, 1, Date.now(), GROUPED);
grouped(groupedFollow, Date.now());
// A chat with its memory as pi-optchat would have left it: the last four messages a line each, and those before them folded.
const lines = createProfile(home, 'lines');
seed(lines, TEAM.length, Date.now(), TEAM);
remember(lines, 4);
// The same, for its lines as the memory view draws them.
const gutter = createProfile(home, 'gutter');
seed(gutter, TEAM.length, Date.now(), TEAM);
remember(gutter, 4);
const citedComments = createProfile(home, 'cited-comments');
seed(citedComments, TEAM.length, Date.now(), TEAM);
remember(citedComments, 4);
const follow = createProfile(home, 'follow');
seed(follow, TEAM.length, Date.now(), TEAM);
remember(follow, 4);
const citeMarks = createProfile(home, 'cite-marks');
seed(citeMarks, TEAM.length, Date.now(), TEAM);
remember(citeMarks, 4);
writeMemory(createProfile(home, 'thinks'), 4);
seed(createProfile(home, 'formulas'), 1, Date.now(), FORMULAS);
seed(createProfile(home, 'latency'), 1, Date.now(), LATENCY);
writeFileSync(join(home, 'chart.png'), png(120, [38, 99, 235]));
seed(createProfile(home, 'skill-table'), 1, Date.now(), [[['user', `<skill name="charts" location="/skills/charts/SKILL.md">
| Chart |
| --- |
| ![Cache share](${join(home, 'chart.png')}) |
</skill>

Plot cache share.`]]]);
seed(createProfile(home, 'pictured'), 1, Date.now(), PICTURED(join(home, 'chart.png')));
createProfile(home, 'paced');
createProfile(home, 'first-pick');
// Three profiles open as tabs, to drag about.
for (const name of ['ant', 'bee', 'cat']) createProfile(home, name);
createProfile(home, 'skills');
createProfile(home, 'skills-anywhere');
createProfile(home, 'skills-picking');
// Messages Pi logged as typed: names of skills it did not send, which are words.
seed(createProfile(home, 'skills-settled'), 1, Date.now(), [[['user', 'ask /skill:sol-loop, then check'], ['talk', 'Done.'], ['user', '/skill:typo hello'], ['talk', 'Done.'], ['user', 'then /skill:use-codex'], ['talk', 'Done.']]]);
// Two things you said, the older with an `@` part of the way in, for ↑ to bring back.
for (const name of ['chips', 'dropping', 'restoring', 'undoing', 'snippets', 'badges']) createProfile(home, name);
writeMemory(createProfile(home, 'picking'), 4, i => ['please open @src/ser now', 'Done.', 'ok and what is next?', 'Done.'][i]);
// A chat to find in: a word in two cases, a line of code longer than the page is wide, and a long message of yours, which is
// shown cut short, with a word at its end. And one with more messages than the chat reads at first.
writeMemory(createProfile(home, 'finds'), 40, i => i === 3 ? 'Blåbær and BLÅBÆR' : i === 5 ? `\`\`\`\n${'x'.repeat(400)} farword\n\`\`\`` : i === 20 ? `${Array.from({ length: 40 }, (_, line) => `line ${line}`).join('\n')}\nthe needle` : `message ${i}`);
writeMemory(createProfile(home, 'paged'), 260);
writeMemory(createProfile(home, 'scroll'), 32);
writeMemory(createProfile(home, 'virtual'), 272, i => i === 270 ? '<cite zoom="90">line 90</cite>\n\nCan you check this?' : `line ${i}`);
// A chat that names files, and those files in the folder its windows run in.
seed(createProfile(home, 'files'), 1, Date.now(), NAMED);
seed(createProfile(home, 'linked'), 1, Date.now(), [[['user', 'Show me.'], ['talk', '[![the preview](/images/linked/0123456789abcdef)](test/pi.test.ts)']]]);
for (const file of FILES) { mkdirSync(join(home, file, '..'), { recursive: true }); writeFileSync(join(home, file), ''); }
// A reply whose work read a picture the profile keeps, one it no longer has, and one that printed nothing else.
const seen = createProfile(home, 'seen');
seed(seen, 1, Date.now(), [[...SEEN[0].slice(0, -1), ['tool', 'read {"path":"/tmp/shots/gone.png"}'], ['echo', 'read: Read image file [image/png]\n[image 00000000deadbeef]'],
  ['tool', 'read {"path":"/tmp/shots/only.png"}'], ['echo', `read: [image ${SEEN_IMAGE}]`], ...SEEN[0].slice(-1)]]);
mkdirSync(join(seen, 'images'));
writeFileSync(join(seen, 'images', `${SEEN_IMAGE}.png`), png(64, [38, 99, 235]));
mkdirSync(join(home, 'new'));
// Another tool's history on a made-up Mac, and a profile with no messages to import it into.
writeHistories(join(home, 'mac'), Date.now());
const brought = createProfile(home, 'brought');
createProfile(home, 'priced');

/** Your SSH config is not read: the machines' tab offers the aliases of none. */
const NO_SSH_CONFIG = join(home, 'no-ssh-config');
let server: Awaited<ReturnType<typeof startServer>>, fresh: typeof server, browser: Browser;
// What would have started your editor: nothing does here. The editors found are these, whatever this machine has.
const launched: Launch[] = [], EDITORS = [['cursor', '/Applications/Cursor.app/Contents/Resources/app/bin/cursor'], ['vscode', '/usr/local/bin/code'], ['zed', '/Applications/Zed.app/Contents/MacOS/cli'], ['finder', '/usr/bin/open']] as const;
before(async () => {
  await build({ logLevel: 'warn' });
  server = await startServer({ home, app: join(home, 'app'), cwd: home, histories: join(home, 'mac'), pi, sshConfig: NO_SSH_CONFIG, launcher: launch => launched.push(launch), editors: () => new Map(EDITORS) });
  // A machine with no profile yet, for the first one's name.
  fresh = await startServer({ home: join(home, 'new'), app: join(home, 'new', 'app'), cwd: home, pi, sshConfig: NO_SSH_CONFIG });
  browser = await launchBrowser();
});
afterEach(async () => { await Promise.all(browser?.contexts().map(context => context.close().catch(() => {})) ?? []); });
after(async () => { await browser?.close(); await Promise.all([server?.close(), fresh?.close()]); });

const WIDE = { width: 1280, height: 800 }, NARROW = { width: 420, height: 800 };
/** A page with one profile open, or the first run's page where there is none. */
async function open(profile?: string, viewport = WIDE, reducedMotion: 'reduce' | 'no-preference' = 'reduce') {
  const context = await browser.newContext({ viewport, reducedMotion });
  if (profile) await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: [profile], profile, selected: {} }));
  // The seeded chats have agents saved as working, which with no Pi on the profile were cut off: their lines over the page are
  // dismissed here, and have a test of their own.
  await context.addInitScript(dismissed => localStorage.setItem('optchat-app-cut-off', dismissed), JSON.stringify(Object.fromEntries(readdirSync(join(home, 'profiles')).map(name => [name, Number.MAX_SAFE_INTEGER]))));
  const page = await context.newPage();
  await page.goto(profile ? server.page : fresh.page);
  if (profile) await page.getByRole('textbox', { name: 'Message' }).waitFor();
  return page;
}
const stop = (page: Page) => page.getByRole('button', { name: 'Stop the agent' });
/** The main agent at work until it is stopped. */
async function run(page: Page) {
  await page.getByRole('textbox', { name: 'Message' }).fill('wait');
  await page.keyboard.press('Enter');
  await stop(page).waitFor();
}
/** The line under the composer once one Esc has armed the stop. */
const armed = (page: Page) => page.getByRole('status').filter({ hasText: 'again to stop' });
/** Esc twice stops the main agent: the first only arms the stop. */
async function stops(page: Page, where: string) {
  await page.keyboard.press('Escape');
  await armed(page).waitFor({ timeout: 2000 }).catch(() => assert.fail(`Esc ${where} did not arm the stop.`));
  assert.ok(await stop(page).isVisible(), `one Esc ${where} stopped the run.`);
  await page.keyboard.press('Escape');
  await stop(page).waitFor({ state: 'detached', timeout: 5000 }).catch(() => assert.fail(`Esc twice ${where} did not stop the run.`));
}
/** Esc, and the main agent is still at work a moment later, its stop not armed: the key was not the chat's. */
async function goesOn(page: Page, where: string) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  assert.ok(await stop(page).isVisible(), `Esc ${where} stopped the run.`);
  assert.equal(await armed(page).count(), 0, `Esc ${where} armed the stop.`);
}
/** What has the focus, as a reader would name it, and `the page` when nothing has. */
/** What the composer holds as it is sent, a chip as the text it stands for (its `data-text`), and where the caret is in that. */
const typed = (box: Locator) => box.evaluate((root: HTMLElement) => {
  const words = (node: Node): string => [...node.childNodes].map(child => child instanceof HTMLElement ? child.dataset.text ?? (['BR', 'IMG'].includes(child.tagName) ? '' : words(child)) : child.nodeType === Node.TEXT_NODE ? child.textContent ?? '' : '').join('');
  const lines = (node: Node) => [...node.childNodes].map(words).join('\n');
  const selection = getSelection(), range = document.createRange();
  range.setStart(root, 0);
  if (selection?.focusNode && root.contains(selection.focusNode)) range.setEnd(selection.focusNode, selection.focusOffset);
  return { text: lines(root), caret: lines(range.cloneContents()).length };
});
const value = async (box: Locator) => (await typed(box)).text;
/** Both sides of a line copied from the composer: a plain editor and a rich one get the same text. */
async function copiedLine(page: Page, text: string) {
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), text);
  assert.equal(await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const html = await (await item.getType('text/html')).text();
    return new DOMParser().parseFromString(html, 'text/html').body.textContent;
  }), text);
}
/** Waits till `done` says so, or fails after `ms`. */
async function settles(done: () => Promise<boolean>, ms: number) {
  for (const end = Date.now() + ms; !await done();) { if (Date.now() > end) throw new Error('Timed out.'); await new Promise(resolve => setTimeout(resolve, 50)); }
}
/** Empties the message box, with its keys as you would, and waits till it is empty. */
async function clear(box: Locator) {
  await box.focus();
  await settles(() => box.evaluate(root => root.contains(document.activeElement)), 2000);
  await box.press('ControlOrMeta+a');
  await box.press('Delete');
  await settles(async () => await value(box) === '', 2000);
}
const focused = (page: Page) => page.evaluate(() => {
  const at = document.activeElement;
  return !at || at === document.body ? 'the page' : at.getAttribute('aria-label') ?? at.textContent?.trim().slice(0, 40) ?? at.tagName;
});
/** The focus on nothing, as when what had it is gone. */
const lose = (page: Page) => page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
const panel = (page: Page) => page.getByLabel('Agents and GitHub', { exact: true }).last();
const agent = (page: Page, title: string) => panel(page).getByRole('button', { name: title });
const back = (page: Page) => page.getByRole('button', { name: 'Back to the lists' });

test('one Esc only arms the stop, which lets go after a few seconds, when the run ends or another window is shown; the Stop button stops at once', async () => {
  const page = await open('chat');
  await run(page);
  await page.keyboard.press('Escape');
  await armed(page).waitFor();
  // On its own it lets go, and the next Esc arms it again rather than stopping.
  await armed(page).waitFor({ state: 'detached', timeout: 5000 });
  await page.keyboard.press('Escape');
  await armed(page).waitFor();
  assert.ok(await stop(page).isVisible(), 'an Esc after the stop let go stopped the run.');
  // The button needs no second press, and leaves nothing armed for the next run.
  await stop(page).click();
  await stop(page).waitFor({ state: 'detached' });
  await run(page);
  assert.equal(await armed(page).count(), 0, 'the next run began armed.');
  // A held Esc is one press: what the key repeats only arms the stop.
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await armed(page).waitFor();
  await page.waitForTimeout(300);
  assert.ok(await stop(page).isVisible(), 'a held Esc stopped the run.');
  // Armed in one window, it is not in another.
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  await page.getByRole('textbox', { name: 'Message' }).fill('wait');
  await page.keyboard.press('Enter');
  await stop(page).waitFor();
  assert.equal(await armed(page).count(), 0, 'the stop stayed armed in another window.');
  await page.keyboard.press('Escape');
  await armed(page).waitFor();
  assert.ok(await stop(page).isVisible(), 'one Esc in another window stopped its run.');
});

test('Esc stops the run when the keys are in the chat, or outside every part that has its own: on the windows at the left, after a notice is dismissed', async () => {
  const page = await open('chat');
  await run(page);
  await stops(page, 'in the composer');
  await run(page);
  await page.getByText('Started two agents.').click();
  await stops(page, 'after a click on the transcript');
  await run(page);
  await page.getByRole('button', { name: 'Toggle the sidebar' }).focus();
  await stops(page, 'on a button of the chat\'s top row');
  await run(page);
  await lose(page);
  await stops(page, 'with the focus on nothing');
  // The windows at the left have no keys of their own.
  await run(page);
  await page.getByRole('button', { name: 'New window' }).focus();
  await stops(page, 'on the sidebar');
  await run(page);
  await page.getByRole('button', { name: 'New window' }).focus();
  await lose(page);
  await stops(page, 'with the focus lost on the sidebar');
  // A notice that is dismissed takes its button, and the focus, with it.
  await run(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('textbox', { name: 'Folder for new windows' }).fill('/no/such/folder');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Dismiss' }).waitFor();
  await page.getByRole('button', { name: 'Close the settings' }).click();
  await stop(page).waitFor();
  await page.getByRole('button', { name: 'Dismiss' }).click();
  assert.equal(await focused(page), 'the page');
  await stops(page, 'after a notice was dismissed');
  // Stopped with its button, the focus is where the next message is typed.
  await run(page);
  await stop(page).click();
  await stop(page).waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Message');
});

test('a tall queue scrolls with the chat and ⌥↑ takes back even the folded messages', async () => {
  const page = await open('backlog'), box = page.getByRole('textbox', { name: 'Message' }), waiting = page.getByLabel('Messages waiting for the agent');
  await run(page);
  const messages = ['Check the layout on a small screen. '.repeat(150).trim(), 'Check dark mode', 'Include screenshots', 'Open the pull request'];
  const control = await connect(server.url);
  try { for (const text of messages) await control.request('prompt', { window: 'backlog/main', text }); }
  finally { control.close(); }
  const more = page.getByRole('button', { name: 'Show 2 more messages' });
  await more.waitFor({ timeout: 3000 });
  assert.equal(await waiting.getByText('waiting to be read').count(), 2);
  await more.click();
  await waiting.getByText(messages[3]).waitFor();
  await page.getByRole('button', { name: 'Show fewer messages' }).click();
  const top = () => waiting.evaluate(list => list.getBoundingClientRect().top);
  assert.ok(await top() < 0, 'the queue is taller than the window');
  await page.getByText('wait', { exact: true }).evaluate(message => message.scrollIntoView({ block: 'end' }));
  assert.ok(await top() > 0, 'scrolling to the previous message moved the queue out of the way');
  assert.ok(await box.evaluate(editor => editor.getBoundingClientRect().bottom <= innerHeight), 'the composer stays on screen');
  await box.press('Alt+ArrowUp');
  await settles(async () => await value(box) === messages.join('\n\n'), 3000);
  await page.context().close();
});

test('⌥↑ takes the messages still waiting back into the box, in front of what is typed, and the run goes on', async () => {
  const page = await open('unread'), box = page.getByRole('textbox', { name: 'Message' }), waiting = page.getByLabel('Messages waiting for the agent');
  await run(page);
  await box.fill('Check the tests first');
  await page.keyboard.press('Enter');
  await waiting.getByText('Check the tests first').waitFor();
  await box.fill('Then open the pull request');
  await page.keyboard.press('ControlOrMeta+Enter');
  await waiting.getByText('Then open the pull request').waitFor();
  await box.fill('and say why');
  await page.keyboard.press('Alt+ArrowUp');
  await waiting.waitFor({ state: 'detached', timeout: 5000 }).catch(() => assert.fail('⌥↑ left the messages waiting.'));
  // The list goes as Pi says its queue is empty, which can be before the answer that brings the messages back into the box.
  const back = 'Check the tests first\n\nThen open the pull request\n\nand say why';
  await settles(async () => await value(box) === back, 2000).catch(() => {});
  const { text, caret } = await typed(box);
  assert.deepEqual([text, await focused(page), caret], [back, 'Message', back.length]);
  await page.waitForTimeout(300);
  assert.ok(await page.getByRole('button', { name: 'Steer the agent' }).isVisible(), '⌥↑ stopped the run.');
  // With nothing waiting the key is the text's, as it was.
  await page.evaluate(() => addEventListener('keydown', event => { document.body.dataset.kept = String(event.defaultPrevented); }));
  await page.keyboard.press('Alt+ArrowUp');
  assert.deepEqual([await page.evaluate(() => document.body.dataset.kept), await value(box)], ['false', 'Check the tests first\n\nThen open the pull request\n\nand say why']);
  // A message that only cites comes back as its chip, and the caret goes to the end of what is typed, which did not change.
  await box.fill('<cite>the line</cite>\n');
  await page.keyboard.press('Enter');
  await waiting.waitFor();
  await box.fill('abc');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Alt+ArrowUp');
  await waiting.waitFor({ state: 'detached' });
  await page.getByLabel('Cited in the message').getByText('the line').waitFor();
  await settles(async () => (await typed(box)).caret === 3, 2000).catch(() => assert.fail('The caret stayed where it was.'));
  assert.equal(await value(box), 'abc');
});

test('while the agent runs, ⌘ or Ctrl held turns the send button into one that queues, until it is let go, the window loses the focus or something is pasted', async () => {
  const page = await open('queues'), box = page.getByRole('textbox', { name: 'Message' }), waiting = page.getByLabel('Messages waiting for the agent');
  const steer = page.getByRole('button', { name: 'Steer the agent' }), queue = page.getByRole('button', { name: 'Queue the message for after this run' });
  await run(page);
  await box.fill('Then open the pull request');
  await steer.waitFor();
  await page.keyboard.down('ControlOrMeta');
  await queue.waitFor({ timeout: 2000 }).catch(() => assert.fail('Holding the key left the button steering.'));
  assert.match(await queue.getAttribute('title') ?? '', /^Queue \(/);
  await page.keyboard.up('ControlOrMeta');
  await steer.waitFor({ timeout: 2000 }).catch(() => assert.fail('Letting go left the button queueing.'));
  // Its keyup goes to another window, or never comes after a paste dictation sent: the button lets go of it all the same.
  for (const lost of ['blur', 'paste']) {
    await page.keyboard.down('ControlOrMeta');
    await queue.waitFor();
    await page.evaluate(type => dispatchEvent(new Event(type)), lost);
    await steer.waitFor({ timeout: 2000 }).catch(() => assert.fail(`A ${lost} left the button queueing.`));
    await page.keyboard.up('ControlOrMeta');
  }
  // Clicked with the key down it queues, as ⌘↵ does; without it, it steers.
  await page.keyboard.down('ControlOrMeta');
  await queue.click();
  await page.keyboard.up('ControlOrMeta');
  await waiting.getByText('Queued for after this run').waitFor();
  await waiting.getByText('Then open the pull request').waitFor();
  await box.fill('Check the tests first');
  await steer.click();
  await waiting.getByText('Steer · waiting to be read').waitFor();
});

test('editing a follow-up borrows the composer, not its draft or images; Esc cancels, Enter saves and Send now steers', async () => {
  const page = await open('editing'), box = page.getByRole('textbox', { name: 'Message' }), waiting = page.getByLabel('Messages waiting for the agent');
  const edit = waiting.getByRole('button', { name: 'Edit queued message' }), picture = page.getByLabel('Images to send').locator('img');
  await run(page);
  await box.fill('Check this chart');
  await give(page, 'paste', [{ name: 'chart.png', type: 'image/png', data: png(64, [220, 60, 60]) }]);
  const red = await picture.getAttribute('src');
  await box.press('ControlOrMeta+Enter');
  await waiting.getByText('1 image').waitFor();
  await box.fill('Keep my draft');
  await give(page, 'paste', [{ name: 'other.png', type: 'image/png', data: png(64, [60, 60, 220]) }]);
  const blue = await picture.getAttribute('src');
  assert.notEqual(red, blue);
  await waiting.getByText('Queued for after this run').click();
  await page.getByText('Editing queued message').waitFor();
  assert.deepEqual([await value(box), await focused(page), await picture.getAttribute('src')], ['Check this chart', 'Message', red]);
  await page.getByRole('button', { name: 'Remove the image' }).click();
  await box.fill('Cancel this edit');
  await box.press('Escape');
  await page.getByText('Editing queued message').waitFor({ state: 'detached' });
  assert.deepEqual([await value(box), await picture.getAttribute('src'), await armed(page).count()], ['Keep my draft', blue, 0]);
  await edit.click();
  await page.getByText('Editing queued message').waitFor();
  assert.deepEqual([await value(box), await picture.getAttribute('src')], ['Check this chart', red]);
  await box.fill('Check the red chart');
  await box.press('Enter');
  await waiting.getByText('Check the red chart').waitFor();
  await waiting.getByRole('button', { name: 'Send now' }).click();
  await waiting.getByText('waiting to be read').waitFor();
  assert.equal(await edit.count(), 0);
  assert.deepEqual([await value(box), await picture.getAttribute('src')], ['Keep my draft', blue]);
  await page.context().close();
});

test('stopping leaves follow-ups paused; remove one and resume the rest', async () => {
  const page = await open('paused', NARROW), box = page.getByRole('textbox', { name: 'Message' }), waiting = page.getByLabel('Messages waiting for the agent');
  await run(page);
  for (const text of ['Discard this', 'Send this']) {
    await box.fill(text);
    await box.press('ControlOrMeta+Enter');
    await waiting.getByText(text).waitFor();
  }
  await stop(page).click();
  await waiting.getByRole('button', { name: 'Remove queued message' }).first().click();
  await waiting.getByText('Discard this').waitFor({ state: 'detached' });
  const resume = page.getByRole('button', { name: 'Resume queue' });
  await resume.waitFor();
  await box.fill('A new draft');
  await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
  await waiting.getByRole('button', { name: 'Resume queue' }).waitFor();
  await resume.click();
  await waiting.waitFor({ state: 'detached' });
  await page.locator('.bg-message').filter({ hasText: 'Send this' }).waitFor();
  assert.equal(await page.getByText('Discard this').count(), 0);
  assert.equal(await value(box), 'A new draft');
  await page.context().close();
});

test('the usage page closes on Esc and the run goes on, and it reads the ledger again when the main chat changes', async () => {
  // An answer of a model as pi-optchat writes it to a profile's ledger, a minute ago.
  const ledger = join(home, 'profiles', 'spend', 'usage.jsonl'), spent = (id: string, total: number) => appendFileSync(ledger, `${JSON.stringify({ id, date: new Date(Date.now() - 60_000).toISOString(), role: 'main', model: 'claude-opus-5-5',
    usage: { input: 10, output: 20, cacheRead: 70, cacheWrite: 0, totalTokens: 100, cost: { input: 0, output: total, cacheRead: 0, cacheWrite: 0, total } } })}\n`);
  spent('one', 1);
  const page = await open('spend'), usage = page.getByRole('button', { name: 'Usage' });
  await run(page);
  await usage.click();
  await page.getByText('$1.00').first().waitFor();
  assert.ok(await page.getByRole('radio', { name: 'Last hour' }).isVisible());
  await page.keyboard.press('Escape');
  await usage.waitFor();
  await page.waitForTimeout(400);
  assert.ok(await stop(page).isVisible(), 'Esc on the usage page stopped the run.');
  // The ledger grows while the page is open: it is read again when the run ends, which the server pushes.
  await usage.click();
  await page.getByText('$1.00').first().waitFor();
  spent('two', 2.5);
  const client = await connect(server.url);
  await client.request('abort', { window: 'spend/main' });
  client.close();
  await page.getByText('$3.50').first().waitFor({ timeout: 5000 });
});

test('a bar of the cost over time says its figures when pointed at, and the arrow keys walk the bars from one Tab stop', async () => {
  const spent = (ago: number, total: number) => JSON.stringify({ date: new Date(Date.now() - ago).toISOString(), role: 'main', model: 'claude-opus-5-5',
    usage: { input: 10, output: 20, cacheRead: 70, cacheWrite: 0, totalTokens: 100, cost: { input: 0, output: total, cacheRead: 0, cacheWrite: 0, total } } });
  writeFileSync(join(home, 'profiles', 'chart', 'usage.jsonl'), `${spent(5 * 86_400_000, 2)}\n${spent(60_000, 1)}\n`);
  const page = await open('chart');
  await page.getByRole('button', { name: 'Usage' }).click();
  await page.getByRole('radio', { name: 'Last 7 days' }).check({ force: true });
  const bars = page.getByRole('group', { name: /^Bars/ }).getByRole('img'), total = page.getByText('Total', { exact: true });
  await bars.first().hover();
  await total.waitFor();
  assert.equal(await page.getByText('$2.00', { exact: true }).count(), 2, 'The tooltip does not say what the first bar cost.');
  await page.mouse.move(0, 0);
  await total.waitFor({ state: 'detached' });
  // One of the bars is in the Tab order, the last; the keys move the focus and the figures with it, and Esc still closes the page.
  assert.deepEqual(await bars.evaluateAll(all => all.map(bar => bar.getAttribute('tabindex'))), ['-1', '-1', '-1', '-1', '-1', '0']);
  await bars.last().focus();
  await page.keyboard.press('Home');
  assert.match(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''), /: \$2\.00 \(Main chat \$2\.00\)/);
  await total.waitFor();
  await page.keyboard.press('ArrowRight');
  assert.match(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''), /: \$0\.00, 0 tokens$/);
  await page.getByText('Nothing spent').waitFor();
  // A bar clicked, with the pointer left on it: the keys still move the figures to the bar they reach.
  await bars.first().click();
  await total.waitFor();
  await page.keyboard.press('ArrowRight');
  await total.waitFor({ state: 'detached' });
  await page.getByText('Nothing spent').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Usage' }).waitFor();
});

test('the Import page opens from the memory view and closes on Esc, and the run goes on', async () => {
  const page = await open('into');
  await run(page);
  await page.getByRole('radiogroup', { name: 'What the page shows' }).getByText('Memory').click();
  await page.getByRole('button', { name: 'Import…' }).click();
  await page.getByRole('heading', { name: 'Import into into' }).waitFor();
  // Esc in its filter is the page's too: a box with nothing to clear has nothing else to do with it.
  await page.getByRole('textbox', { name: 'Filter projects and conversations' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: 'Import into into' }).waitFor({ state: 'detached', timeout: 2000 });
  await page.waitForTimeout(400);
  assert.ok(await stop(page).isVisible(), 'Esc on the Import page stopped the run.');
});

test('Import from All machines keeps local picks and a failed account can rejoin independently', async () => {
  const page = await open('priced'), { origin, reads, retry } = await importPage(page);
  assert.equal(await origin.inputValue(), '');
  assert.deepEqual(reads, []);
  const local = page.getByRole('checkbox', { name: 'All of ~/work/invoice-service' });
  const lab = page.getByRole('checkbox', { name: 'All of lab:/home/dev/work/invoice-service' });
  await local.check();
  await origin.selectOption('@all');
  await retry.waitFor();
  assert.ok(await local.isChecked());
  await lab.check();
  await page.getByText(/duplicates? skipped/).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Start import' }).isEnabled());
  await retry.click();
  await page.getByRole('checkbox', { name: 'All of studio:/Users/dev/work/invoice-service' }).waitFor();
  assert.deepEqual(reads, ['lab', 'studio', 'studio']);
  await origin.selectOption('lab');
  assert.equal(await page.getByText('Choose the ZIP…').count(), 0);
  assert.equal(await local.count(), 0);
  assert.ok(await lab.isChecked());
  await page.getByRole('checkbox', { name: 'Select all shown projects' }).press('Space');
  await page.getByText('33 conversations', { exact: true }).waitFor();
});

test('the Import header selects and clears just the shown projects with Space', async () => {
  const page = await open('priced');
  await page.getByRole('button', { name: 'Open a profile' }).click();
  await page.getByRole('button', { name: 'Import history…' }).click();
  await page.getByRole('navigation', { name: 'Sources' }).getByText('Claude Code', { exact: true }).click();
  const all = page.getByRole('checkbox', { name: 'Select all shown projects' });
  const scratch = page.getByRole('checkbox', { name: 'All of ~/tmp/scratch' });
  const filter = page.getByRole('textbox', { name: 'Filter projects and conversations' });
  assert.equal(await all.isChecked(), false);
  await scratch.check();
  assert.ok(await all.evaluate(box => box.matches(':indeterminate')));
  await all.press('Space');
  assert.ok(await all.isChecked());
  await filter.fill('scratch');
  await page.getByText('1 project, busiest first').waitFor();
  await all.press('Space');
  assert.equal(await scratch.isChecked(), false);
  assert.equal(await all.evaluate(box => box.matches(':indeterminate')), false);
  await filter.fill('');
  assert.ok(await page.getByRole('checkbox', { name: 'All of ~/code/garden-planner' }).isChecked());
  assert.ok(await all.evaluate(box => box.matches(':indeterminate')));
});

test('an import runs from the Import page with the chat waiting under it, says when it is done, and a discard, here or anywhere, is not called done', async () => {
  const page = await open('brought'), heading = page.getByRole('heading', { name: 'Import into brought' });
  const pick = async () => {
    await page.getByRole('navigation', { name: 'Sources' }).getByText('Claude Code', { exact: true }).click();
    await page.getByRole('checkbox', { name: 'All of ~/tmp/scratch' }).check();
    await page.getByText('Counting…').waitFor({ state: 'detached' });
    // A profile with no messages is not asked how the history joins them.
    assert.equal(await page.getByRole('radiogroup', { name: 'How the history joins the memory' }).count(), 0);
    await page.getByRole('button', { name: 'Start import' }).click();
    await page.getByRole('heading', { name: 'Importing into brought' }).waitFor();
  };
  await page.getByRole('button', { name: 'Open a profile' }).click();
  await page.getByRole('button', { name: 'Import history…' }).click();
  await heading.waitFor();
  await pick();
  // Closed, the chat has the import's line in place of its composer.
  await page.getByRole('button', { name: 'Close the import' }).click();
  await page.getByRole('status').getByText(/Importing/).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Message' }).count(), 0);
  await page.getByRole('button', { name: 'Show' }).click();
  // pi-optchat finishes it: the page says so, and opens the memory.
  writeFileSync(join(brought, 'import-done'), '');
  await page.getByRole('heading', { name: 'Imported into brought' }).waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Open memory' }).click();
  await page.getByRole('heading', { name: 'Memory view' }).waitFor();
  // Paused and discarded on the page, with a second press: nothing was imported, and nothing is said to be.
  await page.getByRole('button', { name: 'Import…' }).click();
  await pick();
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('heading', { name: 'Import paused' }).waitFor();
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.getByRole('button', { name: 'Discard it for good' }).click();
  await page.getByRole('button', { name: 'Start import' }).waitFor();
  // Discarded from another tab, where this page saw it paused: not done either.
  await page.getByRole('navigation', { name: 'Sources' }).getByText('Claude Code', { exact: true }).click();
  await pick();
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('heading', { name: 'Import paused' }).waitFor();
  const other = await connect(server.url);
  try { await other.request('importControl', { profile: 'brought', action: 'discard' }); } finally { other.close(); }
  await page.getByRole('button', { name: 'Close the import' }).click();
  await page.getByRole('textbox', { name: 'Message' }).waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Open a profile' }).click();
  await page.getByRole('button', { name: 'Import history…' }).click();
  await page.getByRole('button', { name: 'Start import' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Imported into brought' }).count(), 0);
});

test('an import runs on a model picked for it beside the sources, says what it costs as it is picked, and the compactor stays', async t => {
  const page = await open('priced'), chip = page.getByRole('button', { name: 'Import model' }), list = page.getByRole('dialog', { name: 'Import model' });
  const words = page.locator('footer p[aria-live]');
  await page.getByRole('button', { name: 'Open a profile' }).click();
  await page.getByRole('button', { name: 'Import history…' }).click();
  // Until another is picked, the import runs on the profile's compactor.
  await chip.getByText('Claude Haiku 5.5').waitFor();
  await page.getByRole('navigation', { name: 'Sources' }).getByText('Claude Code', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'All of ~/tmp/scratch' }).check();
  await words.getByText(/^~\$[\d.]+(–\$[\d.]+)? with Claude Haiku 5\.5$|^under \$0\.10 with Claude Haiku 5\.5$/).waitFor();
  await page.getByText('Estimated at API prices, not your subscription bill.').waitFor();
  // The composer's list, without whose model it is; a model with no price says how many summaries it writes.
  await chip.click();
  assert.equal(await focused(page), 'Search models');
  assert.equal(await list.getByRole('radiogroup', { name: 'Whose model' }).count(), 0);
  await page.keyboard.type('fable');
  await page.keyboard.press('Enter');
  await words.getByText(/^about [\d.k]+ summar(y|ies) with Claude Fable 5$/).waitFor();
  await page.getByText('Pi lists no price for Claude Fable 5, so its cost is not known.').waitFor();
  // The pick went to its levels, and ← comes back to the typing.
  await page.keyboard.press('ArrowLeft');
  await list.getByRole('combobox', { name: 'Search models' }).fill('sonnet 5.5');
  await page.keyboard.press('Enter');
  await list.getByRole('radio', { name: 'High', exact: true }).click();
  await words.getByText(/with Claude Sonnet 5\.5$/).waitFor();
  // Esc closes the list and not the page, and gives the focus back to its button.
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Import model');
  await chip.getByText('Claude Sonnet 5.5').waitFor();
  await page.getByText('For this import only, in place of the profile\'s compactor, Claude Haiku 5.5.').waitFor();
  // A pi-optchat older than 0.12.10 would run it on the compactor, so it is refused, and the pick stays for another try.
  await page.getByRole('button', { name: 'Start import' }).click();
  await page.getByRole('alert').filter({ hasText: 'older pi-optchat' }).waitFor();
  await chip.getByText('Claude Sonnet 5.5').waitFor();
  // It goes with the import, which pi-optchat (0.12.10 on, 0.12.11 to resume on it) keeps with it, and the card says it; the profile's compactor is as it was.
  const version = join(home, 'pi', 'pi-optchat', 'package.json');
  writeFileSync(version, JSON.stringify({ name: 'pi-optchat', version: '0.12.11' }));
  t.after(() => writeFileSync(version, JSON.stringify({ name: 'pi-optchat', version: '0.12.2' })));
  await page.getByRole('button', { name: 'Start import' }).click();
  await page.getByRole('heading', { name: 'Importing into priced' }).waitFor();
  await page.getByText('Summarized by').getByText('Claude Sonnet 5.5').waitFor();
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'profiles', 'priced', 'imports', 'pending.json'), 'utf8')).model, { provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'high' });
  const client = await connect(server.url);
  try {
    assert.deepEqual((await client.request('config', { profile: 'priced' })).compactor, { provider: 'anthropic', model: 'claude-haiku-5-5', thinking: 'off' });
    await client.request('importControl', { profile: 'priced', action: 'pause' });
    await client.request('importControl', { profile: 'priced', action: 'discard' });
  } finally { client.close(); }
  // The pick was that import's: the next starts again from the profile's compactor.
  await chip.getByText('Claude Haiku 5.5').waitFor();
  await page.getByText('The profile\'s compactor, which writes its summaries.').waitFor();
  // The compactor at another level is said by its level.
  await chip.click();
  await list.getByRole('radio', { name: 'Low', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByText('For this import only, in place of the profile\'s compactor, Claude Haiku 5.5 at Off.').waitFor();
});

test('Esc in a question Pi asks answers no, and the run goes on with that', async () => {
  const page = await open('asks'), question = page.getByRole('dialog', { name: 'Go on?' });
  await page.getByRole('textbox', { name: 'Message' }).fill('ask');
  await page.keyboard.press('Enter');
  await question.waitFor();
  assert.equal(await focused(page), 'Yes');
  await page.keyboard.press('Escape');
  // A run that is stopped at its question says nothing more: this one answers with what it was told.
  await page.getByText('confirmed: false').waitFor({ timeout: 5000 }).catch(() => assert.fail('Esc in a question stopped the run.'));
  assert.equal(await question.count(), 0, 'the question is gone');
});

test('a message pi-optchat does not take is back in the box with what it said about it, which Esc or its button takes away', async () => {
  const page = await open('importing'), box = page.getByRole('textbox', { name: 'Message' });
  const said = page.getByRole('status').filter({ hasText: 'This profile has an import in progress.' });
  const waiting = page.getByRole('list', { name: 'Images to send' }).getByRole('listitem');
  await give(page, 'paste', [{ name: 'notes.png', type: 'image/png', data: png(64, [220, 60, 60]) }]);
  await waiting.waitFor();
  await box.fill('Summarise the release notes');
  await page.keyboard.press('Enter');
  await said.waitFor({ timeout: 5000 }).catch(() => assert.fail('Nothing says why the message was not taken.'));
  // The notice comes before Pi's answer to the message, and the message is back once that has come, with its image.
  await settles(async () => await value(box) === 'Summarise the release notes', 5000).catch(() => assert.fail('The message is not back in the box.'));
  assert.equal(await waiting.count(), 1, 'The image is not back with the message.');
  // Esc is the chat's: with no run to stop, it takes the notice away, and from beside the chat it does not.
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await agent(page, 'How T3 Code reconnects').click();
  await page.keyboard.press('Escape');
  await back(page).waitFor({ state: 'detached' });
  assert.equal(await said.count(), 1, 'Esc in the panel left the notice');
  await box.focus();
  await page.keyboard.press('Escape');
  await said.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await value(box), 'Summarise the release notes');
  // It was never said in the chat, so ↑ does not take it for one of the messages it goes through.
  await page.keyboard.press('ArrowUp');
  assert.equal(await value(box), 'Summarise the release notes');
  // Sent again it is said again, once; its button takes it away and leaves the focus where you type.
  await page.keyboard.press('Enter');
  await said.waitFor();
  await said.getByRole('button', { name: 'Dismiss' }).click();
  await said.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Message');
});

test('a / at the start of a message lists Pi\'s commands: typing finds one, the arrows move, Tab or Enter takes it, and Esc closes the list and nothing else', async () => {
  const page = await open('commands'), box = page.getByRole('textbox', { name: 'Message' }), list = page.getByRole('listbox', { name: 'Commands' });
  const at = () => list.locator('[data-at]').innerText();
  await run(page);
  await box.pressSequentially('/');
  await list.getByRole('option', { name: '/skill:sol-loop' }).waitFor({ timeout: 5000 }).catch(() => assert.fail('No list of commands opened.'));
  assert.deepEqual(await list.getByRole('option').evaluateAll(rows => rows.map(row => row.firstElementChild?.textContent)),
    ['/fix-tests', '/skill:sol-loop', '/skill:use-codex', '/skill:write-a-skill', '/optchat instructions', '/optchat import', '/mcp']);
  // The arrows go round the list while the typing stays in the message.
  await page.keyboard.press('ArrowUp');
  assert.match(await at(), /^\/mcp/);
  // With Shift an arrow is the text's: it selects, and the list stays where it is.
  await page.keyboard.press('Shift+ArrowUp');
  assert.match(await at(), /^\/mcp/);
  await page.keyboard.press('ArrowRight'); // Nothing is selected again, with the caret at the end.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.match(await at(), /^\/skill:sol-loop/);
  assert.equal(await focused(page), 'Message');
  await box.pressSequentially('use');
  assert.deepEqual(await list.getByRole('option').count(), 1);
  // Esc closes the list and the list stays shut while the same command is typed on. The run goes on: the button that stops
  // it is there again once the box is empty.
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  await box.pressSequentially('-');
  assert.equal(await list.count(), 0);
  await clear(box);
  await page.waitForTimeout(400);
  assert.ok(await stop(page).isVisible(), 'Esc in the list of commands stopped the run.');
  // A click on the model beside it closes the list of commands: only one list is open.
  await box.pressSequentially('/');
  await list.waitFor();
  await page.getByRole('button', { name: 'Model' }).click();
  await list.waitFor({ state: 'detached', timeout: 5000 }).catch(() => assert.fail('The list of commands stayed open under the model list.'));
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Model' }).waitFor({ state: 'detached' });
  await clear(box);
  // A new command opens it again. Tab takes the row, with a space for what follows, and the list is gone.
  await box.pressSequentially('/sol');
  await page.keyboard.press('Tab');
  assert.equal(await value(box), '/skill:sol-loop ');
  assert.equal(await list.count(), 0);
  assert.equal(await focused(page), 'Message');
  // Enter takes it too, and does not send the half-typed name; Enter on a name typed in full sends it.
  await clear(box);
  await box.pressSequentially('/fix');
  await page.keyboard.press('Enter');
  assert.equal(await value(box), '/fix-tests ');
  await clear(box);
  await box.pressSequentially('/fix-tests');
  await list.waitFor();
  await page.keyboard.press('Enter');
  await page.getByLabel('Messages waiting for the agent').getByText('/fix-tests').waitFor();
  assert.equal(await value(box), '');
});

test('an @ lists the files of the window\'s folder: a folder taken lists what is in it, and a file taken is in the message as Pi reads one', async () => {
  const control = await connect(server.url);
  await control.request('open', { profile: 'picking', cwd: home });
  control.close();
  const page = await open('picking'), box = page.getByRole('textbox', { name: 'Message' }), list = page.getByRole('listbox', { name: 'Files' });
  // Ask for the whole prefix at once: `@s` can show the same first row while `@sr` is still pending.
  await box.fill('look at @sr');
  await list.waitFor({ timeout: 5000 }).catch(() => assert.fail('No list of files opened.'));
  await list.locator('[data-at]', { hasText: /^src\// }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Enter');
  assert.equal(await value(box), 'look at @src/');
  await list.getByRole('option', { name: /^server\// }).waitFor({ timeout: 5000 });
  await box.pressSequentially('server/p');
  await list.locator('[data-at]', { hasText: /^pi\.ts/ }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Tab');
  assert.equal(await value(box), 'look at @src/server/pi.ts ');
  await list.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Message');
  // Esc closes it, and the message stays as it is.
  await box.pressSequentially('@');
  await list.waitFor();
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  assert.equal(await value(box), 'look at @src/server/pi.ts @');
  // What ↑ brings back has the caret at its end, which is where an `@` is read: not at the end of the message before it.
  await clear(box);
  for (const key of ['ArrowUp', 'ArrowUp']) await page.keyboard.press(key);
  assert.equal(await value(box), 'please open @src/ser now');
  await page.waitForTimeout(400);
  assert.equal(await list.count(), 0, 'An @ the caret is not at opened its list.');
  await page.context().close();
});

test('the skills and files a message names are chips in the box: picked or typed out, taken off whole by Backspace, pasted, undone, copied and sent as typed, and brought back by ↑', async () => {
  const control = await connect(server.url);
  await control.request('open', { profile: 'chips', cwd: home });
  control.close();
  const page = await open('chips'), box = page.getByRole('textbox', { name: 'Message' }), chip = (text: string) => box.locator(`[data-text="${text}"]`);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await box.pressSequentially('review /sol');
  await page.getByRole('listbox', { name: 'Skills' }).locator('[data-at]', { hasText: 'sol-loop' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Tab');
  await chip('/skill:sol-loop').waitFor();
  await page.keyboard.insertText('then @sr');
  const files = page.getByRole('listbox', { name: 'Files' });
  await files.locator('[data-at]', { hasText: /^src\// }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Enter');
  // A folder taken is still being typed: its files are listed, and it is no chip till one is taken.
  assert.equal(await chip('@src/').count(), 0);
  await box.pressSequentially('server/p');
  // The list of what is typed now, and not the folder's still: a row of that is not taken.
  await settles(async () => { const rows = await files.getByRole('option').allInnerTexts(); return rows.length > 0 && rows.every(row => row.startsWith('p')); }, 5000);
  await page.keyboard.press('Tab');
  await chip('@src/server/pi.ts').waitFor();
  assert.deepEqual(await typed(box), { text: 'review /skill:sol-loop then @src/server/pi.ts ', caret: 46 });
  // Backspace takes the space, then the whole chip.
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  assert.equal(await value(box), 'review /skill:sol-loop then ');
  // A name typed out is its chip once a space is typed after it, and not before: it may still be the start of a longer one.
  await box.pressSequentially('/skill:use-codex');
  assert.equal(await chip('/skill:use-codex').count(), 0);
  await box.pressSequentially(' now');
  await chip('/skill:use-codex').waitFor();
  // It copies as it was typed.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await copiedLine(page, 'review /skill:sol-loop then /skill:use-codex now');
  // What is pasted names chips at once, and one undo takes it out again.
  await page.keyboard.press('Backspace');
  await give(page, 'paste', [], { 'text/plain': 'see @test/pi.test.ts\nand /skill:sol-loop' });
  await chip('@test/pi.test.ts').waitFor();
  assert.deepEqual([await value(box), await chip('/skill:sol-loop').count()], ['see @test/pi.test.ts\nand /skill:sol-loop', 1]);
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await value(box), '');
  // An `@` that names no file is words: a person, a package.
  await box.pressSequentially('thanks @jonas, npm install @tiptap/core @src/server/pi.ts and ');
  await chip('@src/server/pi.ts').waitFor();
  assert.equal(await box.locator('[data-text]').count(), 1);
  await clear(box);
  // Nor is anything a chip in code: pasted into a fence, or typed in backticks.
  await box.pressSequentially('```');
  await page.keyboard.press('Shift+Enter');
  await give(page, 'paste', [], { 'text/plain': '@test/pi.test.ts /skill:sol-loop ' });
  await box.pressSequentially('and `x /skill:use-codex x` too ');
  await page.waitForTimeout(500);
  assert.deepEqual([await value(box), await box.locator('[data-text]').count()], ['```\n@test/pi.test.ts /skill:sol-loop and `x /skill:use-codex x` too ', 0]);
  // And a chip put in backticks is words again.
  await clear(box);
  await box.pressSequentially('a /skill:use-codex b');
  await chip('/skill:use-codex').waitFor();
  for (const key of ['Home', '`', 'End', '`']) await page.keyboard.press(key);
  await settles(async () => await box.locator('[data-text]').count() === 0, 2000);
  assert.equal(await value(box), '`a /skill:use-codex b`');
  await clear(box);
  // Sent, it is as typed; ↑ brings it back with its chips. Undo does not bring back what was sent.
  await page.keyboard.press('ControlOrMeta+v');
  await page.keyboard.press('Enter');
  await page.locator('.bg-message', { hasText: 'review' }).waitFor();
  assert.equal(await value(box), '');
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await value(box), '');
  await page.keyboard.press('ArrowUp');
  await chip('@src/server/pi.ts').or(chip('/skill:use-codex')).first().waitFor({ timeout: 5000 });
  assert.deepEqual([await value(box), await chip('/skill:sol-loop').count(), await chip('/skill:use-codex').count()], ['review /skill:sol-loop then /skill:use-codex now', 1, 1]);
  await page.context().close();
});

test('link and folder badges keep the address on copy, send and recall; a folder pick still drills down', async () => {
  const control = await connect(server.url);
  await control.request('open', { profile: 'badges', cwd: home });
  control.close();
  const page = await open('badges'), box = page.getByRole('textbox', { name: 'Message' });
  page.setDefaultTimeout(4000);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await box.fill('check @sr');
  await page.getByRole('listbox', { name: 'Files' }).locator('[data-at]', { hasText: /^src\// }).waitFor();
  await box.press('Tab');
  assert.equal(await value(box), 'check @src/');
  await page.getByRole('listbox', { name: 'Files' }).locator('[data-at]', { hasText: /^server\// }).waitFor();
  await box.press('Space');
  await box.locator('[data-text="@src/"]').waitFor();
  const href = 'https://github.com/example/widgets/pull/17/files?from=review#diff', text = `check @src/ against ${href}, wait for @src/server/`;
  await give(page, 'paste', [], { 'text/plain': `against ${href}, wait for @src/server/` });
  const link = box.getByRole('link', { name: 'widgets #17' });
  assert.equal(await link.getAttribute('href'), href);
  // Observe the native click without opening a browser tab or contacting the site.
  await page.evaluate(() => document.addEventListener('click', event => {
    if (!(event.target instanceof Element && event.target.closest('a'))) return;
    document.body.dataset.opened = String(!event.defaultPrevented);
    event.preventDefault();
  }));
  await link.click();
  assert.equal(await page.locator('body').getAttribute('data-opened'), 'false');
  await link.click({ modifiers: ['ControlOrMeta'] });
  assert.equal(await page.locator('body').getAttribute('data-opened'), 'true');
  assert.equal(await value(box), text);
  await box.press('ControlOrMeta+a');
  await box.press('ControlOrMeta+c');
  await copiedLine(page, text);
  await box.press('ArrowRight');
  await box.press('Enter');
  const sent = page.locator('.bg-message [data-cite]', { hasText: 'check' });
  await sent.getByRole('link', { name: 'widgets #17' }).waitFor();
  assert.deepEqual(await sent.locator('[data-reference]').allTextContents(), ['src/', 'widgets #17', 'src/server/']);
  const copy = async (paragraph: Locator) => {
    await paragraph.evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = getSelection(); selection?.removeAllRanges(); selection?.addRange(range); });
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.keyboard.press('ControlOrMeta+c');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), text);
  };
  await copy(sent);
  await stop(page).waitFor();
  await box.press('ArrowUp');
  await link.waitFor();
  assert.equal(await value(box), text);
  // Queued text has no Cite controls. Its selection still copies the full addresses.
  await box.press('ControlOrMeta+Enter');
  await copy(page.getByLabel('Messages waiting for the agent').locator('p', { hasText: 'widgets #17' }));
  await page.context().close();
});

test('a message given to the box gets its chips once Pi says what skills it has, also after a reload, and undo is not broken by them', async () => {
  const control = await connect(server.url);
  await control.request('open', { profile: 'restoring', cwd: home });
  control.close();
  const page = await open('restoring'), box = page.getByRole('textbox', { name: 'Message' }), chip = (text: string) => box.locator(`[data-text="${text}"]`), errors: Error[] = [];
  page.on('pageerror', error => errors.push(error));
  // Pi is not asked for its skills till one is named: a paste names one, the skills come after it, and undo goes back past them.
  await box.pressSequentially('one ');
  await give(page, 'paste', [], { 'text/plain': 'with /skill:sol-loop and @src/server/pi.ts two' });
  await chip('/skill:sol-loop').waitFor({ timeout: 5000 });
  await chip('@src/server/pi.ts').waitFor();
  await box.pressSequentially(' three');
  for (let k = 0; k < 4; k++) await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await value(box), '');
  for (let k = 0; k < 4; k++) await page.keyboard.press('ControlOrMeta+Shift+z');
  assert.equal(await value(box), 'one with /skill:sol-loop and @src/server/pi.ts two three');
  // A skill picked before a comma is its chip at once; the page opened again shows it, before Pi has said what skills it has.
  await clear(box);
  await box.pressSequentially('test ,');
  await page.keyboard.press('ArrowLeft');
  await box.pressSequentially('/sol');
  await page.getByRole('listbox', { name: 'Skills' }).locator('[data-at]', { hasText: 'sol-loop' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Tab');
  await chip('/skill:sol-loop').waitFor({ timeout: 1000 });
  await page.reload();
  await chip('/skill:sol-loop').waitFor({ timeout: 5000 });
  assert.equal(await value(box), 'test /skill:sol-loop,');
  assert.deepEqual(errors, []);
  await page.context().close();
});

test('code cards fold without editing the message; changing the language edits only the tag and is undoable', async () => {
  const page = await open('snippets'), box = page.getByRole('textbox', { name: 'Message' }), errors: Error[] = [];
  page.on('pageerror', error => errors.push(error));
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  const sample = ['Please check @future.ts', '```ts', 'const name = "@a.ts";', '// @file.ts /skill:sol-loop', '```', 'Thanks @jonas'].join('\n');
  await give(page, 'paste', [], { 'text/plain': sample });
  const fold = box.getByRole('button', { name: 'Collapse code' }), expand = box.getByRole('button', { name: 'Expand code' });
  await box.locator('.snippet.body span[style]').first().waitFor({ timeout: 5000 });
  assert.equal(await box.locator('[data-text^="@"]').count(), 1);
  assert.equal(await value(box), sample);
  await fold.click();
  assert.equal(await expand.innerText(), '2 lines');
  assert.equal(await box.getByText('const name', { exact: false }).first().isVisible(), false);
  await box.press('ControlOrMeta+a');
  await box.press('ControlOrMeta+c');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), sample);
  await expand.click();
  await box.getByRole('combobox', { name: 'Code language' }).selectOption('js');
  assert.equal(await value(box), sample.replace('```ts', '```js'));
  await box.press('ControlOrMeta+z');
  assert.equal(await value(box), sample);
  await box.press('ControlOrMeta+z');
  assert.equal(await value(box), '');
  const long = '~~~typescript\n' + 'const x = 1;\n'.repeat(300) + '~~~';
  await give(page, 'paste', [], { 'text/plain': long });
  assert.equal(await expand.innerText({ timeout: 3000 }), '300 lines');
  await box.pressSequentially('next');
  assert.equal(await value(box), long + '\nnext');
  await expand.click();
  await box.locator('.snippet.body').first().click();
  await page.keyboard.type('hello');
  assert.equal((await value(box)).replace('hello', ''), long + '\nnext');
  await fold.click();
  await clear(box);
  const source = 'const example = "```";\nconsole.log(example);';
  await give(page, 'paste', [], { 'text/plain': source, 'vscode-editor-data': JSON.stringify({ mode: 'typescript' }) });
  assert.equal(await value(box), '````ts\n' + source + '\n````');
  await box.press('ControlOrMeta+z');
  assert.equal(await value(box), '');
  assert.deepEqual(errors, []);
  await page.context().close();
});

test('undo takes back a pick or paste with its chips, even when a reference spans two edits', async () => {
  const page = await open('undoing'), box = page.getByRole('textbox', { name: 'Message' }), chip = (text: string) => box.locator(`[data-text="${text}"]`);
  // A skill picked from the list a `/` at the start opens: ⌘Z gives back what was typed, as with one picked further on.
  await box.pressSequentially('/sol');
  await page.getByRole('listbox', { name: 'Commands' }).locator('[data-at]', { hasText: 'skill:sol-loop' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Tab');
  await chip('/skill:sol-loop').waitFor();
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await value(box), '/sol');
  await clear(box);
  await box.pressSequentially('look @undo/');
  await page.keyboard.press('Escape');
  await give(page, 'paste', [], { 'text/plain': 'two.ts foo' });
  await chip('@undo/two.ts').waitFor({ timeout: 5000 });
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await value(box), 'look @undo/');
  await clear(box);
  await give(page, 'paste', [], { 'text/plain': 'and @undo/three.ts' });
  await chip('@undo/three.ts').waitFor({ timeout: 5000 });
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  assert.equal(await value(box), 'and @undo/three.ts');
  await page.context().close();
});

test('a file that is no image, dropped on the composer, is named in it as its chip: by its path in the window\'s folder, or whole; an image dropped with it goes with the message', async () => {
  const control = await connect(server.url), { window } = await control.request('open', { profile: 'dropping', cwd: home });
  control.close();
  const page = await open('dropping'), box = page.getByRole('textbox', { name: 'Message' }), waiting = page.getByRole('list', { name: 'Images to send' }).getByRole('listitem');
  // The desktop app's preload, which tells the page where a dropped file is.
  await page.evaluate(cwd => { globalThis.optchat = { pathOf: file => file.name === 'notes.md' ? `${cwd}/docs/notes.md` : `/elsewhere/${file.name}` }; }, window.cwd);
  await box.fill('compare');
  await give(page, 'drop', [{ name: 'red.png', type: 'image/png', data: png(64, [220, 60, 60]) }, { name: 'notes.md', type: 'text/markdown', data: Buffer.from('# Notes') }, { name: 'old plan.pdf', type: 'application/pdf', data: Buffer.from('%PDF') }]);
  await box.locator('[data-text="@docs/notes.md"]').waitFor();
  await box.locator('[data-text=\'@"/elsewhere/old plan.pdf"\']').waitFor();
  assert.deepEqual([await value(box), await waiting.count(), await page.getByRole('alert').count()], ['compare @docs/notes.md @"/elsewhere/old plan.pdf" ', 1, 0]);
  // Dropped over what is selected, it takes its place, and what is typed next goes after it.
  await page.keyboard.press('ControlOrMeta+a');
  await give(page, 'drop', [{ name: 'notes.md', type: 'text/markdown', data: Buffer.from('# Notes') }]);
  await box.pressSequentially('x');
  assert.equal(await value(box), '@docs/notes.md x');
  await page.context().close();
});

test('while Pi is still asked for its commands, Enter sends nothing: half a name is not a message', async () => {
  // This Pi never answers, so the list never comes.
  const page = await open('mute'), box = page.getByRole('textbox', { name: 'Message' });
  await box.pressSequentially('/fix');
  await page.getByText('Asking Pi for its commands…').waitFor();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  assert.equal(await value(box), '/fix', 'Enter sent the half-typed name.');
  // Closed with Esc, the list is out of the way, and the keys are the message's again.
  await page.keyboard.press('Escape');
  await page.getByText('Asking Pi for its commands…').waitFor({ state: 'detached' });
  // So for a skill further on: the list says Pi is asked, Enter waits, and Esc closes it.
  await clear(box);
  await box.pressSequentially('please review /so');
  await page.getByText('Asking Pi for its skills…').waitFor();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  assert.equal(await value(box), 'please review /so', 'Enter sent the half-typed skill.');
  await page.keyboard.press('Escape');
  await page.getByText('Asking Pi for its skills…').waitFor({ state: 'detached' });
});

test('an imported conversation stays in Memory, and the first chat message keeps its place after Pi logs it', async () => {
  const directory = createProfile(home, 'imported');
  mkdirSync(join(directory, 'main'));
  const origin = { source: 'claude', conversation: 'c', message: 'm', title: 'An old chat' };
  writeFileSync(join(directory, 'main', '2026-01-01.jsonl'), `${JSON.stringify({ i: 0, kind: 'user', text: 'An old question', date: '2026-01-01T10:00:00.000Z', origin })}\n`);
  const page = await open('imported'), box = page.getByRole('textbox', { name: 'Message' });
  await page.getByRole('button', { name: 'Import your history' }).waitFor();
  await box.fill('Our first message');
  await page.keyboard.press('Enter');
  await page.locator('[data-cite="2"]').getByText('reply').waitFor();
  assert.deepEqual(await page.locator('[data-cite]').allTextContents(), ['Our first message', 'reply']);
  assert.equal(await page.getByRole('button', { name: 'Load earlier messages' }).count(), 0);
  await page.getByRole('radiogroup', { name: 'What the page shows' }).getByText('Memory').click();
  await page.locator('[data-line]').first().click();
  await page.getByText('An old question').waitFor({ timeout: 5000 });
});

test('a message is in the chat the moment it is sent, with the agent at work under it while its Pi still starts, and Pi\'s copy takes its place', async () => {
  // This Pi starts only once it is let go.
  const page = await open('slow'), box = page.getByRole('textbox', { name: 'Message' }), bubble = page.locator('.bg-message', { hasText: 'Please wait for the release' });
  await box.fill('Please wait for the release');
  await page.keyboard.press('Enter');
  await bubble.waitFor({ timeout: 5000 }).catch(() => assert.fail('The message is not in the chat while Pi starts.'));
  await page.getByText(/^Starting Pi for/).waitFor();
  assert.equal(await value(box), '');
  const drawn = await bubble.elementHandle();
  writeFileSync(join(home, 'pi', 'go'), '');
  // The run began, and its first record is Pi's copy of the message: the same row, once, and the agent is working.
  await stop(page).waitFor();
  await page.getByText(/^Working for/).waitFor();
  assert.equal(await page.getByText(/^Starting Pi for/).count(), 0);
  assert.deepEqual([await bubble.count(), await drawn?.evaluate(node => node.isConnected)], [1, true]);
});

test('a message that runs a skill shows the skill by its name over what was typed, from the moment it is sent and while it waits; its file only once the name is clicked, by it; and it copies and comes back as it was typed', async () => {
  const page = await open('skills'), box = page.getByRole('textbox', { name: 'Message' }), bubble = page.locator('.bg-message').first(), chip = bubble.getByRole('button', { name: 'sol-loop' });
  const lines = async (of: Locator) => (await of.innerText()).split(/\n+/);
  const skill = async (key: string) => {
    await box.fill('/skill:sol-loop');
    await page.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: '/skill:sol-loop' }).waitFor();
    await box.pressSequentially(' the last commit');
    // Not while the message before is still being sent, which drops an Enter.
    await page.getByRole('button', { name: /^(Send|Steer the agent)$/ }).and(page.locator(':enabled')).waitFor();
    await page.keyboard.press(key);
  };
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // The row that is there at once, before Pi's copy (whose name opens the file), already has the chip.
  await page.evaluate(() => new MutationObserver((_, observer) => {
    const first = document.querySelector<HTMLElement>('.bg-message');
    if (first) { document.body.dataset.first = JSON.stringify([...first.innerText.split(/\n+/), !!first.querySelector('[data-skill]')]); observer.disconnect(); }
  }).observe(document.body, { childList: true, subtree: true }));
  await skill('Enter');
  await chip.waitFor();
  assert.deepEqual(JSON.parse(await page.evaluate(() => document.body.dataset.first ?? 'null')), ['sol-loop', 'the last commit', false]);
  assert.deepEqual(await lines(bubble), ['sol-loop', 'the last commit']);
  // ⌘F finds the skill by its name, and not in its file, which is shut.
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('sol-loop');
  await page.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').getByText('1/1', { exact: true }).waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  // The file opens by the chip, which stays where it is in the message, and Esc closes it with the focus on the chip again.
  await chip.click();
  const file = page.getByRole('dialog', { name: 'Skill sol-loop' });
  assert.deepEqual(await lines(file), ['sol-loop', '/home/.agents/skills/sol-loop/SKILL.md', 'References are relative to /home/.agents/skills/sol-loop.', 'sol-loop', 'Review a code change in a loop with an OpenAI GPT Sol subagent and fix what it finds, before (or after) opening a PR. Use when the user says "sol loop".']);
  assert.deepEqual(await lines(bubble), ['sol-loop', 'the last commit']);
  await page.keyboard.press('Escape');
  await file.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'sol-loop');
  await bubble.hover();
  await page.getByRole('button', { name: 'Copy message' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '/skill:sol-loop the last commit');
  // Sent in a run, it waits as Pi has it, the skill's file: shown by its name, and taken back with ⌥↑ as it was typed.
  await stop(page).waitFor({ state: 'detached' });
  await run(page);
  await skill('Enter');
  const waiting = page.getByLabel('Messages waiting for the agent').locator('li > div');
  await waiting.getByRole('button', { name: 'sol-loop' }).waitFor();
  assert.deepEqual(await lines(waiting), ['sol-loop', 'the last commit']);
  await page.keyboard.press('Alt+ArrowUp');
  await waiting.waitFor({ state: 'detached' });
  assert.equal(await value(box), '/skill:sol-loop the last commit');
  await page.context().close();
});

test('a / further on in a message, or in one that cites, lists only skills; each one taken is its chip where it was named, in the chat and while it waits, its file opens by it, and the message copies as it was typed', async () => {
  const page = await open('skills-anywhere'), box = page.getByRole('textbox', { name: 'Message' }), list = page.getByRole('listbox', { name: 'Skills' });
  const bubble = page.locator('.bg-message').last(), options = () => list.getByRole('option').evaluateAll(rows => rows.map(row => row.children[1]?.textContent));
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await box.pressSequentially('review it with /');
  await list.getByRole('option').first().waitFor({ timeout: 5000 }).catch(() => assert.fail('No list of skills opened.'));
  assert.deepEqual(await options(), ['sol-loop', 'use-codex', 'write-a-skill']);
  await box.pressSequentially('so');
  assert.deepEqual(await options(), ['sol-loop']);
  await page.keyboard.press('Tab');
  assert.equal(await value(box), 'review it with /skill:sol-loop ');
  // A / of a path lists nothing; Enter takes a skill and does not send.
  await box.pressSequentially('on /tmp');
  assert.equal(await list.count(), 0);
  await box.pressSequentially(', then check with /codex');
  await list.waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await value(box), 'review it with /skill:sol-loop on /tmp, then check with /skill:use-codex ');
  // Esc closes it and nothing else, and it stays shut while the same name is typed on.
  await box.pressSequentially('and /wri');
  await list.waitFor();
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  await box.pressSequentially('te');
  assert.equal(await list.count(), 0);
  await box.fill('review it with /skill:sol-loop on /tmp, then check with /skill:use-codex about /skill:typo.');
  await page.keyboard.press('Enter');
  await bubble.getByRole('button', { name: 'use-codex' }).waitFor();
  assert.equal(await bubble.locator('p').innerText(), 'review it with sol-loop on /tmp, then check with use-codex about /skill:typo.');
  await bubble.getByRole('button', { name: 'sol-loop' }).click();
  await page.getByRole('dialog', { name: 'Skill sol-loop' }).getByText('/home/.agents/skills/sol-loop/SKILL.md').waitFor();
  await page.keyboard.press('Escape');
  await bubble.hover();
  await page.getByRole('button', { name: 'Copy message' }).last().click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'review it with /skill:sol-loop on /tmp, then check with /skill:use-codex about /skill:typo.');
  // A message that cites begins with what it cites: a / at its start lists the skills, and its skill is one with what it cites.
  await page.getByRole('button', { name: 'Cite message' }).last().click();
  await page.keyboard.press('Enter');
  await box.pressSequentially('/');
  await list.waitFor();
  await page.keyboard.press('Enter');
  await box.pressSequentially('this once more');
  await page.keyboard.press('Enter');
  // At once, before Pi has it, the skill is its chip: the window's Pi listed it.
  await bubble.locator('[data-cites]').waitFor();
  assert.equal(await bubble.locator('p').last().innerText(), 'sol-loop this once more');
  await bubble.getByRole('button', { name: 'sol-loop', exact: true }).waitFor();
  assert.equal(await bubble.locator('p').last().innerText(), 'sol-loop this once more');
  // Sent in a run, it waits as pi-optchat sends it, by its chips, and its file opens there too; Esc in that is not the chat's.
  await stop(page).waitFor({ state: 'detached' });
  await run(page);
  // The `wait` turn is Pi's, and the composer is done sending it (its button takes the next one): Enter then sends, and is not
  // dropped while the server still answers for `wait`.
  await page.locator('.bg-message').filter({ hasText: /^wait$/ }).waitFor();
  await box.fill('and use /skill:write-a-skill too');
  await page.getByRole('button', { name: 'Steer the agent' }).and(page.locator(':enabled')).waitFor();
  await page.keyboard.press('Enter');
  await settles(async () => await value(box) === '', 5000);
  const waiting = page.getByLabel('Messages waiting for the agent');
  await waiting.getByRole('button', { name: 'write-a-skill' }).click();
  await page.getByRole('dialog', { name: 'Skill write-a-skill' }).waitFor();
  await goesOn(page, 'in a skill\'s file');
  await page.getByRole('dialog', { name: 'Skill write-a-skill' }).waitFor({ state: 'detached' });
  await page.context().close();
});

test('a skill picked further on takes only the letters of its name, and a / in code lists none', async () => {
  const page = await open('skills-picking'), box = page.getByRole('textbox', { name: 'Message' }), list = page.getByRole('listbox', { name: 'Skills' });
  // The caret is put back from the end with the arrows, as you would.
  const at = async (text: string, caret: number) => { await box.fill(text); for (let k = text.length; k > caret; k--) await page.keyboard.press('ArrowLeft'); };
  const caret = async () => (await typed(box)).caret;
  // The comma after the name stays, and so does a line under it, and the caret is right after the name.
  for (const [text, from, picked] of [['test /sol, please', 9, 'test /skill:sol-loop, please'], ['test /so,or/next', 8, 'test /skill:sol-loop,or/next'], ['test /so\nnext line', 8, 'test /skill:sol-loop\nnext line']] as const) {
    await at(text, from);
    await list.getByRole('option').first().waitFor({ timeout: 5000 }).catch(() => assert.fail(`No list of skills opened in ${JSON.stringify(text)}.`));
    await page.keyboard.press('Tab');
    assert.deepEqual([await value(box), await caret()], [picked, 20], text);
    assert.equal(await list.count(), 0);
  }
  // A name typed out in full: Tab only moves past it, and the list is gone, without the caret jumping later.
  await at('see /skill:sol-loop now', 19);
  await list.waitFor();
  await page.keyboard.press('Tab');
  await list.waitFor({ state: 'detached' });
  assert.equal(await caret(), 20);
  await box.pressSequentially('x');
  assert.equal(await value(box), 'see /skill:sol-loop xnow');
  // A name typed in other letters is no skill of Pi's: Enter makes it the one the list has.
  await clear(box);
  await box.pressSequentially('choose /skill:SOL-LOOP');
  await list.getByRole('option').first().waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await value(box), 'choose /skill:sol-loop ');
  // Enter sends a name typed out in full, as it does a command.
  await clear(box);
  await box.pressSequentially('check /skill:sol-loop');
  await list.waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.bg-message').last().getByRole('button', { name: 'sol-loop' }).waitFor();
  assert.equal(await value(box), '');
  // In a fence of backticks or tildes, in a code span or one being typed, a / lists nothing and Enter is the message's.
  for (const text of ['```\n/so', '~~~\n/so', 'see `/so', '````\n```\n/so']) {
    await box.fill(text);
    await page.waitForTimeout(150);
    assert.equal(await list.count(), 0, text);
  }
  await page.context().close();
});

test('a message Pi logged as it was typed shows the names of skills in it as words, though its Pi lists them', async () => {
  const page = await open('skills-settled'), box = page.getByRole('textbox', { name: 'Message' });
  // The window's Pi has said which skills it has.
  await box.pressSequentially('/');
  await page.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: '/skill:sol-loop' }).waitFor();
  await clear(box);
  const bubbles = page.locator('.bg-message');
  assert.deepEqual(await bubbles.evaluateAll(rows => rows.map(row => (row as HTMLElement).innerText)), ['ask /skill:sol-loop, then check', '/skill:typo hello', 'then /skill:use-codex']);
  assert.equal(await bubbles.locator('[data-skill-name], button').count(), 0);
  await page.context().close();
});

test('with the list of commands open ↑ and ↓ are its own, and bring back what you said only once it is closed', async () => {
  const page = await open('arrows'), box = page.getByRole('textbox', { name: 'Message' }), list = page.getByRole('listbox', { name: 'Commands' });
  const press = async (key: string) => { await page.keyboard.press(key); return value(box); };
  // A command you sent is the first message back, and being one, it opens the list.
  await box.fill('/skill:use-codex');
  await list.getByRole('option', { name: '/skill:use-codex' }).waitFor(); // Enter waits for the list, and sends a name typed in full.
  await page.keyboard.press('Enter');
  await list.waitFor({ state: 'detached' });
  await page.getByRole('main').getByRole('button', { name: 'use-codex' }).waitFor();
  assert.equal(await press('ArrowUp'), '/skill:use-codex');
  await list.getByRole('option', { name: '/skill:use-codex' }).waitFor();
  // The arrows are the list's now: the message stays as it is.
  assert.deepEqual([await press('ArrowUp'), await press('ArrowDown')], ['/skill:use-codex', '/skill:use-codex']);
  await box.fill('/');
  await list.getByRole('option', { name: '/mcp' }).waitFor();
  assert.deepEqual([await press('ArrowUp'), await list.locator('[data-at]').innerText()].map(text => text.split('\n')[0]), ['/', '/mcp']);
  // Closed with Esc, the list leaves them to the message again: ↑ goes on to what you said before.
  await box.fill('/skill:use-codex');
  await list.waitFor();
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  assert.equal(await press('ArrowUp'), 'message 14');
});

test('Esc in the panel beside the chat is the panel\'s: back from an agent to the list, else nothing, and the run goes on', async () => {
  const page = await open('beside');
  await run(page);
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await page.getByRole('button', { name: 'Close the panel' }).focus();
  await goesOn(page, 'on the panel\'s Close button');
  await agent(page, 'How T3 Code reconnects').waitFor();
  // An agent is opened: the row that had the focus is gone.
  await agent(page, 'How T3 Code reconnects').click();
  await back(page).waitFor();
  await goesOn(page, 'with an agent just opened');
  await agent(page, 'How T3 Code reconnects').waitFor();
  assert.equal(await back(page).count(), 0);
  // A click on the agent's chat, which nothing in takes the focus.
  await agent(page, 'How T3 Code reconnects').click();
  await panel(page).getByText('Sequence numbers are per thread').click();
  await goesOn(page, 'after a click on the agent\'s chat');
  await agent(page, 'How T3 Code reconnects').waitFor();
  // The focus lost, as when what had it went away: the keys are still where they were.
  await agent(page, 'How T3 Code reconnects').click();
  await back(page).waitFor();
  await lose(page);
  await goesOn(page, 'with the focus lost in the panel');
  await agent(page, 'How T3 Code reconnects').waitFor();
  // The box of an agent that has ended has nothing to interrupt: the key is the panel's.
  await agent(page, 'How T3 Code reconnects').click();
  await page.getByRole('textbox', { name: 'Tell the agent' }).focus();
  await goesOn(page, 'in the box of an agent that has ended');
  await agent(page, 'How T3 Code reconnects').waitFor();
  // In the box under an agent's chat, Esc interrupts that agent: nearer than the panel, so its chat stays open.
  await agent(page, 'Draft the release notes').click();
  await page.getByRole('textbox', { name: 'Tell the agent' }).focus();
  await goesOn(page, 'in an agent\'s box');
  await panel(page).getByText('Paused ·').waitFor();
  assert.equal(await back(page).count(), 1);
  // Back in the chat, the key is the chat's again.
  await page.getByText('Started two agents.').click();
  await stops(page, 'back on the transcript');
  assert.equal(await back(page).count(), 1);
});

test('an offline agent keeps its draft but takes no actions, and can be resumed after reconnect', async () => {
  const page = await open('remote-agent'), actions: string[] = [];
  const run: Agent = { id: 'abcdabcd', machine: 'lab', state: 'running', started: Date.now(), task: 'Check the build', model: 'm', doing: [] };
  let agentReads = 0, chatReads = 0;
  let pushConnections = (_state: 'disconnected' | 'offline' | 'online') => {};
  await page.routeWebSocket('**/*', socket => {
    const server = socket.connectToServer();
    pushConnections = state => socket.send(JSON.stringify({ push: 'connections', connections: { lab: state } }));
    socket.onMessage(frame => {
      const { id, method }: { id: number; method: Method } = JSON.parse(String(frame));
      if (method === 'agents') { agentReads++; return socket.send(JSON.stringify({ id, result: { agents: [run], more: 0 } })); }
      if (method === 'agent') { chatReads++; return socket.send(JSON.stringify({ id, result: { total: 0, messages: [] } })); }
      if (method === 'tellAgent' || method === 'interruptAgent' || method === 'stopAgent') {
        actions.push(method);
        return socket.send(JSON.stringify({ id, result: { resumed: true } }));
      }
      server.send(frame);
    });
  });
  await page.clock.install();
  await page.reload();
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await agent(page, run.task).click();
  const box = panel(page).getByRole('textbox', { name: 'Tell the agent' });
  await box.fill('Run the tests too');
  run.offline = true;
  await page.clock.fastForward(2100);
  await settles(() => box.isDisabled(), 5000);
  for (const name of ['Steer the agent', 'Interrupt', 'Stop']) assert.ok(await panel(page).getByRole('button', { name, exact: true }).isDisabled());
  await page.keyboard.press('Escape');
  await agent(page, run.task).waitFor();
  await agent(page, run.task).click();
  run.offline = false;
  await page.clock.fastForward(2100);
  await settles(() => box.isEnabled(), 5000);
  assert.equal(await box.inputValue(), 'Run the tests too');
  assert.ok(await panel(page).getByRole('button', { name: 'Interrupt' }).isEnabled());
  // Once finished, 2 s polling stops; sleep/disconnect refreshes only the list (never waking a sleeping transport via chat read),
  // while an actual reconnect to online refreshes both list and chat and re-enables Resume.
  run.state = 'completed'; run.ended = Date.now(); run.offline = false;
  await page.clock.fastForward(2100);
  const resume = panel(page).getByRole('button', { name: 'Send', exact: true });
  await resume.waitFor({ timeout: 5000 });
  assert.ok(await resume.isEnabled());
  const readsWhenFinished = agentReads, chatsWhenFinished = chatReads;
  await page.clock.fastForward(10_000);
  assert.equal(agentReads, readsWhenFinished, 'finished remote agents do not poll every 2 s');
  assert.equal(chatReads, chatsWhenFinished);
  // Idle sleep (disconnected) and disconnect (offline) refresh the list only, not the chat.
  pushConnections('disconnected');
  await settles(async () => agentReads > readsWhenFinished, 5000);
  assert.equal(chatReads, chatsWhenFinished, 'idle sleep must not refetch remote chat');
  run.offline = true;
  pushConnections('offline');
  await settles(() => resume.isDisabled(), 5000);
  assert.equal(chatReads, chatsWhenFinished, 'offline transition must not refetch remote chat');
  // Actual reconnect to online refreshes both list and chat.
  run.offline = false;
  pushConnections('online');
  await settles(() => resume.isEnabled(), 5000);
  await settles(async () => chatReads > chatsWhenFinished, 5000);
  assert.deepEqual(actions, []);
  await resume.click();
  await settles(async () => await box.inputValue() === '', 3000);
  assert.deepEqual(actions, ['tellAgent']);
});

test('Esc in the panel as a sheet goes back from an agent to the list, then closes the sheet, and the run goes on', async () => {
  const page = await open('sheet', NARROW);
  await run(page);
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await agent(page, 'How T3 Code reconnects').click();
  await back(page).waitFor();
  await goesOn(page, 'with an agent open');
  await agent(page, 'How T3 Code reconnects').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 1, 'the sheet is still open');
  // In an agent's box it interrupts that agent, in the sheet as beside the chat.
  await agent(page, 'Draft the release notes').click();
  await page.getByRole('textbox', { name: 'Tell the agent' }).focus();
  await goesOn(page, 'in an agent\'s box');
  await panel(page).getByText('Paused ·').waitFor();
  await back(page).click();
  await goesOn(page, 'on the lists');
  assert.equal(await page.locator('dialog[open]').count(), 0, 'the sheet has closed');
  assert.equal(await focused(page), 'Agents and GitHub');
});

test('⌘F in an agent\'s chat in the panel finds in that chat, with no way on to the memory; one bar is open at a time, Esc closes it before it goes back, and leaving the agent closes it; an agent opened straight from another has the keys, for ⌘F and the menu\'s Find alike', async () => {
  const page = await open('agent-finds');
  await run(page);
  const inPanel = panel(page).getByRole('search', { name: 'Find in chat' }), inChat = page.getByRole('main').getByRole('search', { name: 'Find in chat' });
  const bars = () => page.getByRole('search', { name: 'Find in chat' }).count();
  /** Where the marks are: the part of the page each one is in. */
  const marks = () => page.evaluate(() => [...new Set(['find', 'find-at'].flatMap(name => [...CSS.highlights.get(name) ?? []].map(range => range.startContainer.parentElement?.closest('aside, main')?.tagName ?? '?')))]);
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await agent(page, 'How T3 Code reconnects').click();
  await panel(page).getByText('Sequence numbers are per thread').waitFor();
  await page.keyboard.press('ControlOrMeta+f');
  assert.equal(await focused(page), 'Find in chat');
  await page.keyboard.type('sequence number');
  await inPanel.locator('[aria-live]').getByText(/^1\/\d+$/).waitFor({ timeout: 3000 });
  assert.deepEqual([await bars(), await marks()], [1, ['ASIDE']]);
  // An agent's chat is not the profile's memory: there is nothing under the box, and ⇧⌘F in it does nothing.
  assert.equal(await inPanel.getByRole('button', { name: /Search memory/ }).count(), 0);
  await page.keyboard.press('ControlOrMeta+Shift+f');
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('heading', { name: 'Memory view' }).count(), 0);
  // The main chat's find closes the panel's, and the panel's the main chat's: the marks are the page's, and only one has them.
  await page.getByText('Started two agents.').click();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('sequence number');
  await inChat.locator('[aria-live]').getByText(/^\d+\/\d+$/).waitFor({ timeout: 3000 });
  assert.deepEqual([await bars(), await marks()], [1, ['MAIN']]);
  await panel(page).getByText('Sequence numbers are per thread').click();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('sequence number');
  await inPanel.locator('[aria-live]').getByText(/^1\/\d+$/).waitFor({ timeout: 3000 });
  assert.deepEqual([await bars(), await marks()], [1, ['ASIDE']]);
  // Esc in the bar closes it, and not the agent's chat; the next one goes back to the lists. The run goes on through both.
  await goesOn(page, 'in the panel\'s find bar');
  assert.deepEqual([await bars(), await back(page).count(), await page.evaluate(() => CSS.highlights.size)], [0, 1, 0]);
  await goesOn(page, 'in the agent\'s chat');
  assert.equal(await back(page).count(), 0);
  // Another agent opened, or the way back taken, closes the bar, and its marks go with it.
  await agent(page, 'How T3 Code reconnects').click();
  await panel(page).getByText('Sequence numbers are per thread').waitFor();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('sequence');
  await inPanel.locator('[aria-live]').getByText(/^1\/\d+$/).waitFor({ timeout: 3000 });
  await back(page).click();
  await agent(page, 'Draft the release notes').click();
  await back(page).waitFor();
  assert.deepEqual([await bars(), await page.evaluate(() => CSS.highlights.size)], [0, 0]);
  const previous = panel(page).getByText('Draft release notes for 0.2.0', { exact: false });
  await previous.waitFor();
  // Straight from one agent to another, by the line under the call that started it in the main chat: the way back has the
  // focus again, so ⌘F at once finds in the agent now open, and so does the menu bar's Find while the keys are the panel's.
  await page.getByRole('list', { name: 'The agents it started' }).getByRole('button', { name: /Run the shutdown test on Windows/ }).click();
  await panel(page).getByRole('heading', { name: 'Run the shutdown test on Windows' }).waitFor();
  await panel(page).getByText('ten-second grace', { exact: false }).first().waitFor();
  assert.equal(await previous.count(), 0, 'Switching agents should replace the previous chat');
  assert.equal(await focused(page), 'Back to the lists');
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('grace');
  await inPanel.locator('[aria-live]').getByText(/^[1-9]\d*\/\d+$/).waitFor({ timeout: 3000 });
  assert.deepEqual([await bars(), await marks()], [1, ['ASIDE']]);
  await page.keyboard.press('Escape');
  await inPanel.waitFor({ state: 'detached' });
  const menuFind = () => page.evaluate(() => { dispatchEvent(new CustomEvent('optchat-menu', { detail: 'find' })); });
  await menuFind();
  await inPanel.waitFor({ timeout: 3000 });
  assert.deepEqual([await focused(page), await bars()], ['Find in chat', 1]);
  // From the main chat the menu's Find is the main chat's, and the panel's bar closes.
  await page.getByText('Started two agents.').click();
  await menuFind();
  await inChat.waitFor({ timeout: 3000 });
  assert.equal(await bars(), 1);
  // As a sheet over a narrow chat, Esc in the bar closes the bar, and neither the agent's chat nor the sheet.
  const narrow = await open('agent-finds', NARROW);
  await narrow.getByRole('button', { name: 'Agents and GitHub' }).click();
  await agent(narrow, 'How T3 Code reconnects').click();
  await panel(narrow).getByText('Sequence numbers are per thread').waitFor();
  await narrow.keyboard.press('ControlOrMeta+f');
  await narrow.keyboard.type('sequence');
  await panel(narrow).getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').getByText(/^1\/\d+$/).waitFor({ timeout: 3000 });
  await narrow.keyboard.press('Escape');
  await narrow.waitForTimeout(300);
  assert.deepEqual([await narrow.getByRole('search', { name: 'Find in chat' }).count(), await back(narrow).count(), await narrow.locator('dialog[open]').count()], [0, 1, 1]);
});

test('with the panel closed the agents a call started are under it, and over the composer while they work: a line opens one, the line over the composer opens the list, and each keeps up', async () => {
  const page = await open('inline'), profile = join(home, 'profiles', 'inline');
  const started = page.getByRole('list', { name: 'The agents it started' }), working = page.getByRole('button', { name: /agents? working/ });
  // The main agent at work holds the profile, so its agents are at work; its status line counts them, and that is when the
  // line over the composer is there.
  await run(page);
  await working.filter({ hasText: '2 agents working' }).waitFor();
  // The reply that started them is folded, and while one of them works they are under it. A line opens that agent's chat.
  await started.getByRole('button', { name: /Run the shutdown test on Windows/ }).click();
  await panel(page).getByRole('heading', { name: 'Run the shutdown test on Windows' }).waitFor();
  assert.equal(await working.count(), 0, 'the panel says it: no line over the composer while it is open');
  await page.getByRole('button', { name: 'Close the panel' }).click();
  await working.waitFor();
  // Read again every two seconds with the panel closed: an agent that ends is seen to end.
  writeRun(profile, { id: 'a41f09c2', title: 'Run the shutdown test on Windows', state: 'completed', started: Date.now() - 60_000, ended: Date.now(), report: 'Green on Windows.' });
  await working.filter({ hasText: '1 agent working' }).waitFor({ timeout: 5000 });
  // Both that call started have ended, so they are folded away with its work, and there when it is opened.
  assert.equal(await started.count(), 0);
  await page.getByRole('button', { name: /Worked for/ }).nth(1).click();
  await started.getByRole('button', { name: /completed Run the shutdown test on Windows.*Green on Windows\./ }).waitFor();
  // The line over the composer opens the list, and is the chat's like the rest of it: Esc there stops the run.
  await working.focus();
  await stops(page, 'on the line over the composer');
  await working.click();
  await agent(page, 'Draft the release notes').waitFor();
  assert.equal(await working.count(), 0);
  // On a narrow page the list is a sheet, and closing it gives the focus to the panel's button: the line that opened it is gone.
  const narrow = await open('inline', NARROW);
  await run(narrow);
  await narrow.getByRole('button', { name: /agents? working/ }).click();
  await agent(narrow, 'Draft the release notes').waitFor();
  await narrow.keyboard.press('Escape');
  assert.equal(await narrow.locator('dialog[open]').count(), 0, 'the sheet has closed');
  assert.equal(await focused(narrow), 'Agents and GitHub');
});

test('dragging conversations adds only zoom references; badges open the right chat and never follow a reused window', async () => {
  const page = await open('drag-runs'), box = page.getByRole('textbox', { name: 'Message' }), main = page.getByRole('main');
  page.setDefaultTimeout(6000);
  const windows = page.getByRole('navigation', { name: 'Windows' }), home = windows.getByRole('button', { name: 'Main chat' });
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  await box.fill('Investigate the alert; delegate it');
  await box.press('Enter');
  await main.getByRole('button', { name: 'Agents', exact: true }).click();
  const mine = page.getByRole('complementary', { name: 'Agents', exact: true });
  await mine.getByRole('button', { name: /Read the alert rule/ }).dragTo(box);
  assert.equal(await value(box), 'agent zoom("8e5b3f91") ');
  await box.getByText('Read the alert rule').click();
  await mine.getByRole('heading', { name: 'Read the alert rule' }).waitFor();
  await home.click();
  assert.equal(await home.getAttribute('draggable'), 'false');
  await box.fill('Compare');
  const row = windows.getByRole('button', { name: /Investigate the alert/ });
  await row.dragTo(box);
  assert.equal(await value(box), 'Compare window zoom("w1") ');
  await box.press('ControlOrMeta+z');
  assert.equal(await value(box), 'Compare');
  await box.press('ControlOrMeta+Shift+z');
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await agent(page, 'Find the failing CI run').dragTo(box);
  assert.equal(await value(box), 'Compare window zoom("w1") agent zoom("7be2d1a0") ');
  await box.press('Enter');
  const sent = main.locator('.bg-message').filter({ hasText: 'Compare' });
  await sent.getByText('Find the failing CI run').click();
  await panel(page).getByRole('heading', { name: 'Find the failing CI run' }).waitFor();
  await sent.getByText('Investigate the alert; delegate it').click();
  await main.getByRole('heading', { name: /Investigate the alert/ }).waitFor();
  assert.equal(await value(box), 'agent zoom("8e5b3f91") ');
  await main.getByRole('button', { name: 'Complete', exact: true }).click();
  await windows.getByRole('button', { name: /^Completed 1$/ }).click();
  await row.click();
  await box.fill('Different conversation');
  await box.press('Enter');
  await main.getByRole('button', { name: 'Complete', exact: true }).waitFor();
  await home.click();
  assert.equal(await sent.locator('button[disabled]').getAttribute('data-reference'), 'window zoom("w1")');
  // A second connected window can refer to the first one before it has even started a Pi.
  await windows.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  await windows.getByRole('button', { name: /Different conversation/ }).dragTo(box);
  assert.equal(await value(box), 'window zoom("w2") ');
  await box.getByText('Different conversation').click();
  await main.getByRole('heading', { name: 'Different conversation' }).waitFor();
  await page.context().close();
});

test('a connected window has its own agents: the line over the composer, the lines under its call and its reports open them in its panel, which lists them alone and no GitHub; the main chat keeps its own', async () => {
  const page = await open('window-agents'), mine = page.getByLabel('Agents', { exact: true }).last();
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  await page.getByRole('textbox', { name: 'Message' }).fill('Find out why the alert fires; delegate it');
  await page.keyboard.press('Enter');
  // Its agents run in the main chat's Pi, whose status line counts none of them: the window's own list says one is at work.
  const working = page.getByRole('button', { name: /agents? working/ }), started = page.getByRole('list', { name: 'The agents it started' });
  await working.filter({ hasText: '1 agent working' }).filter({ hasText: 'Find what runs at 02:00' }).waitFor({ timeout: 10_000 });
  await started.getByRole('button', { name: /Find what runs at 02:00/ }).waitFor();
  assert.equal(await started.getByRole('button', { name: /Read the alert rule/ }).count(), 1);
  // A report names the agent it is from, which opens in the window's panel; only the window's agent resumes it.
  await page.getByRole('button', { name: 'Read the alert rule', exact: true }).click();
  await mine.getByRole('heading', { name: 'Read the alert rule' }).waitFor();
  await mine.getByText('This window\'s agent started this agent, so only it can resume it.').waitFor();
  assert.equal(await working.count(), 0, 'the panel says it: no line over the composer while it is open');
  // ⌘F finds in its chat, and Esc closes the bar, then goes back to the list.
  await mine.getByRole('button', { name: /Worked for/ }).waitFor();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('5xx');
  await mine.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').getByText(/^1\/\d+$/).waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await back(page).waitFor({ state: 'detached' });
  // The list is the window's agents and theirs alone: none of the main chat's, and nothing it named on GitHub.
  for (const title of ['Find what runs at 02:00', 'Pull last night\'s 02:00 logs', 'Read the alert rule']) await mine.getByRole('button', { name: title }).waitFor();
  assert.deepEqual([await mine.getByText('Draft the release notes').count(), await mine.getByText(/GitHub/).count()], [0, 0]);
  // The main chat has its own panel, closed as it was, with its own agents; the window's is open again when it is shown again.
  const windows = page.getByRole('navigation', { name: 'Windows' });
  await windows.getByText('Main chat', { exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Agents and GitHub' }).getAttribute('aria-pressed'), 'false');
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await agent(page, 'Draft the release notes').waitFor();
  await windows.getByText('Find out why the alert fires; delegate it').click();
  await mine.getByRole('button', { name: 'Read the alert rule' }).waitFor();
  assert.equal(await mine.getByText('Draft the release notes').count(), 0);
});

test('a connected window\'s next conversation has a panel of its own: an agent left open in the one before it is not there', async () => {
  const page = await open('window-conversations'), mine = page.getByLabel('Agents', { exact: true }).last(), main = page.getByRole('main');
  const windows = page.getByRole('navigation', { name: 'Windows' }), button = main.getByRole('button', { name: 'Agents', exact: true });
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  await page.getByRole('textbox', { name: 'Message' }).fill('Find out why the alert fires; delegate it');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Read the alert rule', exact: true }).click();
  await mine.getByRole('heading', { name: 'Read the alert rule' }).waitFor();
  // Completed, the main chat is shown; the window, on its shelf, still has that conversation, and its panel as it was left.
  await main.getByRole('button', { name: 'Complete', exact: true }).click();
  const shelf = windows.getByRole('button', { name: /^Completed \d+$/ });
  await shelf.click();
  await windows.getByText('Find out why the alert fires; delegate it').click();
  await main.getByText('Completed', { exact: true }).waitFor();
  await mine.getByRole('heading', { name: 'Read the alert rule' }).waitFor();
  // The next message begins another conversation, a run of its own with no agents yet: its panel is closed, and opened it has none.
  await page.getByRole('textbox', { name: 'Message' }).fill('Something else now');
  await page.keyboard.press('Enter');
  await main.getByRole('button', { name: 'Complete', exact: true }).waitFor();
  await button.and(page.locator('[aria-pressed=false]')).waitFor();
  assert.equal(await page.locator('aside[aria-label="Agents"]').count(), 0);
  await button.click();
  await mine.getByText('Nothing yet. The agents this window starts are listed here.').waitFor();
  assert.deepEqual([await mine.getByRole('heading', { name: 'Read the alert rule' }).count(), await mine.getByRole('button', { name: /Read the alert rule/ }).count()], [0, 0]);
});

test('a handoff the main chat\'s Pi writes in the background is on the window\'s line and the sidebar\'s Handing off shelf, mid-turn too, until it is done', async () => {
  const page = await open('handoff'), line = page.getByRole('main').getByRole('button', { name: /Window “Find out why/ });
  const windows = page.getByRole('navigation', { name: 'Windows' }), shelf = windows.getByRole('button', { name: /^Handing off \d+$/ }), row = windows.getByRole('listitem').filter({ hasText: 'Find out why' });
  // No Pi has the profile yet: none writes it, and nothing says one does.
  await line.getByText('“Find out why').waitFor();
  assert.equal(await shelf.count(), 0);
  // The app has nothing of the window, which went with the last start: its record is the word, while the main agent works on something else.
  await run(page);
  await row.waitFor();
  await windows.getByRole('button', { name: 'Handing off 1' }).waitFor();
  await line.getByText('Handing off').waitFor();
  // A row with no window: nothing to pick in it.
  assert.equal(await row.getByRole('button').count(), 0);
  // Read every two seconds until it is in the main chat.
  writeRun(handoff, { id: '9b2e4f17', task: 'Find out why.', state: 'interrupted', started: 0, ended: 1, connected: true, handoff: { reason: 'owner-stopped', delivered: true } });
  await shelf.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await row.count(), 0);
  assert.equal(await line.getByText('Handing off').count(), 0);
});

test('a handoff that begins while a connected window is shown is looked for by its owner, a Pi in a terminal here', async () => {
  const profile = join(home, 'profiles', 'handoff-later'), unlock = await lockProfile(profile, describeOwner({ profile: 'handoff-later', pid: process.pid, host: 'a-terminal', cwd: home }));
  try {
    const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
    await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['handoff-later'], profile: 'handoff-later', selected: {} }));
    await context.addInitScript(dismissed => localStorage.setItem('optchat-app-cut-off', dismissed), JSON.stringify(Object.fromEntries(readdirSync(join(home, 'profiles')).map(name => [name, Number.MAX_SAFE_INTEGER]))));
    const page = await context.newPage(), windows = page.getByRole('navigation', { name: 'Windows' });
    await page.goto(server.page);
    await page.getByRole('button', { name: 'New window' }).click();
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();
    await page.getByRole('textbox', { name: 'Message' }).fill('hello there');
    await page.keyboard.press('Enter');
    await windows.getByText('hello there').waitFor();
    assert.equal(await windows.getByRole('button', { name: /^Handing off \d+$/ }).count(), 0);
    handing(profile, Date.now());
    await windows.getByRole('button', { name: 'Handing off 1' }).waitFor({ timeout: 5000 });
    await windows.getByRole('listitem').filter({ hasText: 'Find out why' }).waitFor();
  } finally { await unlock(); }
});

test('with a Pi in a terminal on the chat, which tells the app nothing, its agents are read every two seconds with the panel closed', async () => {
  const profile = join(home, 'profiles', 'held'), unlock = await lockProfile(profile, describeOwner({ profile: 'held', pid: process.pid, host: 'a-terminal', cwd: home }));
  try {
    const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
    await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['held'], profile: 'held', selected: {} }));
    const page = await context.newPage(), started = page.getByRole('list', { name: 'The agents it started' });
    await page.goto(server.page);
    await started.getByRole('button', { name: /Run the shutdown test on Windows/ }).waitFor();
    writeRun(profile, { id: 'a41f09c2', title: 'Run the shutdown test on Windows', state: 'completed', started: Date.now() - 60_000, ended: Date.now(), report: 'Green.' });
    await started.waitFor({ state: 'detached', timeout: 5000 });
  } finally { await unlock(); }
});

test('Esc in the memory view does nothing to the run; in the composer under it, it stops it', async () => {
  const page = await open('memory');
  await run(page);
  await page.getByRole('radiogroup', { name: 'What the page shows' }).getByText('Memory').click();
  await page.getByRole('heading', { name: 'Memory view' }).waitFor();
  await goesOn(page, 'with the memory view just shown');
  await page.locator('[data-line]').first().click();
  await goesOn(page, 'on a line of it');
  await lose(page);
  await goesOn(page, 'with the focus lost');
  // Its search: Esc ends one, and with none on does nothing, in the box as anywhere in the view.
  const found = page.getByRole('region', { name: 'Messages found' });
  await page.keyboard.press('ControlOrMeta+f');
  assert.equal(await focused(page), 'Search the memory');
  await goesOn(page, 'in the search box, with nothing in it');
  await page.keyboard.type('message 1');
  await found.waitFor();
  await goesOn(page, 'with a search on');
  assert.equal(await found.count(), 0, 'the search has ended');
  assert.equal(await focused(page), 'Search the memory');
  await goesOn(page, 'in the search box again');
  await page.getByRole('textbox', { name: 'Message' }).focus();
  await stops(page, 'in the composer');
});

for (const [where, viewport] of [['beside the chat', WIDE], ['as a sheet', NARROW]] as const) test(`the focus stays in the panel ${where}: after Show more, after an agent is opened, and after the way back`, async () => {
  const page = await open('rows', viewport), inside = () => page.evaluate(() => document.activeElement?.closest('[aria-label="Agents and GitHub"]:not(button)') !== null);
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  // The last of them are shown, and the button that showed them is gone.
  await page.getByRole('button', { name: /^Show \d more$/ }).click();
  await agent(page, 'An older agent 5').waitFor();
  assert.equal(await inside(), true, 'after Show more');
  assert.match(await focused(page), /^An older agent/, 'on a row that was shown');
  await agent(page, 'How T3 Code reconnects').click();
  await back(page).waitFor();
  assert.equal(await focused(page), 'Back to the lists');
  await back(page).click();
  await agent(page, 'How T3 Code reconnects').waitFor();
  assert.match(await focused(page), /^.*How T3 Code reconnects/);
  assert.equal(await inside(), true, 'after the way back');
});

test('a menu that lies over the page takes Esc and gives the focus back to its button, and the run goes on', async () => {
  const page = await open('menus');
  await run(page);
  // The profiles, with the arrows through them.
  await page.getByRole('button', { name: 'Open a profile' }).click();
  await page.getByRole('listbox', { name: 'Profiles' }).waitFor();
  assert.equal(await focused(page), 'menus');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'mute'); // The next profile by name.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(page), 'memory');
  await goesOn(page, 'in the profile menu');
  assert.equal(await page.getByRole('listbox', { name: 'Profiles' }).count(), 0);
  assert.equal(await focused(page), 'Open a profile');
  // The models: a click on a row leaves the focus with the page.
  await page.getByRole('button', { name: 'Model' }).click();
  await page.getByRole('option', { name: 'Claude Sonnet 5.5' }).click();
  await page.getByRole('button', { name: 'Model' }).getByText('Claude Sonnet 5.5').waitFor();
  await goesOn(page, 'in the model list');
  assert.equal(await page.getByRole('dialog', { name: 'Model' }).count(), 0);
  assert.equal(await focused(page), 'Model');
  // The key is the list's alone, wherever the focus went: in the box under an agent's chat it does not interrupt the agent.
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await agent(page, 'Draft the release notes').click();
  await page.getByRole('button', { name: 'Model' }).click();
  await page.getByRole('textbox', { name: 'Tell the agent' }).focus();
  await goesOn(page, 'in the model list, with the focus in an agent\'s box');
  assert.equal(await page.getByRole('dialog', { name: 'Model' }).count(), 0);
  assert.equal(await panel(page).getByText('Working ·').count(), 1, 'the agent works on');
  assert.equal(await back(page).count(), 1, 'its chat is still open');
});

test('the empty connected window changes machine and folder without losing the draft; the first message locks both', async t => {
  const profile = 'destinations', control = await connect(server.url);
  t.after(async () => { await control.request('removeMachine', { id: 'lab' }); control.close(); });
  await control.request('addMachine', { id: 'lab', host: 'lab', profiles: [profile], cwd: '~/projects' });
  const page = await open(profile);
  // Exercise real open/close and local directory reads. Only the remote model list would need SSH.
  await page.routeWebSocket('**/*', socket => {
    const server = socket.connectToServer();
    socket.onMessage(frame => {
      const { id, method, params } = JSON.parse(String(frame));
      if (method === 'models' && params.window.startsWith(`${profile}/w-`)) socket.send(JSON.stringify({ id, result: { models: [] } }));
      else server.send(frame);
    });
  });
  await page.reload();
  await page.getByRole('button', { name: 'New window' }).click();
  const box = page.getByRole('textbox', { name: 'Message' }), menu = page.getByRole('dialog', { name: 'Change destination' });
  const machine = page.getByRole('button', { name: /^Change machine:/ });
  const folder = page.getByRole('button', { name: /^Change folder:/ });
  await folder.getByText(home, { exact: true }).waitFor();
  await box.fill('Check the project');
  await give(page, 'paste', [{ name: 'chart.png', type: 'image/png', data: png(64, [220, 60, 60]) }]);
  const image = page.getByRole('button', { name: 'Remove the image' });
  await image.waitFor();
  await machine.click();
  await menu.getByRole('button', { name: /^lab/ }).click();
  await folder.getByText('~/projects', { exact: true }).waitFor();
  assert.equal(await value(box), 'Check the project');
  await machine.click();
  await menu.getByRole('button', { name: /^This (Mac|computer)/ }).click();
  await folder.getByText(home, { exact: true }).click();
  await menu.getByRole('textbox', { name: 'Folder path' }).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await folder.evaluate(button => button === document.activeElement));
  await folder.click();
  await menu.getByRole('button', { name: 'profiles', exact: true }).click();
  await menu.getByRole('button', { name: 'Open here' }).click();
  await folder.getByText(join(home, 'profiles'), { exact: true }).waitFor();
  assert.equal(await value(box), 'Check the project');
  assert.ok(await image.isVisible());
  await box.press('Enter');
  await page.getByText('Check the project', { exact: true }).first().waitFor();
  assert.equal(await machine.count() + await folder.count(), 0);
  const windows = (await control.request('windows', {})).windows.filter(w => w.profile === profile && w.role === 'connected');
  assert.deepEqual(windows.map(w => w.cwd), [join(home, 'profiles')]);
});

test('the window picker owns Esc; a remote window queues only prompts offline and recovers missed messages and records', async () => {
  const page = await open('remote-window'), choose = page.getByRole('button', { name: 'Choose where to open a window' });
  assert.equal(await choose.count(), 0);
  const lab = await remotePage(page, 'remote-window');
  await run(page);
  await choose.click();
  const menu = page.getByRole('dialog', { name: 'New connected window' });
  await menu.waitFor();
  assert.equal(await menu.getByText('private').count(), 0);
  await goesOn(page, 'in the window picker');
  assert.equal(await choose.evaluate(button => document.activeElement === button), true);
  await choose.click();
  await menu.getByRole('button', { name: 'Choose folder on lab' }).click();
  const docs = menu.getByRole('button', { name: 'docs' });
  await docs.waitFor();
  await page.keyboard.press('ArrowDown');
  assert.equal(await docs.evaluate(item => item === document.activeElement), true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await menu.getByRole('button', { name: 'Open here' }).click();
  await page.getByTitle('lab · /home/dev/workspace/optchat-app').waitFor();
  const sidebar = page.getByRole('navigation', { name: 'Windows' });
  await sidebar.getByTitle('On lab').waitFor();
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('Check the build');
  await box.press('Enter');
  await page.getByText('The build is healthy.', { exact: false }).waitFor();
  await sidebar.getByText('Main chat', { exact: true }).click();
  const line = page.getByRole('main').getByRole('button', { name: /Check the Linux build/ });
  await line.getByText('lab', { exact: true }).waitFor();
  const notice = page.getByText(BUILD_WINDOW, { exact: true });
  assert.equal(await notice.count(), 0);
  await page.getByRole('button', { name: 'What the main chat was told' }).click();
  await notice.waitFor();
  await line.click();
  await page.getByRole('heading', { name: 'Check the Linux build' }).waitFor();
  lab.disconnect('running');
  await page.getByText('lab is offline').waitFor();
  await sidebar.getByTitle('lab is offline').waitFor();
  assert.equal(await sidebar.getByRole('button', { name: /Check the Linux build/ }).getByRole('img', { name: 'Working' }).count(), 0);
  assert.ok(await page.getByRole('main').getByRole('button', { name: 'Complete' }).isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Model', exact: true }).isDisabled());
  await box.fill('/complete');
  await box.press('Enter');
  assert.equal(await value(box), '/complete');
  await box.fill('Run the tests');
  await box.press('Enter');
  const queue = page.getByLabel('Messages waiting for the agent');
  await queue.getByText('Queued until reconnect').waitFor();
  assert.equal(await queue.getByText('Send now').count(), 0);
  await queue.getByRole('button', { name: 'Edit queued message' }).click();
  await page.getByText('Editing queued message').waitFor();
  await box.fill('Run the full suite');
  await box.press('Enter');
  await queue.getByText('Run the full suite').waitFor();
  const row = sidebar.getByText('Check the Linux build', { exact: true });
  const forget = page.getByRole('button', { name: 'Forget window' }), question = page.getByRole('dialog', { name: 'Forget window' });
  const confirm = question.getByRole('button', { name: 'Forget window' });
  await row.hover();
  await forget.click();
  assert.ok(await confirm.isDisabled());
  await page.keyboard.press('Escape');
  await question.waitFor({ state: 'hidden' });
  await queue.getByText('Run the full suite').waitFor();
  await page.getByText('lab is offline').click();
  const card = page.getByRole('listitem', { name: 'lab' });
  await card.getByText('Offline', { exact: true }).waitFor();
  assert.equal(await focused(page), 'Check lab');
  lab.reconnect();
  await card.getByText('Connected', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByText('The full suite passed.').waitFor();
  await page.getByText('2 summaries to write').waitFor();
  assert.equal(await queue.count(), 0);
  lab.disconnect();
  await row.hover();
  await forget.click();
  await question.getByText(/won’t stop Pi on lab/).waitFor();
  await confirm.click();
  await row.waitFor({ state: 'detached' });
  await choose.click();
  await page.keyboard.press('ControlOrMeta+Shift+o');
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  assert.equal(await menu.count(), 0);
  await choose.click();
  await menu.getByRole('button', { name: 'Manage machines…' }).click();
  await page.getByRole('tab', { name: 'Machines', selected: true }).waitFor();
});

test('the windows over a narrow chat are open for one pick: a window picked, a new one and Esc close them, and that Esc does nothing else', async () => {
  const page = await open('windows', NARROW), over = page.getByRole('button', { name: 'Close the sidebar' }), beside = page.getByRole('navigation', { name: 'Windows' });
  const closes = async (how: string, act: () => Promise<unknown>) => {
    await page.keyboard.press('ControlOrMeta+b');
    await over.waitFor();
    await act();
    await over.waitFor({ state: 'detached', timeout: 3000 }).catch(() => assert.fail(`${how} left the windows open over the chat.`));
  };
  await closes('Picking the window in front', () => beside.getByText('Main chat').click());
  await run(page);
  await closes('Esc', () => goesOn(page, 'over the windows'));
  assert.equal(await focused(page), 'Toggle the sidebar');
  // With the model list open under them, a press closes one of the two, and the next the other.
  const models = page.getByRole('dialog', { name: 'Model' });
  await page.getByRole('button', { name: 'Model' }).click();
  await models.waitFor();
  await page.keyboard.press('ControlOrMeta+b');
  await over.waitFor();
  await goesOn(page, 'with the model list and the windows open');
  assert.equal(await models.count() + await over.count(), 1, 'one Esc closed one of the two');
  await goesOn(page, 'with one of the two still open');
  assert.equal(await models.count() + await over.count(), 0);
  // A search of the memory under them keeps what it found.
  const found = page.getByRole('region', { name: 'Messages found' });
  await page.getByRole('radiogroup', { name: 'What the page shows' }).getByText('Memory').click();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('message 1');
  await found.waitFor();
  await closes('Esc over a search', () => goesOn(page, 'over the windows, with a search under them'));
  assert.equal(await found.count(), 1, 'the search under the windows is still on');
  // A new window is the one in front, and the keys are in its box.
  await closes('A new window', () => page.getByRole('button', { name: 'New window' }).click());
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  assert.equal(await focused(page), 'Message');
  // Left open and the page made wide, they stand beside the chat; made narrow again, they are not over it.
  await page.keyboard.press('ControlOrMeta+b');
  await over.waitFor();
  await page.setViewportSize(WIDE);
  await page.waitForTimeout(300);
  assert.equal(await beside.count(), 1);
  await page.setViewportSize(NARROW);
  await page.waitForTimeout(300);
  assert.equal(await beside.count(), 0, 'a window made narrow has the windows closed');
  await page.setViewportSize(WIDE);
  await beside.waitFor({ timeout: 3000 }).catch(() => assert.fail('The windows did not come back beside the chat in a wide window.'));
});

test('Complete queues on double-click, the menu cancels, and a deliberate second click interrupts', async () => {
  const page = await open('queue-complete', WIDE, 'no-preference'), row = page.locator('nav li[data-row]'), main = page.getByRole('main');
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  await run(page);
  await row.getByRole('button').first().focus();
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'Complete');
  await row.getByRole('button', { name: 'Complete', exact: true }).dblclick();
  const clock = row.getByRole('button', { name: 'Queued — Stop now and complete' });
  await page.mouse.move(0, 0);
  await clock.waitFor();
  await main.getByText('Queued', { exact: true }).waitFor();
  for (const target of [clock, row]) {
    await target.click({ button: 'right' });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.menuCompletion), await row.getAttribute('data-row'));
    assert.ok(await clock.isVisible(), 'opening the context menu must not cancel');
  }
  await page.getByRole('button', { name: 'Toggle the sidebar' }).click();
  await main.getByRole('button', { name: 'Queued — Stop now and complete' }).click({ button: 'right' });
  await page.evaluate(type => dispatchEvent(new CustomEvent(type, { detail: { window: document.documentElement.dataset.menuCompletion, action: 'cancelCompletion' } })), ROW_EVENT);
  await page.getByRole('button', { name: 'Toggle the sidebar' }).click();
  await main.getByRole('button', { name: 'Complete', exact: true }).focus();
  await page.keyboard.down('Enter');
  await clock.waitFor();
  await page.keyboard.down('Enter'); // Auto-repeat isn't a second press.
  await page.keyboard.up('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await main.getByText('Stop now', { exact: true }).waitFor();
  await clock.hover();
  await clock.click();
  await page.getByRole('button', { name: /^Completed 1$/ }).waitFor();
  assert.equal(await row.count(), 0, 'the completed row is on the closed shelf');
  await page.context().close();
});

test('Complete moves a connected window\'s row to the shelf of those being handed off, and then to the closed shelf of those handed off, and the main chat is shown from the moment it begins', async () => {
  const page = await open('finish'), sidebar = page.getByRole('navigation', { name: 'Windows' }), box = page.getByRole('textbox', { name: 'Message' });
  const shelf = (name: string) => sidebar.getByRole('button', { name: new RegExp(`^${name} \\d+$`) });
  /** The buttons at the end of a row, which show with the pointer on it. */
  const offered = async (row: Locator) => { await row.hover(); return row.getByRole('button', { name: /^(Complete|Close window)$/ }).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))); };
  const shown = () => sidebar.locator('[aria-current]').innerText();
  const remove = (row: Locator) => row.evaluate((row, type) => dispatchEvent(new CustomEvent(type, { detail: { window: row.getAttribute('data-row'), action: 'remove' } })), ROW_EVENT);
  const begin = async (text: string) => {
    await page.getByRole('button', { name: 'New window' }).click();
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();
    await box.fill(text);
    await page.keyboard.press('Enter');
    await page.getByRole('main').getByRole('button', { name: 'Complete' }).waitFor(); // In the window's top row, once it has said something.
  };
  await begin('hello there');
  const done = sidebar.locator('li[data-row]').filter({ hasNotText: 'hold' });
  await begin('hello there, and hold Complete'); // Its Pi never answers Complete.
  const hung = sidebar.locator('li[data-row]').filter({ hasText: 'hold Complete' });
  assert.deepEqual(await offered(done), ['Complete'], 'an open conversation is completed, not closed');
  // Completed from its row while another window is shown, it goes on the shelf, turning; the one shown stays.
  await done.getByRole('button').first().click();
  await hung.hover();
  await hung.getByRole('button', { name: 'Complete', exact: true }).click();
  await shelf('Handing off').waitFor();
  assert.equal(await shelf('Handing off').getAttribute('aria-expanded'), 'true', 'open while something is handed off');
  assert.equal(await hung.getByLabel('Working').count(), 1);
  assert.deepEqual(await offered(hung), [], 'nothing to click on a handoff under way');
  assert.equal((await shown()).trim(), 'hello there', 'the window you are in stays');
  // Shown again, its top row says so and offers nothing, and Complete typed in it again is no error.
  await hung.getByRole('button').first().click();
  await page.getByRole('main').getByRole('button', { name: 'Handing off…' }).waitFor();
  assert.equal(await page.getByRole('main').getByRole('button', { name: 'Handing off…' }).isDisabled(), true);
  await box.fill('/complete');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  // Complete typed in the window you are in shows the main chat at once, and once the handoff is in, the window is on the
  // shelf of those handed off, closed, which shows only its count.
  await done.getByRole('button').first().click();
  await box.fill('/complete');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('nav [aria-current]')?.textContent?.includes('Main chat'), undefined, { timeout: 3000 });
  await shelf('Completed').waitFor();
  assert.equal(await shelf('Completed').getAttribute('aria-expanded'), 'false', 'closed until opened');
  assert.equal(await done.count(), 0);
  // ⌥ and a digit pick the rows in sight, top to bottom: the main chat, then the handoff under way.
  await page.keyboard.press('Alt+2');
  await page.waitForFunction(() => document.querySelector('nav [aria-current]')?.textContent?.includes('hold Complete'), undefined, { timeout: 3000 });
  await shelf('Completed').click();
  assert.equal(await done.getByLabel('Completed').count(), 1);
  assert.deepEqual(await offered(done), [], 'what is handed off stays, with nothing to click');
  // Closed again, it still shows the window you are in.
  await done.getByRole('button').first().click();
  await shelf('Completed').click();
  assert.equal(await done.count(), 1, 'the window shown never leaves the sidebar');
  // The desktop app's right click offers Rename and Remove on the row the page says it was on: a connected one, never the main chat.
  const menuRow = () => page.evaluate(() => document.documentElement.dataset.menuRow);
  await done.click({ button: 'right' });
  assert.equal(await menuRow(), await done.getAttribute('data-row'));
  await sidebar.getByRole('listitem').first().click({ button: 'right' });
  assert.equal(await menuRow(), undefined);
  await page.keyboard.press('Escape');
  // Its Remove, on either shelf: a Pi that never answers Complete is let go, and the Complete that failed for it says nothing.
  await remove(done);
  await done.waitFor({ state: 'detached' });
  assert.equal(await shelf('Completed').count(), 0, 'an empty shelf is not shown');
  await remove(hung);
  await hung.waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('alert').count(), 0, 'no error for the Complete asked again, nor the one the close ended');
});

test('the sidebar and header dim while a title is generated, including a regeneration from the desktop menu', async () => {
  const file = join(createProfile(home, 'titles'), 'window-title');
  writeFileSync(file, '');
  const page = await open('titles'), row = page.locator('li[data-row]'), heading = page.locator('main > header h1');
  const visible = async (title: string, busy: boolean) => {
    const label = row.getByText(title, { exact: true });
    await label.waitFor();
    assert.equal(await heading.innerText(), title);
    for (const target of [label, heading]) assert.equal(await target.evaluate(el => getComputedStyle(el).opacity), busy ? '0.55' : '1');
    await row.dispatchEvent('contextmenu');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.menuTitle), busy ? 'busy' : 'ready');
  };
  await page.getByRole('button', { name: 'New window' }).click();
  await row.dispatchEvent('contextmenu');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.menuTitle), undefined);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.pressSequentially('/');
  await page.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: '/skill:sol-loop' }).waitFor();
  await row.dispatchEvent('contextmenu');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.menuTitle), undefined, 'looking up commands starts Pi but not the conversation');
  await page.keyboard.press('Escape');
  await box.fill('What changed in the latest release?');
  await page.keyboard.press('Enter');
  await row.locator('.opacity-55').waitFor();
  await visible('What changed in the latest release?', true);
  writeFileSync(file, 'Release notes');
  await visible('Release notes', false);
  writeFileSync(file, '');
  await row.evaluate((row, type) => dispatchEvent(new CustomEvent(type, { detail: { window: row.getAttribute('data-row'), action: 'regenerate' } })), ROW_EVENT);
  await row.locator('.opacity-55').waitFor();
  await visible('Release notes', true);
  writeFileSync(file, 'Desktop release highlights');
  await visible('Desktop release highlights', false);
  await page.context().close();
});

test('a connected window is renamed in place from its row or its title: Enter keeps the name, Esc what it was and the run goes on, and an empty name gives back the automatic one; the main chat keeps its own', async () => {
  const page = await open('renames'), windows = page.getByRole('navigation', { name: 'Windows' }), row = windows.getByRole('listitem').nth(1);
  const box = page.getByRole('textbox', { name: 'Window name' }), heading = page.locator('main > header h1');
  const called = async () => [await row.innerText(), await heading.innerText()];
  await windows.getByText('Main chat').dblclick();
  assert.equal(await box.count(), 0, 'the main chat cannot be renamed');
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  await page.getByRole('textbox', { name: 'Message' }).fill('hello there');
  await page.keyboard.press('Enter');
  await row.getByText('hello there').waitFor();
  await row.getByText('hello there').dblclick();
  assert.equal(await focused(page), 'Window name');
  await page.keyboard.press('ControlOrMeta+b'); // The app's shortcuts are not the box's.
  await page.keyboard.type('Release notes');
  await page.keyboard.press('Enter');
  await row.getByText('Release notes').waitFor();
  assert.deepEqual(await called(), ['Release notes', 'Release notes']);
  // Esc in the box is the box's: the name stays and the window's run goes on.
  await run(page);
  await heading.dblclick();
  await page.keyboard.type('Something else');
  await goesOn(page, 'in the box a window is renamed in');
  assert.deepEqual(await called(), ['Release notes', 'Release notes']);
  await stops(page, 'once the box is gone');
  // From the keyboard, F2 on the row.
  await row.getByRole('button', { name: 'Release notes' }).focus();
  await page.keyboard.press('F2');
  await clear(box);
  await page.keyboard.press('Enter');
  await row.getByText('hello there').waitFor();
  assert.deepEqual(await called(), ['hello there', 'hello there']);
  // Over a narrow chat, the desktop app's Rename (its event, as the shell sends it): Esc is the box's before it closes the windows.
  const narrow = await open('renames', NARROW), over = narrow.getByRole('button', { name: 'Close the sidebar' });
  await narrow.keyboard.press('ControlOrMeta+b');
  await over.waitFor();
  const id = await narrow.getByRole('navigation', { name: 'Windows' }).getByRole('listitem').nth(1).getAttribute('data-row') ?? '';
  await narrow.evaluate(([event, window]) => dispatchEvent(new CustomEvent(event, { detail: { window, action: 'rename' } })), [ROW_EVENT, id]);
  await narrow.getByRole('textbox', { name: 'Window name' }).fill('Not kept');
  await narrow.keyboard.press('Escape');
  assert.equal(await over.count(), 1, 'the windows are still open');
  assert.equal(await narrow.getByRole('navigation', { name: 'Windows' }).getByText('hello there').count(), 1);
});

test('scrolling up releases the chat from its end as a reply grows, and scrolling back resumes following', async t => {
  const page = await open('scroll', WIDE, 'no-preference');
  t.after(() => page.context().close());
  await page.getByText('message 31', { exact: true }).waitFor();
  const chat = page.locator('main .overflow-y-auto').first();
  await chat.hover();
  // Grow the last reply between wheel events, as when another line of Markdown appears.
  const grow = () => page.getByText('message 31', { exact: true }).evaluate(async reply => {
    reply.style.paddingBottom = `${parseFloat(getComputedStyle(reply).paddingBottom) + 32}px`;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const gap = () => chat.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  await page.mouse.wheel(0, -24);
  await page.waitForFunction(el => el.scrollHeight - el.clientHeight - el.scrollTop > 0, await chat.elementHandle());
  const top = await chat.evaluate(el => el.scrollTop);
  await grow();
  assert.equal(await chat.evaluate(el => el.scrollTop), top, 'the first movement was undone');
  await page.mouse.wheel(0, -640);
  await page.waitForFunction(el => el.scrollHeight - el.clientHeight - el.scrollTop > 600, await chat.elementHandle());
  await page.mouse.wheel(0, 1200);
  await page.waitForFunction(el => el.scrollHeight - el.clientHeight - el.scrollTop < 1, await chat.elementHandle());
  await grow();
  assert.ok(await gap() < 1, 'the chat stopped following at the bottom');
});

test('⌘F finds in the chat: what is typed is marked wherever it is written and followed as the chat grows, Enter goes from one to the next, Esc closes it and the run goes on, and the same text is searched in the memory from there', async () => {
  const page = await open('finds'), bar = page.getByRole('search', { name: 'Find in chat' }), count = bar.locator('[aria-live]'), control = await connect(server.url);
  const counts = (said: string) => count.getByText(said, { exact: true }).waitFor({ timeout: 3000 }).catch(async () => assert.fail(`The bar says ${await count.textContent().catch(() => 'nothing')}, not ${said}.`));
  /** How many places are marked beside the one it is at, and whether that one is in sight: its middle is where its text is,
   * and not under what it is scrolled out of. */
  const marked = () => page.evaluate(() => {
    const [at] = CSS.highlights.get('find-at') ?? [], range = new Range();
    if (!at) return [CSS.highlights.get('find')?.size ?? 0, false] as const;
    range.setStart(at.startContainer, at.startOffset); range.setEnd(at.endContainer, at.endOffset);
    const match = range.getBoundingClientRect(), there = document.elementFromPoint(match.left + match.width / 2, match.top + match.height / 2);
    return [CSS.highlights.get('find')?.size ?? 0, at.startContainer.parentElement!.contains(there)] as const;
  });
  try {
    // The agent at work, on a reply that is held with half of it written, and again with all of it written and not yet ended.
    await page.getByRole('textbox', { name: 'Message' }).fill('wait slowly');
    await page.keyboard.press('Enter');
    await stop(page).waitFor();
    await page.keyboard.press('ControlOrMeta+f');
    assert.equal(await focused(page), 'Find in chat');
    // Eleven messages say it, all above what the chat shows at its end: it is at the nearest, which is the last, and brings it
    // into sight. ⇧Enter is the one before, and Enter the next, round the end to the first.
    await page.keyboard.type('MESSAGE 1');
    await counts('11/11');
    assert.deepEqual(await marked(), [10, true]);
    // A key an input method takes for itself, to pick or to drop what it offers, is no Enter or Esc of the bar's or the chat's.
    await bar.getByRole('searchbox').evaluate(box => { for (const key of ['Enter', 'Escape']) box.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true })); });
    await page.waitForTimeout(300);
    assert.deepEqual([await count.textContent(), await bar.count(), await stop(page).isVisible()], ['11/11', 1, true]);
    await page.keyboard.press('Shift+Enter');
    await counts('10/11');
    assert.deepEqual(await marked(), [10, true]);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await counts('1/11');
    assert.deepEqual(await marked(), [10, true]);
    // Any case is found, in letters English does not have too, and a text that is nowhere says so.
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('blÅbær');
    await counts('1/2');
    assert.deepEqual(await marked(), [1, true]);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await counts('1/2');
    // The page's own words are not the chat's: the line that says the agent is working, and what a button says.
    for (const text of ['working for', 'full message']) {
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text);
      await counts('0/0');
    }
    // A text that is nowhere leaves the chat where it was before it was typed, though half of it was found further up.
    const end = () => page.evaluate(() => { const chat = document.querySelector('main .overflow-y-auto')!; return chat.scrollHeight - chat.scrollTop - chat.clientHeight; });
    await page.getByRole('button', { name: 'Scroll to end' }).click();
    await page.waitForFunction(() => { const chat = document.querySelector('main .overflow-y-auto')!; return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 1; });
    await bar.getByRole('searchbox').focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('blåbærx');
    await counts('0/0');
    assert.ok(await end() < 1, 'the chat is not back at its end');
    // A long message is cut short over its end: found there, it opens.
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('the needle');
    await counts('1/1');
    await page.getByRole('button', { name: 'Show less' }).waitFor({ timeout: 3000 }).catch(() => assert.fail('The message that is cut short did not open at what was found in it.'));
    assert.deepEqual(await marked(), [0, true]);
    // The end of a line of code that is longer than the page is wide is scrolled to, sideways.
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('farword');
    await counts('1/1');
    assert.deepEqual(await marked(), [0, true]);
    // What the agent is writing is found as it comes, with no key pressed.
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('reply');
    await counts('0/0');
    // Esc in the bar closes it and nothing else: the marks are gone, the keys are in the composer again, and the run goes on.
    await goesOn(page, 'in the find bar');
    assert.deepEqual([await bar.count(), await focused(page), await page.evaluate(() => CSS.highlights.size)], [0, 'Message', 0]);
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('reply');
    await counts('0/0');
    // The rest of the reply comes into the text that is there, and is found while the agent is still writing it.
    await control.request('command', { window: 'finds/main', command: { type: 'release' } });
    await counts('1/1');
    assert.ok(await stop(page).isVisible(), 'the reply had ended');
    await control.request('command', { window: 'finds/main', command: { type: 'release' } });
    await stop(page).waitFor({ state: 'detached' });
    await counts('1/1');
    // The chat has its newest messages only. The memory has them all, and is searched for the same text from the bar.
    await bar.getByRole('button', { name: 'Search memory for “reply”' }).click();
    await page.getByRole('region', { name: 'Messages found' }).waitFor();
    assert.deepEqual([await page.getByRole('searchbox', { name: 'Search the memory' }).inputValue(), await focused(page)], ['reply', 'Search the memory']);
    // A connected window's chat is found in too, and ⇧⌘F in its bar takes what was typed to the memory, which is the main chat's.
    await page.getByRole('button', { name: 'New window' }).click();
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();
    await page.getByRole('textbox', { name: 'Message' }).fill('hello there');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Copy reply' }).waitFor();
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('HELLO');
    await counts('1/1');
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await page.getByRole('heading', { name: 'Memory view' }).waitFor();
    assert.equal(await page.getByRole('searchbox', { name: 'Search the memory' }).inputValue(), 'HELLO');
    // Find looks in what the chat has: going to what its first message says reads no page above it, as reading back to the top does.
    const paged = await open('paged'), earlier = paged.getByRole('button', { name: 'Load earlier messages' });
    await paged.keyboard.press('ControlOrMeta+f');
    await paged.keyboard.type('message 60');
    await paged.getByRole('search', { name: 'Find in chat' }).getByText('1/1', { exact: true }).waitFor();
    await paged.waitForTimeout(500);
    assert.deepEqual([await earlier.isVisible(), await paged.getByText('message 59', { exact: true }).count()], [true, 0], 'find read an older page');
    // The match it is at stays the one it is at when the page above is read, which has one more before it.
    const said = paged.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]'), at = () => paged.evaluate(() => [...CSS.highlights.get('find-at') ?? []][0]?.startContainer.textContent);
    await paged.keyboard.press('ControlOrMeta+a');
    await paged.keyboard.type('message 7');
    await paged.keyboard.press('Shift+Enter');
    await said.getByText('9/10', { exact: true }).waitFor();
    assert.equal(await at(), 'message 78');
    await paged.evaluate(() => { const chat = document.querySelector('main .overflow-y-auto')!; chat.scrollTop = chat.scrollTop ? 0 : 1; });
    await said.getByText('10/11', { exact: true }).waitFor({ timeout: 3000 }).catch(async () => assert.fail(`Reading back to the top read no older page, or the match it was at is another: the bar says ${await said.textContent()}.`));
    assert.equal(await at(), 'message 78');
  } finally { control.close(); }
});

test('↑ in an empty composer brings back what you said, and ⇧⌘F in the chat searches the memory', async () => {
  const page = await open('keys'), box = page.getByRole('textbox', { name: 'Message' });
  const press = async (key: string) => { await page.keyboard.press(key); return value(box); };
  assert.deepEqual([await press('ArrowUp'), await press('ArrowUp'), await press('ArrowDown'), await press('ArrowDown'), await press('ArrowDown')], ['message 14', 'message 12', 'message 14', '', '']);
  // What you are typing is yours: the keys move in it, as in any box.
  await box.fill('half a thought');
  assert.equal(await press('ArrowUp'), 'half a thought');
  // A message sent now is the first one back. It has two lines: ↑ on its second moves to its first, and goes on from there.
  await box.fill('said just now,\nin two lines');
  await page.keyboard.press('Enter');
  await page.getByRole('main').getByText('said just now').waitFor();
  assert.deepEqual([await press('ArrowUp'), await press('ArrowUp'), await press('ArrowUp'), await press('ArrowDown'), await press('ArrowDown')],
    ['said just now,\nin two lines', 'said just now,\nin two lines', 'message 14', 'said just now,\nin two lines', '']);
  // ⌘F and ⇧⌘F are not the keys of the panel's lists: from there the chat stays as it is.
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  await page.getByRole('button', { name: 'Close the panel' }).focus();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.press('ControlOrMeta+Shift+f');
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('heading', { name: 'Memory view' }).count() + await page.getByRole('search', { name: 'Find in chat' }).count(), 0);
  await page.getByRole('button', { name: 'Close the panel' }).click();
  await box.focus();
  // From the chat ⇧⌘F shows the memory view with the keys in its search box, and they stay there once the view has been read.
  await page.keyboard.press('ControlOrMeta+Shift+f');
  await page.getByRole('heading', { name: 'Memory view' }).waitFor();
  await page.locator('[data-line]').first().waitFor();
  assert.equal(await focused(page), 'Search the memory');
  await page.keyboard.type('message 1');
  await page.getByRole('region', { name: 'Messages found' }).waitFor();
  // Nor from the panel as a sheet over a narrow page: the chat under it stays the chat.
  const narrow = await open('keys', NARROW);
  await narrow.getByRole('button', { name: 'Agents and GitHub' }).click();
  await narrow.locator('dialog[open]').waitFor();
  await narrow.keyboard.press('ControlOrMeta+Shift+f');
  await narrow.waitForTimeout(300);
  assert.equal(await narrow.getByRole('heading', { name: 'Memory view' }).count(), 0);
});

test('the working line opens to what the agent has thought so far, and Esc on it still stops the run', async () => {
  const page = await open('thinks');
  await page.getByRole('textbox', { name: 'Message' }).fill('think about it, and wait');
  await page.keyboard.press('Enter');
  // The fake Pi is held halfway through its thought: the line says its last line so far without Markdown markers, and opens to rendered Markdown.
  const line = page.getByRole('button', { name: /^Thinking for/ });
  assert.equal(await line.getAttribute('aria-expanded'), 'false');
  const collapsed = await line.innerText();
  assert.match(collapsed, /Deciding Next Steps/);
  assert.doesNotMatch(collapsed, /\*\*/);
  assert.equal(await page.getByText('Checking the shutdown path').count(), 0, 'the thought is folded until it is opened');
  await line.click();
  assert.equal(await line.getAttribute('aria-expanded'), 'true');
  await page.getByText('Checking the shutdown path').waitFor();
  assert.deepEqual(await page.locator('.chat-markdown-quiet').evaluate(box => ({
    bold: [...box.querySelectorAll('strong')].map(el => el.textContent),
    code: [...box.querySelectorAll('code')].map(el => el.textContent),
    items: [...box.querySelectorAll('li')].map(el => el.textContent),
    link: box.querySelector('a')?.getAttribute('href'),
  })), {
    bold: ['Checking the shutdown path', 'Deciding Next Steps'],
    code: ['stop()', 'clearTimeout'],
    items: ['Check clearTimeout in the shutdown notes.', 'Verify the exit handler.'],
    link: 'https://example.com/shutdown',
  });
  assert.ok(await line.evaluate(element => element === document.activeElement), 'the working line has the focus');
  // Its thought done, the agent begins to answer: the line is under the reply now, the same one, open still and with the focus.
  const control = await connect(server.url);
  await control.request('command', { window: 'thinks/main', command: { type: 'release' } });
  await page.getByText('rep', { exact: true }).waitFor(); // Half of its answer, "reply", where the fake Pi is held.
  const moved = page.getByRole('button', { name: /^Working for/ });
  assert.ok(await moved.evaluate(element => element === document.activeElement && element.getAttribute('aria-expanded') === 'true'), 'the line under the reply is open and has the focus');
  await page.keyboard.press('Enter');
  assert.equal(await moved.getAttribute('aria-expanded'), 'false');
  // It is the chat's line: Esc there stops the run, as anywhere else in the chat.
  await stops(page, 'on the working line');
  // A run with no thought has nothing to open: its line is no button.
  await run(page);
  await page.getByText(/^Working for/).waitFor();
  assert.equal(await page.getByRole('button', { name: /^Working for/ }).count(), 0);
  await stops(page, 'in the chat');
  control.close();
  await page.context().close();

  // With normal motion, Markdown paces streamed thinking across animation frames; the open drawer keeps following as it overflows.
  const moving = await open('thinks', WIDE, 'no-preference');
  await moving.getByRole('textbox', { name: 'Message' }).fill('think long, wait slowly');
  await moving.keyboard.press('Enter');
  const toggle = moving.getByRole('button', { name: /^Thinking for/ });
  await toggle.click();
  await moving.getByText('Paragraph 1 checking').waitFor();
  const ctl = await connect(server.url);
  await ctl.request('command', { window: 'thinks/main', command: { type: 'release' } });
  await moving.getByText('Paragraph 30 checking').waitFor({ timeout: 5000 });
  const scroller = moving.locator('.chat-markdown-quiet').locator('..');
  await moving.waitForFunction(el => el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight <= 4, await scroller.elementHandle(), { timeout: 3000 });
  // Scrolling up stops auto-following while the drawer stays open.
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await moving.waitForTimeout(100);
  assert.equal(await scroller.evaluate(el => el.scrollTop), 0, 'scrolling up stays where the user scrolled');
  await stops(moving, 'on the long thought');
  ctl.close();
  await moving.context().close();
});

test('the model list opens at its button and stays whole on the page between the top bar and the foot: over a long draft, and shorter, scrolling, in a short window and under a notice; under the box of an empty chat, and over the button once a first message is sent', async () => {
  const page = await open('picker');
  await page.getByRole('textbox', { name: 'Message' }).fill(Array.from({ length: 14 }, (_, k) => `Line ${k + 1}`).join('\n'));
  await page.getByRole('button', { name: 'Model' }).click();
  const where = (at = page) => at.evaluate(() => {
    const [dialog, button, header, list] = ['[role=dialog][aria-label=Model]', 'button[aria-label=Model]', 'main > header', '[role=listbox][aria-label=Models]'].map(selector => document.querySelector(selector)!);
    const [box, at, bar] = [dialog, button, header].map(element => element.getBoundingClientRect());
    return { gap: at.top - box.bottom, inside: box.top >= bar.bottom && box.bottom <= innerHeight, height: box.height, scrolls: list.scrollHeight > list.clientHeight };
  });
  await page.getByRole('option').first().waitFor();
  const tall = await where();
  assert.ok(Math.abs(tall.gap - 8) < 1 && tall.inside, `over the button, all on the page: ${JSON.stringify(tall)}`);
  await page.setViewportSize({ width: 1280, height: 460 });
  await page.waitForFunction(() => document.querySelector('[role=dialog][aria-label=Model]')!.getBoundingClientRect().top >= document.querySelector('main > header')!.getBoundingClientRect().bottom);
  const short = await where();
  assert.ok(Math.abs(short.gap - 8) < 1 && short.inside && short.height < tall.height && short.scrolls, `a short window's list is shorter and scrolls: ${JSON.stringify(short)}`);
  // A notice over the page, as when the server stops answering, moves the top bar down: the list makes room for it.
  await page.evaluate(() => { const notice = document.createElement('p'); notice.style.cssText = 'flex: none; height: 40px'; document.querySelector('.h-dvh')!.prepend(notice); });
  await page.waitForFunction(height => document.querySelector('[role=dialog][aria-label=Model]')!.getBoundingClientRect().height < height, short.height);
  const noticed = await where();
  assert.ok(Math.abs(noticed.gap - 8) < 1 && noticed.inside, `under a notice the list is still whole on the page: ${JSON.stringify(noticed)}`);
  await page.context().close();
  // In an empty chat it opens under the box; a first message sent from the box with the list open takes the box to the foot
  // of the page, and the list goes over its button.
  const empty = await open('first-pick');
  await empty.getByRole('button', { name: 'Model' }).click();
  await empty.getByRole('option').first().waitFor();
  assert.equal((await where(empty)).gap < 0, true, 'under the button in an empty chat');
  await empty.getByRole('textbox', { name: 'Message' }).fill('hi');
  await empty.keyboard.press('Enter');
  await empty.getByRole('heading', { name: 'first-pick' }).waitFor({ state: 'detached' });
  const sent = await where(empty);
  assert.ok(Math.abs(sent.gap - 8) < 1 && sent.inside, `over the button once the chat has a message: ${JSON.stringify(sent)}`);
  await empty.context().close();
});

test('a long edit opens as its diff, which scrolls in its box and does not make the page longer', async () => {
  const page = await open('diffs');
  await page.getByRole('button', { name: /Worked/ }).click();
  const row = page.getByRole('button', { name: /Edited src\/server\/pi\.ts/ });
  assert.match(await row.innerText(), /\+23\s*−4/);
  await row.click();
  // The box the details open in is the one that scrolls: no smaller box of the diff's own inside it.
  const box = await row.evaluate(element => {
    const diff = element.querySelector('pre'), details = diff?.parentElement;
    return diff && details && { height: details.clientHeight, whole: details.scrollHeight, diff: diff.clientHeight, drawn: diff.scrollHeight, page: document.documentElement.scrollHeight - innerHeight };
  });
  assert.ok(box && box.height <= 384 && box.whole > box.height, `the details box scrolls: ${JSON.stringify(box)}`);
  assert.equal(box.diff, box.drawn, 'the diff is drawn whole inside it');
  assert.equal(box.page, 0, 'the page does not scroll');
  await page.context().close();
});

test('a tool call that returned a picture shows it small under its line, from the profile\'s file, and large on a click; one the profile no longer has says so', async () => {
  const page = await open('seen');
  await page.getByRole('button', { name: /^Worked/ }).click();
  const read = page.getByRole('button', { name: /^Read \/tmp\/shots\/11-narrow\.png/ }), picture = read.getByRole('button', { name: 'Show the image large: What the tool returned', exact: true });
  await read.click();
  const img = picture.locator('img');
  await img.evaluate(img => img instanceof HTMLImageElement && (img.complete || new Promise(done => img.addEventListener('load', done, { once: true }))));
  assert.equal(await img.evaluate(img => img instanceof HTMLImageElement ? img.naturalWidth : 0), 64);
  // What it printed is there without the name of the picture, which is drawn.
  assert.match(await read.innerText(), /Read image file \[image\/png\]/);
  assert.doesNotMatch(await read.innerText(), /\[image [0-9a-f]/);
  await page.getByRole('button', { name: /^Read \/tmp\/shots\/gone\.png/ }).click();
  await page.getByText('Image unavailable').waitFor();
  // A call that returned only a picture shows the picture, and no "No output." under it.
  const only = page.getByRole('button', { name: /^Read \/tmp\/shots\/only\.png/ });
  await only.click();
  await only.getByRole('button', { name: 'Show the image large: What the tool returned', exact: true }).waitFor();
  assert.doesNotMatch(await only.innerText(), /No output/);
  await picture.click();
  await page.getByRole('dialog', { name: 'The image, large' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'The image, large' }).waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Show the image large: What the tool returned');
  // A click in it, on the picture or its ×, does not fold the call it was opened from.
  await picture.click();
  await page.getByRole('dialog', { name: 'The image, large' }).locator('img').click();
  await page.getByRole('button', { name: 'Close the image' }).click();
  await page.getByRole('dialog', { name: 'The image, large' }).waitFor({ state: 'detached' });
  assert.equal(await read.getAttribute('aria-expanded'), 'true', 'A click in the picture shown large folded its tool call.');
  // A press beside it puts it away too, though the call's details keep a press to themselves.
  await picture.click();
  await page.getByRole('dialog', { name: 'The image, large' }).waitFor();
  await page.mouse.click(5, 5);
  await page.getByRole('dialog', { name: 'The image, large' }).waitFor({ state: 'detached', timeout: 2000 });
  await page.context().close();
});

test('what is selected in a reply, a report or a message is cited in the message under it: a chip there, and a quote in a card once sent; a report and your own message can be copied', async () => {
  const page = await open('said'), box = page.getByRole('textbox', { name: 'Message' }), cite = page.getByRole('button', { name: 'Cite', exact: true });
  const commentBox = page.getByRole('textbox', { name: 'Comment on cited text' });
  const chips = () => page.getByRole('list', { name: 'Cited in the message' }).getByRole('listitem').allInnerTexts(), draft = () => page.evaluate(() => JSON.parse(localStorage.getItem('optchat-app-drafts') ?? '{}')['said/main']);
  const report = page.locator('[data-cite] li', { hasText: 'Nothing is replayed twice' }), reply = page.locator('[data-cite] p', { hasText: 'Started two agents.' });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // A line of a report: clicking Cite adds the chip and opens the comment popover right there; Enter with no comment keeps the
  // chip and puts focus (and caret) into the composer box.
  await report.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  assert.deepEqual([await chips(), await value(box), await focused(page), await cite.count()], [['Nothing is replayed twice'], '', 'Comment on cited text', 0]);
  await page.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual([await chips(), await value(box), await focused(page)], [['Nothing is replayed twice'], '', 'Message']);
  // The box has its caret too, so it is seen that the keys are in it: the selection is not taken away after they are put there.
  assert.equal(await page.evaluate(() => getSelection()?.type), 'Caret', 'the box has the keys but no caret once something is cited');
  // A reply, with something typed already. Three clicks on its last paragraph select on into the row under it: the button is
  // at the paragraph's end all the same. Clicking into the composer closes the popover and keeps the chip.
  await box.fill('About the agents:');
  await reply.click({ clickCount: 3 });
  const [line, button] = [await reply.boundingBox(), await cite.boundingBox()];
  assert.ok(line && button && Math.abs(button.y - line.y - line.height) < 8, 'the Cite button is not under the last line that is selected');
  await cite.click();
  await commentBox.waitFor();
  await box.click();
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual([await chips(), await value(box)], [['Nothing is replayed twice', 'Started two agents. I\'ll tell you when they report.'], 'About the agents:']);
  // Backspace takes a letter while there is one, and a `/` lists no commands: the message begins with what it cites.
  await box.press('Backspace');
  assert.deepEqual([(await chips()).length, await value(box)], [2, 'About the agents']);
  await box.fill('/');
  assert.equal(await page.getByRole('listbox', { name: 'Commands' }).count(), 0, 'commands are listed for a message that cites');
  // Backspace takes the last chip off once the box is empty, and a chip's own button takes that one.
  await clear(box);
  await page.keyboard.press('Backspace');
  assert.deepEqual(await chips(), ['Nothing is replayed twice']);
  await reply.click({ clickCount: 3 });
  await cite.click();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Remove the citation' }).first().click();
  assert.deepEqual([await chips(), await focused(page)], [['Started two agents. I\'ll tell you when they report.'], 'Message']);
  // A selection that runs on into the report under the reply is cited as far as the reply goes, which is the message it names.
  const [from, to] = [await reply.boundingBox(), await report.boundingBox()];
  assert.ok(from && to);
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 100, to.y + to.height / 2, { steps: 5 });
  await page.mouse.up();
  await cite.click();
  await page.keyboard.press('Enter');
  const [, part = ''] = await chips();
  assert.ok(part.length > 10 && 'Started two agents. I\'ll tell you when they report.'.endsWith(part), `what is cited of a selection over two messages: ${part}`);
  await page.getByRole('button', { name: 'Remove the citation' }).last().click();
  // They are there when the page is opened again, with what is typed.
  await report.click({ clickCount: 3 });
  await cite.click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('how long?');
  await page.reload();
  await box.waitFor();
  assert.deepEqual([await chips(), await value(box)], [['Started two agents. I\'ll tell you when they report.', 'Nothing is replayed twice'], 'how long?']);
  // Sent, the message names the message of the log each is in, for the agent to zoom to, and the chat shows them as cards.
  const sent = '<cite zoom="11">Started two agents. I\'ll tell you when they report.</cite>\n<cite zoom="12">Nothing is replayed twice</cite>\n\nhow long?';
  await box.press('Enter');
  await page.getByText('reply', { exact: true }).waitFor();
  const { messages } = await (await connect(server.url)).request('history', { profile: 'said' });
  assert.equal(messages.findLast(message => message.kind === 'user')?.text, sent);
  // A quote from the chat is its words: no message number on it, and one that fits is no button.
  assert.deepEqual(await page.locator('[data-cited]').allInnerTexts(), ['Started two agents. I\'ll tell you when they report.', 'Nothing is replayed twice']);
  // Both have a place, so each goes to the message it quotes, and says so.
  assert.deepEqual([await page.getByText(/^Memory · /).count(), await page.locator('[data-cited][title="Go to the message"]').count(), await page.getByText('Citing 2').count()], [0, 2, 1]);
  assert.ok(!(await page.locator('main').innerText()).includes('<cite'), 'the chat shows a citation as it is written');
  // The card's corner follows the bubble's: its radius and its gap to the bubble's edges make the bubble's radius.
  const corners = await page.locator('[data-cites]').last().evaluate(card => {
    const bubble = card.parentElement!, [inner, outer] = [card, bubble].map(element => element.getBoundingClientRect());
    const radius = (element: Element) => parseFloat(getComputedStyle(element).borderTopLeftRadius);
    return [radius(card) + inner.left - outer.left, radius(card) + inner.top - outer.top, radius(bubble)];
  });
  assert.deepEqual(corners, [corners[2], corners[2], 16], 'the cite card is concentric with its bubble');
  // ⌘F finds what a card says, as it finds it in the report: a card is pressed, and its words are the chat's all the same.
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('replayed twice');
  await page.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').getByText(/^[12]\/2$/).waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  // ↑ brings the message back as it was: its chips, and what was typed.
  await box.press('ArrowUp');
  assert.deepEqual([await chips(), await value(box), await draft()], [['Started two agents. I\'ll tell you when they report.', 'Nothing is replayed twice'], 'how long?', sent]);
  await box.press('ArrowDown');
  assert.deepEqual([await chips(), await value(box)], [[], '']);
  // A click on what is selected takes the button away.
  await report.click({ clickCount: 3 });
  await cite.waitFor();
  await report.click();
  await cite.waitFor({ state: 'detached' });
  // A report and a message of yours are copied whole, as a reply is.
  const copied = async (name: string) => { await page.getByRole('button', { name }).first().click(); return page.evaluate(() => navigator.clipboard.readText()); };
  assert.match(await copied('Copy report'), /^\*\*T3 Code replays by sequence number\.\*\*[^]*- Nothing is replayed twice$/);
  assert.equal(await copied('Copy message'), 'The shutdown test fails on Windows. Can you fix the timeout and write down why it is different there?');
  // One that cites is copied as it was sent: pasted into the box, it is its chips and what was typed again.
  await page.getByRole('button', { name: 'Copy message' }).last().click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), sent);
  // Esc on the button takes it away, and is not the key that stops the run.
  await run(page);
  await report.click({ clickCount: 3 });
  await cite.focus();
  await goesOn(page, 'on the Cite button');
  assert.equal(await cite.count(), 0);
  // What the log does not have yet is cited without a place: the number it is drawn under is not the log's until the run ends.
  await page.getByText('wait', { exact: true }).click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await draft(), '<cite>wait</cite>\n\n');
});

test('a reply, a report or a message of yours is cited whole by the button beside its Copy: all of its words, at its message, with the comment popover over its chip, quote and all', async () => {
  const page = await open('whole'), box = page.getByRole('textbox', { name: 'Message' }), commentBox = page.getByRole('textbox', { name: 'Comment on cited text' });
  const draft = async () => cited(await page.evaluate((): string => JSON.parse(localStorage.getItem('optchat-app-drafts') ?? '{}')['whole/main'] ?? '')).cites;
  const { messages } = await (await connect(server.url)).request('history', { profile: 'whole' });
  const at = (start: string) => ({ id: messages.find(message => message.text.startsWith(start))!.i, n: 1 });
  const done = 'Done: the test waits ten seconds on Windows, and `docs/windows.md` says why stopping is slower there.';
  // A message of yours, with a comment, and ⌘Enter cites it and sends.
  const send = async (typed: string, comment: string) => {
    const replies = await page.getByText('reply', { exact: true }).count();
    await box.fill(typed);
    await page.getByRole('button', { name: 'Cite message' }).first().click();
    await page.keyboard.type(comment);
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.getByText('reply', { exact: true }).nth(replies).waitFor();
  };
  // A message just sent cites one, but is cited as what was written in it: the comment on what it cites, then what was typed.
  // What it cites the agent finds where its place sends it. One with only a comment is cited by the comment.
  const last = async () => {
    await page.getByRole('button', { name: 'Cite message' }).last().click();
    await page.keyboard.press('Enter');
    const { messages: now } = await (await connect(server.url)).request('history', { profile: 'whole' });
    const cites = await draft();
    await page.getByRole('button', { name: 'Remove the citation' }).click();
    return [cites, now.findLast(message => message.kind === 'user')!.i] as const;
  };
  await send('Check this', 'Please hold the release.');
  let [cites, id] = await last();
  assert.deepEqual(cites, [{ text: 'Please hold the release.\n\nCheck this', at: { id, n: 1 } }]);
  await send('', 'Hold it.');
  [cites, id] = await last();
  assert.deepEqual(cites, [{ text: 'Hold it.', at: { id, n: 1 } }]);
  // A reply: its whole answer, at the message it begins with. Nothing is marked to point at, so the popover opens over its new
  // chip, as the chip's pencil opens it, with the quote in it and the keys in its box; it is still a fresh one: Esc takes it off.
  const button = page.getByRole('button', { name: 'Cite reply' }).first(), dialog = page.getByRole('dialog', { name: 'Comment on citation' });
  const chip = page.getByRole('list', { name: 'Cited in the message' }).getByRole('listitem').last();
  await button.click();
  await commentBox.waitFor();
  const [over, popover] = [await chip.boundingBox(), await dialog.boundingBox()];
  assert.ok(over && popover && popover.y + popover.height <= over.y && over.y - popover.y - popover.height < 16, 'the popover is not over the chip');
  assert.ok(Math.abs(popover.x - over.x) < 2, 'the popover is not aligned with the chip');
  assert.match(await dialog.innerText(), /^Done: the test waits ten seconds/);
  assert.match(await dialog.innerText(), /cite & send/);
  assert.equal(await focused(page), 'Comment on cited text');
  await page.keyboard.press('Escape');
  assert.deepEqual(await draft(), []);
  await button.click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  assert.deepEqual(await draft(), [{ text: done, at: at('Done: the test') }]);
  // A report, as it is copied, with a comment.
  await page.getByRole('button', { name: 'Cite report' }).click();
  await page.keyboard.type('still true?');
  await page.keyboard.press('Enter');
  const [, report] = await draft();
  assert.match(report.text, /^\*\*T3 Code replays by sequence number\.\*\*[^]*- Nothing is replayed twice$/);
  assert.deepEqual([report.at, report.comment], [at('[ce3d516d'), 'still true?']);
  // A reply that is still being written has no button yet, as it has no Copy.
  const replies = await page.getByRole('button', { name: 'Cite reply' }).count();
  await run(page);
  assert.equal(await page.getByRole('button', { name: 'Cite reply' }).count(), replies);
  await stops(page, 'after citing');
});

test('what a chat names by number is said in words, the number only in its tooltip and opened: a look back, an agent\'s chat, an agent told, a report', async () => {
  const page = await open('recalled'), hex = /\b(ce3d516d|a41f09c2|5d0e6f1b|b2c4e6f8)\b/;
  await page.getByRole('button', { name: /Worked for/ }).last().click();
  const rows = page.locator('[role=button][aria-expanded]').filter({ hasText: /^(Looked|Told)/ });
  const nearby = rows.filter({ hasText: 'Looked back 3 messages' });
  await nearby.click();
  assert.equal(await nearby.innerText(), 'Looked back 3 messages\nOne WebSocket carrying JSON…');
  await rows.filter({ hasText: 'Looked back to last week' }).waitFor();
  await rows.filter({ hasText: 'Looked at agent “How T3 Code reconnects”' }).waitFor();
  const told = rows.filter({ hasText: 'Told “Run the shutdown test on Windows”' });
  // The report of an agent started further back than the chat goes by its title.
  await page.getByText('Run the shutdown test on Windows', { exact: true }).waitFor();
  assert.doesNotMatch(await page.locator('main, body').first().innerText(), hex);
  assert.equal(await told.getByText('“Run the shutdown test on Windows”').getAttribute('title'), 'a41f09c2');
  await told.click();
  await told.getByText('a41f09c2', { exact: true }).waitFor();
  // The memory view says its lines alike.
  await page.keyboard.press('Alt+m');
  const lines = page.locator('[data-line]');
  await lines.filter({ hasText: 'Told “Run the shutdown test on Windows”' }).waitFor();
  await lines.filter({ hasText: /^Run the shutdown test on Windows · Green on Windows/ }).waitFor();
  // A spawn's result names the agents it started.
  await lines.filter({ hasText: 'Started “Draft the release notes” and “Count the lines of TypeScript' }).waitFor();
  assert.doesNotMatch(await page.getByRole('region', { name: 'Memory view' }).or(page.getByLabel('Memory view')).first().innerText(), hex);
  await page.context().close();
});

test('a report of several is cited one report at a time, from its tab or its section', async () => {
  const page = await open('grouped');
  await page.getByRole('tabpanel').getByRole('button', { name: 'Cite this report' }).click();
  await page.keyboard.press('Enter');
  const [only] = cited(await page.evaluate((): string => JSON.parse(localStorage.getItem('optchat-app-drafts') ?? '{}')['grouped/main'] ?? '')).cites;
  assert.match(only.text, /^\*\*Security review of #11952: one HIGH, two LOW\.\*\*[^]*No new dependencies\.$/);
});

test('citations open a comment popover right at the trigger: Enter saves, Esc cancels a fresh cite or discards edits, ⌘Enter sends, and comments render under their quotes and work in memory view', async () => {
  const page = await open('cited-comments'), box = page.getByRole('textbox', { name: 'Message' }), cite = page.getByRole('button', { name: 'Cite', exact: true });
  const commentBox = page.getByRole('textbox', { name: 'Comment on cited text' });
  const chips = () => page.getByRole('list', { name: 'Cited in the message' }).getByRole('listitem').allInnerTexts();
  const draft = () => page.evaluate((): string | undefined => JSON.parse(localStorage.getItem('optchat-app-drafts') ?? '{}')['cited-comments/main']);
  const report = page.locator('[data-cite] li', { hasText: 'Nothing is replayed twice' }), reply = page.locator('[data-cite] p', { hasText: 'Started two agents.' });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // Esc on a brand-new cite removes the fresh chip cleanly and returns focus to the composer.
  await report.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.type('changed my mind');
  await page.keyboard.press('Escape');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual([await chips(), await focused(page)], [[], 'Message']);
  // Flow B: Cite -> type multi-line comment (Shift+Enter) -> Enter saves -> chip displays comment.
  await report.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.type('Is this true on reconnect?');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Check edge case.');
  await page.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual([await chips(), await focused(page)], [['Is this true on reconnect? Check edge case.'], 'Message']);
  // Editing an existing chip's comment: Esc discards unsaved edits and keeps the saved comment; clicking the active pencil
  // toggles the popover closed and commits; Save updates it.
  await page.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.waitFor();
  assert.equal(await commentBox.inputValue(), 'Is this true on reconnect?\nCheck edge case.');
  await commentBox.fill('temporary edit');
  await page.keyboard.press('Escape');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual([await chips(), await focused(page)], [['Is this true on reconnect? Check edge case.'], 'Message']);
  await page.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.waitFor();
  await commentBox.fill('Toggled closed');
  await page.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual([await chips(), await focused(page)], [['Toggled closed'], 'Message']);
  // A comment is not capped: a long one is saved whole, as a long message is sent whole.
  await page.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.waitFor();
  await commentBox.fill('x'.repeat(5000));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await commentBox.waitFor({ state: 'detached' });
  assert.equal(cited((await draft()) ?? '').cites[0]?.comment, 'x'.repeat(5000));
  await page.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.waitFor();
  await commentBox.fill('Verify reconnect dedupe');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await chips(), ['Verify reconnect dedupe']);
  // Switching directly from chip 1's pencil to chip 2's pencil commits chip 1 and opens chip 2; clicking × while open removes it.
  await reply.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Edit citation comment' }).first().click();
  await commentBox.waitFor();
  await commentBox.fill('Updated chip 1');
  await page.getByRole('button', { name: 'Add comment to citation' }).click();
  await commentBox.waitFor();
  assert.deepEqual([await chips(), await commentBox.inputValue()], [['Updated chip 1', 'Started two agents. I\'ll tell you when they report.'], '']);
  await page.getByRole('button', { name: 'Remove the citation' }).nth(1).click();
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await chips(), ['Updated chip 1']);
  // Re-set chip 1 back to Verify reconnect dedupe and send a second cite with ⌘Enter; both <comment> blocks render under their quotes.
  await page.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.fill('Verify reconnect dedupe');
  await page.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  await reply.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.type('Which two?');
  await page.keyboard.press('ControlOrMeta+Enter');
  await commentBox.waitFor({ state: 'detached' });
  await page.getByText('reply', { exact: true }).waitFor();
  const { messages } = await (await connect(server.url)).request('history', { profile: 'cited-comments' });
  const expected = '<cite zoom="12">Nothing is replayed twice</cite>\n<comment>Verify reconnect dedupe</comment>\n<cite zoom="11">Started two agents. I\'ll tell you when they report.</cite>\n<comment>Which two?</comment>';
  assert.equal(messages.findLast(message => message.kind === 'user')?.text, expected);
  assert.deepEqual(await page.locator('[data-cite-comment]').allInnerTexts(), ['Verify reconnect dedupe', 'Which two?']);
  // Copying a sent commented message preserves the exact wire format with <comment> tags.
  await page.getByRole('button', { name: 'Copy message' }).last().click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
  // ⌘F finds text inside a citation comment, and does not match across the quote/comment boundary.
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('reconnect dedupe');
  await page.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').getByText('1/1').waitFor({ timeout: 3000 });
  await page.getByRole('searchbox', { name: 'Find in chat' }).fill('twice Verify');
  await page.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').getByText('0/0').waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  // Esc in the comment popover while the agent is running cancels the fresh cite without stopping the run, and programmatic
  // scroll updates from the streaming timeline do not dismiss an open comment editor.
  await run(page);
  await report.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.evaluate(() => { document.querySelector<HTMLElement>('main [tabindex="-1"]')?.dispatchEvent(new Event('scroll')); });
  await commentBox.waitFor();
  await goesOn(page, 'in the citation comment popover');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await chips(), []);
  // Tabbing out of the popover commits the comment; outside wheel commits it too; Alt+M switching to Memory commits it too.
  await report.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.type('Committed on blur');
  await page.keyboard.press('Shift+Tab');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await chips(), ['Committed on blur']);
  await page.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.waitFor();
  await commentBox.fill('Committed on wheel');
  const boxRect = await box.boundingBox();
  assert.ok(boxRect);
  await page.mouse.move(boxRect.x + 10, boxRect.y + 10);
  await page.mouse.wheel(0, 60);
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await chips(), ['Committed on wheel']);
  await page.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.waitFor();
  await commentBox.fill('Committed on Alt+M');
  await page.keyboard.press('Alt+m');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await chips(), ['Committed on Alt+M']);
  await page.getByRole('button', { name: 'Remove the citation' }).click();
  // Outside click commits an edited comment when citing from the memory view too.
  await page.locator('[data-line]').first().hover();
  await page.getByRole('button', { name: 'Cite this line' }).first().click();
  await commentBox.waitFor();
  await page.keyboard.type('Summarize this range');
  await box.click();
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual([await chips(), await focused(page)], [['Summarize this range'], 'Message']);
  await page.context().close();
});

test('the words a message in the composer cites stay marked until it no longer cites them, and a click on them opens their comment', async () => {
  const page = await open('cite-marks'), box = page.getByRole('textbox', { name: 'Message' }), cite = page.getByRole('button', { name: 'Cite', exact: true });
  const commentBox = page.getByRole('textbox', { name: 'Comment on cited text' }), lines = page.locator('[data-line]');
  const chips = () => page.getByRole('list', { name: 'Cited in the message' }).getByRole('listitem').allInnerTexts();
  const report = page.locator('[data-cite] li', { hasText: 'Nothing is replayed twice' }), reply = page.locator('[data-cite] p', { hasText: 'Started two agents.' });
  // The words marked, as the page has them, and a point on the words of the one at `index`, brought into sight.
  const marks = () => page.evaluate(() => { const words: string[] = []; CSS.highlights.get('cited')?.forEach(range => { if (range instanceof Range && !range.collapsed) words.push(range.toString().trim()); }); return words; });
  const on = async (index: number) => {
    const at = await page.evaluate(index => { const ranges: Range[] = []; CSS.highlights.get('cited')?.forEach(range => { if (range instanceof Range && !range.collapsed) ranges.push(range); }); ranges[index].startContainer.parentElement?.scrollIntoView({ block: 'center' }); const { x, y, height } = ranges[index].getClientRects()[0]; return { x: x + 12, y: y + height / 2 }; }, index);
    await page.mouse.move(at.x, at.y);
    return at;
  };
  const clickOn = async (index: number) => { const { x, y } = await on(index); await page.mouse.click(x, y); };
  const said = 'Started two agents. I\'ll tell you when they report.';
  // Saved, a citation's words stay marked; and those of the next one too.
  await report.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await marks(), ['Nothing is replayed twice']);
  await reply.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.type('Which two?');
  await page.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await marks(), ['Nothing is replayed twice', said]);
  // The pointer on them says they can be clicked, and a click opens that citation's comment, with no citation added.
  const over = await on(0);
  assert.equal(await page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y) ?? document.body).cursor, over), 'pointer');
  await clickOn(0);
  await commentBox.waitFor();
  assert.deepEqual([await commentBox.inputValue(), await chips()], ['', ['Nothing is replayed twice', 'Which two?']]);
  // A click on the same words leaves it open; on the other's, it is saved and the other's opens.
  await page.keyboard.type('Replayed how?');
  await clickOn(0);
  assert.deepEqual([await commentBox.inputValue(), await focused(page)], ['Replayed how?', 'Comment on cited text']);
  await clickOn(1);
  assert.deepEqual([await commentBox.inputValue(), await chips()], ['Which two?', ['Replayed how?', 'Which two?']]);
  // Esc there leaves the citation and its mark as they were.
  await page.keyboard.press('Escape');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual([await chips(), await marks()], [['Replayed how?', 'Which two?'], ['Nothing is replayed twice', said]]);
  // Words selected across the marks are a selection to cite, not a click on them.
  const start = await on(1);
  await page.mouse.down();
  await page.mouse.move(start.x + 120, start.y, { steps: 4 });
  await page.mouse.up();
  await cite.waitFor();
  assert.equal(await commentBox.count(), 0);
  await box.click();
  // The first taken off, the second is the first: its words open its comment.
  await page.getByRole('button', { name: 'Remove the citation' }).first().click();
  assert.deepEqual([await chips(), await marks()], [['Which two?'], [said]]);
  await clickOn(0);
  await commentBox.waitFor();
  assert.equal(await commentBox.inputValue(), 'Which two?');
  await page.keyboard.press('Escape');
  // Backspace in an empty box takes the mark with the citation; a cancelled fresh one has none, and a message sent none.
  await box.focus();
  await page.keyboard.press('Backspace');
  assert.deepEqual([await chips(), await marks()], [[], []]);
  await report.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  assert.deepEqual(await marks(), ['Nothing is replayed twice']);
  await page.keyboard.press('Escape');
  await commentBox.waitFor({ state: 'detached' });
  assert.deepEqual(await marks(), []);
  await report.click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.getByText('reply', { exact: true }).waitFor();
  assert.deepEqual(await marks(), []);
  // In the memory view, a click on the words cited from a line opens their comment, and not the line.
  await page.keyboard.press('Alt+m');
  const words = await lines.nth(3).getByText('Started two agents').boundingBox();
  assert.ok(words);
  await page.mouse.move(words.x + 40, words.y + words.height / 2);
  await page.mouse.down();
  await page.mouse.move(words.x + 160, words.y + words.height / 2, { steps: 4 });
  await page.mouse.up();
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  assert.equal((await marks()).length, 1);
  await clickOn(0);
  await commentBox.waitFor();
  assert.equal(await lines.nth(3).getAttribute('aria-expanded'), 'false');
  // The line takes the focus from a press on them while the comment is open, which saves nothing: Esc still discards it.
  await page.keyboard.type('not yet');
  await clickOn(0);
  assert.deepEqual([await commentBox.inputValue(), await focused(page)], ['not yet', 'Comment on cited text']);
  await page.keyboard.press('Escape');
  await commentBox.waitFor({ state: 'detached' });
  assert.ok(!(await chips()).includes('not yet'), 'a press on the words saved the comment');
  await page.context().close();
});

test('in the memory view a line is cited whole by its button, and the words selected in a line or in an opened message with where they are', async () => {
  const page = await open('lines'), box = page.getByRole('textbox', { name: 'Message' }), cite = page.getByRole('button', { name: 'Cite', exact: true }), lines = page.locator('[data-line]');
  const commentBox = page.getByRole('textbox', { name: 'Comment on cited text' });
  // What the message cites, as it is kept: where each is, and how it begins.
  const draft = async () => cited(await page.evaluate((): string => JSON.parse(localStorage.getItem('optchat-app-drafts') ?? '{}')['lines/main'] ?? '')).cites.map(({ text, at }) => [at && named(at), text.split('\n')[0]]);
  await page.keyboard.press('Alt+m');
  // The button on a line cites the line: the eight messages from the first on, by how their summary begins.
  await lines.first().hover();
  await page.getByRole('button', { name: 'Cite this line' }).first().click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  const [chip = '', ...more] = await page.getByRole('list', { name: 'Cited in the message' }).getByRole('listitem').allInnerTexts();
  assert.deepEqual([chip.startsWith('user: The shutdown test fails on Windows.'), more, await focused(page)], [true, [], 'Message']);
  // Words selected in a line are cited with the line's place, and selecting them does not open it; Enter does, as a click.
  const said = await lines.nth(3).getByText('Started two agents').boundingBox();
  assert.ok(said);
  await page.mouse.move(said.x + 40, said.y + said.height / 2);
  await page.mouse.down();
  await page.mouse.move(said.x + 160, said.y + said.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.equal(await lines.nth(3).getAttribute('aria-expanded'), 'false');
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  // An opened message is the chat's row, and what is selected in it is cited as that message.
  await lines.nth(4).focus();
  await page.keyboard.press('Enter');
  assert.equal(await lines.nth(4).getAttribute('aria-expanded'), 'true');
  await page.locator('[data-cite] li', { hasText: 'Nothing is replayed twice' }).click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  // A message a search found is cited by its button too.
  await page.getByRole('searchbox', { name: 'Search the memory' }).fill('not enough for');
  const found = page.getByRole('region', { name: 'Messages found' });
  await found.locator('[data-line]').first().hover();
  await found.getByRole('button', { name: 'Cite this line' }).first().click();
  await commentBox.waitFor();
  await page.keyboard.press('Enter');
  const cites = await draft();
  assert.deepEqual(cites.slice(0, 1), [['0+8', 'user: The shutdown test fails on Windows.']]);
  assert.deepEqual([cites[1][0], cites[2], cites[3][0]], ['11', ['12', 'Nothing is replayed twice'], '2']);
  assert.ok('talk: Started two agents. I\'ll tell you when they report.'.includes(String(cites[1][1])) && String(cites[1][1]).length > 5, `what was selected in the line: ${cites[1][1]}`);
  assert.match(String(cites[3][1]), /not enough for `taskkill`/);
  // Sent from here, the message is answered in the chat, where what it cites is cards.
  await box.press('Enter');
  await page.locator('[data-cited]').nth(3).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Memory view' }).count(), 0);
  // Four quotes are cut at a line each, and each has a place, so each goes to what it quotes: no chevron, nothing to unfold.
  // ⌘F at a match in the part of the line's quote that is cut off unfolds it all the same, and its chevron folds it again.
  const quotes = page.locator('[data-cited]'), line = quotes.first();
  assert.match(await line.innerText(), /^user: The shutdown test fails on Windows\./);
  assert.deepEqual([await line.getAttribute('aria-expanded'), await line.getAttribute('title'), await line.locator('svg').count()], [null, 'Show it in the memory view', 0]);
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('the first to edit');
  const count = Number((await page.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').getByText(/^\d+\/\d+$/).innerText()).split('/')[1]);
  const fold = page.locator('[data-cites]').last().getByRole('button', { name: 'Show less' });
  for (let step = 0; step < count && !await fold.count(); step++) await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await fold.click();
  assert.equal(await fold.count(), 0);
  assert.deepEqual(await page.getByText(/^Memory · /).allInnerTexts(), ['Memory · 0+8']);
  await page.getByRole('button', { name: 'Memory · 0+8' }).click();
  assert.equal(await page.locator('[data-found]').getByTitle('8 messages').innerText(), '8');
});

test('a long chat opens at the live end, keeps the reader in place over an earlier page and jumps to an undrawn quote', async () => {
  const page = await open('virtual'), chat = page.locator('main .overflow-y-auto').first();
  const at = (i: number) => chat.locator(`[data-cite="${i}"]`);
  await at(256).waitFor(); // The first screen of short rows above the tail has replaced its estimated height.
  await at(271).evaluate(async reply => {
    reply.style.paddingBottom = '90px';
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.ok(await chat.evaluate(box => box.scrollHeight - box.scrollTop - box.clientHeight < 1), 'growth no longer followed');
  assert.equal(await at(90).count(), 0, 'drew the history on open');
  await chat.locator('[data-cited]').click();
  await chat.locator('[data-cite="90"][data-jumped="words"]').waitFor();
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  await page.getByRole('button', { name: 'Main chat' }).click();
  await at(256).waitFor();
  await chat.evaluate(box => { box.scrollTop = 300; });
  await at(76).waitFor();
  const top = () => at(76).evaluate(row => row.getBoundingClientRect().top), before = await top();
  await chat.evaluate(box => { box.scrollTop -= 150; });
  await page.getByRole('button', { name: 'Load earlier messages' }).waitFor({ state: 'detached' });
  await at(68).waitFor();
  assert.ok(Math.abs(await top() - (before + 150)) <= 1, 'earlier page moved the chat');
  await page.context().close();
});

test('a quote in your message goes to what it quotes: the message in the chat, lit up, or the memory view; one with no place unfolds', async () => {
  const page = await open('follow', { width: 1280, height: 560 }), box = page.getByRole('textbox', { name: 'Message' }), scroller = page.locator('main [tabindex="-1"]').first();
  const { messages } = await (await connect(server.url)).request('history', { profile: 'follow' });
  const id = (start: string) => messages.find(message => message.text.startsWith(start))!.i;
  const asked = 'The shutdown test fails on Windows. Can you fix', tool = id('edit '), report = id('[ce3d516d');
  await box.fill(`<cite zoom="${id(asked)}">fix the timeout</cite>\n<cite zoom="${report}">**T3 Code replays by sequence number.**</cite>\n<cite zoom="0+8">user: The shutdown test fails on Windows.</cite>\n<cite zoom="${tool}">edit test/pi.test.ts</cite>\n<cite>${'A reply cited while it ran, with no place in the log yet. '.repeat(3)}</cite>\n\nWhich of these?`);
  await box.press('Enter');
  await page.getByText('reply', { exact: true }).waitFor();
  const quotes = page.locator('[data-cites]').last().locator('[data-cited]');
  // What can be followed is a button that says where it goes, with no chevron; the one with no place unfolds, as before.
  assert.deepEqual(await quotes.evaluateAll(all => all.map(quote => [quote.getAttribute('title'), quote.getAttribute('aria-expanded'), quote.querySelectorAll('svg').length])),
    [['Go to the message', null, 0], ['Go to the message', null, 0], ['Show it in the memory view', null, 0], ['Go to the message', null, 0], ['Show the whole quote', 'false', 1]]);
  const lit = () => page.evaluate(() => {
    const [range] = [...CSS.highlights.get('jumped')?.values() ?? []];
    const element = document.querySelector<HTMLElement>('[data-jumped]');
    return { words: range instanceof Range ? range.toString() : undefined, at: element?.dataset.cite ?? element?.closest<HTMLElement>('[data-cite]')?.dataset.cite, how: element?.dataset.jumped };
  });
  const inSight = async (start: string) => page.locator('[data-cite]', { hasText: start }).first().evaluate((row, frame) => { const [a, b] = [row.getBoundingClientRect(), frame!.getBoundingClientRect()]; return a.bottom > b.top && a.top < b.bottom; }, await scroller.elementHandle());
  // Your first message is at the top of the chat, out of sight: the chat goes there, and the words quoted in it are lit.
  assert.equal(await inSight(asked), false);
  await quotes.nth(0).click();
  await page.waitForFunction(() => document.querySelector('[data-jumped]'));
  assert.deepEqual(await lit(), { words: 'fix the timeout', at: String(id(asked)), how: 'words' });
  assert.equal(await inSight(asked), true);
  // The light goes on its own.
  await page.waitForFunction(() => !document.querySelector('[data-jumped]') && !CSS.highlights.has('jumped'), undefined, { timeout: 4000 });
  // A report quoted as it is written (its Markdown) is not found in the words the page draws: the whole report is lit. Enter
  // follows a quote as a click does.
  await quotes.nth(1).press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-jumped]'));
  assert.deepEqual(await lit(), { words: undefined, at: String(report), how: '' });
  // The quote with no place unfolds and folds; the memory view is not opened for it.
  await quotes.nth(4).click();
  assert.equal(await quotes.nth(4).getAttribute('aria-expanded'), 'true');
  await quotes.nth(4).click();
  assert.equal(await quotes.nth(4).getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByRole('heading', { name: 'Memory view' }).count(), 0);
  // A line of eight messages is in the memory view, pointed out there; so is a message the chat does not show (a tool call).
  await quotes.nth(2).click();
  assert.equal(await page.locator('[data-found]').getByTitle('8 messages').innerText(), '8');
  await page.keyboard.press('Alt+m');
  await page.locator('[data-cites]').last().locator('[data-cited]').nth(3).click();
  await page.locator('[data-found]').waitFor();
  assert.match(await page.locator('[data-found]').innerText(), /test\/pi\.test\.ts/);
  // A quote of several lines is lit from its first line to its last after it, through the report's blocks; one whose last line
  // is not on the page as it is written (Markdown), or not after the first, lights the whole report, never its first line alone.
  await page.keyboard.press('Alt+m');
  await box.fill(citing([
    cite('Each thread keeps a numbered event log\n\nNothing is replayed twice', { id: report, n: 1 }),
    cite('Each thread keeps a numbered event log\n\n- Sequence numbers are per thread', { id: report, n: 1 }),
    cite('Sequence numbers are per thread\nThe snapshot is the fallback\nSequence numbers are per thread', { id: report, n: 1 }),
  ], 'And these?'));
  await box.press('Enter');
  await page.getByText('reply', { exact: true }).nth(1).waitFor();
  const more = page.locator('[data-cites]').last().locator('[data-cited]');
  const followed = async (at: number) => {
    await page.waitForFunction(() => !document.querySelector('[data-jumped]'), undefined, { timeout: 4000 });
    await more.nth(at).click();
    await page.waitForFunction(() => document.querySelector('[data-jumped]'));
    return lit();
  };
  const across = await followed(0);
  assert.ok(across.words?.startsWith('Each thread keeps a numbered event log') && across.words.endsWith('Nothing is replayed twice') && across.how === 'words', `lit: ${JSON.stringify(across)}`);
  assert.deepEqual(await followed(1), { words: undefined, at: String(report), how: '' });
  assert.deepEqual(await followed(2), { words: undefined, at: String(report), how: '' });
  await page.context().close();
});

test('a quote of one of the reports that came together goes to that report, in its tab, and one that could be any of them to the memory view', async () => {
  const page = await open('grouped-follow', { width: 1280, height: 560 }), box = page.getByRole('textbox', { name: 'Message' });
  const { messages } = await (await connect(server.url)).request('history', { profile: 'grouped-follow' });
  const work = { id: messages.find(message => message.kind === 'work')!.i, n: 1 }, general = copied(GROUPED_REPORTS[1][2]);
  await box.fill(citing([cite('All four round-1 MUSTs are fixed', work), cite(general, work), cite('review of #11952', work)], 'Which?'));
  await box.press('Enter');
  await page.getByText('reply', { exact: true }).waitFor();
  const quotes = page.locator('[data-cites]').last().locator('[data-cited]'), tab = (name: string) => page.getByRole('tab', { name });
  const lit = () => page.evaluate(() => {
    const [range] = [...CSS.highlights.get('jumped')?.values() ?? []], element = document.querySelector<HTMLElement>('[data-jumped]');
    return { words: range instanceof Range ? range.toString() : undefined, report: element?.dataset.report, how: element?.dataset.jumped };
  });
  const follow = async (at: number) => {
    await page.waitForFunction(() => !document.querySelector('[data-jumped]'), undefined, { timeout: 4000 });
    await quotes.nth(at).click();
    await page.waitForFunction(() => document.querySelector('[data-jumped]'));
    return lit();
  };
  // Words of the second report, whose tab is not shown: its tab is shown, and they are lit in it.
  assert.equal(await tab('Security review #11952').getAttribute('aria-selected'), 'true');
  assert.deepEqual(await follow(0), { words: 'All four round-1 MUSTs are fixed', report: '1', how: 'words' });
  assert.equal(await tab('General review #11952').getAttribute('aria-selected'), 'true');
  // The second report cited whole, as it is copied (its Markdown): back on the first tab, it shows the second and lights all of it.
  await tab('Security review #11952').click();
  assert.deepEqual(await follow(1), { words: undefined, report: '1', how: '' });
  assert.equal(await tab('General review #11952').getAttribute('aria-selected'), 'true');
  // Words that two of the reports have go to the message in the memory view, not to one of them.
  await page.waitForFunction(() => !document.querySelector('[data-jumped]'), undefined, { timeout: 4000 });
  await quotes.nth(2).click();
  await page.getByRole('heading', { name: 'Memory view' }).waitFor();
  await page.locator('[data-found]').waitFor();
  await page.context().close();
});

test('a quote of reports that came together goes to one only where it is of that one alone: not to a report that only begins like it, nor past one that is only how it ended', async () => {
  const page = await open('groups-alike', { width: 1280, height: 560 }), box = page.getByRole('textbox', { name: 'Message' });
  const { messages } = await (await connect(server.url)).request('history', { profile: 'groups-alike' });
  const [alike, checks] = messages.filter(message => message.kind === 'work').map(({ i }) => ({ id: i, n: 1 }));
  await box.fill(citing([cite('Stopped by you.', checks), cite('LGTM for release. No issues.', alike), cite('LGTM', alike)], 'Which?'));
  await box.press('Enter');
  await page.getByText('reply', { exact: true }).waitFor();
  const quotes = page.locator('[data-cites]').last().locator('[data-cited]'), tab = (name: string) => page.getByRole('tab', { name });
  const follow = async (at: number) => {
    await page.waitForFunction(() => !document.querySelector('[data-jumped]'), undefined, { timeout: 4000 });
    await quotes.nth(at).click();
    await page.waitForFunction(() => document.querySelector('[data-jumped]'));
    return page.evaluate(() => {
      const [range] = [...CSS.highlights.get('jumped')?.values() ?? []], element = document.querySelector<HTMLElement>('[data-jumped]');
      return { words: range instanceof Range ? range.toString() : undefined, report: element?.dataset.report };
    });
  };
  // A report that is only how it ended is where it is cited from: its tab, not the other one's.
  assert.equal(await tab('Finish').getAttribute('aria-selected'), 'true');
  assert.deepEqual(await follow(0), { words: 'Stopped by you.', report: '1' });
  assert.equal(await tab('Stop me').getAttribute('aria-selected'), 'true');
  assert.deepEqual(await follow(1), { words: 'LGTM for release. No issues.', report: '1' });
  assert.equal(await tab('Review B').getAttribute('aria-selected'), 'true');
  // "LGTM" is one report whole and the start of the other: it could be either, so it is the message in the memory view.
  await page.waitForFunction(() => !document.querySelector('[data-jumped]'), undefined, { timeout: 4000 });
  await quotes.nth(2).click();
  await page.getByRole('heading', { name: 'Memory view' }).waitFor();
  await page.locator('[data-found]').waitFor();
  await page.context().close();
});

test('a memory line says who said it by an icon in place of its tag, selected whole it is its words alone, and the pointer on it moves none of them', async () => {
  const page = await open('gutter'), lines = page.locator('[data-line]');
  await page.keyboard.press('Alt+m');
  // 0+8, 8+2, then a message a line: the result of a spawn, a reply, a report and a reply.
  await lines.nth(5).waitFor();
  const who = (at: number) => lines.nth(at).getByRole('img').first().getAttribute('aria-label');
  assert.deepEqual(await Promise.all([2, 3, 4].map(who)), ['Result of spawn', 'Agent', 'Report']);
  assert.ok(await lines.nth(0).getByRole('img', { name: 'You' }).count() > 0);
  // Selected from its first letter to its last, a line is what it says, without its tags, badge, time or number.
  const whole = (at: number) => lines.nth(at).evaluate(line => { const range = document.createRange(); range.selectNodeContents(line); getSelection()?.removeAllRanges(); getSelection()?.addRange(range); return getSelection()?.toString().trim(); });
  assert.equal(await whole(3), 'Started two agents. I\'ll tell you when they report.');
  const summary = await whole(0) ?? '';
  assert.ok(summary.startsWith('The shutdown test fails on Windows.') && !/\b(user|talk|tool): /.test(summary) && !/\d:\d\d/.test(summary), summary);
  await page.evaluate(() => getSelection()?.removeAllRanges());
  // The button that cites it has its room kept beside the words and the time, so the pointer on the line moves nothing.
  const words = lines.nth(3).locator('[data-cite]'), before = await words.boundingBox(), time = await lines.nth(3).getByText(/ · 11$/).boundingBox();
  await lines.nth(3).hover();
  const button = page.getByRole('button', { name: 'Cite this line' }).nth(3);
  await page.waitForFunction(at => getComputedStyle(document.querySelectorAll('[aria-label="Cite this line"]')[at].parentElement!).opacity === '1', 3);
  const [after, cite] = await Promise.all([words.boundingBox(), button.boundingBox()]);
  assert.ok(before && after && cite && time);
  assert.deepEqual(after, before);
  assert.ok(cite.x >= before.x + before.width && cite.x >= time.x + time.width, 'the button is beside the words and the time, not over them');
});

test('reports that arrived together are tabs: the arrows go from one to the next, find shows the tab it found in, Esc on a tab still stops the run, and as sections all are in sight', async t => {
  const client = await connect(server.url), page = await open('grouped'), reports = page.getByRole('tablist', { name: 'Reports' }), tab = (name: string) => reports.getByRole('tab', { name });
  t.after(async () => { await client.request('setSettings', { reports: 'tabs' }); client.close(); });
  const selected = async () => (await reports.getByRole('tab', { selected: true }).textContent())?.trim();
  await tab('Security review #11952').focus();
  await page.keyboard.press('ArrowRight');
  assert.deepEqual([await selected(), await focused(page)], ['General review #11952', 'General review #11952']);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  assert.deepEqual([await selected(), await focused(page)], ['Security review #11952', 'Security review #11952']);
  // What is found in a tab that is not shown is shown, tab and all; closed, find gives the focus to the tab shown, when what had
  // it is in the tab it hid.
  await page.getByRole('tabpanel').getByRole('button', { name: 'Copy this report' }).focus();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('registry.npmjs');
  await page.getByRole('search', { name: 'Find in chat' }).getByText('1/1', { exact: true }).waitFor();
  await page.getByText('503 Service Unavailable from registry.npmjs.org').waitFor();
  assert.equal(await selected(), 'Check the npm tarball');
  await page.keyboard.press('Escape');
  assert.equal(await focused(page), 'Check the npm tarball');
  await run(page);
  await tab('Check the npm tarball').focus();
  await stops(page, 'on a report\'s tab');
  // As sections, each report is in sight under its name, the stopped one in a few words and what its agent last wrote.
  await client.request('setSettings', { reports: 'sections' });
  await page.getByRole('region', { name: 'How T3 Code groups reports' }).getByText('Stopped by you.').waitFor();
  assert.equal(await reports.count(), 0);
  assert.equal(await page.getByText('do not redo or delegate').count(), 0);
});

test('a profile tab is dragged to another place, where it stays when the page is opened again; a press that barely moves is still a click, and ✕ still closes', async () => {
  const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
  await context.addInitScript(saved => { if (!localStorage.getItem('optchat-app')) localStorage.setItem('optchat-app', saved); }, JSON.stringify({ tabs: ['ant', 'bee', 'cat'], profile: 'ant', selected: {} }));
  const page = await context.newPage(), bar = page.getByRole('tablist', { name: 'Profiles' }), tab = (name: string) => bar.getByRole('tab', { name });
  const order = () => bar.getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.querySelector('.truncate')?.textContent));
  const drag = async (name: string, by: number, steps = Math.max(2, Math.round(Math.abs(by) / 8))) => {
    const box = await tab(name).boundingBox() ?? assert.fail(`No tab ${name}`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + by, box.y + box.height / 2, { steps });
    await page.mouse.up();
  };
  await page.goto(server.page);
  await tab('cat').waitFor();
  const width = (await tab('bee').boundingBox())?.width ?? 0;
  // The last tab dragged to the front, past two: the one in front is still the one that was, so its release was no click.
  await drag('cat', -2.5 * width);
  assert.deepEqual(await order(), ['cat', 'ant', 'bee']);
  // Past two in a single move, let go at once: it is past both.
  await drag('cat', 2.5 * width, 1);
  assert.deepEqual(await order(), ['ant', 'bee', 'cat']);
  await drag('cat', -2.5 * width, 1);
  assert.deepEqual(await order(), ['cat', 'ant', 'bee']);
  assert.equal(await tab('ant').getAttribute('aria-selected'), 'true');
  // Back a little, its edge not past the middle of its neighbour: it goes back to its place. A little more, and they swap.
  await drag('cat', width / 4);
  assert.deepEqual(await order(), ['cat', 'ant', 'bee']);
  await drag('cat', width * 0.75);
  assert.deepEqual(await order(), ['ant', 'cat', 'bee']);
  await page.reload();
  await tab('cat').waitFor();
  assert.deepEqual(await order(), ['ant', 'cat', 'bee']);
  // Pressed and moved less than the few pixels a drag needs, a tab is clicked.
  await drag('bee', 2);
  await bar.getByRole('tab', { name: 'bee', selected: true }).waitFor();
  await tab('cat').hover();
  await bar.getByRole('button', { name: 'Close cat' }).click();
  assert.deepEqual(await order(), ['ant', 'bee']);
  await context.close();
});

async function sidebarPage() {
  const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
  await context.addInitScript(saved => { if (!localStorage.getItem('optchat-app')) localStorage.setItem('optchat-app', saved); }, JSON.stringify({ tabs: ['ant', 'bee'], profile: 'ant', selected: {} }));
  await context.addInitScript(dismissed => localStorage.setItem('optchat-app-cut-off', dismissed), JSON.stringify(Object.fromEntries(readdirSync(join(home, 'profiles')).map(name => [name, Number.MAX_SAFE_INTEGER]))));
  const page = await context.newPage();
  await page.goto(server.page);
  return page;
}

test('dragging the sidebar resizes it, and dragging it away keeps its last width for reopening', async () => {
  const page = await sidebarPage(), edge = page.getByRole('separator', { name: 'Resize sidebar' });
  const width = () => page.getByRole('navigation', { name: 'Windows' }).evaluate(nav => nav.getBoundingClientRect().width);
  const drag = async (x: number) => {
    await edge.hover();
    await page.mouse.down();
    await page.mouse.move(x, 300, { steps: 5 });
    await page.mouse.up();
  };
  await drag(900);
  assert.equal(await width(), 420);
  await page.setViewportSize({ width: 960, height: 800 });
  await page.waitForFunction(() => document.querySelector('nav')?.offsetWidth === 320);
  await page.setViewportSize(WIDE);
  await page.waitForFunction(() => document.querySelector('nav')?.offsetWidth === 420);
  await drag(290);
  assert.equal(await width(), 290);
  await drag(1);
  await edge.waitFor({ state: 'detached' });
  await page.reload();
  await page.getByRole('button', { name: 'Toggle the sidebar', pressed: false }).click();
  assert.equal(await width(), 290);
  await edge.press('ArrowLeft');
  assert.equal(await width(), 274);
  await page.setViewportSize(NARROW);
  await page.getByRole('button', { name: 'Toggle the sidebar', pressed: false }).click();
  assert.equal(await edge.count(), 0);
  await page.context().close();
});

test('the sidebar closed beside the chat stays closed in another profile, after Settings and when the page is opened again, till ⌘B or its button opens it', async () => {
  const page = await sidebarPage(), windows = page.getByRole('navigation', { name: 'Windows' }), toggle = page.getByRole('button', { name: 'Toggle the sidebar' });
  const closed = async (where: string) => {
    await page.getByRole('textbox', { name: 'Message' }).waitFor();
    await page.waitForTimeout(200);
    assert.equal(await windows.count(), 0, `The sidebar opened again ${where}.`);
  };
  await windows.waitFor();
  await page.keyboard.press('ControlOrMeta+b');
  await windows.waitFor({ state: 'detached' });
  await page.getByRole('tablist', { name: 'Profiles' }).getByRole('tab', { name: 'bee' }).click();
  await closed('in another profile');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'General' }).waitFor();
  await page.getByRole('button', { name: 'Settings' }).click();
  await closed('after Settings');
  await page.reload();
  await closed('when the page was opened again');
  await page.keyboard.press('ControlOrMeta+b');
  await windows.waitFor();
  await toggle.click();
  await windows.waitFor({ state: 'detached' });
  // Over a narrow chat it is open for one pick, and what it is beside a wide one is not changed by that.
  await page.setViewportSize(NARROW);
  await toggle.click();
  await page.getByRole('button', { name: 'Close the sidebar' }).waitFor();
  await page.keyboard.press('Escape');
  await windows.waitFor({ state: 'detached' });
  await page.setViewportSize(WIDE);
  await closed('beside a wide chat after it was open over a narrow one');
  await toggle.click();
  await windows.waitFor();
  await page.context().close();
});

test('enabling signed-in Chrome requires confirmation, with Cancel focused first', async t => {
  const at = join(home, 'chrome'), commands: string[] = [];
  createProfile(at, 'studio');
  const manifest = join(home, 'pi', 'pi-optchat', 'package.json'), saved = readFileSync(manifest);
  writeFileSync(manifest, JSON.stringify({ name: 'pi-optchat', version: '0.16.1' }));
  t.after(() => writeFileSync(manifest, saved));
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi, driver: {
    probe: async () => ({ os: 'darwin', ready: true, installed: true, binary: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      daemon: { running: true, pid: commands.length ? 22 : 21, mode: 'standard', launchAgent: false, existingProfileGrant: commands.length > 0 } }),
    run: async command => { commands.push(command); },
  } });
  t.after(() => own.close());
  const page = await browser.newPage({ viewport: WIDE, reducedMotion: 'reduce' });
  await page.goto(own.page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Settings').click();
  await page.getByRole('tab', { name: 'Profile' }).click();
  await button('Check setup').click();
  const enable = button('Enable signed-in Chrome…');
  await enable.click();
  assert.equal(await focused(page), 'Cancel');
  await page.keyboard.press('Enter');
  await enable.waitFor();
  assert.deepEqual(commands, []);
  await enable.click();
  await button('Restart and enable').click();
  await page.getByText('Cua allows signed-in Chrome', { exact: false }).waitFor();
  assert.equal(commands.length, 2);
  assert.equal(await enable.count(), 0);
});

test('the settings are in tabs: the arrows go from one to the next, the page opens again on the last one, and Esc closes it while the run goes on', async () => {
  const page = await open('tabs'), settings = page.getByRole('button', { name: 'Settings' }), theme = page.getByRole('textbox', { name: 'Folder for new windows' });
  await run(page);
  await settings.click();
  await theme.waitFor();
  await page.getByRole('tab', { name: 'General', selected: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('radiogroup', { name: 'Color scheme' }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('textbox', { name: 'SSH host or user@host' }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('tab', { name: 'Packages', selected: true }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('textbox', { name: 'Max active agents' }).waitFor();
  assert.equal(await theme.count(), 0);
  assert.equal(await focused(page), 'Profile');
  await page.getByText('Computer Use needs pi-optchat 0.16.0', { exact: false }).waitFor();
  assert.equal(await page.getByRole('switch', { name: 'Computer Use' }).count(), 0);
  assert.deepEqual(await page.getByRole('tab').evaluateAll(tabs => tabs.map(tab => (tab as HTMLElement).tabIndex)), [-1, -1, -1, -1, 0, -1]); // One stop for Tab.
  await page.keyboard.press('End');
  const instructions = page.getByRole('textbox', { name: 'Instructions' });
  await instructions.fill('Not saved yet.');
  await page.getByRole('tab', { name: 'Instructions' }).focus();
  // What was typed and not saved is there again on the way back.
  await page.keyboard.press('ArrowRight');
  await theme.waitFor();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await instructions.inputValue(), 'Not saved yet.');
  assert.equal(await focused(page), 'Instructions');
  await goesOn(page, 'on a tab of the settings');
  await settings.click();
  await page.getByRole('tab', { name: 'Instructions', selected: true }).waitFor();
  // While a chat still needs something, the page opens on General, where that is said.
  const optchat = join(home, 'pi', 'pi-optchat', 'package.json'), again = page.getByRole('button', { name: 'Check again' }), old = page.getByText('Older than').first();
  writeFileSync(optchat, JSON.stringify({ name: 'pi-optchat', version: '0.11.0' }));
  await page.getByRole('tab', { name: 'General' }).click();
  await again.click();
  await old.waitFor();
  await page.getByRole('tab', { name: 'Instructions' }).click();
  await page.getByRole('button', { name: 'Close the settings' }).click();
  await settings.click();
  await page.getByRole('tab', { name: 'General', selected: true }).waitFor();
  writeFileSync(optchat, JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
  await again.click();
  await old.waitFor({ state: 'detached' });
});

test('a theme is picked in Appearance: a card for light and dark, a round for one; the sidebar art goes with it until it is turned off; a file of yours that is no theme says why', async t => {
  const folder = join(home, 'app', 'themes');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'dusk.json'), JSON.stringify({ version: 1, name: 'Dusk', appearance: 'dark', colors: { background: '#101820' } }));
  writeFileSync(join(folder, 'evil.json'), JSON.stringify({ version: 1, name: 'Evil', appearance: 'light', colors: { background: 'url(https://example.com/x)' } }));
  const client = await connect(server.url);
  t.after(async () => { await client.request('setSettings', { theme: 'system', palette: { light: null, dark: null }, art: true }); client.close(); });
  const page = await open('tabs'), background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const variable = (name: string) => page.evaluate(name => document.documentElement.style.getPropertyValue(name), name);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Appearance' }).click();
  await page.getByText('Light', { exact: true }).click();
  const own = await background();
  // A card is used in both appearances it has: Grove in light now, and in dark once the scheme is dark.
  await page.getByRole('button', { name: 'Use Grove', exact: true }).click();
  await page.getByRole('button', { name: 'Use Grove in light mode', pressed: true }).waitFor();
  assert.equal(await variable('--background'), 'oklch(0.972369 0.005497 157.15)');
  assert.notEqual(await background(), own);
  // A round is used in its appearance only: Dusk in dark, and light stays Grove.
  await page.getByRole('button', { name: 'Use Dusk in dark mode' }).click();
  await page.getByRole('button', { name: 'Use Dusk in dark mode', pressed: true }).waitFor();
  assert.equal(await variable('--background'), 'oklch(0.972369 0.005497 157.15)');
  await page.getByText('Dark', { exact: true }).click();
  await page.locator('html.dark').waitFor();
  assert.equal(await variable('--background'), '#101820');
  // What Dusk does not name is the app's own in dark.
  assert.equal(await variable('--sidebar'), '');
  // The file that is no theme is a card that says why, and is never drawn.
  await page.getByText('Not a theme. "background" is no colour').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Use Evil' }).count(), 0);
  // Grove has a night sky at the top of the sidebar; Dusk has none, and the switch takes Grove's away.
  const art = page.locator('[data-art-drawing]');
  await page.getByText('Light', { exact: true }).click();
  await page.getByRole('button', { name: 'Close the settings' }).click();
  await art.waitFor();
  await page.getByRole('button', { name: 'Settings' }).click();
  // Its thumb lies over it, in the label that turns it; it is off once the server has kept that.
  await page.getByRole('switch', { name: 'Sidebar art' }).click({ force: true });
  await page.getByRole('switch', { name: 'Sidebar art', checked: false }).waitFor();
  await page.getByRole('button', { name: 'Close the settings' }).click();
  await page.getByRole('navigation', { name: 'Windows' }).waitFor();
  assert.equal(await art.isVisible(), false);
});

test('Ask my agent copies or cites the same theme error, keeping Main intact and the fix editable until sent', async () => {
  const folder = join(home, 'app', 'themes'), file = join(folder, 'Warm light.json');
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, '{');
  const page = await open('diagnostics'), box = page.getByRole('textbox', { name: 'Message' });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await box.fill('keep my draft');
  const settings = page.getByRole('button', { name: 'Settings' });
  await settings.click();
  await page.getByRole('tab', { name: 'Appearance' }).click();
  const card = page.locator('[data-theme="Warm light.json"]');
  await card.getByRole('button', { name: 'Copy diagnostics' }).click();
  const snapshot = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(snapshot, /It is not JSON/);
  assert.ok(snapshot.includes(file));
  await card.getByRole('button', { name: 'Ask my agent' }).click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  const citation = page.getByRole('list', { name: 'Cited in the message' }).getByRole('listitem');
  assert.equal(await citation.getAttribute('title'), snapshot);
  assert.equal(await citation.innerText(), 'Invalid theme: Warm light.json');
  assert.equal(await box.locator('[data-text]').getAttribute('data-text'), `@"${file}"`);
  await page.keyboard.type(' Please.');
  assert.match(await value(box), /Please\.$/);
  await page.getByRole('button', { name: 'Main chat' }).click();
  assert.equal(await value(box), 'keep my draft');
  // Returning to Settings reopens Appearance and checks the file, not the agent's word.
  writeFileSync(file, JSON.stringify({ version: 1, name: 'Warm light', appearance: 'light', colors: { background: '#f5eedd' } }));
  await settings.click();
  await page.getByRole('button', { name: 'Use Warm light', exact: true }).waitFor();
  await card.waitFor({ state: 'detached' });
});

/** Waits for what the server does on its own, once the page has asked. */
async function until(done: () => boolean) {
  for (let tries = 0; tries < 100 && !done(); tries++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(done());
}

test('the instructions open in your editor, what was typed is saved first, and the field reads the file again when you are back', async () => {
  const directory = createProfile(home, 'editing'), file = join(directory, 'AGENTS.md');
  const page = await open('editing'), instructions = page.getByRole('textbox', { name: 'Instructions' });
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Instructions' }).click();
  await instructions.fill('Typed here.');
  launched.length = 0;
  await page.getByRole('button', { name: 'Open in VS Code' }).click();
  await page.getByRole('status').filter({ hasText: 'Saved' }).waitFor();
  await until(() => launched.length === 1);
  assert.equal(readFileSync(file, 'utf8'), 'Typed here.');
  assert.deepEqual(launched.pop(), { command: '/usr/local/bin/code', args: [file] });
  // The list has what was found; the one picked opens it and is the one from then on.
  const chevron = page.getByRole('button', { name: 'Open in…' }), list = page.getByRole('listbox', { name: 'Editors' });
  await chevron.click();
  assert.deepEqual(await list.getByRole('option').allInnerTexts(), ['Cursor', 'VS Code', 'Zed', 'Finder']);
  // The arrows walk it from the one in use, and Esc closes the list alone: the settings stay, and the focus is on the chevron.
  assert.equal(await focused(page), 'VS Code');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'Zed');
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  assert.equal(await focused(page), 'Open in…');
  await chevron.click();
  await page.getByRole('option', { name: 'Zed' }).click();
  await page.getByRole('button', { name: 'Open in Zed' }).waitFor();
  assert.equal(await focused(page), 'Open in Zed'); // Not the page: the option it was on is gone.
  await until(() => launched.length === 1);
  assert.deepEqual(launched.pop(), { command: '/Applications/Zed.app/Contents/MacOS/cli', args: [file] });
  // Changed in the editor: back in the window, the field has it, and typing not saved yet is never replaced.
  writeFileSync(file, 'Changed in Zed.');
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'Changed in Zed.');
  await instructions.fill('Typing.');
  writeFileSync(file, 'Changed again.');
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await page.waitForTimeout(300);
  assert.equal(await instructions.inputValue(), 'Typing.');
  // Typed while the file is read again: the file's text, which comes after, does not replace it.
  await instructions.fill('Changed in Zed.'); // What was read last.
  writeFileSync(file, 'Changed a third time.');
  await page.evaluate(() => {
    dispatchEvent(new Event('focus'));
    const field = document.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, 'Typed meanwhile.');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(300);
  assert.equal(await instructions.inputValue(), 'Typed meanwhile.');
  await page.context().close();
});

test('a field keeps the focus when Enter saves it, and when what was typed is refused', async () => {
  const page = await open('fields');
  await page.getByRole('button', { name: 'Settings' }).click();
  const folder = page.getByRole('textbox', { name: 'Folder for new windows' });
  await folder.fill('/tmp');
  await page.keyboard.press('Enter');
  assert.equal(await focused(page), 'Folder for new windows');
  await page.getByRole('tab', { name: 'Profile' }).click();
  const most = page.getByRole('textbox', { name: 'Max active agents' });
  await most.fill('3');
  await page.keyboard.press('Enter');
  await page.getByText('Saved.').waitFor();
  assert.equal(await focused(page), 'Max active agents');
  await most.fill('0');
  await page.keyboard.press('Enter');
  await page.getByRole('alert').filter({ hasText: 'Max active agents' }).waitFor();
  assert.equal(await focused(page), 'Max active agents');
  // The first profile's id, refused: the button that was pressed is off while it is asked, and the focus is not lost with it.
  const first = await open();
  await first.getByRole('textbox', { name: 'Profile ID' }).fill('not an id');
  await first.getByRole('button', { name: 'Create profile' }).click();
  await first.getByRole('alert').waitFor();
  assert.equal(await focused(first), 'Profile ID');
});

test('a profile is renamed in Settings → Profile: its tab and the list of profiles show the name at once, its id and folder stay, and an emptied name is the id again', async () => {
  const folder = createProfile(home, 'renamed'), files = readdirSync(folder).sort(), kept = () => JSON.parse(readFileSync(join(home, 'app', 'settings.json'), 'utf8')).names?.renamed;
  const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
  await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['ant', 'renamed'], profile: 'renamed', selected: {} }));
  const page = await context.newPage();
  await page.goto(server.page);
  await page.getByRole('tab', { name: 'renamed' }).waitFor();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Profile' }).click();
  const name = page.getByRole('textbox', { name: 'Display name' });
  assert.equal(await name.inputValue(), '');
  await name.fill('  Side Project ');
  await page.keyboard.press('Enter');
  await page.getByRole('tab', { name: 'Side Project' }).waitFor();
  await page.getByRole('heading', { name: 'Settings for Side Project' }).waitFor();
  assert.deepEqual([await name.inputValue(), await focused(page), kept()], ['Side Project', 'Display name', 'Side Project']);
  await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: 'Message' }).waitFor();
  await page.getByRole('button', { name: 'Open a profile' }).click();
  await page.locator('[role=listbox] [role=option]', { hasText: 'Side Project' }).getByText('renamed').waitFor();
  await page.keyboard.press('Escape');
  // Emptied, the profile is shown by its id again, and nothing of it is kept; pi-optchat's folder was never touched.
  await page.getByRole('button', { name: 'Settings' }).click();
  await name.fill('');
  await page.getByRole('tab', { name: 'Appearance' }).click();
  await page.getByRole('tab', { name: 'renamed' }).waitFor();
  assert.deepEqual([kept(), readdirSync(folder).sort()], [undefined, files]);
  await context.close();
});

test('a profile\'s tab is renamed from the desktop app\'s right-click Rename: Enter keeps the name, Esc what it was and the run goes on, an empty name is the id again, and a double-click renames nothing', async () => {
  createProfile(home, 'tabbed');
  const kept = () => JSON.parse(readFileSync(join(home, 'app', 'settings.json'), 'utf8')).names?.tabbed;
  const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
  await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['ant', 'tabbed'], profile: 'tabbed', selected: {} }));
  const page = await context.newPage(), box = page.getByRole('textbox', { name: 'Tab name' });
  await page.goto(server.page);
  await page.getByRole('textbox', { name: 'Message' }).waitFor();
  await run(page);
  // The shell asks the page which tab the right click was on, and says Rename with its event.
  const rename = async (tab: string) => {
    await page.getByRole('tab', { name: tab }).click({ button: 'right' });
    const profile = await page.evaluate(() => document.documentElement.dataset.menuTab) ?? '';
    await page.evaluate(([event, profile]) => dispatchEvent(new CustomEvent(event, { detail: { profile } })), [TAB_EVENT, profile]);
    await box.waitFor();
  };
  await page.getByRole('tab', { name: 'tabbed' }).dblclick();
  assert.equal(await box.count(), 0, 'a double-click on a tab renames nothing');
  await rename('tabbed');
  assert.deepEqual([await focused(page), await box.inputValue()], ['Tab name', 'tabbed']);
  await page.keyboard.type('Side Desk');
  await page.keyboard.press('Enter');
  await page.getByRole('tab', { name: 'Side Desk' }).waitFor();
  assert.equal(kept(), 'Side Desk');
  // Esc in the box is the box's: the name stays and the run goes on.
  await rename('Side Desk');
  await page.keyboard.type('Not kept');
  await goesOn(page, 'in the box a tab is renamed in');
  assert.deepEqual([await box.count(), await page.getByRole('tab', { name: 'Side Desk' }).count(), kept()], [0, 1, 'Side Desk']);
  await stops(page, 'once the box is gone');
  // Emptied, it is the id again, and the tabs still click and close.
  await rename('Side Desk');
  await clear(box);
  await page.keyboard.press('Enter');
  await page.getByRole('tab', { name: 'tabbed' }).waitFor();
  assert.equal(kept(), undefined);
  await page.getByRole('tab', { name: 'ant' }).click();
  await page.getByRole('tab', { name: 'ant' }).and(page.locator('[aria-selected=true]')).waitFor();
  await page.getByRole('tab', { name: 'tabbed' }).hover();
  await page.getByRole('button', { name: 'Close tabbed' }).click();
  await page.getByRole('tab', { name: 'tabbed' }).waitFor({ state: 'detached' });
  await context.close();
});

test('a formula is drawn by KaTeX and a price stays as written, and a table copies as Markdown or as CSV', async () => {
  const page = await open('formulas');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('.katex-display').waitFor();
  assert.equal(await page.locator('.katex').count(), 4, 'Three formulas inline and one on its own line.');
  await page.getByText('last week\'s $57.89 would have been about $340 without it.').waitFor();
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.getByRole('button', { name: 'Copy as CSV' }).click();
  assert.equal(await clipboard(), 'Role,Cost,Cache read\nMain chat,$36.41,92%\nSubagents,$19.45,88%\nCompactor,$2.02,71%');
  await page.getByRole('button', { name: 'Copy as Markdown' }).click();
  assert.match(await clipboard(), /^\| Role \| Cost \| Cache read \|\n\| --- \| ---: \| ---: \|\n[^]*\| Compactor \| \$2\.02 \| 71% \|$/);
  await page.context().close();
});

test('a wide table scrolls to a Find match, opens across the window and keeps its place on Esc', async () => {
  const page = await open('latency');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await run(page);
  const inline = page.locator('main .table-container'), expand = page.getByRole('button', { name: 'Expand table' });
  assert.ok(await inline.evaluate(box => box.scrollWidth > box.clientWidth), 'The chat squeezed the table into its column.');
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('PERF-3272');
  await page.waitForFunction(() => document.querySelector('main .table-container')!.scrollLeft > 0, null, { timeout: 3000 });
  await page.keyboard.press('Escape');
  const left = await inline.evaluate(box => box.scrollLeft);
  await expand.click();
  const dialog = page.getByRole('dialog', { name: 'Expanded table' }), table = dialog.locator('.table-container');
  assert.ok(await table.evaluate(box => box.scrollWidth === box.clientWidth), 'All eight columns fit across this window.');
  await dialog.getByRole('button', { name: 'Copy as CSV' }).click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Waits for a database lock,PERF-3272/);
  await goesOn(page, 'in the expanded table');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Expand table');
  assert.equal(await inline.evaluate(box => box.scrollLeft), left);
  await expand.click();
  await page.setViewportSize({ width: 420, height: 300 });
  assert.ok(await table.evaluate(box => box.scrollWidth > box.clientWidth && box.scrollHeight > box.clientHeight));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => {
    const box = document.querySelector('dialog .table-container');
    return box && box.scrollLeft > 0 && box.scrollTop > 0;
  }, null, { timeout: 3000 });
  await page.mouse.click(4, 4);
  await dialog.waitFor({ state: 'detached' });
});

test('a picture in an expanded table in a skill: clicks and scrolling stay inside, Esc closes one layer at a time', async () => {
  const page = await open('skill-table');
  await page.getByRole('button', { name: 'charts' }).click();
  const skill = page.getByRole('dialog', { name: 'Skill charts' });
  await skill.getByRole('button', { name: 'Expand table' }).click();
  const table = page.getByRole('dialog', { name: 'Expanded table' });
  await table.getByRole('columnheader').hover();
  await page.mouse.wheel(0, 100);
  await table.getByRole('button', { name: 'Show the image large: Cache share' }).click({ timeout: 3000 });
  const picture = page.getByRole('dialog', { name: 'The image, large' });
  await picture.locator('img').click({ timeout: 3000 });
  assert.ok(await picture.isVisible());
  await page.keyboard.press('Escape');
  await picture.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Show the image large: Cache share');
  await page.keyboard.press('Escape');
  await table.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Expand table');
  await page.keyboard.press('Escape');
  await skill.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'charts');
});

test('a reply shows a picture on this machine by its path, large on a click; one that is gone says so, and one on the web stays a link', async () => {
  const page = await open('pictured');
  const picture = page.getByRole('button', { name: 'Show the image large: Cache share by day' });
  // Drawn from the file: the server sent the page its bytes.
  await picture.locator('img').evaluate(img => img instanceof HTMLImageElement && (img.complete || new Promise(done => img.addEventListener('load', done, { once: true }))));
  assert.equal(await picture.locator('img').evaluate(img => img instanceof HTMLImageElement ? img.naturalWidth : 0), 120);
  await page.getByText(`No image at ${GONE}`).waitFor();
  assert.equal(await page.getByRole('link', { name: 'pricing' }).getAttribute('href'), 'https://example.com/pricing.png');
  await picture.click();
  const large = page.getByRole('dialog', { name: 'The image, large' });
  await large.waitFor();
  // The viewer draws the same file, and the one that is gone is no picture of the reply's to step to.
  assert.equal(await large.locator('img').getAttribute('src'), await picture.locator('img').getAttribute('src'));
  assert.match(await large.locator('img').getAttribute('src') ?? '', /^\/file\?/);
  assert.equal(await large.getByRole('button', { name: 'Next image' }).count(), 0);
  await page.context().close();
});

test('a remote agent’s raw report in the panel never shows a same-named picture or editor link from Home', async () => {
  const profile = 'remote-report', id = 'ab12', title = 'Check the chart';
  // The report arrived before the transcript: no [id · title] header on the agent’s own words.
  writeRun(createProfile(home, profile), { id, title, machine: 'lab', state: 'completed', started: 1, ended: 2,
    report: `See \`src/server/pi.ts\` and ![chart](${join(home, 'chart.png')})` });
  const control = await connect(server.url);
  await control.request('open', { profile, cwd: home });
  control.close();
  const page = await open(profile);
  await page.getByRole('button', { name: 'Agents and GitHub' }).click();
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/file');
  await agent(page, title).click();
  const picture = await response;
  assert.equal(new URL(picture.url()).searchParams.get('run'), id);
  assert.equal(picture.status(), 404);
  await panel(page).getByText('src/server/pi.ts', { exact: true }).waitFor();
  assert.equal(await panel(page).getByRole('button', { name: 'src/server/pi.ts' }).count(), 0);
});

test('a picture that failed while offline reloads once on reconnect, not on every window update', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('optchat-app', JSON.stringify({ tabs: ['pictured'], profile: 'pictured', selected: {} })));
  let attempts = 0, online = false;
  await page.route('**/file?*', route => {
    if (!new URL(route.request().url()).searchParams.get('path')?.endsWith('/chart.png')) return route.continue();
    attempts++;
    return online ? route.continue() : route.abort();
  });
  // Drop and restore just the remote link. The page's connection to its own server stays open.
  let status!: (offline: boolean) => void;
  await page.routeWebSocket('**/ws?*', socket => {
    socket.connectToServer();
    status = offline => socket.send(JSON.stringify({ push: 'window', window: {
      id: 'pictured/main', role: 'main', profile: 'pictured', cwd: home, status: 'idle', seq: 0, offline,
    } }));
  });
  await page.goto(server.page);
  await page.getByText('No image at').filter({ hasText: 'chart.png' }).waitFor();
  status(true);
  await page.getByText('Image unavailable offline').first().waitFor();
  status(true);
  online = true;
  status(false);
  const picture = page.getByRole('button', { name: 'Show the image large: Cache share by day' });
  await picture.locator('img').evaluate(async img => { if (img instanceof HTMLImageElement) await img.decode(); });
  assert.equal(attempts, 2);
});

test('an image that is pasted, dropped or chosen goes with the message, one that cannot says why, and in the chat it is shown large, where Esc is the picture\'s', async () => {
  const page = await open('images'), message = page.getByRole('textbox', { name: 'Message' });
  const red: Given = { name: 'red.png', type: 'image/png', data: png(64, [220, 60, 60]) }, blue: Given = { name: 'blue.png', type: 'image/png', data: png(64, [60, 90, 220]) };
  const waiting = page.getByRole('list', { name: 'Images to send' }).getByRole('listitem'), kept = page.locator('img[src^="/images/images/"]'), large = page.getByRole('button', { name: 'Show the image large' });
  await give(page, 'paste', [red]);
  await waiting.nth(0).waitFor();
  // Copied cells are text and a table with a picture of them: the text is what is wanted.
  await give(page, 'paste', [blue], { 'text/plain': 'a\tb', 'text/html': '<table><tr><td>a</td><td>b</td></tr></table>' });
  // A drop of two, one of them no image: the image goes along, and the other is refused in words.
  await give(page, 'drop', [blue, { name: 'notes.pdf', type: 'application/pdf', data: Buffer.from('%PDF') }]);
  await page.getByRole('alert').filter({ hasText: 'notes.pdf is not a PNG, JPEG, GIF or WebP image. Only those can be sent.' }).waitFor();
  assert.equal(await waiting.count(), 2);
  // Chosen with the button, and too large.
  await page.locator('input[type=file]').setInputFiles({ name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await page.getByRole('alert').filter({ hasText: 'huge.png is 10.0 MB. An image can be 10 MB at most.' }).waitFor();
  assert.equal(await waiting.count(), 2);
  // They wait while another window is looked at, and the one taken off does not go.
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('button', { name: 'Main chat' }).click();
  assert.equal(await waiting.count(), 2);
  await waiting.nth(0).getByRole('button', { name: 'Remove the image' }).click();
  assert.equal(await waiting.count(), 1);
  await message.fill('wait');
  await page.keyboard.press('Enter');
  await stop(page).waitFor();
  assert.equal(await waiting.count(), 0);
  // What was sent is in the chat at once, before the profile has it. Large over the page, Esc puts that away and nothing else.
  await large.click();
  await page.getByRole('dialog', { name: 'The image, large' }).waitFor();
  assert.equal(await focused(page), 'The image, large');
  // One picture is stepped through to no other.
  assert.equal(await page.getByRole('button', { name: 'Next image' }).count(), 0);
  await goesOn(page, 'with an image shown large');
  assert.equal(await page.getByRole('dialog', { name: 'The image, large' }).count(), 0);
  assert.equal(await focused(page), 'Show the image large');
  await message.focus();
  await stops(page, 'in the composer');
  // Once the run is over it is the profile's: the blue one, as it was sent.
  await kept.waitFor();
  assert.equal(await large.count(), 1);
  assert.deepEqual(Buffer.from(await (await page.request.get(new URL(await kept.getAttribute('src') ?? '', server.page).href)).body()), blue.data);
  // A file copied in Finder comes with its name, and the file is what is pasted. Enter before it is read sends nothing: the
  // message does not go without its image.
  await message.fill('and this one');
  await give(page, 'paste', [red], { 'text/plain': 'red.png' }, 'Enter');
  await waiting.nth(0).waitFor();
  assert.equal(await value(message), 'and this one');
  // An image is a message without a word.
  await message.fill('');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await kept.nth(1).waitFor();
  // An image in a reply is shown large too, when it is one the reply may draw: the profile's own.
  await give(page, 'paste', [red]);
  await waiting.nth(0).waitFor();
  await message.fill('a picture');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Show the image large: yours' }).click();
  await page.getByRole('dialog', { name: 'The image, large' }).waitFor();
  await page.mouse.click(5, 5); // Beside the picture.
  await page.getByRole('dialog', { name: 'The image, large' }).waitFor({ state: 'detached' });
  // A reply draws no other: an address elsewhere stays a link, which is the rule of `safe.ts` (test/markdown.test.ts).
});

test('the pictures of a message are stepped through with the arrows, a zoomed one is moved with a drag that leaves it open, and a new one starts fitted', async () => {
  const page = await open('gallery'), message = page.getByRole('textbox', { name: 'Message' }), large = page.getByRole('dialog', { name: 'The image, large' });
  // A picture larger than the window, which is fitted to it, and two small ones.
  await give(page, 'paste', [{ name: 'big.png', type: 'image/png', data: png(1200, [220, 60, 60]) }, { name: 'blue.png', type: 'image/png', data: png(64, [60, 90, 220]) }, { name: 'green.png', type: 'image/png', data: png(64, [60, 180, 90]) }]);
  await page.getByRole('list', { name: 'Images to send' }).getByRole('listitem').nth(2).waitFor();
  await message.fill('a picture');
  await page.keyboard.press('Enter');
  const replied = page.getByRole('button', { name: 'Show the image large: yours' });
  await replied.nth(2).waitFor();
  const counter = (text: string) => large.getByText(text, { exact: true }).waitFor({ timeout: 2000 }).catch(() => assert.fail(`The counter does not say ${text}.`));
  // Yours are a gallery of their own, not one with the reply's.
  await page.getByRole('button', { name: 'Show the image large', exact: true }).first().click();
  await counter('1 / 3');
  await page.keyboard.press('Escape');
  await large.waitFor({ state: 'detached' });
  // The reply's, from the second on: round the end with →, back with ←, and with the buttons.
  await replied.nth(1).click();
  await counter('2 / 3');
  await page.keyboard.press('ArrowRight');
  await counter('3 / 3');
  await page.keyboard.press('ArrowRight');
  await counter('1 / 3');
  await page.keyboard.press('ArrowLeft');
  await counter('3 / 3');
  await page.getByRole('button', { name: 'Next image' }).click();
  await counter('1 / 3');
  assert.equal(await large.locator('img').getAttribute('src'), await replied.nth(0).locator('img').getAttribute('src'));
  // The large one, zoomed with a click and moved with a drag, which closes nothing and zooms nothing again.
  const picture = large.locator('img'), view = large.locator('div:has(> img)');
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 1200);
  const fitted = (await picture.boundingBox())?.width ?? 0;
  assert.ok(fitted > 0 && fitted < 1200, `Fitted to the window, not ${fitted} wide.`);
  // A drag across it while it is fitted is no click: it stays fitted.
  const over = await picture.boundingBox();
  assert.ok(over);
  await page.mouse.move(over.x + over.width / 2, over.y + over.height / 2);
  await page.mouse.down();
  await page.mouse.move(over.x + over.width / 2 - 60, over.y + over.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.equal(Math.round((await picture.boundingBox())?.width ?? 0), Math.round(fitted), 'A drag zoomed a fitted picture.');
  await picture.click();
  assert.equal(Math.round((await picture.boundingBox())?.width ?? 0), Math.round(fitted * 2));
  const box = await view.boundingBox();
  assert.ok(box);
  const left = await view.evaluate(here => here.scrollLeft);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2 - 60, { steps: 5 });
  await page.mouse.up();
  const moved = () => view.evaluate(here => Math.round(here.scrollLeft));
  assert.equal(await moved(), Math.round(left + 80));
  assert.equal(await large.count(), 1, 'A drag closed the picture.');
  assert.equal(Math.round((await picture.boundingBox())?.width ?? 0), Math.round(fitted * 2), 'A drag zoomed the picture.');
  // Zoomed, the arrows move it before they step; 0 fits it again.
  await page.keyboard.press('ArrowLeft');
  await counter('1 / 3');
  assert.equal(await moved(), Math.round(left + 40));
  // At its right edge, → steps after all.
  await view.evaluate(here => { here.scrollLeft = here.scrollWidth; });
  await page.keyboard.press('ArrowRight');
  await counter('2 / 3');
  await page.keyboard.press('ArrowLeft');
  await counter('1 / 3');
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 1200);
  await picture.click();
  await page.keyboard.press('+');
  assert.equal(Math.round((await picture.boundingBox())?.width ?? 0), Math.round(fitted * 3));
  await page.keyboard.press('0');
  assert.equal(Math.round((await picture.boundingBox())?.width ?? 0), Math.round(fitted));
  // Zoomed, then another picture and back: it starts fitted.
  await picture.click();
  await page.keyboard.press('ArrowLeft');
  await counter('1 / 3');
  await page.getByRole('button', { name: 'Previous image' }).click();
  await counter('3 / 3');
  await page.getByRole('button', { name: 'Next image' }).click();
  await counter('1 / 3');
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 1200);
  assert.equal(Math.round((await picture.boundingBox())?.width ?? 0), Math.round(fitted));
  // Esc puts it away and nothing else, and the focus is on the picture it was opened from.
  await page.keyboard.press('Escape');
  await large.waitFor({ state: 'detached' });
  assert.equal(await focused(page), 'Show the image large: yours');
  await page.context().close();
});

test('a file the chat names opens in your editor when it is in the window\'s folder, and one that is not stays as written', async () => {
  // Its main window runs where the files are, whatever folder another test left the settings at.
  const control = await connect(server.url);
  await control.request('open', { profile: 'files', cwd: home });
  control.close();
  const page = await open('files');
  const pi = page.getByRole('button', { name: 'src/server/pi.ts:74' });
  // A file's name is the chat's text though it is a button: find finds it, and what runs from it into the words after it.
  await page.getByRole('button', { name: 'the shutdown test' }).waitFor();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('pi.test.ts covers it');
  await page.getByRole('search', { name: 'Find in chat' }).getByText('1/1', { exact: true }).waitFor({ timeout: 3000 }).catch(() => assert.fail('A file\'s name in a reply was not found.'));
  await page.keyboard.press('Escape');
  await pi.click();
  // A click on the code a link holds is one click on the link: the code is no button of its own, in a link to a file or not.
  await page.getByRole('button', { name: 'the shutdown test' }).locator('code').click();
  assert.equal(await page.getByRole('link', { name: 'src/server/pi.ts on GitHub' }).getByRole('button').count(), 0);
  await page.waitForTimeout(300);
  // The editor is yours (`code -g <file>:74`) or the system's text editor (`open -t <file>`): either way the file, whole.
  const named = (file: string) => launched.some(({ args }) => args.some(arg => arg.startsWith(join(realpathSync(home), file))));
  assert.ok(launched.length === 2 && named('src/server/pi.ts') && named('test/pi.test.ts'), JSON.stringify(launched));
  assert.equal(await page.getByRole('button', { name: 'src/server/wait.ts' }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'src/server/wait.ts' }).count(), 0);
  // A picture in a link to a file is the link's too: no button of its own to show it large.
  const again = await connect(server.url);
  await again.request('open', { profile: 'linked', cwd: home });
  again.close();
  const linked = await open('linked');
  await linked.locator('.file-link').waitFor();
  assert.equal(await linked.locator('.file-link button').count(), 0);
  await linked.context().close();
});

test('with motion on, a reply that streamed at a pace is all there once it has ended', async () => {
  const page = await open('paced', WIDE, 'no-preference');
  await page.getByRole('textbox', { name: 'Message' }).fill('hello');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Copy reply' }).waitFor();
  assert.equal(await page.locator('[data-cite] .chat-markdown').last().innerText(), 'reply');
  await page.context().close();
});

test('the desktop app\'s menu bar asks the page for what its keys run: each is done once, from whatever page is in front, and also when it asks before the page is ready', async () => {
  const page = await open('bar'), box = page.getByRole('textbox', { name: 'Message' }), theme = page.getByRole('textbox', { name: 'Folder for new windows' });
  const ask = (page: Page, action: string) => page.evaluate(action => { dispatchEvent(new CustomEvent('optchat-menu', { detail: action })); }, action);
  const client = await connect(server.url), memory = page.getByRole('heading', { name: 'Memory view' }), beside = page.getByRole('navigation', { name: 'Windows' });
  const connected = async () => (await client.request('windows', {})).windows.filter(window => window.profile === 'bar' && window.role === 'connected').length;
  /** What a key or the menu did is there, and is still there a moment later: done once, not undone by a second time. */
  const once = async (what: string, there: () => Promise<boolean>) => {
    for (let waited = 0; !await there(); waited += 100) { assert.ok(waited < 3000, `${what}: not done.`); await page.waitForTimeout(100); }
    await page.waitForTimeout(400);
    assert.ok(await there(), `${what}: done and undone.`);
  };
  try {
    // The settings: the menu opens them and never closes them. Their key, from a text field too, opens and closes them.
    await ask(page, 'settings');
    await once('Settings… in the menu', () => theme.isVisible());
    await ask(page, 'settings');
    await once('Settings… again', () => theme.isVisible());
    await page.keyboard.press('ControlOrMeta+,');
    await once('⌘, in the settings', async () => !await theme.isVisible());
    await box.focus();
    await page.keyboard.press('ControlOrMeta+,');
    await once('⌘, in the composer', () => theme.isVisible());
    // What is the chat's is done in the chat, which the settings give way to: one new window for one asking, and one for the key.
    await ask(page, 'newWindow');
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();
    await once('New Connected Window in the menu', async () => await connected() === 1 && !await theme.isVisible());
    await page.keyboard.press('ControlOrMeta+Shift+o');
    await once('⇧⌘O', async () => await connected() === 2);
    // The memory is the main chat's: asked for from a connected window it is shown there, with the keys in its search box,
    // by the menu and by the key alike.
    await ask(page, 'search');
    await memory.waitFor();
    assert.equal(await focused(page), 'Search the memory');
    await ask(page, 'memory');
    await once('Chat or Memory in the menu', async () => !await memory.isVisible());
    await page.getByRole('button', { name: 'New window' }).click();
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await memory.waitFor();
    assert.equal(await focused(page), 'Search the memory');
    await page.keyboard.press('Alt+m');
    await once('⌥M in the memory view', async () => !await memory.isVisible());
    // Find in Chat is the chat's bar, by the menu and by the key alike, and once for the two.
    await ask(page, 'find');
    await once('Find in Chat in the menu', async () => await focused(page) === 'Find in chat');
    await page.keyboard.press('ControlOrMeta+f');
    await once('⌘F with the bar open', async () => await page.getByRole('search', { name: 'Find in chat' }).count() === 1 && await focused(page) === 'Find in chat');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Alt+2');
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();
    await page.keyboard.press('Alt+m');
    await once('⌥M in a connected window', () => memory.isVisible());
    await page.keyboard.press('Alt+m');
    await once('⌥M again', async () => !await memory.isVisible());
    // From the usage page, which the menu opens too, the windows at the left are hidden once, and shown once by the key.
    await ask(page, 'usage');
    await page.getByRole('button', { name: 'Close the usage' }).waitFor();
    await ask(page, 'sidebar');
    await once('Show or Hide Sidebar in the menu', async () => await box.isVisible() && !await beside.isVisible());
    await page.keyboard.press('ControlOrMeta+b');
    await once('⌘B', () => beside.isVisible());

    // With the desktop preload, ⌘N opens one connected window even with the keys in the composer.
    await page.addInitScript(() => { globalThis.optchat = { pathOf: file => file.name }; });
    await page.reload();
    await box.click();
    const before = await connected();
    await page.keyboard.press('ControlOrMeta+n');
    await once('⌘N in the composer', async () => await connected() === before + 1);
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();

    // The panel as a sheet lies over the chat and has the keys: ⇧⌘F does nothing there, and the menu closes it to search.
    const narrow = await open('bar', NARROW);
    await narrow.getByRole('button', { name: 'Agents and GitHub' }).click();
    await narrow.locator('dialog[open]').waitFor();
    await ask(narrow, 'search');
    await narrow.getByRole('heading', { name: 'Memory view' }).waitFor();
    assert.deepEqual([await narrow.locator('dialog[open]').count(), await focused(narrow)], [0, 'Search the memory']);

    // The menu opens the window for what it asks, and asks as soon as the page has loaded, which is before it has the
    // profile, and its chat when nothing has opened that yet: it waits, and is done when the chat is there.
    const asksEarly = async (profile: string, then: string) => {
      const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
      await context.addInitScript(({ saved, then }) => {
        localStorage.setItem('optchat-app', saved);
        document.addEventListener('DOMContentLoaded', () => { dispatchEvent(new CustomEvent('optchat-menu', { detail: 'search' })); if (then) dispatchEvent(new KeyboardEvent(then, { key: 'Shift' })); });
      }, { saved: JSON.stringify({ tabs: [profile], profile, selected: {} }), then });
      const early = await context.newPage();
      await early.goto(server.page);
      return early;
    };
    const early = await asksEarly('cold', '');
    await early.getByRole('heading', { name: 'Memory view' }).waitFor({ timeout: 5000 }).catch(() => assert.fail('What the menu asked before the page was ready was not done.'));
    await early.locator('[data-line]').first().waitFor();
    assert.equal(await focused(early), 'Search the memory');
    // What still waits when a key is pressed is forgotten, and not done behind your back when the chat is there.
    const gone = await asksEarly('colder', 'keydown');
    await gone.getByRole('textbox', { name: 'Message' }).waitFor();
    await gone.waitForTimeout(500);
    assert.equal(await gone.getByRole('heading', { name: 'Memory view' }).count(), 0);

    // With no profile there is no chat to do it in: the keys go to where the first one is named.
    const first = await open();
    await first.getByRole('textbox', { name: 'Profile name' }).waitFor();
    await ask(first, 'newWindow');
    assert.equal(await focused(first), 'Profile name');
  } finally { client.close(); }
});

test('with motion on, what you open comes in, and with less motion it is there at once', async () => {
  for (const motion of ['no-preference', 'reduce'] as const) {
    const page = await open('sheet', NARROW, motion), cdp = await page.context().newCDPSession(page);
    // Fifty times slower, so that what is read is read while the thing comes in.
    await cdp.send('Animation.enable');
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.02 });
    const whole = motion === 'reduce', seen = (opacity: string, what: string) => assert.equal(Number(opacity) === 1, whole, `${what} is at ${opacity} of its opacity as it appears, with motion ${whole ? 'reduced' : 'on'}`);
    await page.getByRole('button', { name: 'Open a profile' }).click();
    seen(await page.getByRole('listbox', { name: 'Profiles' }).evaluate(list => getComputedStyle(list).opacity), 'the list of profiles');
    // The New Profile dialog, opened from under that list, and the shade behind it.
    await page.getByRole('button', { name: 'New profile…' }).click();
    const naming = page.locator('dialog[aria-label="New profile"]');
    seen(await naming.evaluate(dialog => getComputedStyle(dialog).opacity), 'the New Profile dialog');
    seen(await naming.evaluate(dialog => getComputedStyle(dialog, '::backdrop').opacity), 'the shade behind the New Profile dialog');
    await page.keyboard.press('Escape');
    await naming.waitFor({ state: 'detached' });
    // A sheet, and the shade behind it.
    await page.getByRole('button', { name: 'Agents and GitHub' }).click();
    const sheet = page.locator('dialog[aria-label="Agents and GitHub"]');
    seen(await sheet.evaluate(sheet => getComputedStyle(sheet).opacity), 'the sheet');
    seen(await sheet.evaluate(sheet => getComputedStyle(sheet, '::backdrop').opacity), 'the shade behind the sheet');
    // What was there does not come in again when the chat does: back from Settings, with a run going.
    await page.keyboard.press('Escape');
    await run(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('heading', { name: 'Settings' }).waitFor();
    await page.keyboard.press('Escape');
    await stop(page).waitFor();
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[class~="enter"]')].filter(entering => getComputedStyle(entering).opacity !== '1').map(entering => entering.outerHTML.slice(0, 80))), []);
    await page.context().close();
  }
});

test('a helper update waits for sessions; only a confirmed restart in Updates or Machines can interrupt them', async () => {
  const page = await open('chat'), calls = await updatePage(page, 'chat', { helperPending: true, helperLegacy: 'builder' });
  await page.getByRole('button', { name: 'Updates: 3 available' }).click();
  const updates = page.getByRole('dialog', { name: 'Updates' });
  await updates.getByText('Helper updates after agents and windows finish.').waitFor();
  await updates.getByRole('button', { name: 'Restart helper on studio' }).click();
  await updates.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(calls, []);
  await updates.getByRole('button', { name: 'Update all' }).click();
  await updates.getByRole('button', { name: 'Update all' }).waitFor({ state: 'detached' });
  assert.deepEqual(calls, [{ id: 'lab', what: 'all' }]);
  await updates.getByRole('button', { name: 'Restart helper on studio' }).click();
  await updates.getByRole('button', { name: 'Restart now' }).click();
  await updates.getByText('studio').waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Machines' }).click();
  assert.equal(await page.getByRole('button', { name: 'Restart helper on builder' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Restart helper on gpu' }).count(), 0);
  await page.getByRole('button', { name: 'Restart helper on studio' }).click();
  assert.deepEqual(calls.slice(1), [{ id: 'studio', what: 'helper' }]);
  await page.getByRole('button', { name: 'Restart now' }).click();
  await page.waitForFunction(() => !document.body.innerText.includes('Restart the helper on studio?'));
  assert.deepEqual(calls.slice(2), [{ id: 'studio', what: 'helper' }]);
});

test('Update all updates an on-demand machine but never forces a restart; the machine card asks first', async () => {
  const page = await open('chat'), calls = await updatePage(page, 'chat');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Updates: 3 available').click();
  assert.ok(await button('Update pi-optchat on gpu').isDisabled());
  await button('Update all').click();
  await button('Updates: 1 available').waitFor();
  assert.deepEqual(calls, [{ id: 'lab', what: 'all' }]);
  await page.keyboard.press('Escape');
  await button('Settings').click();
  await page.getByRole('tab', { name: 'Machines' }).click();
  assert.equal(await button('Update pi-optchat on lab').count(), 0);
  await button('Restart Pi on builder').click();
  await page.getByText(/interrupts agents and connected windows/).waitFor();
  assert.equal(calls.length, 1);
  await button('Restart now').click();
  await page.getByRole('region', { name: 'Updates on builder' }).waitFor({ state: 'detached' });
  assert.deepEqual(calls[1], { id: 'builder', what: 'restart' });
});

test('a failing remote machine in Update all does not block the app update', async () => {
  const page = await open('chat'), calls = await updatePage(page, 'chat', { fail: 'lab', appUpdate: { state: 'ready', version: '1.6.4' } });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Updates: 4 available').click();
  await button('Update all').click();
  await page.getByRole('alert').filter({ hasText: 'SSH disconnected' }).waitFor();
  assert.deepEqual(calls, [{ id: 'lab', what: 'all' }, { app: true }]);
});

test('the update button is always at the sidebar\'s foot, opens what is out of OptChat, Pi and pi-optchat, and does only what you click', async () => {
  // A server no updater spoke to, as one a browser is opened on: the button is there for Pi and pi-optchat, the app's own
  // update is not, and nothing asks the app's updater.
  const without = await open('chat'), plain = await connect(server.url), foot = without.getByRole('navigation', { name: 'Windows' }).getByRole('button', { name: /^Updates/ });
  await foot.click();
  const list = without.getByRole('dialog', { name: 'Updates' });
  // Nobody was asked what is out: it is not said to be up to date.
  await list.getByText('1.5.2 · not checked yet').waitFor();
  assert.deepEqual(await list.locator('li .font-medium').allTextContents(), ['Pi', 'pi-optchat']);
  await assert.rejects(plain.request('updateNow', {}), /does not update itself/);
  plain.close();
  await without.context().close();

  // The desktop app's: a server with an updater, which says what it is doing, and a Pi of its own whose pi-optchat from npm
  // falls behind what is out.
  const asked: { look?: boolean }[] = [], at = join(home, 'updates'), folder = join(at, 'pi'), installed = join(folder, 'pi-optchat'), script = { command: join(at, 'pi.sh'), args: [] };
  createProfile(at, 'updated');
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: '1.5.2', providers: ['anthropic'], optchat: '0.12.8', packages: { 'npm:pi-optchat': installed } }));
  writeFileSync(script.command, `#!/bin/sh\nFAKE_PI_HOME='${folder}' exec '${process.execPath}' '${join(import.meta.dirname, 'fake-pi.ts')}' "$@"\n`);
  chmodSync(script.command, 0o755);
  let optchat = '0.12.2', latestPi = '1.5.2';
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi: script, latest: async what => what === 'pi' ? latestPi : optchat, update: params => { asked.push(params); } });
  const visit = async (viewport = WIDE, reducedMotion: 'reduce' | 'no-preference' = 'reduce', selected: Record<string, string> = {}) => {
    const context = await browser.newContext({ viewport, reducedMotion });
    await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['updated'], profile: 'updated', selected }));
    const page = await context.newPage();
    await page.goto(own.page);
    await page.getByRole('textbox', { name: 'Message' }).waitFor();
    return page;
  };
  try {
    own.updating({ state: 'idle', looked: false });
    const page = await visit(), sidebar = page.getByRole('navigation', { name: 'Windows' }), button = sidebar.locator('[data-update]'), top = page.locator('header [data-update]');
    const popover = page.getByRole('dialog', { name: 'Updates' });
    await button.and(page.getByRole('button', { name: 'Updates', exact: true })).waitFor();
    // At the sidebar's foot, on the left, with its popover over it.
    const [spot, bar] = [await button.boundingBox(), await sidebar.boundingBox()];
    assert.ok(spot && bar && spot.y + spot.height > bar.y + bar.height - 16 && spot.x < bar.x + 16, JSON.stringify({ spot, bar }));
    await button.click();
    await popover.getByText('Not checked yet').waitFor();
    const [box] = [await popover.boundingBox()];
    assert.ok(box && spot && box.y + box.height <= spot.y, 'the popover opens over the button');
    // Check for updates looks for the app's own, quietly, and at Pi and pi-optchat again: here a newer pi-optchat is out.
    optchat = '0.12.8';
    await popover.getByRole('button', { name: 'Check for updates' }).click();
    await popover.getByText('0.12.2 → 0.12.8').waitFor();
    assert.deepEqual(asked, [{ look: true }]);
    await page.getByRole('button', { name: 'Updates: 1 available' }).waitFor();
    assert.equal(await button.getAttribute('data-updates'), '1');
    await popover.getByRole('button', { name: 'Update pi-optchat' }).waitFor();
    // An update of the app that is ready is one more, with its own button, which hands the click to the app.
    own.updating({ state: 'ready', version: '1.4.0' });
    await popover.getByText('1.4.0 is ready').waitFor();
    await page.getByRole('button', { name: 'Updates: 2 available' }).waitFor();
    await popover.getByRole('button', { name: 'Restart OptChat' }).click();
    assert.deepEqual(asked, [{ look: true }, {}]);
    // Update all: pi-optchat with Pi's own `pi update`, and once that went well the app's update, which asks before it restarts.
    await popover.getByRole('button', { name: 'Update all' }).click();
    await popover.getByText('0.12.8 · Up to date').waitFor();
    for (let tries = 0; asked.length < 3 && tries < 100; tries++) await page.waitForTimeout(50);
    assert.deepEqual(asked, [{ look: true }, {}, {}]);
    optchat = '0.12.8';
    // A download fills the ring: 40% of the way round.
    own.updating({ state: 'downloading', version: '1.4.0', percent: 40 });
    await popover.getByText('Downloading 1.4.0 · 40%').waitFor();
    const [whole, left] = await button.locator('circle').last().evaluate(ring => [Number(ring.getAttribute('stroke-dasharray')), Number(ring.getAttribute('stroke-dashoffset'))]);
    assert.ok(Math.abs(left / whole - 0.6) < 0.001, `${left} of ${whole}`);
    own.updating({ state: 'failed', error: 'GitHub answered 403.' });
    await popover.getByText('GitHub answered 403.').waitFor();

    // Esc closes it and gives the focus back to the button; a click anywhere else closes it too.
    await page.keyboard.press('Escape');
    await popover.waitFor({ state: 'detached' });
    assert.equal(await button.evaluate(element => element === document.activeElement), true);
    await button.click();
    await popover.waitFor();
    await page.getByRole('textbox', { name: 'Message' }).click();
    await popover.waitFor({ state: 'detached' });

    // With the sidebar closed, it is in the top row while there is something for you, and its popover opens under it.
    await page.getByRole('button', { name: 'Toggle the sidebar' }).click();
    await sidebar.waitFor({ state: 'detached' });
    await top.click();
    const [under, header] = [await popover.boundingBox(), await top.boundingBox()];
    assert.ok(under && header && under.y >= header.y + header.height, 'the popover opens under the button');
    await page.keyboard.press('Escape');
    // Nothing to say, and it is not there.
    own.updating({ state: 'idle', looked: true });
    await top.waitFor({ state: 'detached' });
    await page.context().close();

    // The narrow page's top row is full: a download is not shown there, only what is for you.
    own.updating({ state: 'downloading', version: '1.4.0', percent: 40 });
    const narrow = await visit(NARROW);
    await narrow.locator('header [data-update="downloading"]').waitFor({ state: 'attached' });
    assert.equal(await narrow.locator('header [data-update]').isVisible(), false);
    own.updating({ state: 'ready', version: '1.4.0' });
    await narrow.locator('header [data-update="ready"]').waitFor();
    await narrow.context().close();

    // At its narrowest, the top row's button is far to the right: its popover is held inside the window, buttons and all.
    optchat = '0.12.9';
    const least = await visit({ width: 380, height: 700 }), opened = least.getByRole('dialog', { name: 'Updates' });
    await least.locator('header').getByRole('button', { name: /^Updates/ }).click();
    await opened.getByRole('button', { name: 'Check for updates' }).click();
    const all = opened.getByRole('button', { name: 'Update all' });
    await all.waitFor();
    for (const part of [opened, all]) {
      const spot = await part.boundingBox();
      assert.ok(spot && spot.x >= 0 && spot.x + spot.width <= 380, JSON.stringify(spot));
    }
    await least.keyboard.press('Escape');
    // In the sidebar that lies over the narrow page, one Esc closes the popover and not the sidebar, and the next the sidebar.
    await least.getByRole('button', { name: 'Toggle the sidebar' }).click();
    const drawer = least.getByRole('navigation', { name: 'Windows' });
    await drawer.getByRole('button', { name: /^Updates/ }).click();
    await opened.waitFor();
    await least.keyboard.press('Escape');
    await opened.waitFor({ state: 'detached' });
    assert.equal(await drawer.isVisible(), true);
    await least.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await least.context().close();

    // The icon turns while the app looks, finishes its turn once the look is over, and stands still for whoever asked for
    // less motion.
    own.updating({ state: 'idle', looked: true });
    optchat = '0.12.8';
    const asks = await connect(own.url);
    await asks.request('setup', { fresh: true });
    asks.close();
    for (const motion of ['no-preference', 'reduce'] as const) {
      own.updating({ state: 'looking' });
      const moving = await visit(WIDE, motion), icon = moving.locator('[data-update="looking"] svg'), turns = () => moving.locator('[data-update] svg').first().evaluate(icon => getComputedStyle(icon).animationName);
      await icon.waitFor();
      assert.equal(await turns() !== 'none', motion === 'no-preference', motion);
      own.updating({ state: 'idle', looked: true });
      await moving.locator('[data-update="idle"]').waitFor();
      if (motion === 'no-preference') {
        assert.notEqual(await turns(), 'none', 'the turn it began is finished, not cut off');
        await moving.waitForFunction(() => getComputedStyle(document.querySelector('[data-update] svg')!).animationName === 'none', undefined, { timeout: 3000 });
      }
      await moving.context().close();
    }
    // A failed Pi update, unlike a failed desktop update, can go to the profile's agent.
    latestPi = '1.6.0';
    writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: '1.5.2', providers: ['anthropic'], stuck: true, packages: { 'npm:pi-optchat': installed } }));
    // After a restart, this server's first connected window will reuse the id saved by the previous one.
    const failure = await visit(WIDE, 'reduce', { updated: 'updated/1' }), dialog = failure.getByRole('dialog', { name: 'Updates' });
    const picked = () => failure.evaluate(() => JSON.parse(localStorage.getItem('optchat-app')!).selected.updated);
    assert.notEqual(await picked(), 'updated/1');
    await failure.getByRole('button', { name: /^Updates/ }).click();
    await dialog.getByRole('button', { name: 'Check for updates' }).click();
    await dialog.getByRole('button', { name: 'Update Pi', exact: true }).click();
    await dialog.getByRole('button', { name: 'Ask my agent' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await picked(), 'updated/1');
    const chip = failure.getByRole('list', { name: 'Cited in the message' }).getByRole('listitem');
    assert.match(await chip.getAttribute('title') ?? '', /pi.sh update self[\s\S]*cannot self-update/);
    await failure.getByRole('button', { name: 'Settings' }).click();
    const ask = failure.getByRole('button', { name: 'Ask my agent' });
    await ask.waitFor();
    // The same job stays available to copy even if Pi can no longer run a model.
    writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: '1.5.2', providers: [], packages: { 'npm:pi-optchat': installed } }));
    await failure.getByRole('button', { name: 'Check again' }).click();
    await failure.getByText('No model provider is logged in.').waitFor();
    assert.equal(await ask.count(), 0);
    assert.equal(await failure.getByRole('button', { name: 'Copy diagnostics' }).innerText(), 'Copy diagnostics');
    // Once the user updates Pi in a terminal, Check again removes both the failure and the diagnostics.
    writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: latestPi, providers: ['anthropic'], packages: { 'npm:pi-optchat': installed } }));
    await failure.getByRole('button', { name: 'Check again' }).click();
    await failure.getByText('No model provider is logged in.').waitFor({ state: 'detached' });
    assert.equal(await failure.getByText(/cannot self-update/).count(), 0);
    assert.equal(await failure.getByRole('button', { name: 'Copy diagnostics' }).count(), 0);
    await failure.context().close();
  } finally { await own.close(); }
});

test('Esc in the update button\'s popover closes it, and the run goes on', async () => {
  const page = await open('chat');
  await run(page);
  await page.getByRole('navigation', { name: 'Windows' }).getByRole('button', { name: /^Updates/ }).click();
  const popover = page.getByRole('dialog', { name: 'Updates' });
  await popover.waitFor();
  await goesOn(page, 'in the update button\'s popover');
  await popover.waitFor({ state: 'detached' });
  const client = await connect(server.url);
  await client.request('abort', { window: 'chat/main' });
  client.close();
  await page.context().close();
});

test('New Profile…: the menu and the list of profiles open a dialog that makes another profile and opens it; a name that will not do is said in it, Esc and Cancel make nothing, and a run in the profile behind it goes on', async () => {
  const at = join(home, 'naming');
  createProfile(at, 'alone');
  writeHistories(join(at, 'mac'), Date.now());
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi, histories: join(at, 'mac') }), client = await connect(own.url);
  const ask = (page: Page, action: string) => page.evaluate(action => { dispatchEvent(new CustomEvent('optchat-menu', { detail: action })); }, action);
  try {
    const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
    await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['alone'], profile: 'alone', selected: {} }));
    const page = await context.newPage();
    await page.goto(own.page);
    await page.getByRole('textbox', { name: 'Message' }).waitFor();
    const dialog = page.getByRole('dialog', { name: 'New profile' }), field = dialog.getByRole('textbox', { name: 'Profile name' }), id = dialog.getByRole('textbox', { name: 'Profile ID' }), create = dialog.getByRole('button', { name: 'Create profile' }), refused = dialog.getByRole('alert');
    const profiles = async () => (await client.request('profiles', {})).profiles.map(profile => profile.name);
    // Gone from the page, which is a frame after it is closed: a closed dialog says so at the next one.
    const closed = async (how: string) => { await page.locator('dialog[aria-label="New profile"]').waitFor({ state: 'detached', timeout: 3000 }).catch(() => assert.fail(`${how} did not close the dialog.`)); };
    await run(page);

    // The menu's New Profile… opens the dialog, with the keys in its name. Esc puts it away and does nothing else: nothing
    // is made, and the run behind it goes on.
    await ask(page, 'newProfile');
    await field.waitFor();
    assert.equal(await focused(page), 'Profile name');
    await field.fill('unmade');
    await goesOn(page, 'in the New Profile dialog');
    await closed('Esc');
    // Asked for by the menu while a list lies open on the page: Esc is the dialog's, which is the nearer of the two, and
    // the next one the list's.
    await page.getByRole('button', { name: 'Open a profile' }).click();
    await page.locator('[role=listbox]').waitFor();
    await ask(page, 'newProfile');
    await field.waitFor();
    await goesOn(page, 'in the New Profile dialog, over the list of profiles');
    await closed('Esc, over the list of profiles');
    assert.equal(await page.locator('[role=listbox]').count(), 1);
    await goesOn(page, 'in the list of profiles');
    assert.equal(await page.locator('[role=listbox]').count(), 0);
    // The other way in, and the only one in a browser: under the list of profiles. Cancel makes nothing either, and the focus
    // is where it was.
    await page.getByRole('button', { name: 'Open a profile' }).click();
    await page.getByRole('button', { name: 'New profile…' }).click();
    assert.equal(await field.inputValue(), '', 'what was typed and put away is not there again');
    await field.fill('unmade');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await closed('Cancel');
    assert.equal(await focused(page), 'Open a profile');
    assert.deepEqual(await profiles(), ['alone']);

    // No id, or a name with nothing an id can spell, is not asked for at all. The id follows the name as it is typed, until
    // it is typed itself. One that will not do, and one there is already, are refused in pi-optchat's words, in the dialog,
    // with the focus in the id; nothing is made, and nothing is said over the page.
    await ask(page, 'newProfile');
    assert.equal(await create.isDisabled(), true);
    await field.fill('   ');
    assert.equal(await create.isDisabled(), true);
    await field.fill('Kahoot Work');
    assert.equal(await id.inputValue(), 'kahoot-work');
    await id.fill('Not an id');
    await field.fill('Kahoot Work, again');
    assert.equal(await id.inputValue(), 'Not an id', 'an id typed by itself no longer follows the name');
    await page.keyboard.press('Enter');
    await refused.filter({ hasText: 'Profile names: 1–64 lowercase letters, digits, hyphens, or underscores.' }).waitFor();
    assert.equal(await focused(page), 'Profile ID');
    await id.fill('alone');
    assert.equal(await refused.count(), 0, 'what was said of the last id is gone once another is typed');
    await create.click();
    await refused.filter({ hasText: 'Profile already exists: alone' }).waitFor();
    assert.equal(await focused(page), 'Profile ID', 'the button that was pressed went off while it asked, and the focus is in the id again');
    assert.deepEqual([await profiles(), await page.getByRole('alert').count()], [['alone'], 1]);
    // Emptied, the id follows the name again.
    await id.fill('');
    assert.equal(await id.inputValue(), 'kahoot-work-again');

    // A name that will do: the profile is made, and opened in a tab beside the first and put in front, behind the dialog's
    // second step, which asks what history it brings with the keys on the way to the Import page. The spaces around the name
    // are not part of it, and a name that is its id is none. Esc there starts it empty, with the keys in its chat, and does nothing else.
    const bring = page.getByRole('dialog', { name: 'Bring your history' }), brought = async (how: string) => { await page.locator('dialog[aria-label="Bring your history"]').waitFor({ state: 'detached', timeout: 3000 }).catch(() => assert.fail(`${how} did not close the dialog.`)); };
    await field.fill(' second ');
    await page.keyboard.press('Enter');
    await bring.waitFor();
    await page.getByRole('tab', { name: 'second' }).and(page.locator('[aria-selected=true]')).waitFor();
    assert.equal(await focused(page), 'Choose what to import…');
    await page.keyboard.press('Escape');
    await brought('Esc on its second step');
    await page.getByRole('textbox', { name: 'Message' }).waitFor();
    assert.deepEqual([await profiles(), await focused(page)], [['alone', 'second'], 'Message']);
    // It is as a first profile is: pi-optchat's own settings and instructions, and nothing else.
    assert.deepEqual(readdirSync(join(at, 'profiles', 'second')).sort(), ['AGENTS.md', 'config.json']);
    // The first profile's chat was left alone: it is still at work, and is stopped from its own page.
    assert.equal((await client.request('windows', {})).windows.find(window => window.id === 'alone/main')?.status, 'running');
    await page.getByRole('tab', { name: 'alone' }).click();
    await stop(page).waitFor();
    await stops(page, 'in the first profile, after another was made');

    // From another page, the settings: the dialog lies over them, and the new profile's chat takes their place. Named apart
    // from its id, it is shown by its name everywhere, and made under its id: its folder is the id's.
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('textbox', { name: 'Folder for new windows' }).waitFor();
    await ask(page, 'newProfile');
    await field.fill('Research Notes');
    await id.fill('third');
    await create.click();
    await bring.waitFor();
    await page.getByRole('tab', { name: 'Research Notes' }).and(page.locator('[aria-selected=true]')).waitFor();
    assert.deepEqual(await profiles(), ['alone', 'second', 'third']);
    assert.deepEqual((await client.request('settings', {})).names, { third: 'Research Notes' });
    assert.equal(await page.getByRole('textbox', { name: 'Folder for new windows' }).count(), 0);
    // "Choose what to import…" opens the Import page on the new profile, with the sources whose cards were ticked picked
    // there; Esc there is the page's, and closes it.
    for (const card of ['Claude Code', 'Codex']) await bring.getByRole('checkbox', { name: new RegExp(`^${card}\\s*\\d`) }).click();
    await bring.getByRole('button', { name: 'Choose what to import…' }).click();
    await brought('Choosing what to import');
    await page.getByRole('heading', { name: 'Import into Research Notes' }).waitFor();
    const picked = page.getByRole('navigation', { name: 'Sources' }).locator('label:has(input:checked) .font-medium');
    await picked.first().waitFor();
    assert.deepEqual(await picked.allTextContents(), ['Claude Code', 'Codex']);
    await page.keyboard.press('Escape');
    await page.getByRole('textbox', { name: 'Message' }).waitFor();
    // The list of profiles has it by its name, in the order of the names, with its id beside it; one with no name is its id alone.
    await page.getByRole('button', { name: 'Open a profile' }).click();
    assert.deepEqual(await page.locator('[role=listbox] [role=option]').allTextContents(), ['alone', 'Research Notesthird', 'second']);
    await page.keyboard.press('Escape');
    await page.context().close();

    // With no profile yet the first page is where one is named: no dialog over it, and the keys in its name.
    const first = await open();
    await first.getByRole('textbox', { name: 'Profile name' }).waitFor();
    await ask(first, 'newProfile');
    await first.waitForTimeout(300);
    assert.deepEqual([await first.getByRole('dialog').count(), await focused(first)], [0, 'Profile name']);
    await first.context().close();
    // The first profile is asked what history it brings, in the dialog's second step alone, wherever it is named (the first
    // page and the settings share it: here the settings); starting empty puts the keys in its chat. With no history found on the Mac (no `histories`), it says so instead of offering cards, and its
    // way on is a ChatGPT export.
    const none = join(at, 'none');
    mkdirSync(none);
    const bare = await startServer({ home: none, app: join(none, 'app'), cwd: home, pi });
    try {
      const welcome = await (await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' })).newPage();
      await welcome.goto(bare.page);
      // Named in the settings, which have the first page's setup: they give way to the new chat and its second step.
      const theme = welcome.getByRole('textbox', { name: 'Folder for new windows' });
      await welcome.getByRole('textbox', { name: 'Profile name' }).waitFor();
      await welcome.keyboard.press('ControlOrMeta+Comma');
      await theme.waitFor();
      await welcome.getByRole('textbox', { name: 'Profile name' }).fill('first');
      await welcome.keyboard.press('Enter');
      const empty = welcome.getByRole('dialog', { name: 'Bring your history' });
      await empty.getByText(/No history from Claude Code, Codex or Pi was found on this /).waitFor();
      assert.deepEqual([await empty.getByText(/kept what you did/).count(), await empty.getByRole('checkbox').count(), await focused(welcome), await theme.count()], [0, 0, 'Bring a ChatGPT export…', 0]);
      // ⌘, opens no page under the dialog: started empty, the new chat is what is there.
      await welcome.keyboard.press('ControlOrMeta+Comma');
      await welcome.getByRole('button', { name: 'Start empty' }).click();
      await welcome.locator('dialog').waitFor({ state: 'detached' });
      await welcome.getByRole('textbox', { name: 'Message' }).waitFor();
      assert.deepEqual([await focused(welcome), await theme.count()], ['Message', 0]);
      await welcome.context().close();
    } finally { await bare.close(); }
    // While the setup lacks something (here no Pi at all) nothing could be imported: a profile made on the first page, or in the
    // dialog after it, is not asked what history it brings, and the dialog closes on its chat.
    const lacking = join(at, 'lacking');
    mkdirSync(lacking);
    writeHistories(join(lacking, 'mac'), Date.now());
    const unready = await startServer({ home: lacking, app: join(lacking, 'app'), cwd: home, pi: { command: join(lacking, 'no-such-pi'), args: [] }, histories: join(lacking, 'mac') });
    try {
      const welcome = await (await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' })).newPage();
      await welcome.goto(unready.page);
      // Once the page knows what the setup lacks: Pi, which the app could install.
      await welcome.getByRole('button', { name: 'Install' }).waitFor();
      await welcome.getByRole('textbox', { name: 'Profile name' }).fill('first');
      await welcome.keyboard.press('Enter');
      await welcome.getByRole('button', { name: 'Open a profile' }).waitFor();
      await ask(welcome, 'newProfile');
      await welcome.getByRole('textbox', { name: 'Profile name' }).fill('later');
      await welcome.keyboard.press('Enter');
      await welcome.locator('dialog').waitFor({ state: 'detached' });
      await welcome.getByRole('tab', { name: 'later' }).waitFor();
      assert.equal(await welcome.getByRole('dialog', { name: 'Bring your history' }).count(), 0);
      await welcome.context().close();
    } finally { await unready.close(); }
  } finally { client.close(); await own.close(); }
});

test('after a restart one bar offers to resume the agents Pi\'s close cut off, a line a profile, open or not: Resume opens the profile and resumes them, and a dismissed line stays away', async t => {
  const cut = join(home, 'restarted');
  // alpha's Pi crashed (its agent is still saved as working), beta's closed (pi-optchat marked its agents).
  writeRun(createProfile(cut, 'alpha'), { id: 'a0000001', state: 'running', started: 2000 });
  const beta = createProfile(cut, 'beta');
  for (const id of ['b0000001', 'b0000002']) writeRun(beta, { id, state: 'interrupted', started: 3000, ended: 3500, cutOff: true });
  const restarted = await startServer({ home: cut, app: join(cut, 'app'), cwd: home, pi });
  const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
  t.after(async () => { await context.close(); await restarted.close(); });
  await context.addInitScript(() => { if (!localStorage.getItem('optchat-app')) localStorage.setItem('optchat-app', JSON.stringify({ tabs: ['alpha'], profile: 'alpha', selected: {} })); });
  const page = await context.newPage();
  await page.goto(restarted.page);
  const lines = page.getByRole('status').filter({ hasText: 'cut off when Pi closed' });
  await lines.nth(1).waitFor();
  assert.deepEqual(await lines.allTextContents(), ['alpha · An agent was cut off when Pi closed.Resume', 'beta · 2 agents were cut off when Pi closed.Resume']);
  // beta is not open: Resume opens it in front, and resumes its agents through its Pi.
  await page.getByRole('button', { name: 'Resume the agents of beta' }).click();
  await page.getByRole('tab', { name: 'beta', selected: true }).waitFor();
  await lines.nth(1).waitFor({ state: 'detached' });
  assert.deepEqual(await lines.allTextContents(), ['alpha · An agent was cut off when Pi closed.Resume']);
  assert.deepEqual(['b0000001', 'b0000002'].map(id => JSON.parse(readFileSync(join(beta, 'runs', `${id}.optchat.json`), 'utf8'))).map(({ state, cutOff }) => [state, cutOff]), [['running', undefined], ['running', undefined]]);
  await page.getByRole('button', { name: 'Dismiss: alpha' }).click();
  assert.equal(await lines.count(), 0);
  await page.reload();
  await page.getByRole('textbox', { name: 'Message' }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await lines.count(), 0, 'a dismissed line stays away when the app opens again');
});

// Last, as it moves the pi-optchat installed on from under every Pi the server has.
test('a Pi at work on an older pi-optchat has its line only in its own profile: no name, and Restart restarts that one alone', async t => {
  const control = await connect(server.url), version = join(home, 'pi', 'pi-optchat', 'package.json');
  const stale = async (profile: string) => (await control.request('windows', {})).windows.find(window => window.id === `${profile}/main`)?.stale;
  const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
  t.after(async () => { writeFileSync(version, JSON.stringify({ name: 'pi-optchat', version: '0.12.2' })); await context.close(); control.close(); });
  await context.addInitScript(() => localStorage.setItem('optchat-app', JSON.stringify({ tabs: ['front', 'back'], profile: 'front', selected: {} })));
  const page = await context.newPage(), lines = page.getByRole('status').filter({ hasText: 'was installed' });
  await page.goto(server.page);
  await page.getByRole('textbox', { name: 'Message' }).waitFor();
  for (const profile of ['front', 'back']) {
    await control.request('open', { profile, cwd: home });
    await control.request('prompt', { window: `${profile}/main`, text: 'wait' });
  }
  writeFileSync(version, JSON.stringify({ name: 'pi-optchat', version: '0.12.3' }));
  await control.request('setup', { fresh: true });
  for (let tries = 0; (await stale('front') === undefined || await stale('back') === undefined) && tries < 250; tries++) await page.waitForTimeout(20);
  await lines.first().waitFor();
  assert.deepEqual(await lines.allTextContents(), ['Started before pi-optchat 0.12.3 was installed.Restart'], 'one line, for the profile in front');
  await page.getByRole('button', { name: 'Restart Pi' }).click();
  await lines.first().waitFor({ state: 'detached' });
  assert.deepEqual([await stale('front'), await stale('back')], [undefined, 'pi-optchat 0.12.3'], 'the profile behind is still at work');
  // back's line is there once it is in front.
  await page.getByRole('tablist', { name: 'Profiles' }).getByRole('tab', { name: 'back' }).click();
  await lines.first().waitFor();
  assert.deepEqual(await lines.allTextContents(), ['Started before pi-optchat 0.12.3 was installed.Restart']);
  await control.request('restart', { profile: 'back' });
});

test('Ask my agent quotes a failed SSH check in an unsent local draft without granting access', async t => {
  const at = join(home, 'machine-check');
  createProfile(at, 'work');
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi, sshConfig: NO_SSH_CONFIG });
  t.after(() => own.close());
  const context = await browser.newContext({ viewport: WIDE, permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['work'], profile: 'work', selected: {} }));
  const page = await context.newPage(), fixture = await machinePage(page);
  fixture.check = { status: 'error', message: 'API_KEY=private-value\nPermission denied (publickey).', command: 'ssh -l dev -p 2222 -- studio' };
  await page.goto(own.page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Settings').click();
  await page.getByRole('tab', { name: 'Machines' }).click();
  await page.getByRole('textbox', { name: 'SSH host or user@host' }).fill('dev@studio:2222');
  await button('Check').click();
  await button('Copy diagnostics').click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  await button('Ask my agent').click();
  await page.getByRole('heading', { name: 'New connected window' }).waitFor();
  const chip = page.getByRole('list', { name: 'Cited in the message' }).getByRole('listitem');
  assert.equal(await chip.getAttribute('title'), copied);
  assert.ok(copied.includes('dev@studio:2222') && copied.includes('Permission denied (publickey).'));
  assert.doesNotMatch(copied, /private-value/);
  assert.deepEqual(fixture.calls.map(call => call.method), ['addMachine', 'checkMachine']);
});

test('looking back at a local terminal sign-in does not cancel the automatic check', async t => {
  const at = join(home, 'login-focus');
  createProfile(at, 'work');
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi, sshConfig: NO_SSH_CONFIG, opener: { command: process.execPath, args: ['-e', ''] } });
  t.after(() => own.close());
  const page = await browser.newPage({ viewport: WIDE });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto(own.page);
  await button('Settings').click();
  await button('Add provider…').click();
  await button('GitHub Copilot').click();
  await button('Use terminal instead').click();
  await button('Open Terminal').click();
  const waiting = page.getByText(/OptChat is checking automatically/);
  await waiting.waitFor();
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await page.mouse.move(0, 0);
  assert(await waiting.isVisible());
  assert.equal(await button('Open Terminal').count(), 0);
  await button('Cancel').click();
  await button('Add provider…').waitFor();
});

test('provider sign-in: device codes, private approvals, recheck, add another and SSH fallback', async t => {
  const at = join(home, 'manual-login'), sshConfig = join(at, 'ssh-config');
  createProfile(at, 'work');
  writeFileSync(sshConfig, 'Host lab\n');
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi, sshConfig });
  t.after(() => own.close());
  const context = await browser.newContext({ viewport: WIDE, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage(), fixture = await machinePage(page, true);
  const back = () => page.evaluate(() => dispatchEvent(new Event('focus')));
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto(own.page);
  await button('Settings').click();
  await button('GitHub Copilot').click();
  await button('Copy code').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'TEST-CODE');
  fixture.setup!.login = { state: 'ok', providers: ['github-copilot'] };
  fixture.finishLogin!();
  await page.getByText('logged in: github-copilot').waitFor();
  await page.getByText('Connected to GitHub Copilot.').waitFor();
  await button('Add provider…').click();
  await button('Claude').click();
  await page.getByText('Browser didn’t return?').click();
  await page.getByLabel('Sign-in code').press('Escape');
  await button('Add provider…').waitFor();
  await tab('Machines');
  await button('Check lab from your SSH config').click();
  await button('ChatGPT').click();
  await button('Use terminal instead').click();
  await button('Copy command').click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /ssh -t .*lab .*auth login openai-codex --no-browser/);
  await tab('Appearance');
  await back();
  await tab('Machines');
  await button('Claude').click();
  fixture.check = { status: 'ready', message: 'Connected.' };
  await page.getByLabel('Sign-in code').fill('test-only');
  await button('Continue').click();
  await button('Allow work on lab').waitFor();
  assert.deepEqual(fixture.calls.map(call => call.method), ['setup', 'addMachine', 'checkMachine', 'checkMachine']);
  await button('Allow work on lab').click();
  await button('Add provider…').click();
  fixture.failLogin = true;
  await button('ChatGPT').click();
  await button('Retry').waitFor();
  await back();
  await button('Ask my agent').click();
  await page.getByText(/Do you want me to just fix it/).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /test-only|state=test|TEST-CODE/);
});

test('checking and installing on an SSH alias never grants access; explicit consent, removing the copy and a change of address', async () => {
  const at = join(home, 'machines'), sshConfig = join(at, 'ssh-config');
  createProfile(at, 'work');
  writeFileSync(sshConfig, 'Host lab\n');
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi, sshConfig });
  try {
    const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
    await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['work'], profile: 'work', selected: {} }));
    const page = await context.newPage();
    const fixture = await machinePage(page);
    await page.goto(own.page);
    await page.getByRole('textbox', { name: 'Message' }).waitFor();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Machines' }).click();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Advanced').click();
    assert.equal(await focused(page), 'Host');
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Machines', selected: true }).waitFor();
    await page.getByRole('textbox', { name: 'SSH host or user@host' }).fill('la');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(page), 'Check lab from your SSH config');
    await page.keyboard.press('Enter');
    await button('Install on lab').click();
    // A sign-in step left behind in another tab cannot trigger SSH on focus.
    await button('Other…').click();
    const launched = page.getByText(/OptChat will check when you return/);
    await launched.waitFor();
    await page.getByRole('tab', { name: 'Appearance' }).click();
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await page.getByRole('tab', { name: 'Machines' }).click();
    await button('ChatGPT').click();
    await button('Use terminal instead').click();
    await button('Open Terminal').click();
    await launched.waitFor();
    fixture.check = { status: 'login', message: 'Sign in on lab.', command: 'ssh -t lab pi', terminal: true };
    // Returning too early checks once, not on every focus. The manual check still works.
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await launched.waitFor({ state: 'detached' });
    await button('ChatGPT').waitFor();
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    fixture.check = { status: 'ready', message: 'Connected.' };
    await button('Check again').click();
    await page.getByText(/profile’s full memory/).waitFor();
    assert.deepEqual(fixture.calls, [
      { method: 'addMachine', params: { id: 'lab', host: 'lab', profiles: [] } },
      { method: 'checkMachine', params: { id: 'lab' } },
      { method: 'installMachine', params: { id: 'lab', plan: 'install-lab' } },
      { method: 'signInMachine', params: { id: 'lab' } },
      { method: 'signInMachine', params: { id: 'lab', provider: 'openai-codex' } },
      { method: 'checkMachine', params: { id: 'lab' } },
      { method: 'checkMachine', params: { id: 'lab' } },
    ]);
    await button('Allow work on lab').click();
    const row = page.getByRole('listitem', { name: 'lab' });
    await row.getByText('Memory synced').waitFor();
    const desktop = row.getByRole('switch', { name: 'Computer use on lab' });
    assert(await desktop.isChecked());
    await desktop.press('Space');
    await row.getByRole('switch', { checked: false }).waitFor();
    await button('Manage work').click();
    await button('Delete offline copy…').click();
    await page.keyboard.press('Escape');
    assert(!fixture.calls.some(call => call.method === 'deleteMachineMemory'));
    await button('Manage work').click();
    await button('Delete offline copy…').click();
    await button('Delete offline copy').click();
    await row.getByText('Offline copy deleted').waitFor();
    // Another address: the form says the profiles go, and once saved they have.
    await row.getByRole('button', { name: 'Edit lab' }).click();
    const edit = page.getByRole('form', { name: 'Edit lab' });
    assert(!await edit.getByRole('switch', { name: 'Computer use' }).isChecked());
    await edit.getByRole('textbox', { name: 'Port' }).fill('2222');
    await edit.getByText('A new address starts with no profiles.', { exact: false }).waitFor();
    await page.keyboard.press('Enter');
    await button('Allow work on lab').waitFor();
    assert.equal(await button('Manage work').count(), 0);
    await row.getByText('lab:2222').waitFor();
    // With no form open, Esc closes the settings as it always did.
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Machines' }).waitFor({ state: 'detached' });
    await context.close();
  } finally { await own.close(); }
});

test('removing a machine deletes copies only by choice and keeps the local-only option after an SSH failure', async t => {
  const at = join(home, 'remove');
  for (const profile of ['work', 'notes']) createProfile(at, profile);
  writeRun(join(at, 'profiles', 'notes'), { id: 'b47aa961', machine: 'lab', state: 'running', started: Date.now() });
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi, sshConfig: NO_SSH_CONFIG });
  t.after(() => own.close());
  const client = await connect(own.url);
  t.after(() => client.close());
  await client.request('addMachine', { id: 'lab', host: 'lab', profiles: ['work', 'notes'] });
  await client.request('addMachine', { id: 'away', host: 'away', profiles: ['work'] });
  await client.request('addMachine', { id: 'unused', host: 'unused', profiles: [] });
  await client.request('open', { profile: 'work', role: 'connected', machine: 'lab' });
  const page = await browser.newPage({ viewport: WIDE, reducedMotion: 'reduce' });
  const fixture = await machinePage(page);
  await page.goto(own.page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Settings').click();
  await page.getByRole('tab', { name: 'Machines' }).click();
  const confirm = async (id: string) => {
    await button(`Edit ${id}`).click();
    await button('Remove…').click();
  };
  await confirm('lab');
  await page.getByText('This also closes 1 connected window.').waitFor();
  await page.getByText(/Agents may still be working on lab/).waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  await button('Remove…').click();
  await button('Remove and delete copies').click();
  await page.getByRole('listitem', { name: 'lab' }).waitFor({ state: 'detached' });
  fixture.deleteError = 'SSH timed out.';
  await confirm('away');
  await button('Remove and delete copy').click();
  await page.getByRole('alert').filter({ hasText: 'SSH timed out.' }).waitFor();
  assert.deepEqual((await client.request('machines', {})).machines.map(m => m.id), ['away', 'unused']);
  await button('Remove only').click();
  await page.getByRole('listitem', { name: 'away' }).waitFor({ state: 'detached' });
  await confirm('unused');
  await button('Remove').click();
  await page.getByRole('form', { name: 'New machine' }).waitFor();
  assert.deepEqual(fixture.calls.filter(call => call.method !== 'machineMemory'), [
    { method: 'removeMachine', params: { id: 'lab', deleteCopies: true } },
    { method: 'removeMachine', params: { id: 'away', deleteCopies: true } },
    { method: 'removeMachine', params: { id: 'away', deleteCopies: false } },
    { method: 'removeMachine', params: { id: 'unused', deleteCopies: false } },
  ]);
});

test('Packages only installs the missing portable sources after confirming the destination', async t => {
  const at = join(home, 'packages');
  createProfile(at, 'work');
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: home, pi, sshConfig: NO_SSH_CONFIG });
  t.after(() => own.close());
  const client = await connect(own.url);
  await client.request('addMachine', { id: 'lab', host: 'devbox', user: 'dev', profiles: [] });
  client.close();
  const page = await browser.newPage({ viewport: WIDE }), fixture = await machinePage(page);
  await page.goto(own.page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Settings').click();
  await page.getByRole('tab', { name: 'Packages' }).click();
  await page.getByText('Local folder').waitFor();
  await page.getByLabel('Package destination').selectOption('lab');
  await button('Install all').click();
  await page.getByText('Install 2 packages on dev@devbox?').waitFor();
  const changes = () => fixture.calls.filter(call => call.method === 'packages' && !!(call.params as { change?: unknown }).change);
  assert.equal(changes().length, 0);
  await page.locator('form').getByRole('button', { name: 'Install' }).click();
  await page.getByText(/Restart running Pi/).waitFor();
  assert.deepEqual(changes().map(call => call.params), ['npm:pi-web-access', 'npm:@penumbral-labs/pi-copy-code'].map(source => ({ machine: 'lab', change: { action: 'install', source } })));
  assert.equal(await page.getByRole('list', { name: 'Installed packages' }).getByRole('listitem').count(), 3);
});

test('agent-opened prompts, open_window navigation cards, and server-pushed background windows', async () => {
  const at = join(home, 'window-tools-ui'), script = join(at, 'script.json');
  const workDir = createProfile(at, 'work'), notesDir = createProfile(at, 'notes');
  writeRun(workDir, { id: '1234abcd', title: 'Design review', task: 'Review contrast', state: 'completed', started: Date.now() - 60_000, ended: Date.now() - 10_000, connected: true });
  // Main chat already has both an open_window tool call and the matching [7c41d2e0] window notice: must show only one card.
  seed(workDir, 1, Date.now(), [[
    ['user', 'Open a canary check window.'],
    ['tool', `open_window ${JSON.stringify({ title: 'Canary check', prompt: 'Check canary.' })}`],
    ['echo', 'open_window: Opened conversation 7c41d2e0. Opening message started.'],
    ['talk', 'Opened a connected window for the canary check.'],
    ['work', `[7c41d2e0] An agent started a connected conversation in ${at}. That agent is handling this request with the user directly; don't do it yourself. Initial message: [Opened by Main chat agent, not the user]\n\nCheck canary.\n\nUse tell with this agent ID only if you know something it needs.`],
  ]]);
  seed(notesDir, 1, Date.now());
  const ownPi = { command: process.execPath, args: [join(import.meta.dirname, 'fake-pi.ts')] };
  const writeScript = (replies: Record<string, unknown>) => writeFileSync(script, JSON.stringify({ replies }));
  writeScript({});
  const prior = process.env.FAKE_PI_SCRIPT;
  process.env.FAKE_PI_SCRIPT = script;
  const own = await startServer({ home: at, app: join(at, 'app'), cwd: at, pi: ownPi });
  const control = await connect(own.url);
  const context = await browser.newContext({ viewport: WIDE, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs: ['work', 'notes'], profile: 'work', selected: {} }));
    const page = await context.newPage();
    await page.goto(own.page);
    const box = page.getByRole('textbox', { name: 'Message' });
    await box.waitFor();

    // 1. No duplicate card in Main chat when open_window output matches an existing WindowRow for 7c41d2e0.
    await page.getByText('Opened by agent', { exact: true }).waitFor();
    assert.equal(await page.getByRole('main').getByText('Connected window', { exact: true }).count(), 0);

    // 2. Server-pushed new windows in active sidebar and background tab do not steal focus or change selection.
    await box.click();
    await box.fill('Drafting in Main');
    const bgWork = (await control.request('open', { profile: 'work', role: 'connected' })).window;
    await control.request('rename', { window: bgWork.id, name: 'Canary triage' });
    const bgNotes = (await control.request('open', { profile: 'notes', role: 'connected' })).window;
    await control.request('rename', { window: bgNotes.id, name: 'Notes triage' });
    await page.getByRole('navigation', { name: 'Windows' }).getByText('Canary triage', { exact: true }).waitFor();
    assert.equal(await value(box), 'Drafting in Main');
    assert.equal(await box.evaluate(el => document.activeElement === el), true);
    await page.getByRole('heading', { name: 'Main chat' }).waitFor();

    // 3. Agent-opened first message with leading skill block renders as AgentPromptRow (not user bubble) & stays out of ↑ recall.
    await control.request('prompt', { window: bgWork.id, text: '/skill:sol-loop [Opened by connected window 1234abcd agent, not the user]\n\nInspect `src/ui/Rows.tsx`.' });
    await page.getByRole('navigation', { name: 'Windows' }).getByText('Canary triage', { exact: true }).click();
    await page.getByText('Opened by “Design review” agent', { exact: false }).waitFor();
    await page.getByRole('main').getByText('sol-loop', { exact: true }).waitFor();
    await page.getByRole('main').getByText('Inspect', { exact: false }).waitFor();
    await box.click();
    await page.keyboard.press('ArrowUp');
    assert.equal(await value(box), '');

    // 4. Sibling connected window calls open_window for both a prompted window and an empty tab: cards appear without expanding
    // tool calls, navigate on click, and the empty-tab card stops navigating once that tab is used.
    const wTarget = (await control.request('open', { profile: 'work', role: 'connected' })).window;
    await control.request('rename', { window: wTarget.id, name: 'Target window' });
    await control.request('close', { window: bgWork.id });
    await control.request('prompt', { window: wTarget.id, text: '[Opened by Main chat agent, not the user]\n\nSay hello from target.' });
    const targetState = (await control.request('windows', {})).windows.find(w => w.id === wTarget.id);
    assert.ok(targetState?.agent, 'the window identifies itself before accepting its first prompt');
    await control.request('command', { window: wTarget.id, command: { type: 'open_empty_tab', title: 'Empty scratchpad' } });
    const wEmpty = (await control.request('windows', {})).windows.find(w => w.name === 'Empty scratchpad');
    assert.ok(wEmpty?.emptyRef);
    const wOrigin = (await control.request('open', { profile: 'work', role: 'connected' })).window;
    await control.request('rename', { window: wOrigin.id, name: 'Origin sibling' });
    writeScript({
      'open both': {
        turns: [{
          content: [
            { type: 'toolCall', id: 'ow-1', name: 'open_window', arguments: { title: 'Target window', prompt: 'Say hello from target.' } },
            { type: 'toolCall', id: 'ow-2', name: 'open_window', arguments: { title: 'Empty scratchpad' } },
          ],
          results: [
            `Opened conversation ${targetState.agent}. Opening message started.`,
            `Opened empty tab (app window reference: ${wEmpty.emptyRef}). No conversation to complete yet.`,
          ],
        }],
        answer: 'Opened both windows.',
      },
    });
    await control.request('prompt', { window: wOrigin.id, text: 'Please open both windows.' });
    await page.getByRole('navigation', { name: 'Windows' }).getByText('Origin sibling', { exact: true }).click();
    await page.getByText('Opened both windows.', { exact: true }).waitFor();
    const targetCard = page.getByRole('main').getByRole('button', { name: /Connected window.*Target window/ });
    const emptyCard = page.getByRole('main').getByRole('button', { name: /Connected window.*Empty scratchpad/ });
    await targetCard.waitFor();
    await emptyCard.waitFor();
    // Clicking the prompted-window card navigates straight to Target window.
    await targetCard.click();
    await page.getByRole('heading', { name: 'Target window' }).waitFor();
    await page.getByText('Opened by Main chat agent', { exact: false }).waitFor();
    // Back in Origin sibling, clicking the empty-tab card navigates to Empty scratchpad; once used, the card stops linking to it.
    await page.getByRole('navigation', { name: 'Windows' }).getByText('Origin sibling', { exact: true }).click();
    await emptyCard.click();
    await page.getByRole('heading', { name: 'Empty scratchpad' }).waitFor();
    await control.request('prompt', { window: wEmpty.id, text: 'Start using scratchpad' });
    await page.getByRole('navigation', { name: 'Windows' }).getByText('Origin sibling', { exact: true }).click();
    await page.getByText('Opened both windows.', { exact: true }).waitFor();
    assert.equal(await emptyCard.count(), 0);
  } finally {
    if (prior === undefined) delete process.env.FAKE_PI_SCRIPT; else process.env.FAKE_PI_SCRIPT = prior;
    await context.close();
    control.close();
    await own.close();
  }
});
