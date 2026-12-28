import { importPage } from '../test/import-page.ts';
import { machinePage, updatePage } from '../test/machine-page.ts';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Locator, Page } from 'playwright-core';
import { build } from 'vite';
import { connect, type Client } from '../src/client.ts';
import { ROW_EVENT, TAB_EVENT } from '../src/menu.ts';
import type { Result } from '../src/protocol.ts';
import { startServer } from '../src/server/server.ts';
// pi-optchat's own lock, which only Pi takes: here it stands for a Pi in a terminal.
import { defaults, describeOwner, lockProfile } from 'pi-optchat/files';
import { remotePage } from '../test/remote-page.ts';
import { createProfile, give, launchBrowser, png, writeRun } from '../test/support.ts';
import { chatgptExport, writeHistories } from '../test/histories.ts';
import { agents, ALERT, BUILD_WINDOW, CHANGES, DELEGATED, demo, FAILED, FILES, FORMULAS, grouped, GROUPED, handing, HANDING, LATENCY, limited, NAMED, PICTURED, recalled, remember, RESIZED, RESIZED_IMAGE, seed, SENT, SENT_IMAGE, SEEN, SEEN_IMAGE, SHIPPED, SHIPPING, SKILLED, SKILLS_ANYWHERE, spend, TEAM, windowAgents, WINDOWED } from './seed.ts';

/** `npm run screenshots [directory] [--dark]`: a PNG of every main state of the UI, in /tmp/optchat-app-shots unless a directory
 * is named, and all of them in dark mode with `--dark`. It builds the UI, serves it against throwaway profiles under /tmp with
 * the fake Pi (no model, no network, nothing of yours is read), and drives it in Playwright's Chromium (falling back to your
 * installed Chrome). The same command gives the same pictures. */
// The pages are drawn in UTC (`timezoneId` below), and so is what the server makes of a day: its bars of what a profile used.
process.env.TZ = 'UTC';
const options = process.argv.slice(2), allDark = options.includes('--dark'), out = options.find(option => !option.startsWith('--')) ?? '/tmp/optchat-app-shots';
/** When the pictures are taken. The seeded chats end here, the fake Pi's messages start here, and the page's clock stands a little later. */
const NOW = Date.UTC(2026, 10, 12, 9, 0, 0);
// The pictures show paths, so the folder has one name; it is made here and removed at the end, and never taken from another run.
const WORKSPACE = '/tmp/optchat-app-shots-home';
try { mkdirSync(WORKSPACE); } catch { throw new Error(`${WORKSPACE} is there already: another run is taking pictures, or one was killed. Remove it once none is running.`); }
const home = realpathSync(WORKSPACE);
let browser: Browser | undefined;
// Whatever happens, it is not left behind: not after an error, and not when the run is told to end.
process.on('exit', () => rmSync(home, { recursive: true, force: true }));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void Promise.resolve(browser?.close()).catch(() => {}).finally(() => process.exit(1)); });
createProfile(home, 'empty');
createProfile(home, 'queued');
const team = createProfile(home, 'team');
// Its compactor is pi-optchat's default, as a new profile's is: its settings show no test model.
writeFileSync(join(team, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(team, 'config.json'), 'utf8')), compactor: defaults.compactor }));
seed(team, TEAM.length, NOW, TEAM);
seed(createProfile(home, 'changes'), CHANGES.length, NOW, CHANGES);
agents(team, NOW + 42_000);
// The same chat with its agents as they were left, for them in the chat: none told, paused or started again yet.
const begun = createProfile(home, 'started');
seed(begun, TEAM.length, NOW, TEAM);
agents(begun, NOW + 42_000);
// The same chat once both its agents have reported, and no Pi has it.
const reported = createProfile(home, 'reported');
seed(reported, TEAM.length, NOW, TEAM);
agents(reported, NOW + 42_000);
writeRun(reported, { id: 'a41f09c2', title: 'Run the shutdown test on Windows', task: 'Run test/pi.test.ts on the Windows runner.', state: 'failed', started: NOW - 54_000, ended: NOW + 12_000, model: 'anthropic/claude-sonnet-5', report: 'The Windows runner is offline: no run could start.' });
// An update followed by the same agent’s final report.
seed(createProfile(home, 'updates'), 3, NOW, [
  [['user', 'Can you check why the Windows test is failing?']],
  [['work', '[a41f09c2 · Check the Windows timeout] Message from subagent (still running): I reproduced the timeout. I’m checking how long Windows takes to stop the process tree.']],
  [['work', '[a41f09c2 · Check the Windows timeout] Windows took four seconds to stop the process tree. The test only waits two.\n\nFull chat: zoom("a41f09c2")']],
]);
const terminal = createProfile(home, 'terminal');
seed(terminal, 2, NOW);
// The models a profile keeps, as pi-optchat does: its main chat's, and its agents'.
const keeps = (profile: string, main: object, subagent?: object) => writeFileSync(join(profile, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(profile, 'config.json'), 'utf8')), main, ...subagent && { subagent } }));
keeps(terminal, { provider: 'anthropic', model: 'claude-fable-5', thinking: 'xhigh' });
const picks = createProfile(home, 'picks');
seed(picks, 4, NOW);
keeps(picks, { provider: 'anthropic', model: 'claude-opus-5-5', thinking: 'high' }, { provider: 'openai', model: 'gpt-6-sol', thinking: 'medium' });
seed(createProfile(home, 'work'), 95, NOW); // Ends with the turn that ran the tests.
seed(createProfile(home, 'notes'), 2, NOW);
// A chat that runs in a project of its own, a git repository, for the files an `@` lists.
seed(createProfile(home, 'mentions'), 2, NOW);
seed(createProfile(home, 'references'), 1, NOW, [[
  ['user', 'Can you compare https://github.com/acme/desktop/pull/248 with https://github.com/acme/desktop/commit/62f24cb532e4 and check @src/ui/ against https://www.figma.com/design/demo/Composer?node-id=12-8?'],
  ['talk', 'The layout matches. The only difference is how long file names wrap on narrow screens.'],
]]);
const discussions = createProfile(home, 'desktop');
agents(discussions, NOW + 42_000);
seed(discussions, 1, NOW, [[
  ['user', 'Does the fix in window zoom("w1") cover what agent zoom("7be2d1a0") found?'],
  ['talk', 'Yes. The Windows runner was still waiting for Pi when the test timed out at two seconds. The fix gives it ten seconds. The rerun finished in 4.1 seconds.'],
]]);
const project = join(home, 'optchat');
for (const file of ['README.md', 'package.json', 'src/protocol.ts', 'src/client.ts', 'src/server/server.ts', 'src/server/windows.ts', 'src/ui/App.tsx', 'src/ui/Composer.tsx', 'src/ui/Commands.tsx', 'src/ui/commands.ts', 'src/ui/store.ts', 'test/windows.test.ts', 'docs/ui.md', 'dist/index.js']) {
  mkdirSync(join(project, file, '..'), { recursive: true });
  writeFileSync(join(project, file), '');
}
writeFileSync(join(project, '.gitignore'), 'dist/\n');
execFileSync('git', ['init', '-q'], { cwd: project });
seed(createProfile(home, 'importing'), 2, NOW); // Its import was paused: pi-optchat takes no message for it.
seed(createProfile(home, 'slow'), 2, NOW); // Its Pi does not start in these pictures.
// A chat of ten days with its summaries, for the memory view.
const long = createProfile(home, 'long');
seed(long, 95, NOW, undefined, 40 * 60_000);
remember(long);
// A chat whose agent looked back over nine days, read an agent's chat and told an agent something, with its summaries.
const recall = createProfile(home, 'recalled');
recalled(recall, NOW);
remember(recall, 20);
// A chat with its summaries where a message cites what was said: the last four messages a line each, the rest folded.
const cites = createProfile(home, 'cites');
seed(cites, TEAM.length, NOW, TEAM);
remember(cites, 4);
// The same chat, for a reply, a report and a message of yours cited whole by the button beside their Copy.
seed(createProfile(home, 'cite-whole'), TEAM.length, NOW, TEAM);
// What it used in those ten days, and a ledger with a line that cannot be read.
spend(long, NOW);
spend(join(home, 'profiles', 'notes'), NOW, 1);
appendFileSync(join(home, 'profiles', 'notes', 'usage.jsonl'), '{"date":"2026-11-12T08:00:00.000Z","role":"main","mod\n');
// A chat that names issues and pull requests and has agents, one that only names them, and a GitHub CLI that is not signed in yet.
const ship = createProfile(home, 'ship');
seed(ship, SHIPPING.length, NOW, SHIPPING);
agents(ship, NOW + 42_000);
seed(createProfile(home, 'links'), SHIPPING.length, NOW, SHIPPING);
seed(createProfile(home, 'formulas'), 1, NOW, FORMULAS);
seed(createProfile(home, 'latency'), 1, NOW, LATENCY);
writeFileSync(join(home, 'chart.png'), png(240, [38, 99, 235]));
seed(createProfile(home, 'pictured'), 1, NOW, PICTURED(join(home, 'chart.png')));
seed(createProfile(home, 'failed'), 1, NOW, FAILED);
const resized = createProfile(home, 'resized');
seed(resized, 1, NOW, RESIZED);
mkdirSync(join(resized, 'images'));
writeFileSync(join(resized, 'images', `${RESIZED_IMAGE}.png`), png(240, [234, 138, 30]));
const sent = createProfile(home, 'sent');
seed(sent, 1, NOW, SENT);
mkdirSync(join(sent, 'images'));
writeFileSync(join(sent, 'images', `${SENT_IMAGE}.png`), png(120, [38, 99, 235]));
seed(createProfile(home, 'skills'), 1, NOW, SKILLED);
seed(createProfile(home, 'skills-anywhere'), 1, NOW, SKILLS_ANYWHERE);
// Four agents that reported together: two long reviews, one that failed and one that was stopped.
const together = createProfile(home, 'grouped');
seed(together, 1, NOW, GROUPED);
grouped(together, NOW);
// The subscription's limits as they were with the latest answer: well within them, past the five hours and on extra usage
// (with its monthly spend), a request refused a moment ago, a count from before the five hours began again, and an account on
// a monthly spending cap alone (`files`). `empty` has none.
limited(long, NOW, { five: 0.62, week: 0.18 });
limited(join(home, 'profiles', 'notes'), NOW, { five: 1.01, week: 0.4, spend: 0.23, overage: true });
limited(join(home, 'profiles', 'work'), NOW, { five: 0.98, week: 0.71, ago: 4 * 60_000, refused: 60_000 });
limited(join(home, 'profiles', 'links'), NOW, { five: 0.35, week: 0.52, ago: 6 * 3600_000 });
seed(createProfile(home, 'files'), 1, NOW, NAMED);
limited(join(home, 'profiles', 'files'), NOW, { spend: 0.06, overage: true });
// A reply whose work read a screenshot: the picture is the narrow chat's, once it is taken.
const seen = createProfile(home, 'seen');
seed(seen, 1, NOW, SEEN);
// Another tool's history on a made-up Mac, for the Import page: a profile with a chat to import into, and one with none.
writeHistories(join(home, 'mac'), NOW);
const history = createProfile(home, 'history');
writeFileSync(join(history, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(history, 'config.json'), 'utf8')), compactor: defaults.compactor }));
seed(history, 40, NOW);
remember(history, 4);
seed(createProfile(home, 'builds'), 1, NOW, [[['user', 'Can we ship?'], ['talk', 'The last check is the Linux build.'], ['work', BUILD_WINDOW]]]);
// A main chat with connected windows opened from it: one handed off, and one the pictures talk with.
seed(createProfile(home, 'windowed'), 1, NOW, WINDOWED, 6 * 60_000);
// A main chat whose connected window's handoff its Pi writes in the background, as after a restart.
const handoff = createProfile(home, 'handoff');
seed(handoff, 1, NOW, HANDING, 6 * 60_000);
handing(handoff, NOW - 30_000);
// The same after the handoff arrives.
const interrupted = createProfile(home, 'interrupted');
seed(interrupted, 1, NOW, [[...HANDING[0], ['work', '[9b2e4f17] Connected conversation interrupted (owner-stopped). This describes the conversation ending, not proof that every task succeeded.\nThe sidebar only knew about open windows. The handoff was still running after the restart, but its window was gone.\n[9b2e4f17] interrupted\nFull transcript: /tmp/runs/9b2e4f17.jsonl\n\nFull chat: zoom("9b2e4f17")']]]);
writeRun(interrupted, { id: '9b2e4f17', title: 'Show handoffs after a restart', state: 'interrupted', started: NOW - 600_000, ended: NOW, connected: true, handoff: { reason: 'owner-stopped', delivered: true } });
// An agent-opened connected window and the clickable card left in the chat that opened it.
const openedByAgent = createProfile(home, 'agent-opened');
seed(openedByAgent, 1, NOW, [[
  ['user', 'Spin off a connected window to check the nightly canary alert.'],
  ['tool', `open_window ${JSON.stringify({ title: 'Nightly canary', prompt: 'Check why the nightly canary alert fires at 02:00 UTC.' })}`],
  ['echo', 'open_window: Opened conversation w1. Opening message started.'],
  ['talk', 'I opened a connected window to investigate the 02:00 UTC canary alert.'],
]]);
// A chat with agents of its own, and the agents a connected window of it starts.
const delegating = createProfile(home, 'delegating');
seed(delegating, TEAM.length, NOW, TEAM);
agents(delegating, NOW + 42_000);
windowAgents(delegating, NOW + 42_000);
createProfile(home, 'research');
createProfile(home, 'pictures');
for (const file of FILES) { mkdirSync(join(home, file, '..'), { recursive: true }); writeFileSync(join(home, file), ''); }
const gh = { command: process.execPath, args: [join(import.meta.dirname, '../test/fake-gh.ts')] }, github = (state: object) => writeFileSync(join(home, 'gh', 'gh.json'), JSON.stringify(state));
process.env.FAKE_GH_HOME = join(home, 'gh');
mkdirSync(join(home, 'gh'));
github({ items: {}, signedOut: true });
writeFileSync(join(home, 'fake-pi.json'), JSON.stringify({ ...demo(NOW), replies: { ...demo(NOW).replies, delegate: DELEGATED } }));
process.env.FAKE_PI_SCRIPT = join(home, 'fake-pi.json');
mkdirSync(out, { recursive: true });
// The fake Pi as a command of its own, with pi-optchat in it and a model logged in: a machine that is set up.
const fake = join(import.meta.dirname, '../test/fake-pi.ts'), pi = { command: join(home, 'bin', 'pi'), args: [] };
mkdirSync(join(home, 'bin'));
writeFileSync(pi.command, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
chmodSync(pi.command, 0o755);
process.env.FAKE_PI_HOME = join(home, 'pi');
mkdirSync(join(home, 'pi', 'pi-optchat'), { recursive: true });
writeFileSync(join(home, 'pi', 'pi-optchat', 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
writeFileSync(join(home, 'pi', 'state.json'), JSON.stringify({ version: '1.5.2', providers: ['anthropic', 'openai', 'openai-codex', 'github-copilot', 'lab'], packages: { 'npm:pi-optchat': join(home, 'pi', 'pi-optchat') } }));

await build({ logLevel: 'warn' });
// The editors it finds are these, whatever this machine has. What is out is what it has (the updates have pictures of their
// own); on the machine with nothing on it yet, a newer minor of Pi is out, which the setup tells of.
const latest = async (what: 'pi' | 'optchat') => ({ pi: '1.5.2', optchat: '0.12.2' })[what];
// Your SSH config is not read, here or anywhere below: only the machines' own pictures have one, of their own.
let driver: Result<'probeComputer'> = { os: 'darwin', installed: false, ready: false };
const server = await startServer({ driver: { probe: async () => driver, run: async command => {
  if (command === '/usr/bin/open') driver = { ...driver, daemon: { running: true, pid: 1235, mode: 'standard', launchAgent: false, existingProfileGrant: true } };
} }, home, app: join(home, 'app'), cwd: home, histories: join(home, 'mac'), pi, sshConfig: join(home, 'no-ssh-config'), gh, latest, now: () => NOW + 42_000, editors: () => new Map([['cursor', '/c'], ['vscode', '/v'], ['zed', '/z'], ['finder', '/usr/bin/open']]) });
// A machine with nothing on it yet: no Pi, no profile.
mkdirSync(join(home, 'new'));
const fresh = await startServer({ home: join(home, 'new'), app: join(home, 'new', 'app'), cwd: home, histories: join(home, 'mac'), pi: { command: join(home, 'no-such-pi'), args: [] }, npm: { command: process.execPath, args: [join(import.meta.dirname, '../test/fake-npm.ts')] }, latest: async what => ({ pi: '1.6.0', optchat: '0.12.2' })[what],
  opener: { command: process.execPath, args: ['-e', ''] } }); // In place of the terminal a sign-in opens: nothing.
let control: Client | undefined;
// Whatever happens, nothing is left running: the browser, and the servers with their fake Pis.
try {
  control = await connect(server.url);
  browser = await launchBrowser({ args: ['--hide-scrollbars', '--disable-gpu', '--force-color-profile=srgb'] });
  await pictures(browser, control);
} finally {
  await browser?.close();
  control?.close();
  await Promise.all([server.close(), fresh.close()]);
}

/** The desktop app's window on Linux, as far as Chrome can stand in for it: a Linux machine (Ctrl, "the computer"), the shell's
 * marks (its buttons at the right), the room Electron's window controls overlay leaves them (`env(titlebar-area-*)`, which
 * Chrome has not: 113px, as Electron leaves on Ubuntu), and the buttons drawn where GNOME draws them, which the page never sees. */
function linuxWindow() {
  Object.defineProperty(navigator, 'platform', { get: () => 'Linux x86_64' });
  addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    Object.assign(root.dataset, { shell: 'windowed', buttons: 'end' });
    root.style.setProperty('--window-overlay', '113px');
    const buttons = document.createElement('div');
    buttons.setAttribute('aria-hidden', 'true');
    buttons.style.cssText = 'position:fixed;top:0;right:0;z-index:2147483647;display:flex;gap:8px;align-items:center;justify-content:center;width:113px;height:52px;pointer-events:none;color:light-dark(#1f2937,#f8fafc);font:600 13px system-ui';
    for (const glyph of ['–', '□', '✕']) { const button = document.createElement('span'); button.textContent = glyph; button.style.cssText = 'display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:light-dark(rgb(0 0 0/8%),rgb(255 255 255/12%))'; buttons.append(button); }
    document.body.append(buttons);
  });
}

async function pictures(browser: Browser, control: Client) {
  /** A page that opens with these profile tabs, the first one in front. */
  async function open(tabs: string[], { width = 1280, height = 800, dark = allDark, at = server.page, ready = 'Message', cutOff = false, linux = false } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-GB' });
    if (linux) await context.addInitScript(linuxWindow);
    await context.addInitScript(saved => localStorage.setItem('optchat-app', saved), JSON.stringify({ tabs, profile: tabs[0], selected: {} }));
    // The seeded chats have agents saved as working, which with no Pi on the profile were cut off: the bar that offers to resume
    // them is dismissed, except in its own pictures (`cutOff`).
    if (!cutOff) await context.addInitScript(dismissed => localStorage.setItem('optchat-app-cut-off', dismissed), JSON.stringify(Object.fromEntries(readdirSync(join(home, 'profiles')).map(name => [name, Number.MAX_SAFE_INTEGER]))));
    const page = await context.newPage();
    await page.clock.setFixedTime(NOW + 42_000);
    await page.goto(at);
    if (ready) await page.getByRole('textbox', { name: ready }).waitFor();
    return page;
  }
  // Each page has its own context (and renderer). Release a group as soon as it is done, apart from a page used again later.
  const closeGroup = (keep?: Page) => Promise.all(browser.contexts().filter(context => context !== keep?.context()).map(context => context.close()));
  // A code block gets its colours once Shiki's chunks are fetched: the picture waits for the page to have nothing left to fetch,
  // and then for what moves (a row that opens, 200 ms) to have come to rest.
  const shot = async (page: Page, name: string, hovered?: Locator) => { await (hovered ? hovered.hover() : page.mouse.move(0, 0)); await page.waitForLoadState('networkidle'); await page.waitForFunction(() => !document.querySelector('[aria-busy=true]')); await page.waitForTimeout(300); await page.screenshot({ path: join(out, `${name}.png`) }); console.log(join(out, `${name}.png`)); };
  const say = async (page: Page, text: string, key = 'Enter') => { await page.getByRole('textbox', { name: 'Message' }).fill(text); await page.keyboard.press(key); };

  // Optional setup: only Check setup runs a probe. A desktop task stays an agent, in both lists.
  {
    const directory = createProfile(home, 'studio');
    seed(directory, 1, NOW, [[
      ['user', 'Can you check how the landing page looks on a phone?'],
      ['tool', 'computer {"title":"Check mobile layout","task":"Open the preview in Chrome at phone width."}'],
      ['echo', 'computer: Started: d35c709a. Its report will arrive automatically.'],
      ['talk', 'I’ll check the preview in Chrome.'],
    ]]);
    writeRun(directory, { id: 'd35c709a', title: 'Check mobile layout', computer: true, state: 'running', started: NOW + 20_000 });
    const page = await open(['studio'], { width: 1280, height: 820 });
    const unlock = await lockProfile(directory, describeOwner({ profile: 'studio', pid: process.pid, host: 'mac', cwd: home }));
    try {
      await page.getByRole('button', { name: 'Agents and GitHub' }).click();
      await page.getByRole('complementary').getByText('Desktop').waitFor();
      await page.getByRole('list', { name: 'The agents it started' }).getByText('Desktop').waitFor();
      await shot(page, '397-computer-agent');
    } finally { await unlock(); }
    await page.getByRole('button', { name: 'Close the panel' }).click();
    await page.setViewportSize({ width: 1000, height: 820 });
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Profile' }).click();
    await page.getByText('Computer Use needs pi-optchat 0.16.0', { exact: false }).waitFor();
    await shot(page, '398-computer-update');
    const manifest = join(home, 'pi', 'pi-optchat', 'package.json'), saved = readFileSync(manifest);
    writeFileSync(manifest, JSON.stringify({ name: 'pi-optchat', version: '0.16.0' }));
    await page.getByRole('button', { name: 'Open General' }).click();
    await page.getByRole('button', { name: 'Check again' }).click();
    await page.getByRole('tab', { name: 'Profile' }).click();
    await page.getByRole('button', { name: 'Check setup' }).click();
    await page.getByText('Cua Driver not found').waitFor();
    await shot(page, '392-computer-install');
    driver = { os: 'darwin', installed: true, ready: false, binary: '/Applications/Cua Driver.app/Contents/MacOS/cua-driver', permissions: { accessibility: false, screenRecording: false } };
    await page.getByRole('button', { name: 'Recheck' }).click();
    await page.getByText('Permissions needed').waitFor();
    await shot(page, '393-computer-permissions');
    driver = { os: 'darwin', installed: true, ready: true, binary: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      daemon: { running: true, pid: 1234, mode: 'standard', launchAgent: false, existingProfileGrant: false } };
    await page.getByRole('button', { name: 'Recheck' }).click();
    await page.getByText('Cua Driver is ready').waitFor();
    await page.getByLabel('Desktop model').selectOption('anthropic/claude-opus-5-5');
    await page.getByLabel('Desktop thinking').waitFor();
    await shot(page, '394-computer-ready');
    await page.getByRole('button', { name: 'Enable signed-in Chrome…' }).click();
    await shot(page, '399-computer-chrome-confirm');
    await page.getByRole('button', { name: 'Restart and enable' }).click();
    await page.getByText('Cua allows signed-in Chrome', { exact: false }).waitFor();
    await shot(page, '400-computer-chrome');
    await page.getByRole('switch', { name: 'This computer' }).press('Space');
    await page.getByText('Cua Driver is ready').waitFor({ state: 'detached' });
    await shot(page, '395-computer-remote-only');
    await page.getByRole('switch', { name: 'Computer Use' }).press('Space');
    await page.getByLabel('Desktop model').waitFor({ state: 'detached' });
    await shot(page, '396-computer-disabled');
    writeFileSync(manifest, saved);
    await control.request('setup', { fresh: true });
    await page.context().close();
  }

  // Last-known remote versions in the update menu and the same actions on machine cards.
  for (const dark of [false, true]) {
    const page = await open(['work'], { width: 1000, height: 840, dark: dark || allDark }), suffix = dark ? '-dark' : '';
    await updatePage(page, 'work', { helperPending: true });
    await page.getByRole('button', { name: 'Updates: 3 available' }).click();
    await shot(page, `379-remote-updates${suffix}`);
    await page.getByRole('button', { name: 'Restart helper on studio' }).click();
    await shot(page, `382-restart-helper${suffix}`);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Restart Pi on builder' }).click();
    await shot(page, `380-remote-restart${suffix}`);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Machines' }).click();
    await page.setViewportSize({ width: 1000, height: 1050 });
    await page.getByRole('button', { name: 'Update pi-optchat on lab' }).waitFor();
    await shot(page, `381-machine-updates${suffix}`);
    await page.getByRole('button', { name: 'Restart helper on lab' }).click();
    await shot(page, `383-machine-restart-helper${suffix}`);
    await page.context().close();
  }

  // A profile without remote access can still bring history home from a configured SSH account.
  {
    const page = await open(['history'], { height: 900 }), { origin, retry } = await importPage(page);
    const project = (name: string) => page.getByRole('checkbox', { name: `All of ${name}` });
    await origin.selectOption('lab');
    await project('lab:/home/dev/work/invoice-service').check();
    await page.getByRole('button', { name: /invoice-service/ }).first().click();
    await page.getByText('Counting…').waitFor({ state: 'detached' });
    await shot(page, '374-import-machine');
    await origin.selectOption('@all');
    await retry.waitFor();
    await page.getByRole('button', { name: /invoice-service/, expanded: true }).click();
    await project('~/work/invoice-service').check();
    await page.getByText(/duplicates? skipped/).waitFor();
    await shot(page, '375-import-unreachable');
    await retry.click();
    await project('studio:/Users/dev/work/invoice-service').check();
    await project('~/code/budget-app').check();
    await page.getByText(/duplicates? skipped/).waitFor();
    await shot(page, '376-import-all-machines');
    await closeGroup();
  }

  // A window on another machine. Its half of the conversation is staged, never an actual SSH connection.
  {
    const page = await open(['builds']), lab = await remotePage(page, 'builds', NOW);
    await page.getByRole('button', { name: 'Choose where to open a window' }).click();
    const folder = page.getByRole('button', { name: 'Choose folder on lab' });
    await shot(page, '360-window-destination', folder);
    await folder.click();
    const project = page.getByRole('button', { name: 'optchat-app', exact: true });
    await shot(page, '361-window-folder', project);
    await project.click();
    await page.getByRole('button', { name: 'Open here' }).click();
    await page.getByTitle('lab · /home/dev/workspace/optchat-app').waitFor();
    await shot(page, '368-new-window-remote');
    await page.getByRole('button', { name: 'Change machine: lab' }).click();
    await shot(page, '369-change-window-machine');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Change folder:/ }).click();
    await page.getByRole('button', { name: 'Parent folder' }).click();
    await project.waitFor();
    await shot(page, '370-change-window-folder', project);
    await page.keyboard.press('Escape');
    await say(page, 'Could you check what’s slowing down the build on lab?');
    await page.getByText('The build is healthy.', { exact: false }).waitFor();
    await shot(page, '362-remote-window');
    await page.getByRole('navigation', { name: 'Windows' }).getByText('Main chat', { exact: true }).click();
    const card = page.getByRole('main').getByRole('button', { name: /Check the Linux build/ });
    await shot(page, '377-remote-window-line', card);
    await card.click();
    lab.disconnect();
    await page.getByText('lab is offline').waitFor();
    await say(page, 'Run the full suite and send me the slowest tests.');
    await page.getByText('Queued until reconnect').waitFor();
    await shot(page, '363-window-offline');
    lab.reconnect();
    await page.getByText('The full suite passed.').waitFor();
    lab.disconnect();
    await page.getByRole('navigation', { name: 'Windows' }).getByText('Check the Linux build', { exact: true }).hover();
    await page.getByRole('button', { name: 'Forget window' }).click();
    await shot(page, '364-forget-window');
    await page.keyboard.press('Escape');
    await page.getByText('lab is offline').click();
    await shot(page, '365-machines-offline', page.getByText('Offline', { exact: true }));
    await page.keyboard.press('Escape');
    lab.complete();
    await page.getByRole('main').getByText('Completed', { exact: true }).waitFor();
    await shot(page, '378-remote-window-completed');
    await page.context().close();
  }

  const empty = await open(['empty']);
  await shot(empty, '01-empty-profile');

  const work = await open(['work']);
  await work.getByText('which is the point of that test').last().waitFor();
  await shot(work, '02-long-history');
  await work.getByRole('button', { name: /Worked for/ }).last().click();
  await work.waitForTimeout(150); // The chat follows what opened; a click before it has would land where the row was.
  await work.getByText('npm test').last().click();
  await shot(work, '03-work-opened');

  await say(work, 'Give me a demo of where things stand, and wait for me');
  await work.getByText('What I found').waitFor();
  await shot(work, '04-streaming-reply');
  // One Esc arms the stop and says so; on its own it lets go after a few seconds, and the run goes on.
  await work.keyboard.press('Escape');
  await work.getByRole('status').filter({ hasText: 'again to stop' }).waitFor();
  await shot(work, '04b-stop-armed');
  await work.getByRole('status').filter({ hasText: 'again to stop' }).waitFor({ state: 'detached' });
  await say(work, 'Also check the tests before you finish');
  await work.getByText('waiting to be read').waitFor();
  await say(work, 'Then open the pull request', 'ControlOrMeta+Enter');
  await work.getByText('Queued for after this run').waitFor();
  await shot(work, '05-queued-messages');
  await work.getByRole('button', { name: 'Edit queued message' }).click();
  await work.getByText('Editing queued message').waitFor();
  await work.getByRole('textbox', { name: 'Message' }).fill('Then open the pull request and include a screenshot');
  await shot(work, '05d-edit-queued-message');
  await work.keyboard.press('Escape');
  await work.getByText('Editing queued message').waitFor({ state: 'detached' });
  await control.request('prompt', { window: 'work/main', text: 'Check the Windows runner too' });
  await control.request('prompt', { window: 'work/main', text: 'Include a screenshot in the description', whenBusy: 'followUp' });
  await work.getByRole('button', { name: 'Show 2 more messages' }).waitFor();
  await shot(work, '05a-queue-folded');
  // ⌥↑ takes them back into the box while the run goes on, including the two folded away.
  await work.keyboard.press('Alt+ArrowUp');
  await work.getByLabel('Messages waiting for the agent').waitFor({ state: 'detached' });
  await shot(work, '05b-queued-taken-back');
  // ⌘ held while it runs: the button queues what is in the box.
  await work.keyboard.down('ControlOrMeta');
  await work.getByRole('button', { name: 'Queue the message for after this run' }).waitFor();
  await shot(work, '05c-queue-held');
  await work.keyboard.up('ControlOrMeta');
  await work.getByRole('textbox', { name: 'Message' }).fill('');
  await say(work, 'Also check the tests before you finish');
  await work.getByText('waiting to be read').waitFor();
  await say(work, 'Then open the pull request', 'ControlOrMeta+Enter');
  await work.getByText('Queued for after this run').waitFor();
  await control.request('command', { window: 'work/main', command: { type: 'release' } });
  await work.getByText('Next I would wire the agents panel.').waitFor();
  await work.getByText('Opened the pull request').waitFor();
  await work.getByRole('button', { name: 'Send', exact: true }).waitFor(); // The composer sends again once the agent is idle.
  await shot(work, '06-reply-finished');
  const paused = await open(['queued'], { width: 420 });
  await say(paused, 'Check the layout and wait for me');
  await paused.getByRole('button', { name: 'Stop the agent' }).waitFor();
  await say(paused, 'Verify the colours against the chart', 'ControlOrMeta+Enter');
  await paused.getByRole('button', { name: 'Edit queued message' }).waitFor();
  await paused.getByRole('button', { name: 'Stop the agent' }).click();
  await paused.getByRole('button', { name: 'Resume queue' }).waitFor();
  await shot(paused, '05e-queue-paused-narrow');
  await paused.getByRole('textbox', { name: 'Message' }).fill('I’ll send the notes later');
  await paused.getByLabel('Messages waiting for the agent').getByRole('button', { name: 'Resume queue' }).waitFor();
  await shot(paused, '05f-queue-paused-draft');
  await paused.getByRole('button', { name: 'Remove queued message' }).click();
  await paused.context().close();

  await work.getByRole('button', { name: 'New window' }).click();
  await shot(work, '07-connected-window-new');
  await say(work, 'Give me a demo of this repository');
  await work.getByText('Next I would wire the agents panel.').waitFor();
  await work.getByRole('button', { name: 'Complete' }).first().waitFor();
  await shot(work, '08-connected-window');
  const divider = work.getByRole('separator', { name: 'Resize sidebar' });
  await divider.hover();
  await work.mouse.down();
  await work.mouse.move(370, 300);
  await shot(work, '342-wider-sidebar', divider);
  await work.mouse.move(256, 300);
  await work.mouse.up();
  // The window's row with the pointer on it: what its one button offers while the conversation is open, and once it is done.
  const row = work.getByRole('navigation', { name: 'Windows' }).getByRole('listitem').nth(1);
  await shot(work, '270-window-row-open', row);
  // The window renamed in place, from its row and from its title, and given back its own name after.
  const named = work.getByRole('textbox', { name: 'Window name' });
  await row.getByText('Give me a demo of this repository').dblclick();
  await named.fill('Repository demo');
  await shot(work, '273-window-rename-row');
  await work.keyboard.press('Enter');
  await row.getByText('Repository demo').waitFor();
  await shot(work, '274-window-renamed');
  await work.locator('main > header h1').dblclick();
  await shot(work, '275-window-rename-title');
  await named.fill('');
  await work.keyboard.press('Enter');
  await row.getByText('Give me a demo of this repository').waitFor();
  // A new title from the conversation. The previous name stays in place, dimmed, until the owner replies.
  const titleFile = join(home, 'profiles', 'work', 'window-title');
  writeFileSync(titleFile, '');
  await row.evaluate((row, type) => dispatchEvent(new CustomEvent(type, { detail: { window: row.getAttribute('data-row'), action: 'regenerate' } })), ROW_EVENT);
  await row.locator('.opacity-55').waitFor();
  await shot(work, '340-window-titling');
  writeFileSync(titleFile, 'OptChat repository tour');
  await row.getByText('OptChat repository tour').waitFor();
  await shot(work, '341-window-title');
  // Completed, it is on the shelf of those handed off, which is closed, and the main chat is shown; opened, the shelf shows it.
  const completedShelf = work.getByRole('button', { name: /^Completed \d+$/ });
  await work.getByRole('main').getByRole('button', { name: 'Complete' }).click();
  await completedShelf.waitFor();
  await shot(work, '276-shelf-completed-closed');
  await completedShelf.click();
  await shot(work, '277-shelf-completed-open');
  const done = work.getByRole('navigation', { name: 'Windows' }).locator('li[data-row]');
  await done.getByRole('button').first().click();
  await work.getByRole('main').getByText('Completed', { exact: true }).waitFor();
  await shot(work, '09-completed-window');
  await shot(work, '271-window-row-completed', done);
  await completedShelf.click(); // Closed again, as it starts.

  await work.getByRole('button', { name: 'Open a profile' }).click();
  await work.getByRole('option', { name: 'notes' }).click();
  await work.getByRole('tab', { name: 'notes' }).waitFor();
  await shot(work, '10-two-profile-tabs');
  // A tab held and dragged past the other, which has taken its place; let go where it was pressed, the order is as it was.
  const held = await work.getByRole('tab', { name: 'notes' }).boundingBox();
  if (!held) throw new Error('No notes tab');
  await work.mouse.move(held.x + held.width / 2, held.y + held.height / 2);
  await work.mouse.down();
  await work.mouse.move(held.x + held.width / 2 - 70, held.y + held.height / 2, { steps: 8 });
  await work.waitForTimeout(300);
  await work.screenshot({ path: join(out, '10b-profile-tab-dragged.png') });
  console.log(join(out, '10b-profile-tab-dragged.png'));
  await work.mouse.move(held.x + held.width / 2, held.y + held.height / 2, { steps: 8 });
  await work.mouse.up();

  const narrow = await open(['work'], { width: 420, height: 800 });
  await narrow.getByText('which is the point of that test').last().waitFor();
  await shot(narrow, '11-narrow');
  await narrow.getByRole('button', { name: 'Toggle the sidebar' }).click();
  await shot(narrow, '12-narrow-sidebar');

  const dark = await open(['work'], { dark: true });
  await dark.getByText('which is the point of that test').last().waitFor();
  await shot(dark, '13-dark');

  // The notes tab is in front on the first page: a connected window there whose Pi dies.
  await work.getByRole('button', { name: 'New window' }).click();
  await work.getByText('New connected window').waitFor();
  await say(work, 'please crash now');
  await work.getByRole('alert').waitFor();
  await shot(work, '14-pi-stopped');
  await closeGroup(empty);

  // The settings, and the same page in the dark theme chosen there (and put back, so the pictures before stay as they were).
  const settings = await open(['work']);
  await settings.getByRole('button', { name: 'Settings' }).click();
  await settings.getByText('logged in: anthropic').waitFor();
  await shot(settings, '15-settings');
  await settings.getByRole('tab', { name: 'Appearance' }).click();
  await settings.getByText('Dark', { exact: true }).click(); // Its label: the choice is made when the server has kept it.
  await settings.locator('html.dark').waitFor();
  await settings.getByRole('tab', { name: 'General' }).click();
  await shot(settings, '16-settings-dark');
  await settings.getByRole('tab', { name: 'Appearance' }).click();
  await settings.getByText('System', { exact: true }).click();
  await settings.getByRole('radio', { name: 'System', checked: true }).waitFor();

  // A profile a Pi in a terminal holds: the main chat says so, and takes no message.
  const unlock = await lockProfile(terminal, describeOwner({ profile: 'terminal', pid: 4242, host: 'jonas-macbook', cwd: '/Users/jonas/code/optchat' }));
  try {
    const outside = await open(['terminal'], { ready: '' });
    await outside.getByText('This chat is running outside the app').waitFor();
    await shot(outside, '17-running-outside');
  } finally { await unlock(); }

  // The first run on a machine with no Pi: the setup is the page. An install that fails, and one that works.
  const first = await open([], { at: fresh.page, ready: '' });
  await first.getByRole('button', { name: 'Install' }).waitFor();
  await shot(first, '18-first-run');
  process.env.FAKE_NPM_FAILS = '1';
  await first.getByRole('button', { name: 'Install' }).click();
  await first.getByText(/ended with code 1/).waitFor();
  await first.getByText('What it printed').click();
  await shot(first, '19-install-failed');
  delete process.env.FAKE_NPM_FAILS;
  await first.getByRole('button', { name: 'Install' }).click();
  await first.getByText('The app installed this Pi into its own folder.').waitFor();
  await first.getByText('Not installed in this Pi.').waitFor();
  await shot(first, '20-pi-installed');
  // The first profile's id, when it will not do: why is said under it.
  await first.getByRole('textbox', { name: 'Profile name' }).fill('My Chat');
  await first.getByRole('textbox', { name: 'Profile ID' }).fill('My Chat');
  await first.getByRole('button', { name: 'Create profile' }).click();
  await first.getByRole('alert').waitFor();
  await shot(first, '145-first-profile-refused');
  // Later, with a profile: the settings still say where the app's Pi is, and how to put it on your PATH. Emptied, the id
  // follows the name again.
  await first.getByRole('textbox', { name: 'Profile ID' }).fill('');
  await first.getByRole('textbox', { name: 'Profile name' }).fill('Work');
  await first.getByRole('button', { name: 'Create profile' }).click();
  // pi-optchat is not in this Pi yet, so nothing could be imported: the profile is not asked what history it brings.
  await first.getByRole('button', { name: 'Settings' }).click();
  await first.getByText('The app installed this Pi into its own folder.').waitFor();
  await shot(first, '21-settings-app-pi');
  // Pi's callback prompt, but no actual browser navigation.
  await first.evaluate(() => { window.open = () => null; });
  await first.getByRole('button', { name: 'Claude' }).click();
  await first.getByText('Finish signing in to Claude').waitFor();
  await shot(first, '22-signing-in');
  await first.getByRole('button', { name: 'Cancel' }).click();
  await closeGroup(empty);

  // What an agent changed: an edit opens as the lines it took out and put in, a write as what it wrote.
  const changes = await open(['team']);
  await changes.getByRole('button', { name: /Worked for/ }).first().click();
  await changes.getByText('Edited test/pi.test.ts').click();
  await changes.getByText('Wrote docs/windows.md').click();
  await shot(changes, '23-edit-and-write-opened');
  // A diff longer than the box it opens in scrolls there, light, dark and narrow.
  for (const [name, options] of [['86-long-diff', {}], ['87-long-diff-dark', { dark: true }], ['88-long-diff-narrow', { width: 420 }]] as const) {
    const page = await open(['changes'], options);
    await page.getByRole('button', { name: /Worked/ }).first().click();
    await page.getByText('Edited src/server/pi.ts').click();
    await shot(page, name);
  }

  // The main chat's agents, beside it. They are at work only while a Pi has the profile open, so one takes it here: after the
  // pages have opened the chat, which is therefore still the app's.
  const panel = await open(['team']), small = await open(['team'], { width: 420, height: 800 });
  const working = await lockProfile(team, describeOwner({ profile: 'team', pid: process.pid, host: 'jonas-macbook', cwd: home }));
  try {
    await panel.getByRole('button', { name: 'Agents and GitHub' }).click();
    await panel.getByText('Draft the release notes').waitFor();
    await shot(panel, '24-agents');
    await panel.getByText('Run the shutdown test on Windows').last().click();
    await panel.getByRole('textbox', { name: 'Tell the agent' }).waitFor();
    await shot(panel, '25-agent-working');
    // A report in the chat opens the agent it is from.
    await panel.getByTitle("Open this agent's chat (ce3d516d)").click();
    await panel.getByText('Completed · 1m 42s').waitFor();
    await shot(panel, '26-agent-report');
    await small.getByRole('button', { name: 'Agents and GitHub' }).click();
    await small.getByText('Draft the release notes').waitFor();
    await shot(small, '27-agents-narrow');
  } finally { await working(); }

  // Remote agents remain listed across an SSH drop, and finished chats are available from Home's copy.
  const lab = createProfile(home, 'remote-agents');
  seed(lab, TEAM.length, NOW, TEAM);
  writeRun(lab, { id: 'a41f09c2', machine: 'lab', title: 'Run the shutdown test on Windows', state: 'running', started: NOW - 54_000, sessionFile: undefined });
  writeRun(lab, { id: 'ce3d516d', machine: 'build-box', title: 'How T3 Code reconnects', task: 'Check how T3 Code catches up after a disconnect.', state: 'completed', started: NOW - 378_000, ended: NOW - 276_000, report: 'The client sends the last sequence number it saw.' }, [
    { role: 'user', content: 'Task', timestamp: NOW - 378_000 },
    { role: 'assistant', content: [{ type: 'text', text: 'The client sends the last sequence number it saw.' }], timestamp: NOW - 276_000 },
  ]);
  const remotePanel = await open(['remote-agents']);
  await remotePanel.getByRole('button', { name: 'Agents and GitHub' }).click();
  await remotePanel.getByRole('complementary').getByText('Offline · Last seen running').waitFor();
  await shot(remotePanel, '27b-remote-agents');
  await remotePanel.getByRole('complementary').getByText('How T3 Code reconnects').click();
  await remotePanel.getByText('Check how T3 Code catches up after a disconnect.').waitFor();
  await shot(remotePanel, '27c-remote-agent-finished');

  const agentUpdates = await open(['updates']);
  await agentUpdates.getByText('Windows took four seconds').waitFor();
  await shot(agentUpdates, '26b-subagent-update');
  await closeGroup(empty);

  // The memory view: the lines the agent reads, the newest in sight; then the oldest opened twice, and messages as they were said.
  const memory = await open(['long']), lines = memory.locator('[data-line]');
  await memory.getByText('Memory', { exact: true }).click();
  await lines.first().waitFor();
  await shot(memory, '28-memory');
  for (const id of [346, 347, 349]) await lines.filter({ hasText: new RegExp(` ${id}(?!\\d)`) }).click();
  await memory.getByText('Ran npm test').last().waitFor();
  await shot(memory, '29-memory-messages');
  await lines.first().click();
  await lines.nth(1).click();
  await lines.nth(2).waitFor();
  await memory.getByRole('heading', { name: 'Mon 2 Nov' }).scrollIntoViewIfNeeded();
  await shot(memory, '30-memory-opened');
  const dim = await open(['long'], { dark: true });
  await dim.keyboard.press('Alt+m');
  await dim.locator('[data-line]').first().click();
  await dim.locator('[data-line]').nth(2).waitFor();
  await dim.getByRole('heading', { name: 'Mon 2 Nov' }).scrollIntoViewIfNeeded();
  await shot(dim, '31-memory-dark');
  const slim = await open(['long'], { width: 420, height: 800 });
  await slim.keyboard.press('Alt+m');
  await slim.locator('[data-line]').first().waitFor();
  await shot(slim, '32-memory-narrow');
  // What the chat names by number, in words: how far back the agent looked, the agent whose chat it read and the one it told
  // something (opened, with its number), and a report from an agent started further back than the chat; then the same lines in
  // the memory view.
  for (const dark of [false, true]) {
    const page = await open(['recalled'], { height: 1200, dark: dark || allDark }), suffix = dark ? '-dark' : '';
    await page.getByText('Green on Windows').waitFor();
    await page.getByRole('button', { name: /Worked for/ }).last().click();
    await page.getByText('3 messages', { exact: true }).click();
    await page.getByText('Told', { exact: true }).click();
    await page.getByText('Use the ten-second grace on Windows').waitFor();
    await page.getByText('Green on Windows').scrollIntoViewIfNeeded();
    await shot(page, `320-recalled${suffix}`);
    await page.keyboard.press('Alt+m');
    await page.locator('[data-line]').last().waitFor();
    await shot(page, `321-recalled-memory${suffix}`);
    await page.context().close();
  }
  // Lines opened down to single messages: the 16 from 320 on, down to 332+2 and 334+2, with the pointer on one of them.
  for (const dark of [false, true]) {
    const page = await open(['long'], { height: 1300, dark: dark || allDark }), all = page.locator('[data-line]');
    await page.keyboard.press('Alt+m');
    await all.nth(13).waitFor();
    for (const at of [2, 4, 6, 7, 10]) {
      const count = await all.count();
      await all.nth(at).click();
      await page.waitForFunction(count => document.querySelectorAll('[data-line]').length === count + 2, count);
    }
    await all.nth(2).evaluate(line => line.scrollIntoView({ block: 'start' }));
    await shot(page, dark ? '30c-memory-leaves-dark' : '30b-memory-leaves', all.nth(9));
    await page.context().close();
  }
  // Its search: the messages that say a word, newest first; the oldest of them opened in the tree, where it is; and a word
  // nothing says.
  const sought = memory.getByRole('searchbox', { name: 'Search the memory' }), found = memory.getByRole('region', { name: 'Messages found' });
  await sought.fill('grace');
  await memory.getByRole('button', { name: /Show older ones/ }).waitFor();
  await shot(memory, '60-memory-search');
  await memory.getByRole('button', { name: /Show older ones/ }).click();
  await memory.getByRole('button', { name: /Show older ones/ }).waitFor({ state: 'detached' });
  await found.locator('[data-line]').last().click();
  await memory.locator('[data-found]').waitFor();
  await shot(memory, '61-memory-found');
  await sought.fill('gracefully');
  await memory.getByText('No message contains').waitFor();
  await shot(memory, '62-memory-search-none');
  await dim.getByRole('searchbox', { name: 'Search the memory' }).fill('grace');
  await dim.getByRole('button', { name: /Show older ones/ }).waitFor();
  await shot(dim, '63-memory-search-dark');
  await dim.getByRole('region', { name: 'Messages found' }).locator('[data-line]').nth(1).click();
  await dim.locator('[data-found]').waitFor();
  await shot(dim, '65-memory-found-dark');
  await slim.getByRole('searchbox', { name: 'Search the memory' }).fill('grace');
  await slim.getByRole('button', { name: /Show older ones/ }).waitFor();
  await shot(slim, '64-memory-search-narrow');
  await closeGroup(empty);

  // The main chat's agents and what it named on GitHub, in one panel. The GitHub CLI is not signed in at first: the list is
  // there, and says so.
  const both = await open(['ship']), shade = await open(['ship'], { dark: true }), thin = await open(['ship'], { width: 420, height: 800 });
  const shipping = await lockProfile(ship, describeOwner({ profile: 'ship', pid: process.pid, host: 'jonas-macbook', cwd: home }));
  try {
    await both.getByRole('button', { name: 'Agents and GitHub' }).click();
    await both.getByText('gh auth login').waitFor();
    await shot(both, '33-github-signed-out');
    github({ items: SHIPPED });
    await both.getByRole('button', { name: 'Check again' }).click();
    await both.getByText('Release notes for 0.2.0').waitFor();
    await shot(both, '34-agents-and-github');
    await shade.getByRole('button', { name: 'Agents and GitHub' }).click();
    await shade.getByText('Release notes for 0.2.0').waitFor();
    await shot(shade, '35-agents-and-github-dark');
    await thin.getByRole('button', { name: 'Agents and GitHub' }).click();
    await thin.getByText('Release notes for 0.2.0').waitFor();
    await shot(thin, '36-agents-and-github-narrow');
  } finally { await shipping(); }
  // A chat with neither, and one that only named pull requests and issues.
  await empty.getByRole('button', { name: 'Agents and GitHub' }).click();
  await empty.getByText('Nothing yet.').waitFor();
  await shot(empty, '37-panel-empty');
  const links = await open(['links']);
  await links.getByRole('button', { name: 'Agents and GitHub' }).click();
  await links.getByText('Release notes for 0.2.0').waitFor();
  await shot(links, '38-github-only');
  await closeGroup();

  // The desktop app: its shell marks the page, whose top row is then the window's title bar and leaves the window's three
  // buttons their room (they are the window's, so not in these pictures). With two profiles that row is the tabs.
  const desk = await open(['long']), desks = await open(['long', 'work'], { width: 420, height: 800 });
  for (const page of [desk, desks]) await page.evaluate(() => { document.documentElement.dataset.shell = 'windowed'; });
  await shot(desk, '39-desktop-window');
  await shot(desks, '40-desktop-window-tabs-narrow');
  // The desktop app's settings have what only it can do: keeping the Mac awake. A browser's do not show it (15-settings).
  await desk.getByRole('button', { name: 'Settings' }).click();
  await desk.getByRole('switch', { name: /^Keep the (Mac|computer) awake while agents work$/, checked: true }).waitFor();
  await shot(desk, '40b-desktop-settings');
  // On Linux the window's buttons are over the top row's right end, and the row that is at the top there leaves them their
  // room: the chat's, the panel's beside it, the profile tabs, the settings'. Its left end has none to leave.
  const tux = await open(['long'], { linux: true });
  await shot(tux, '40c-linux-window');
  await tux.getByRole('button', { name: 'Agents and GitHub' }).click();
  await tux.getByRole('complementary', { name: 'Agents and GitHub' }).waitFor();
  await shot(tux, '40d-linux-window-panel');
  await tux.getByRole('button', { name: 'Settings' }).click();
  await tux.getByRole('switch', { name: 'Keep the computer awake while agents work', checked: true }).waitFor();
  await shot(tux, '40e-linux-settings');
  await shot(await open(['long', 'work'], { width: 420, height: 800, linux: true }), '40f-linux-window-tabs-narrow');
  await closeGroup();

  // A profile's own settings, as pi-optchat keeps them: a model saved at a level it has, with Enter, which leaves the focus in
  // its field; one that was changed; and one pi-optchat would not have.
  const profile = await open(['notes'], { height: 1500 });
  await profile.getByRole('button', { name: 'Settings' }).click();
  await profile.getByRole('tab', { name: 'Profile' }).click();
  await profile.locator('datalist option').first().waitFor({ state: 'attached' }); // The models are read, with their levels.
  await profile.getByRole('combobox', { name: 'Compactor model' }).fill('anthropic/claude-opus-5-5');
  await profile.keyboard.press('Enter');
  await profile.getByText('Saved. Thinking is Low: this model has no Off.').waitFor();
  await profile.locator('input[aria-label="Compactor model"]:focus').waitFor({ timeout: 5000 });
  await profile.getByRole('switch', { name: 'Memory search' }).click(); // It is on once pi-optchat has kept it.
  await profile.getByText('Saved. Applies from the next turn and to new or resumed subagents.').waitFor();
  await profile.getByRole('textbox', { name: 'Summaries at once' }).fill('100');
  await profile.keyboard.press('Enter');
  await profile.getByRole('alert').waitFor();
  await shot(profile, '41-settings-profile');
  // One as pi-optchat made it, untouched: its compactor is the default it names.
  for (const [page, name] of [[await open(['team'], { dark: true, height: 1500 }), '42-settings-profile-dark'], [await open(['team'], { width: 420, height: 800 }), '43-settings-profile-narrow']] as const) {
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Profile' }).click();
    await page.locator('input[aria-label="Compactor model"][value="anthropic/claude-sonnet-5-5"]').waitFor();
    await shot(page, name);
  }
  await closeGroup();

  // What a profile used, under its subscription's limits: today's, the week's (light, dark, narrow), a profile that has used
  // nothing and has no limits saved, a ledger with a line that cannot be read, and an account on a monthly spending cap alone, and with that cap reached.
  const usage = async (profile: string, options?: Parameters<typeof open>[1], range?: string) => {
    const page = await open([profile], options);
    await page.getByRole('button', { name: 'Usage' }).click();
    if (range) await page.getByRole('radio', { name: range }).check({ force: true });
    await page.getByText(range ? 'Cost over time' : 'Estimated at API prices').waitFor();
    return page;
  };
  await shot(await usage('long', { height: 1200 }), '73-usage-today');
  await shot(await usage('long', { height: 1200 }, 'Last 7 days'), '74-usage-week');
  await shot(await usage('long', { dark: true, height: 1200 }, 'Last 7 days'), '75-usage-week-dark');
  await shot(await usage('long', { width: 420, height: 1300 }, 'Last 7 days'), '76-usage-week-narrow');
  await closeGroup();
  // A bar of the cost over time pointed at: lit, with its figures beside it (light, dark, and narrow, where it goes before the
  // bar for want of room), and one reached with the arrow keys.
  const bar = (page: Page, index: number) => page.getByRole('group', { name: /^Bars/ }).getByRole('img').nth(index);
  for (const [options, index, name] of [[{ height: 1200 }, 2, '76b-usage-week-bar'], [{ dark: true, height: 1200 }, 2, '76c-usage-week-bar-dark'], [{ width: 420, height: 1300 }, 6, '76d-usage-week-bar-narrow']] as const) {
    const page = await usage('long', options, 'Last 7 days');
    await shot(page, name, bar(page, index));
  }
  const keyed = await usage('long', { height: 1200 });
  await bar(keyed, -1).focus();
  for (const _ of [1, 2, 3, 4]) await keyed.keyboard.press('ArrowLeft');
  await shot(keyed, '76e-usage-today-bar-keys');
  await closeGroup();
  await shot(await usage('empty'), '77-usage-none');
  // Past a limit and on extra usage, which has to be said plainly (and with a ledger line that cannot be read).
  await shot(await usage('notes', { height: 1400 }, 'All time'), '78-usage-unreadable-line');
  await shot(await usage('notes', { dark: true, width: 420, height: 700 }), '79-usage-extra-dark-narrow');
  await shot(await usage('work', { height: 700 }), '80-usage-refused');
  await shot(await usage('links', { height: 700 }), '81-usage-limits-old');
  await shot(await usage('files', { height: 520 }), '81b-usage-monthly-spend');
  await shot(await usage('files', { dark: true, height: 520 }), '81c-usage-monthly-spend-dark');
  // The month's spend used up as well as the five hours: nothing is left to run on, so both are only reached.
  limited(join(home, 'profiles', 'files'), NOW, { five: 1.01, week: 0.4, spend: 1, overage: true });
  await shot(await usage('files', { height: 600 }), '81d-usage-monthly-spend-reached');
  await closeGroup();

  // Talking to an agent, under its chat. A message is worth a Pi: the app's own is started on the chat for the first one, and
  // its agents are at work with it. One at work keeps the message until it reads it.
  const crew = await open(['team']), dusk = await open(['team'], { dark: true }), sheet = await open(['team'], { width: 420, height: 800 });
  const agent = async (page: Page, title: string) => {
    if (await page.getByRole('button', { name: 'Back to the lists' }).isVisible()) await page.getByRole('button', { name: 'Back to the lists' }).click();
    else await page.getByRole('button', { name: 'Agents and GitHub' }).click();
    await page.getByRole('complementary').getByText(title).click();
  };
  const tell = async (page: Page, text: string) => { await page.getByRole('textbox', { name: 'Tell the agent' }).fill(text); await page.keyboard.press('Enter'); };
  await agent(crew, 'Run the shutdown test on Windows');
  await tell(crew, 'Skip the macOS run: only Windows matters here.');
  await crew.getByText('waiting to be read').waitFor();
  await crew.getByRole('button', { name: 'Interrupt' }).waitFor();
  await shot(crew, '44-agent-told');
  await agent(dusk, 'Run the shutdown test on Windows');
  await dusk.getByText('waiting to be read').waitFor();
  await shot(dusk, '45-agent-told-dark');
  await agent(sheet, 'Run the shutdown test on Windows');
  await sheet.getByText('waiting to be read').waitFor();
  await shot(sheet, '46-agent-told-narrow');
  // Interrupted with nothing it could go on with, it waits for a message: there is no step left to cut.
  await agent(crew, 'Draft the release notes');
  await crew.getByRole('button', { name: 'Interrupt' }).click();
  await crew.getByText('Paused ·').waitFor();
  await crew.getByText('Working for').waitFor({ state: 'detached' });
  await shot(crew, '47-agent-paused');
  // An agent that has ended is started again by a message, in the same box.
  await agent(crew, 'How T3 Code reconnects');
  await tell(crew, 'And what does the client do when the server started again?');
  await crew.getByText('Working ·').waitFor();
  await shot(crew, '48-agent-resumed');
  // An agent's own agent that has ended is its parent's to resume: no box, and a line for whose it is.
  await agent(crew, 'Find the failing CI run');
  await crew.getByText('so only it can resume it').waitFor();
  await shot(crew, '49-agent-of-an-agent-ended');
  // What pi-optchat refuses is said as it says it, and the message is still in the box.
  await agent(crew, 'Benchmark the log reader');
  await tell(crew, 'Try again, the API is back.');
  await crew.getByRole('alert').waitFor();
  await shot(crew, '50-agent-refused');
  await closeGroup();
  // The agents in the chat that started them, with the panel closed: while one works, a line each under the reply that started
  // them, and a line over the composer, which opens the list. Light, dark and narrow; and in the reply opened, under the call.
  // Its Pi is started by asking it for its commands, which says nothing in the chat: its agents are then at work with it.
  for (const [name, options] of [['156-agents-in-chat', {}], ['157-agents-in-chat-dark', { dark: true }], ['158-agents-in-chat-narrow', { width: 420, height: 800 }]] as const) {
    const page = await open(['started'], options);
    await control.request('commands', { window: 'started/main' });
    await page.getByRole('button', { name: /agents working/ }).waitFor();
    await shot(page, name);
    if (name !== '156-agents-in-chat') continue;
    await page.getByRole('button', { name: /Worked for/ }).nth(1).click();
    await page.getByText('Started 2 agents:').waitFor();
    await shot(page, '159-agents-in-chat-opened');
    await page.getByRole('button', { name: /agents working/ }).click();
    await page.getByRole('complementary').getByText('Draft the release notes').waitFor();
    await shot(page, '160-agents-from-the-composer');
  }
  // Once they have ended the reply folds them away with its work, and opened it says how each ended.
  const reports = await open(['reported']);
  await reports.getByRole('button', { name: /Worked for/ }).nth(1).click();
  await reports.getByText('Started 2 agents:').waitFor();
  await shot(reports, '161-agents-in-chat-ended');
  await closeGroup();

  // The model a chat runs on, picked in its composer: the list, a search, the model of the profile's agents, dark and narrow.
  const pick = await open(['picks']);
  await pick.getByRole('button', { name: 'Model' }).click();
  await pick.getByRole('radio', { name: 'High', exact: true, checked: true }).waitFor();
  await shot(pick, '51-model');
  await pick.getByRole('combobox', { name: 'Search models' }).fill('gpt 6');
  await shot(pick, '52-model-search');
  await pick.getByRole('combobox', { name: 'Search models' }).fill('');
  await pick.getByText('Subagents').click();
  await pick.getByRole('radio', { name: 'Medium', checked: true }).waitFor();
  await shot(pick, '53-model-subagents');
  const dimmed = await open(['picks'], { dark: true });
  await dimmed.getByRole('button', { name: 'Model' }).click();
  await dimmed.getByRole('radio', { name: 'High', exact: true, checked: true }).waitFor();
  await shot(dimmed, '54-model-dark');
  const lean = await open(['picks'], { width: 420, height: 800 });
  await lean.getByRole('button', { name: 'Model' }).click();
  await lean.getByRole('radio', { name: 'High', exact: true, checked: true }).waitFor();
  await shot(lean, '55-model-narrow');
  // The list opens at its button and stays on the page: over a long draft, in a short window, and in an empty chat, over
  // its box where there is more room above and under it in a taller window.
  const tall = await open(['picks'], { dark: true });
  await tall.getByRole('textbox', { name: 'Message' }).fill(Array.from({ length: 14 }, (_, k) => `Line ${k + 1} of a long draft`).join('\n'));
  await tall.getByRole('button', { name: 'Model' }).click();
  await tall.getByRole('radio', { name: 'High', exact: true, checked: true }).waitFor();
  await shot(tall, '56-model-long-draft-dark');
  const short = await open(['picks'], { dark: true, height: 460 });
  await short.getByRole('button', { name: 'Model' }).click();
  await short.getByRole('radio', { name: 'High', exact: true, checked: true }).waitFor();
  await shot(short, '57-model-short-window-dark');
  for (const [height, name] of [[800, '58-model-empty-dark'], [1000, '58b-model-empty-tall-dark']] as const) {
    const blank = await open(['empty'], { dark: true, height });
    await blank.getByRole('button', { name: 'Model' }).click();
    await blank.getByRole('dialog', { name: 'Model' }).getByRole('option').first().waitFor();
    await shot(blank, name);
  }
  await closeGroup(pick);
  // A message pi-optchat did not take: it says why above the composer, and the message is back in it.
  const refused = await open(['importing']);
  await say(refused, 'Summarise the release notes');
  await refused.getByRole('status').filter({ hasText: 'import in progress' }).waitFor();
  await shot(refused, '66-message-not-taken');
  // A message is in the chat the moment it is sent, with the agent at work under it, while its Pi still starts.
  const starting = await open(['slow']);
  await say(starting, 'Summarise the release notes');
  await starting.getByText(/^Starting Pi for/).waitFor();
  await shot(starting, '101-sent-while-pi-starts');
  // The commands Pi knows, in the list a `/` opens over the composer, and as a name is typed.
  const slash = await open(['notes']), slim2 = await open(['notes'], { width: 420, height: 800, dark: true });
  for (const page of [slash, slim2]) {
    await page.getByRole('textbox', { name: 'Message' }).pressSequentially('/');
    await page.getByRole('option', { name: '/skill:sol-loop' }).waitFor();
  }
  await shot(slash, '67-commands');
  await shot(slim2, '69-commands-narrow-dark');
  await slash.getByRole('textbox', { name: 'Message' }).pressSequentially('s');
  await shot(slash, '68-commands-typed');
  // The files an `@` lists, of the folder the chat runs in: what is at its top, a folder narrowed to as it is typed, and the
  // message once a file is taken. Light, and dark and narrow.
  await control.request('open', { profile: 'mentions', cwd: project });
  const at = await open(['mentions']), slimAt = await open(['mentions'], { width: 420, height: 800, dark: true });
  for (const page of [at, slimAt]) {
    await page.getByRole('textbox', { name: 'Message' }).pressSequentially('Why does @');
    await page.getByRole('option', { name: /^src\// }).waitFor();
  }
  await shot(at, '260-mentions');
  await shot(slimAt, '263-mentions-narrow-dark');
  await at.getByRole('textbox', { name: 'Message' }).pressSequentially('src/ui/co');
  await at.getByRole('option', { name: /^Composer\.tsx/ }).waitFor();
  await at.waitForTimeout(300);
  await shot(at, '261-mentions-folder');
  for (const key of ['ArrowDown', 'ArrowDown', 'Enter']) await at.keyboard.press(key);
  await at.getByRole('textbox', { name: 'Message' }).pressSequentially('lose its list on Esc?');
  await at.getByRole('listbox', { name: 'Files' }).waitFor({ state: 'detached' });
  await shot(at, '262-mentions-picked');
  await closeGroup(pick);
  // The skills and files a message names, as chips in the words while it is typed: picked from the lists, light and dark,
  // the list of skills a `/` further on opens beside them, and a file dropped on the composer (the desktop app knows its
  // path; the image dropped with it waits above).
  for (const [suffix, options] of [['', {}], ['-dark', { dark: true }]] as const) {
    const page = await open(['mentions'], options), box = page.getByRole('textbox', { name: 'Message' });
    await box.pressSequentially('Run /sol');
    await page.getByRole('listbox', { name: 'Skills' }).getByRole('option', { name: /sol-loop/ }).waitFor();
    await page.keyboard.press('Tab');
    await box.locator('[data-text="/skill:sol-loop"]').waitFor();
    await box.pressSequentially('on @src/ui/co');
    await page.getByRole('option', { name: /^Composer\.tsx/ }).waitFor();
    for (const key of ['ArrowDown', 'ArrowDown', 'Enter']) await page.keyboard.press(key);
    await box.pressSequentially('and @READ');
    await page.getByRole('option', { name: /^README\.md/ }).waitFor();
    await page.keyboard.press('Enter');
    await box.pressSequentially('to see why the list closes on Esc.');
    await page.getByRole('listbox', { name: 'Files' }).waitFor({ state: 'detached' });
    await shot(page, `264-composer-chips${suffix}`);
    if (suffix) continue;
    await box.pressSequentially(' Then check it with /');
    await page.getByRole('listbox', { name: 'Skills' }).waitFor();
    await shot(page, '265-composer-chips-skill-list');
  }
  {
    const page = await open(['mentions']), box = page.getByRole('textbox', { name: 'Message' });
    await page.evaluate(cwd => { globalThis.optchat = { pathOf: file => file.name === 'notes.md' ? `${cwd}/docs/notes.md` : `/Users/me/Downloads/${file.name}` }; }, project);
    await box.fill('Compare these with the screenshot:');
    await give(page, 'drop', [{ name: 'notes.md', type: 'text/markdown', data: Buffer.from('# Notes') }, { name: 'old plan.pdf', type: 'application/pdf', data: Buffer.from('%PDF') }, { name: 'shot.png', type: 'image/png', data: png(64, [60, 90, 220]) }]);
    await box.locator('[data-text="@docs/notes.md"]').waitFor();
    await page.getByRole('list', { name: 'Images to send' }).waitFor();
    await shot(page, '266-composer-dropped-files');
  }
  await closeGroup(pick);
  // A fenced snippet while composing, and a large paste that starts folded.
  for (const [suffix, options] of [['', {}], ['-dark', { dark: true }]] as const) {
    const page = await open(['mentions'], options), box = page.getByRole('textbox', { name: 'Message' });
    const source = ['Could we simplify @src/server/pi.ts like this?', '```ts', 'async function stop(child: Process) {',
      '  const kill = setTimeout(() => child.kill(), 500);', '  await child.exited;', '  clearTimeout(kill);', '}', '```'].join('\n');
    await give(page, 'paste', [], { 'text/plain': source });
    await box.locator('.snippet.body span[style]').first().waitFor({ timeout: 5000 });
    await shot(page, `267-composer-code${suffix}`);
    await box.press('ControlOrMeta+a');
    const long = ['Can you review this draft of @src/server/worker.ts for @jonas?', '```ts', ...Array.from({ length: 300 }, (_, i) => `const value${i} = ${i};`), '```', 'Focus on how we handle shutdown.'].join('\n');
    await give(page, 'paste', [], { 'text/plain': long });
    await box.getByRole('button', { name: 'Expand code' }).waitFor({ timeout: 5000 });
    await shot(page, `268-composer-folded${suffix}`);
  }
  // Reference badges before and after sending, without a request to the linked sites.
  for (const [suffix, options] of [['', {}], ['-dark', { dark: true }]] as const) {
    const page = await open(['references'], options);
    await give(page, 'paste', [], { 'text/plain': 'Does this fix https://github.com/acme/desktop/issues/187? Check @src/ui/Prompt.tsx and https://team.slack.com/archives/C123/p1234567890 for context. The docs are at https://tiptap.dev/docs/editor.' });
    await page.getByRole('textbox', { name: 'Message' }).getByRole('link', { name: 'Slack message' }).waitFor({ timeout: 5000 });
    await shot(page, `269-reference-badges${suffix}`);
  }
  // Drag a window and a subagent into a draft, beneath a sent message with both kinds of reference.
  {
    const page = await open(['desktop'], { width: 1440 }), box = page.getByRole('textbox', { name: 'Message' });
    const windows = page.getByRole('navigation', { name: 'Windows' });
    await windows.getByRole('button', { name: 'New window' }).click();
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();
    await say(page, 'Fix Windows shutdown');
    const row = windows.getByRole('button', { name: /Fix Windows shutdown/ });
    await row.waitFor();
    await windows.getByText('Main chat', { exact: true }).click();
    await page.getByRole('button', { name: 'Agents and GitHub' }).click();
    await box.fill('Can you include');
    await row.dragTo(box);
    await page.keyboard.type('in ');
    await page.getByRole('complementary').getByRole('button', { name: /Draft the release notes/ }).dragTo(box);
    await box.press('Backspace');
    await page.keyboard.type('?');
    await shot(page, '334-conversation-references');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, '334-conversation-references-dark');
    await page.context().close();
  }
  await closeGroup(pick);
  // A line of a report selected, and the button that cites it; then the comment popover right where the Cite button was,
  // two citations (one commented, one plain) as chips over what is typed, editing a chip's comment, as cards in the message
  // once it is sent, and the same message as the log has it, dark and narrow.
  const citing = await open(['cites']), cite = citing.getByRole('button', { name: 'Cite', exact: true });
  const commentBox = citing.getByRole('textbox', { name: 'Comment on cited text' });
  await citing.locator('[data-cite] li', { hasText: 'The snapshot is the fallback, not the default' }).click({ clickCount: 3 });
  await cite.waitFor();
  await shot(citing, '72-cite-selection');
  await cite.click();
  await commentBox.waitFor();
  await citing.keyboard.type('Does ours still fall back to the profile log?');
  await shot(citing, '281-cite-comment-popover');
  await citing.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  await citing.locator('[data-cite] p', { hasText: 'Started two agents.' }).click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await citing.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  await citing.getByRole('textbox', { name: 'Message' }).fill('Is that still how ours works?');
  await shot(citing, '150-cited-in-composer');
  // The words cited stay marked while the message cites them, and a click on them opens that citation's comment there.
  const marked = await citing.evaluate(() => { const ranges: Range[] = []; CSS.highlights.get('cited')?.forEach(range => { if (range instanceof Range) ranges.push(range); }); const line = ranges[0]?.getClientRects()[0]; return line && { x: line.x + 12, y: line.y + line.height / 2 }; });
  if (marked) await citing.mouse.click(marked.x, marked.y);
  await commentBox.waitFor();
  await shot(citing, '294-cite-mark-clicked');
  await citing.keyboard.press('Escape');
  await commentBox.waitFor({ state: 'detached' });
  await citing.getByRole('button', { name: 'Edit citation comment' }).click();
  await commentBox.waitFor();
  await shot(citing, '282-cite-comment-edit');
  await citing.keyboard.press('Escape');
  await commentBox.waitFor({ state: 'detached' });
  await citing.keyboard.press('Enter');
  await citing.getByText('reply', { exact: true }).waitFor();
  await shot(citing, '151-cited-message');
  await shot(await open(['cites'], { dark: true }), '152-cited-message-dark');
  // A reply, a report and a message of yours cited whole: the button beside Copy under the pointer, the comment popover over
  // its chip, the message that cites a report whole once it is sent, and the report lit up from its quote; light and dark.
  for (const dark of [true, false]) {
    const whole = await open(['cite-whole'], { dark }), suffix = dark ? '-dark' : '';
    await shot(whole, `300-cite-whole-reply${suffix}`, whole.getByRole('button', { name: 'Cite reply' }).first());
    await shot(whole, `301-cite-whole-message${suffix}`, whole.getByRole('button', { name: 'Cite message' }).first());
    await whole.getByRole('button', { name: 'Cite report' }).click();
    await whole.getByRole('textbox', { name: 'Comment on cited text' }).waitFor();
    await whole.keyboard.type('Is the snapshot still our fallback?');
    await shot(whole, `302-cite-whole-popover${suffix}`);
    if (dark) continue;
    await whole.keyboard.press('Enter');
    await say(whole, 'Check this against ours.');
    await whole.getByText('reply', { exact: true }).waitFor();
    await shot(whole, '303-cite-whole-sent');
    const night = await open(['cite-whole'], { dark: true });
    await shot(night, '303-cite-whole-sent-dark');
    // A click on its quote goes to the report: its Markdown is not the words the page draws, so all of it is lit.
    for (const [page, name] of [[whole, '304-cite-whole-followed'], [night, '304-cite-whole-followed-dark']] as const) {
      await page.locator('[data-cited][role=button]').last().click();
      await page.locator('[data-jumped]').waitFor();
      await shot(page, name);
    }
  }
  await shot(await open(['cites'], { width: 420, height: 800 }), '153-cited-message-narrow');
  // A message that is only a long quote with a comment: the bubble hugs its card, and the quote is cut at two lines; a click on
  // it goes to the report it quotes, lit up there with the words it quotes (light and dark); the same cited while the agent
  // runs, waiting under the chat.
  await citing.locator('[data-cite] p', { hasText: 'replays by sequence number' }).first().click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await citing.keyboard.type('Is a fresh snapshot ever sent while the log still reaches?');
  await citing.keyboard.press('ControlOrMeta+Enter');
  await citing.getByText('reply', { exact: true }).nth(1).waitFor();
  await shot(citing, '283-cited-alone');
  const follow = async (page: Page, name: string) => {
    await page.locator('[data-cited][role=button]').last().click();
    await page.locator('[data-jumped]').waitFor();
    await shot(page, name);
  };
  await follow(citing, '284-cited-followed');
  await follow(await open(['cites'], { dark: true }), '284-cited-followed-dark');
  await say(citing, 'wait');
  await citing.getByRole('button', { name: 'Stop the agent' }).waitFor();
  await citing.locator('[data-cite] li', { hasText: 'Nothing is replayed twice' }).first().click({ clickCount: 3 });
  await cite.click();
  await commentBox.waitFor();
  await citing.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  await citing.getByRole('textbox', { name: 'Message' }).fill('and on reconnect?');
  await citing.keyboard.press('Enter');
  await citing.getByLabel('Messages waiting for the agent').getByText('Nothing is replayed twice').waitFor();
  await citing.getByRole('button', { name: 'Scroll to end' }).click({ timeout: 1000 }).catch(() => {});
  await shot(citing, '285-cited-waiting');
  // Stopped, what waited is back in the box: its text and its chip go, for the next message.
  await citing.getByRole('button', { name: 'Stop the agent' }).click();
  await citing.getByRole('textbox', { name: 'Message' }).fill('');
  await citing.getByRole('textbox', { name: 'Message' }).press('Backspace');
  // The memory view: a line cited whole by its button, which is there for the line the keys are on; sent, its card has the
  // line's place, which opens the memory view where it is.
  await citing.keyboard.press('Alt+m');
  await citing.locator('[data-line]').first().hover();
  await citing.getByRole('button', { name: 'Cite this line' }).first().click();
  await commentBox.waitFor();
  await citing.keyboard.press('Enter');
  await commentBox.waitFor({ state: 'detached' });
  await citing.locator('[data-line]').nth(1).focus();
  await shot(citing, '154-memory-cite');
  await citing.keyboard.press('Alt+m');
  await citing.getByRole('textbox', { name: 'Message' }).fill('What did that cost?');
  await citing.keyboard.press('Enter');
  const line = citing.getByRole('button', { name: /^Memory · \d+\+\d+$/ }).last();
  await line.waitFor();
  // The fake Pi asks on a message that says "ask", as the line cited does: answered, it goes on.
  await citing.getByRole('button', { name: 'No', exact: true }).click({ timeout: 3000 }).catch(() => {});
  await shot(citing, '286-cited-line');
  await line.click();
  await citing.locator('[data-found]').waitFor();
  await shot(citing, '155-cited-in-memory');
  await closeGroup(pick);
  // Find in the chat: what is typed is marked wherever the chat shows it, with the match it is at marked stronger, and under the
  // box the way on to the memory, which is all there is to press for a text the chat does not have.
  for (const [name, options, text] of [['146-find-in-chat', {}, 'snapshot'], ['147-find-in-chat-dark', { dark: true }, 'snapshot'], ['148-find-in-chat-narrow', { width: 420 }, 'snapshot'], ['149-find-nothing', {}, 'heartbeat']] as const) {
    const page = await open(['team'], options);
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type(text);
    await page.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').waitFor();
    await shot(page, name);
  }
  // Find in an agent's chat in the panel: its own bar over it, and no way on to the memory, which is the main chat's.
  for (const [name, options] of [['306-find-in-agent', {}], ['307-find-in-agent-dark', { dark: true }], ['308-find-in-agent-narrow', { width: 420, height: 800 }]] as const) {
    const page = await open(['team'], options), side = page.getByLabel('Agents and GitHub', { exact: true }).last();
    await page.getByRole('button', { name: 'Agents and GitHub' }).click();
    await side.getByRole('button', { name: 'How T3 Code reconnects' }).click();
    await side.getByText('Sequence numbers are per thread').waitFor();
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('sequence');
    await side.getByRole('search', { name: 'Find in chat' }).locator('[aria-live]').waitFor();
    await shot(page, name);
  }
  await closeGroup(pick);
  // A message that runs a skill: the skill by its name over what was typed, and its file once the name is clicked.
  for (const [name, options] of [['162-skill-message', {}], ['163-skill-message-dark', { dark: true }]] as const) {
    const page = await open(['skills'], options);
    await shot(page, name);
    if (name !== '162-skill-message') continue;
    await page.getByRole('button', { name: 'sol-loop' }).click();
    await shot(page, '164-skill-opened');
  }
  // And one sent in a run, waiting under the chat as Pi has it: by its name too.
  const steering = await open(['skills']);
  await say(steering, 'wait');
  await steering.getByRole('button', { name: 'Stop the agent' }).waitFor();
  await steering.getByRole('textbox', { name: 'Message' }).fill('/skill:use-codex');
  await steering.getByRole('option', { name: '/skill:use-codex' }).waitFor();
  await steering.getByRole('textbox', { name: 'Message' }).pressSequentially(' is the fix right?');
  await steering.keyboard.press('Enter');
  await steering.getByLabel('Messages waiting for the agent').getByRole('button', { name: 'use-codex' }).waitFor();
  await shot(steering, '165-skill-waiting');
  // A `/` further on in a message lists the skills alone; messages that name skills there, and several, show each as its chip
  // where it was named, with what one cites; a chip opens its skill's file by it.
  for (const [suffix, options] of [['', {}], ['-dark', { dark: true }]] as const) {
    const page = await open(['skills-anywhere'], options), box = page.getByRole('textbox', { name: 'Message' });
    await shot(page, `165-skills-inline${suffix}`);
    await page.locator('.bg-message').first().getByRole('button', { name: 'use-codex' }).click();
    await page.getByRole('dialog', { name: 'Skill use-codex' }).waitFor();
    await shot(page, `165-skills-inline-opened${suffix}`);
    await page.keyboard.press('Escape');
    await box.pressSequentially('Then run the full suite and /');
    await page.getByRole('listbox', { name: 'Skills' }).waitFor();
    await shot(page, `165-skill-picker${suffix}`);
  }
  await closeGroup(pick);
  // Formulas in a reply, a price beside them as written, and a table with its copy buttons.
  for (const [name, options] of [['91-formulas-and-table', {}], ['92-formulas-and-table-dark', { dark: true }], ['93-formulas-and-table-narrow', { width: 420 }]] as const) {
    const page = await open(['formulas'], options);
    await page.locator('.katex-display').waitFor();
    await shot(page, name);
  }
  for (const [suffix, dark] of [['', allDark], ['-dark', true]] as const) {
    const page = await open(['latency'], { dark, height: 920 });
    await shot(page, `401-table${suffix}`);
    await page.locator('.table-container').evaluate(box => box.scrollLeft = box.scrollWidth);
    await shot(page, `402-table-scrolled${suffix}`);
    await page.getByRole('button', { name: 'Expand table' }).click();
    await shot(page, `403-table-expanded${suffix}`);
    await page.context().close();
  }
  // A reply that shows a picture on this machine by its path, one that is gone, and one on the web as a link.
  for (const [name, options] of [['196-reply-picture', {}], ['197-reply-picture-dark', { dark: true }], ['198-reply-picture-narrow', { width: 420 }]] as const) {
    const page = await open(['pictured'], options);
    await page.getByRole('button', { name: 'Show the image large: Cache share by day' }).waitFor();
    await page.getByText('No image at').waitFor();
    await page.waitForFunction(() => [...document.images].every(image => image.complete));
    await shot(page, name);
  }
  // A call that failed, opened with the rest of the work: said by a faint red icon and a small ×, not in red words.
  for (const [name, options] of [['200-tool-failed', {}], ['201-tool-failed-dark', { dark: true }]] as const) {
    const page = await open(['failed'], options);
    await page.getByRole('button', { name: /^Worked/ }).click();
    await page.getByLabel('Failed').waitFor();
    await shot(page, name);
  }
  await closeGroup(pick);
  // A picture Pi made smaller: your message shows it without the note Pi wrote for the model under it.
  {
    const page = await open(['resized']);
    await page.getByText('Why is the gap under the composer so big?').waitFor();
    await page.waitForFunction(() => [...document.images].every(image => image.complete));
    await shot(page, '202-resized-picture');
  }
  // Pictures you sent: with words they keep to the words' edge, alone they fill the bubble; light and dark.
  for (const [name, options] of [['304-sent-pictures', {}], ['305-sent-pictures-dark', { dark: true }]] as const) {
    const page = await open(['sent'], { ...options, height: 1000 });
    await page.getByText('And in the sidebar?').waitFor();
    await page.waitForFunction(() => [...document.images].every(image => image.complete));
    await shot(page, name);
  }
  // A reply that names files: the two in the window's folder are links to your editor, the one that is not stays code.
  // A profile's instructions, with the button that opens them in your editor, and the editors it lists.
  for (const [button, list, options] of [['139-instructions-open-in', '140-instructions-editors', {}], ['141-instructions-open-in-dark', '142-instructions-editors-dark', { dark: true }]] as const) {
    const page = await open(['notes'], options);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Instructions' }).click();
    await page.getByRole('button', { name: 'Open in VS Code' }).waitFor();
    await shot(page, button);
    await page.getByRole('button', { name: 'Open in…' }).click();
    await page.getByRole('listbox', { name: 'Editors' }).waitFor();
    // An editor under the pointer: its row's corners follow the list's.
    await shot(page, list, page.getByRole('listbox', { name: 'Editors' }).getByRole('button').first());
  }
  await closeGroup(pick);
  // A tool call that returned a picture, opened: light and dark, and the picture large.
  mkdirSync(join(seen, 'images'));
  copyFileSync(join(out, '11-narrow.png'), join(seen, 'images', `${SEEN_IMAGE}.png`));
  for (const [name, options] of [['166-tool-image', {}], ['167-tool-image-dark', { dark: true }]] as const) {
    const page = await open(['seen'], options);
    await page.getByRole('button', { name: /^Worked/ }).click();
    await page.getByRole('button', { name: /^Read \/tmp\/shots\/11-narrow\.png/ }).click();
    const picture = page.getByRole('button', { name: 'Show the image large: What the tool returned', exact: true });
    await picture.locator('img').evaluate(img => img instanceof HTMLImageElement && (img.complete || new Promise(done => img.addEventListener('load', done, { once: true }))));
    await shot(page, name);
    if (name !== '166-tool-image') continue;
    await picture.click();
    await page.getByRole('dialog', { name: 'The image, large' }).waitFor();
    await shot(page, '168-tool-image-large');
  }
  // The same picture in a subagent's session, not a named image from the profile's log.
  {
    const title = 'Check the narrow layout', task = 'Inspect the screenshot and check whether the message box fits.';
    writeRun(seen, { id: '22bb4466', title, task, started: NOW, ended: NOW + 30_000, state: 'completed' }, [
      { role: 'user', content: task, timestamp: NOW },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'read', name: 'read', arguments: { path: '/tmp/shots/11-narrow.png' } }], timestamp: NOW + 1_000 },
      { role: 'toolResult', toolCallId: 'read', toolName: 'read', content: [{ type: 'text', text: 'Read image file [image/png]' }, { type: 'image', mimeType: 'image/png', data: readFileSync(join(out, '11-narrow.png'), 'base64') }], timestamp: NOW + 2_000 },
      { role: 'assistant', content: [{ type: 'text', text: 'The box fits, but the padding takes up too much space on both sides.' }], timestamp: NOW + 30_000 },
    ]);
    const panel = await open(['seen']);
    await panel.getByRole('button', { name: 'Agents and GitHub' }).click();
    await panel.getByText(title).click();
    await panel.getByRole('button', { name: /1 tool call$/ }).click();
    await panel.getByRole('button', { name: /^Read \/tmp\/shots\/11-narrow\.png/ }).click();
    await panel.getByAltText('What the tool returned').evaluate(img => img instanceof HTMLImageElement ? img.decode() : undefined);
    await shot(panel, '339-agent-tool-image');
  }
  for (const [name, options] of [['98-files-named', {}], ['99-files-named-dark', { dark: true }], ['100-files-named-narrow', { width: 420 }]] as const) {
    const page = await open(['files'], options);
    await page.getByRole('button', { name: 'the shutdown test' }).waitFor();
    await shot(page, name);
  }
  // Not a picture: Esc closes the list and the run goes on, wherever the focus is. A click on a row once left the key to the
  // shortcut that stops the agent.
  await pick.getByText('Main chat', { exact: true }).last().click();
  await pick.keyboard.press('Escape');
  await pick.getByRole('textbox', { name: 'Message' }).fill('wait');
  await pick.keyboard.press('Enter');
  await pick.getByRole('button', { name: 'Stop the agent' }).waitFor();
  await pick.getByRole('button', { name: 'Model' }).click();
  await pick.getByRole('option', { name: 'Claude Sonnet 5.5' }).click();
  await pick.getByRole('button', { name: 'Model' }).getByText('Claude Sonnet 5.5').waitFor();
  await pick.keyboard.press('Escape');
  await pick.getByRole('dialog', { name: 'Model' }).waitFor({ state: 'detached' });
  await pick.waitForTimeout(300);
  if (!await pick.getByRole('button', { name: 'Stop the agent' }).isVisible()) throw new Error('Esc in the model list stopped the run.');
  // Nor is this: Esc in the memory view's search box ends the search and the run goes on, with nothing in the box too. Ending
  // a search leaves the keys there, and the Esc after it once went to the shortcut that stops the agent.
  const ended = pick.getByRole('region', { name: 'Messages found' });
  await pick.keyboard.press('Alt+m');
  await pick.locator('[data-line]').first().waitFor();
  await pick.keyboard.press('ControlOrMeta+f');
  await pick.keyboard.press('Escape');
  await pick.keyboard.type('wait');
  await ended.waitFor();
  await pick.keyboard.press('Escape');
  await ended.waitFor({ state: 'detached' });
  await pick.keyboard.press('Escape');
  await pick.waitForTimeout(300);
  if (!await pick.getByRole('button', { name: 'Stop the agent' }).isVisible()) throw new Error('Esc in the memory view\'s search box stopped the run.');
  await closeGroup();
  // Images on their way with a message: two that go and one that cannot, then the message in the chat, and its image large.
  const sends = async (page: Page) => {
    await give(page, 'paste', [{ name: 'chart.png', type: 'image/png', data: png(240, [38, 99, 235]) }]);
    await give(page, 'drop', [{ name: 'shot.png', type: 'image/png', data: png(240, [234, 138, 30]) }, { name: 'notes.pdf', type: 'application/pdf', data: Buffer.from('%PDF') }]);
    await page.getByRole('list', { name: 'Images to send' }).getByRole('listitem').nth(1).waitFor();
    await page.getByRole('textbox', { name: 'Message' }).fill('Which of these two pictures is the build chart?');
  };
  const pictures = await open(['empty']);
  await sends(pictures);
  await shot(pictures, '94-composer-images');
  await pictures.keyboard.press('Enter');
  await pictures.locator('img[src^="/images/empty/"]').nth(3).waitFor(); // Two of yours, and the two the reply shows.
  await shot(pictures, '95-image-sent');
  await pictures.getByRole('button', { name: 'Show the image large' }).first().click();
  await shot(pictures, '96-image-large');
  const pocket = await open(['long'], { dark: true, width: 420 });
  await sends(pocket);
  await shot(pocket, '97-composer-images-dark-narrow');
  // A reply's three pictures shown large: the second, with the counter and the buttons that step, and the first zoomed into
  // twice where it was clicked, light and dark. A grid on a gradient, so the zoom shows.
  const grid = (size: number, [red, green, blue]: [number, number, number]) => png(size, (x, y) => x % 60 < 3 || y % 60 < 3 ? [255, 255, 255] : [red * (1 - y / size / 2), green * (1 - x / size / 2), blue]);
  const gallery = await open(['pictures']);
  await give(gallery, 'paste', [{ name: 'chart.png', type: 'image/png', data: grid(960, [38, 99, 235]) }, { name: 'shot.png', type: 'image/png', data: grid(480, [234, 138, 30]) }, { name: 'plan.png', type: 'image/png', data: grid(480, [22, 163, 74]) }]);
  await gallery.getByRole('list', { name: 'Images to send' }).getByRole('listitem').nth(2).waitFor();
  await gallery.getByRole('textbox', { name: 'Message' }).fill('Show me the three pictures again');
  await gallery.keyboard.press('Enter');
  for (const [page, light] of [[gallery, true], [await open(['pictures'], { dark: true }), false]] as const) {
    const replied = page.getByRole('button', { name: 'Show the image large: yours' });
    await replied.nth(2).waitFor();
    await replied.nth(1).click();
    await page.getByRole('dialog', { name: 'The image, large' }).getByText('2 / 3').waitFor();
    await shot(page, light ? '210-gallery' : '211-gallery-dark');
    await page.keyboard.press('ArrowLeft');
    const large = page.getByRole('dialog', { name: 'The image, large' }).locator('img');
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 960);
    const box = await large.boundingBox();
    if (!box) throw new Error('The picture is not shown large.');
    await large.click({ position: { x: box.width * 0.3, y: box.height * 0.35 } });
    await shot(page, light ? '212-gallery-zoomed' : '213-gallery-zoomed-dark');
  }
  await closeGroup();

  // What the agent is thinking: collapsed with its last line stripped of Markdown, then opened as rendered Markdown (wide, dark and narrow).
  for (const [name, options] of [['101-thinking-opened', {}], ['102-thinking-opened-narrow', { width: 420 }], ['103-thinking-opened-dark', { dark: true }]] as const) {
    const thinks = await open(['changes'], options);
    await say(thinks, 'Have a think about the shutdown path, and wait');
    const line = thinks.getByRole('button', { name: /^Thinking for/ });
    await line.waitFor();
    if (name === '101-thinking-opened') await shot(thinks, '100-thinking-collapsed');
    await line.click();
    await shot(thinks, name);
    await thinks.keyboard.press('Escape');
    await thinks.keyboard.press('Escape');
    await thinks.getByRole('button', { name: 'Send', exact: true }).waitFor();
  }

  // Nor this: what is typed and not sent is there when the page is opened again, and not once it is sent.
  const typed = await open(['notes']), box = typed.getByRole('textbox', { name: 'Message' });
  await box.fill('half a thought');
  await typed.reload();
  await box.waitFor();
  if ((await box.innerText()).trim() !== 'half a thought') throw new Error('What was typed and not sent is gone after a reload.');
  await box.press('Enter');
  await typed.getByText('half a thought').waitFor();
  await typed.reload();
  await box.waitFor();
  if ((await box.innerText()).trim() !== '') throw new Error('A message that was sent is in the box again after a reload.');
  await closeGroup();

  // Another profile: the list of profiles with the way to a new one under it, the dialog that names it, a name there is
  // already, and the dialog narrow and dark. Nothing is made.
  const naming = await open(['work'], { width: 900, height: 520 });
  await naming.getByRole('button', { name: 'Open a profile' }).click();
  await shot(naming, '141-profiles-list', naming.getByRole('button', { name: 'Import history…' }));
  await naming.getByRole('button', { name: 'New profile…' }).click();
  // The id is made from the name as it is typed.
  await naming.getByRole('textbox', { name: 'Profile name' }).fill('Research Notes');
  await shot(naming, '142-new-profile');
  await naming.getByRole('textbox', { name: 'Profile name' }).fill('Work');
  await naming.keyboard.press('Enter');
  await naming.getByRole('dialog').getByRole('alert').waitFor();
  await shot(naming, '143-new-profile-taken');
  const pocketed = await open(['work'], { width: 420, dark: true });
  await pocketed.getByRole('button', { name: 'Open a profile' }).click();
  await pocketed.getByRole('button', { name: 'New profile…' }).click();
  await pocketed.getByRole('textbox', { name: 'Profile name' }).fill('Not an id');
  await pocketed.getByRole('textbox', { name: 'Profile ID' }).fill('Not an id');
  await pocketed.keyboard.press('Enter');
  await pocketed.getByRole('dialog').getByRole('alert').waitFor();
  await shot(pocketed, '144-new-profile-refused-dark-narrow');

  // Profiles shown by names of their own, apart from their ids, which pi-optchat and their folders keep: in the tabs, and in
  // the list with the id beside the name; light and dark; and the name in the profile's settings. Taken away after, so no
  // other picture has them.
  await control.request('setSettings', { names: { work: 'Kahoot Work', notes: 'Notes & Ideas' } });
  for (const [dark, name] of [[false, '300-profile-names'], [true, '301-profile-names-dark']] as const) {
    const page = await open(['work', 'notes'], { width: 900, height: 520, dark });
    await page.getByRole('tab', { name: 'Kahoot Work' }).waitFor();
    await page.getByRole('button', { name: 'Open a profile' }).click();
    await page.getByRole('option', { name: /Kahoot Work/ }).getByRole('button').and(page.locator(':focus')).waitFor();
    await shot(page, name);
  }
  const renaming = await open(['work']);
  await renaming.getByRole('button', { name: 'Settings' }).click();
  await renaming.getByRole('tab', { name: 'Profile' }).click();
  await renaming.locator('input[aria-label="Display name"][value="Kahoot Work"]').waitFor();
  await shot(renaming, '302-settings-profile-name');
  // A tab renamed from the desktop app's right-click Rename (its event, as the shell sends it), with a new name typed.
  const retitled = await open(['work', 'notes'], { width: 900, height: 520 });
  await retitled.getByRole('tab', { name: 'Notes & Ideas' }).waitFor();
  await retitled.evaluate(([event, profile]) => dispatchEvent(new CustomEvent(event, { detail: { profile } })), [TAB_EVENT, 'notes']);
  await retitled.getByRole('textbox', { name: 'Tab name' }).fill('Reading list');
  await shot(retitled, '303-profile-tab-rename');
  await control.request('setSettings', { names: { work: null, notes: null } });
  await closeGroup();

  // The app started again after its Pis closed with agents at work, in two profiles: `work`'s Pi crashed (its agents are still
  // saved as working) and `notes`'s closed (pi-optchat marked its agent cut off). One bar offers to resume them, a line a
  // profile, open as a tab or not. Before: the same page without it, the agents panel saying how they ended.
  const again = join(home, 'restarted');
  const crashed = createProfile(again, 'work');
  seed(crashed, TEAM.length, NOW, TEAM);
  agents(crashed, NOW + 42_000);
  const closed = createProfile(again, 'notes');
  seed(closed, 2, NOW);
  writeRun(closed, { id: '9e1f2a3b', title: 'Tidy the release checklist', task: 'Tidy docs/release.md.', state: 'interrupted', started: NOW - 30_000, ended: NOW, cutOff: true, model: 'anthropic/claude-sonnet-5', report: 'Cut off when Pi closed.' });
  const restarted = await startServer({ home: again, app: join(again, 'app'), cwd: home, pi, now: () => NOW + 42_000 });
  try {
    const before = await open(['work'], { at: restarted.page });
    await before.getByRole('button', { name: 'Agents and GitHub' }).click();
    await before.getByText('Cut off when its Pi closed').first().waitFor();
    await shot(before, '162-cut-off-before');
    const bar = await open(['work'], { at: restarted.page, cutOff: true });
    await bar.getByRole('button', { name: 'Resume the agents of notes' }).waitFor();
    await shot(bar, '163-cut-off-bar');
    const dark = await open(['work'], { at: restarted.page, cutOff: true, dark: true, width: 420 });
    await dark.getByRole('button', { name: 'Resume the agents of notes' }).waitFor();
    await shot(dark, '164-cut-off-bar-dark-narrow');
    await bar.getByRole('button', { name: 'Resume the agents of notes' }).click();
    await bar.getByRole('tab', { name: 'notes', selected: true }).waitFor();
    await bar.getByRole('button', { name: 'Resume the agents of notes' }).waitFor({ state: 'detached' });
    await shot(bar, '165-cut-off-resumed');
  } finally { await restarted.close(); }
  await closeGroup();
  // A newer pi-optchat was pulled into the checkout the Pi loads it from, while the app's Pis ran the one before: `notes` had
  // nothing to do and an agent a restart cut off, `work` was in a run. Resume starts the Pi of `notes` again on the new one and
  // then works; `work`'s is not stopped unasked, and once the setup is checked again a line offers to restart it.
  const later = join(home, 'pulled'), checkout = join(later, 'pi', 'pi-optchat'), older = { command: join(later, 'pi', 'pi'), args: [] };
  const pull = (version: string) => writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'pi-optchat', version }));
  mkdirSync(checkout, { recursive: true });
  pull('0.12.1');
  writeFileSync(join(later, 'pi', 'state.json'), JSON.stringify({ version: '1.5.2', providers: ['anthropic'], packages: { [checkout]: checkout } }));
  writeFileSync(older.command, `#!/bin/sh\nFAKE_PI_HOME="${join(later, 'pi')}" exec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(older.command, 0o755);
  seed(createProfile(later, 'work'), TEAM.length, NOW, TEAM);
  const notes = createProfile(later, 'notes');
  seed(notes, 2, NOW);
  writeRun(notes, { id: '9e1f2a3b', title: 'Tidy the release checklist', task: 'Tidy docs/release.md.', state: 'interrupted', started: NOW - 30_000, ended: NOW, cutOff: true, model: 'anthropic/claude-sonnet-5', report: 'Cut off when Pi closed.' });
  const behind = await startServer({ home: later, app: join(later, 'app'), cwd: home, pi: older, now: () => NOW + 42_000 }), asked = await connect(behind.url);
  try {
    for (const [profile, text] of [['notes', 'hello'], ['work', 'wait for me']]) {
      const { window } = await asked.request('open', { profile });
      await asked.request('prompt', { window: window.id, text });
    }
    while ((await asked.request('windows', {})).windows.find(window => window.id === 'notes/main')?.status !== 'idle') await new Promise(resolve => setTimeout(resolve, 50));
    pull('0.12.2');
    const resume = await open(['work'], { at: behind.page, cutOff: true });
    await resume.getByRole('button', { name: 'Resume the agents of notes' }).click();
    await resume.getByRole('tab', { name: 'notes', selected: true }).waitFor();
    await resume.getByRole('button', { name: 'Resume the agents of notes' }).waitFor({ state: 'detached' });
    await resume.getByText('pi-optchat is too old for this app.').waitFor({ state: 'detached' }); // The setup looked again.
    await shot(resume, '232-older-pi-resumed');
    await asked.request('setup', { fresh: true }); // The setup's "Check again", as after a pull.
    for (const [name, dark] of [['230-older-pi-at-work', false], ['231-older-pi-at-work-dark', true]] as const) {
      const page = await open(['work'], { at: behind.page, dark });
      await page.getByRole('button', { name: 'Restart Pi' }).waitFor();
      await shot(page, name);
    }
  } finally { asked.close(); await behind.close(); }
  await closeGroup();
  // The Import page: its way in from the list of profiles, the sources found, the projects of two of them, a pick with what
  // the footer says of it (and its warnings), a filter, dark and narrow, a ChatGPT export given, and a profile with no messages,
  // which is not asked how they join. Then the import itself: running, the chat it takes, paused, and done.
  {
    const looked = async (page: Page) => { await page.getByRole('heading', { name: /Import into/ }).waitFor(); await page.getByText('Looking…').first().waitFor({ state: 'detached' }); };
    const counted = (page: Page) => page.getByText('Counting…').waitFor({ state: 'detached' });
    const toImport = async (profile: string, options: Parameters<typeof open>[1] = {}) => {
      const page = await open([profile], options);
      await page.getByRole('button', { name: 'Open a profile' }).click();
      await page.getByRole('button', { name: 'Import history…' }).click();
      await looked(page);
      return page;
    };
    const source = (page: Page, name: string) => page.getByRole('navigation', { name: 'Sources' }).getByText(name, { exact: true }).click();
    const pickSome = async (page: Page) => {
      await source(page, 'Claude Code');
      await source(page, 'Codex');
      for (const project of ['~/code/garden-planner', '~/work/invoice-service', '~/tmp/scratch']) await page.getByRole('checkbox', { name: `All of ${project}` }).first().check();
      await page.getByRole('button', { name: /recipe-box/ }).first().click();
      const opened = page.locator('li:has(button[aria-expanded=true]) > ul');
      for (const at of [0, 2, 3]) await opened.getByRole('checkbox').nth(at).check();
      await counted(page);
    };
    const into = await open(['history'], { width: 1280, height: 800 });
    await into.getByRole('button', { name: 'Open a profile' }).click();
    await shot(into, '170-import-in-profiles-list');
    await into.getByRole('button', { name: 'Import history…' }).click();
    await looked(into);
    await shot(into, '171-import-sources');
    await source(into, 'Claude Code');
    await source(into, 'Codex');
    await shot(into, '172-import-projects');
    const all = into.getByRole('checkbox', { name: 'Select all shown projects' });
    await all.check();
    await counted(into);
    await shot(into, '172a-import-all');
    await all.uncheck();
    await source(into, 'Claude Code');
    await source(into, 'Codex');
    await pickSome(into);
    await shot(into, '173-import-picked');
    await into.getByText('Rebuild from scratch').click();
    await counted(into);
    await shot(into, '186-import-rebuild');
    await into.getByText('Append', { exact: true }).click();
    // The model the import runs on, beside the sources: its list, and another model picked for this import alone, which the
    // footer prices. Then the compactor again, for the shots after.
    const model = into.getByRole('button', { name: 'Import model' }), list = into.getByRole('dialog', { name: 'Import model' });
    await model.click();
    await list.getByRole('option').first().waitFor();
    await shot(into, '186a-import-model-list');
    await list.getByRole('option', { name: 'Claude Haiku 5.5' }).click();
    await into.keyboard.press('Escape');
    await counted(into);
    await shot(into, '186b-import-model-picked');
    await model.click();
    await list.getByRole('option', { name: 'Claude Sonnet 5.5' }).click();
    await into.keyboard.press('Escape');
    await into.getByRole('button', { name: /warning/ }).click();
    await shot(into, '174-import-warnings');
    await into.getByRole('textbox', { name: 'Filter projects and conversations' }).fill('tide');
    await into.getByText('3 months').click();
    await shot(into, '175-import-filter-range');
    const shade = await toImport('history', { dark: true });
    await pickSome(shade);
    await shot(shade, '176-import-picked-dark');
    await shade.getByRole('button', { name: 'Import model' }).click();
    await shade.getByRole('dialog', { name: 'Import model' }).getByRole('option').first().waitFor();
    await shot(shade, '186c-import-model-list-dark');
    await shade.keyboard.press('Escape');
    const thin = await toImport('history', { width: 420, height: 800 });
    await pickSome(thin);
    await shot(thin, '177-import-picked-narrow');
    const exported = join(home, 'conversations.json');
    writeFileSync(exported, chatgptExport(12, NOW));
    await thin.context().close();
    await into.getByRole('textbox', { name: 'Filter projects and conversations' }).fill('');
    await into.getByText('All', { exact: true }).click();
    await into.locator('input[type=file]').setInputFiles(exported);
    await into.getByRole('navigation', { name: 'Sources' }).getByText('ChatGPT export', { exact: true }).waitFor();
    await counted(into);
    await shot(into, '178-import-chatgpt');
    const blank = await toImport('research');
    await source(blank, 'Claude Code');
    await blank.getByRole('checkbox', { name: 'All of ~/code/garden-planner' }).check();
    await counted(blank);
    await shot(blank, '179-import-new-profile');
    await into.getByRole('button', { name: 'Start import' }).click();
    await into.getByText('Importing into history').waitFor();
    await shot(into, '180-import-running');
    await shot(await toImport('history', { dark: true, ready: '' }), '181-import-running-dark');
    await into.getByRole('button', { name: 'Close the import' }).click();
    await into.getByRole('status').getByText(/Importing/).waitFor();
    await shot(into, '182-import-chat-line');
    await shot(await open(['history'], { width: 420, height: 800, dark: true, ready: '' }).then(async page => { await page.getByRole('status').getByText(/Importing/).waitFor(); return page; }), '183-import-chat-line-narrow-dark');
    await into.getByRole('button', { name: 'Show' }).click();
    await into.getByRole('button', { name: 'Pause' }).click();
    await into.getByText('Import paused').waitFor();
    await shot(into, '184-import-paused');
    await into.getByRole('button', { name: 'Resume' }).click();
    await into.getByText('Importing into history').waitFor();
    writeFileSync(join(history, 'import-done'), '');
    await into.getByText('Imported into history').waitFor();
    await shot(into, '185-import-done');
    await into.getByRole('button', { name: 'Open memory' }).click();
    await into.getByRole('button', { name: 'Import…' }).waitFor();
    await shot(into, '187-memory-import-button');
  }
  await closeGroup();

  // A new profile's second step: what history it brings, by source, none picked; two picked, dark and narrow; and the
  // Import page they open on.
  {
    const made = async (page: Page, name: string) => {
      await page.getByRole('button', { name: 'Open a profile' }).click();
      await page.getByRole('button', { name: 'New profile…' }).click();
      await page.getByRole('textbox', { name: 'Profile name' }).fill(name);
      await page.keyboard.press('Enter');
      const step = page.getByRole('dialog', { name: 'Bring your history' });
      await step.getByText('Looking…').first().waitFor({ state: 'detached' });
      return step;
    };
    const onboarding = await open(['work'], { width: 1280, height: 800 });
    const second = await made(onboarding, 'garden');
    await shot(onboarding, '189-new-profile-bring');
    // Claude Code and Codex, first and third of the cards.
    for (const at of [0, 2]) await second.getByRole('checkbox').nth(at).click();
    await shot(onboarding, '190-new-profile-bring-picked');
    const pocket = await open(['work'], { width: 420, dark: true });
    await made(pocket, 'tides');
    await shot(pocket, '191-new-profile-bring-dark-narrow');
    await second.getByRole('button', { name: 'Choose what to import…' }).click();
    await onboarding.getByRole('heading', { name: 'Import into garden' }).waitFor();
    await onboarding.getByText('Looking…').first().waitFor({ state: 'detached' });
    await shot(onboarding, '192-new-profile-import');
    // The first profile, named on the first page of a machine with Pi and pi-optchat set up: the dialog is its second step alone.
    const blank = join(home, 'blank');
    mkdirSync(blank);
    const set = await startServer({ home: blank, app: join(blank, 'app'), cwd: home, histories: join(home, 'mac'), pi, now: () => NOW + 42_000 });
    try {
      const welcome = await open([], { at: set.page, ready: 'Profile name' });
      await welcome.getByRole('textbox', { name: 'Profile name' }).fill('work');
      await welcome.keyboard.press('Enter');
      await welcome.getByRole('dialog', { name: 'Bring your history' }).getByText('Looking…').first().waitFor({ state: 'detached' });
      await shot(welcome, '188-first-profile-bring');
      await welcome.context().close();
    } finally { await set.close(); }
    // A Mac where none of the tools kept anything: it says so, and offers a ChatGPT export.
    const bare = join(home, 'bare');
    mkdirSync(bare);
    const nothing = await startServer({ home: bare, app: join(bare, 'app'), cwd: home, pi, now: () => NOW + 42_000 });
    try {
      const welcome = await open([], { at: nothing.page, ready: 'Profile name' });
      await welcome.getByRole('textbox', { name: 'Profile name' }).fill('work');
      await welcome.keyboard.press('Enter');
      await welcome.getByRole('dialog', { name: 'Bring your history' }).getByText(/No history from Claude Code, Codex or Pi was found on this /).waitFor();
      await shot(welcome, '193-first-profile-nothing-found');
      await welcome.context().close();
    } finally { await nothing.close(); }
  }
  await closeGroup();

  // Real machine list, profile access and edits, with an SSH config of our own and the remote end played by machinePage.
  const remoteHome = join(home, 'remote'), sshConfig = join(remoteHome, 'ssh-config');
  for (const name of ['work', 'notes', 'team']) createProfile(remoteHome, name);
  writeRun(join(remoteHome, 'profiles', 'work'), { id: 'b47aa961', machine: 'lab', state: 'running', started: NOW });
  writeFileSync(sshConfig, 'Host lab gpu-box pi5\n');
  const remote = await startServer({ home: remoteHome, app: join(remoteHome, 'app'), cwd: home, pi, sshConfig, now: () => NOW + 42_000 });
  try {
    const machines = async (page: Page) => {
      const fixture = await machinePage(page);
      await page.reload();
      await page.getByRole('button', { name: 'Settings' }).click();
      await page.getByRole('tab', { name: 'Machines' }).click();
      return fixture;
    };
    const first = await open(['work'], { at: remote.page }), fixture = await machines(first);
    const button = (name: string) => first.getByRole('button', { name, exact: true });
    const alias = button('Check lab from your SSH config');
    await shot(first, '343-machines-empty', alias);
    await alias.click();
    await button('Install on lab').waitFor();
    await shot(first, '344-machines-install');
    const linux = await open(['work'], { at: remote.page, linux: true });
    const login = await machinePage(linux, true);
    await linux.reload();
    await linux.getByRole('button', { name: 'Settings' }).click();
    const choose = (name: string) => linux.getByRole('button', { name, exact: true }).click();
    await linux.getByText('No model provider is logged in.').waitFor();
    await shot(linux, '366-provider-sign-in');
    await choose('Claude');
    await linux.getByText('Browser didn’t return?').waitFor();
    await shot(linux, '366-provider-browser');
    await choose('Cancel');
    await choose('GitHub Copilot');
    await linux.getByText('TEST-CODE').waitFor();
    await shot(linux, '366-provider-device');
    login.setup!.login = { state: 'ok', providers: ['github-copilot'] };
    login.finishLogin!();
    await linux.getByText('Connected to GitHub Copilot.').waitFor();
    await shot(linux, '366-provider-connected');
    await choose('Add provider…');
    await shot(linux, '366-provider-add');
    await linux.getByRole('tab', { name: 'Machines' }).click();
    await linux.getByRole('button', { name: 'Check lab' }).click();
    await choose('Claude');
    await linux.getByLabel('Sign-in code').waitFor();
    await shot(linux, '367-machine-copy-code');
    await choose('Cancel');
    await choose('ChatGPT');
    await linux.getByText('TEST-CODE').waitFor();
    await shot(linux, '367-machine-device');
    await choose('Use terminal instead');
    await linux.getByText(/auth login openai-codex/).waitFor();
    await shot(linux, '367-machine-terminal');
    await linux.context().close();
    await button('Install on lab').click();
    await button('Check again').waitFor();
    await shot(first, '344-machines-login');
    await button('ChatGPT').click();
    await first.getByText('TEST-CODE').waitFor();
    await shot(first, '344-machines-return');
    await button('Cancel').click();
    fixture.check = { status: 'ready', message: 'Connected. Pi is ready.', desktop: 'ready' };
    await button('Check again').click();
    await button('Allow work on lab').waitFor();
    await shot(first, '344-machines-allow');
    await button('Allow work on lab').click();
    await first.getByText('Memory synced').waitFor();
    await shot(first, '344-machines-ready');
    const desktop = first.getByRole('switch', { name: 'Computer use on lab' });
    await desktop.press('Space');
    await first.getByRole('switch', { checked: false }).waitFor();
    await shot(first, '390-machine-desktop-off');
    await desktop.press('Space');
    await first.getByRole('switch', { checked: true }).waitFor();
    await button('Add provider…').click();
    await shot(first, '367-machine-add');
    await button('GitHub Copilot').click();
    await first.getByText('TEST-CODE').waitFor();
    fixture.finishLogin!();
    await first.getByText('Connected to GitHub Copilot.').waitFor();
    await shot(first, '367-machine-connected');
    await button('Add provider…').click();
    fixture.failLogin = true;
    await button('Claude').click();
    await button('Ask my agent').waitFor();
    await shot(first, '367-machine-failed');
    await button('Cancel').click();
    await button('Manage work').click();
    await shot(first, '344-machines-manage');
    await button('Delete offline copy…').click();
    await shot(first, '344-machines-delete');
    await button('Cancel').click();
    await button('Allow another profile…').click();
    await first.getByRole('combobox', { name: 'Profile to allow' }).selectOption('team');
    await button('Allow team on lab').click();
    const asked = await connect(remote.url);
    await asked.request('addMachine', { id: 'studio', name: 'Studio Mac', host: 'studio.local', port: 2222, cwd: '~/code', profiles: [] });
    asked.close();
    await first.getByRole('listitem', { name: 'Studio Mac' }).waitFor();
    await shot(first, '345-machines');
    await first.getByRole('tab', { name: 'Packages' }).click();
    await first.getByText('Local folder').waitFor();
    await shot(first, '371-packages');
    await first.getByLabel('Package destination').selectOption('lab');
    await button('Install all').waitFor();
    await shot(first, '372-packages-remote');
    await button('Install all').click();
    await shot(first, '373-packages-confirm');
    await first.getByRole('tab', { name: 'Machines' }).click();
    for (const [options, name] of [[{ dark: true }, '346-machines-dark'], [{ width: 420, height: 800 }, '347-machines-narrow']] as const) {
      const page = await open(['work'], { at: remote.page, ...options });
      await machines(page);
      await page.getByRole('listitem', { name: 'Studio Mac' }).waitFor();
      await shot(page, name);
    }
    fixture.check = { status: 'error', message: 'SSH timed out. Check your connection or edit the host, then try again.' };
    await button('Check Studio Mac').click();
    await button('Ask my agent').waitFor();
    await shot(first, '347-machines-retry');
    fixture.check = { status: 'ready', message: 'Connected. Pi is ready.', desktop: 'headless' };
    await button('Retry').click();
    await button('Not now').click();
    await shot(first, '391-machine-no-display');
    await button('Edit lab').click();
    await first.getByRole('textbox', { name: 'Host' }).fill('lab.example.com');
    await first.getByText('A new address starts with no profiles.', { exact: false }).waitFor();
    await shot(first, '348-machines-edit');
    await button('Remove…').click();
    await shot(first, '349-machines-remove');
    const unused = await connect(remote.url);
    await unused.request('open', { profile: 'work', role: 'connected', machine: 'lab' });
    unused.close();
    await first.getByText('This also closes 1 connected window.').waitFor();
    await shot(first, '349-machines-remove-windows');
    fixture.deleteError = 'SSH timed out.';
    await button('Remove and delete copies').click();
    await first.getByRole('alert').waitFor();
    await shot(first, '349-machines-remove-offline');
  } finally { await remote.close(); }
  await closeGroup();

  // The desktop app's update button, at the sidebar's foot, in each thing its updater does. Last: from here on the server has
  // an updater, so every page has the button.
  const updates = await open(['work'], { width: 900, height: 420 });
  for (const [name, state] of [
    ['131-update-idle', { state: 'idle', looked: false }], ['132-update-looking', { state: 'looking' }], ['133-update-downloading', { state: 'downloading', version: '1.1.0', percent: 40 }],
    ['134-update-ready', { state: 'ready', version: '1.1.0' }], ['135-update-manual', { state: 'manual', version: '1.1.0', page: 'https://github.com/jonaslsaa/optchat-app/releases' }],
    ['136-update-failed', { state: 'failed', error: 'GitHub answered 403.' }],
  ] as const) {
    server.updating(state);
    await updates.locator(`[data-update="${state.state}"]`).waitFor();
    await shot(updates, name);
  }
  // With the sidebar closed it is in the top row, while there is something to say: wide, then narrow and dark.
  server.updating({ state: 'ready', version: '1.1.0' });
  await updates.getByRole('button', { name: 'Toggle the sidebar' }).click();
  await shot(updates, '137-update-sidebar-closed');
  await shot(await open(['work'], { width: 420, dark: true }), '138-update-narrow-dark');

  // Themes, last too: the page's colours change for every page. The Appearance tab, with a file of yours that is no theme.
  mkdirSync(join(home, 'app', 'themes'), { recursive: true });
  writeFileSync(join(home, 'app', 'themes', 'sunset.json'), JSON.stringify({ version: 1, name: 'Sunset', appearance: 'dark', colors: { background: 'url(https://example.com/x.png)' } }));
  for (const [name, dark] of [['240-appearance', false], ['241-appearance-dark', true]] as const) {
    const page = await open(['work'], { dark, height: 1240 });
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Appearance' }).click();
    await page.getByText('Not a theme.').waitFor();
    await shot(page, name);
  }
  await closeGroup();
  // Each theme in light and dark, with its drawing at the sidebar's top over a list of windows, two profiles' tabs and the
  // update button: the chat of 02, with seven connected windows more.
  for (let n = 0; n < 7; n++) await control.request('open', { profile: 'work', role: 'connected' });
  const themes = ['optchat', 'blossom', 'grove', 'ocean', 'ember', 'iris'];
  for (const [k, theme] of themes.entries()) {
    await control.request('setSettings', { palette: theme === 'optchat' ? { light: null, dark: null } : { light: theme, dark: theme } });
    for (const dark of [false, true]) {
      const page = await open(['work', 'notes'], { dark });
      await page.getByText('which is the point of that test').last().waitFor();
      if (theme !== 'optchat') await page.locator('html[data-art]').waitFor();
      await shot(page, `${242 + 2 * k + Number(dark)}-theme-${theme}${dark ? '-dark' : ''}`);
    }
    await closeGroup();
  }
  // The drawing turned off, and a narrow page with the sidebar open.
  await control.request('setSettings', { palette: { light: 'grove', dark: 'grove' }, art: false });
  await shot(await open(['work']), '254-theme-grove-no-art');
  await control.request('setSettings', { art: true });
  const tiny = await open(['work'], { width: 420, height: 800, dark: true });
  await tiny.getByRole('button', { name: 'Toggle the sidebar' }).click();
  await shot(tiny, '255-theme-grove-narrow-dark');
  await closeGroup();
  // A Complete its Pi never answers: the row is on the shelf of handoffs under way, turning, and the main chat is shown; the
  // window shown again says so in its top row. Last, as it leaves a handoff in that chat.
  await control.request('setSettings', { palette: { light: null, dark: null } });
  for (const dark of [false, true]) {
    const hung = await open(['empty'], { dark: dark || allDark }), waiting = hung.getByRole('navigation', { name: 'Windows' }).locator('li[data-row]');
    await hung.getByRole('button', { name: 'New window' }).click();
    await hung.getByRole('heading', { name: 'New connected window' }).waitFor();
    await say(hung, 'Give me a demo of this repository and wait, then hold Complete');
    await hung.getByRole('button', { name: 'Stop the agent' }).waitFor();
    const window = (await waiting.getAttribute('data-row'))!;
    await control.request('rename', { window, name: 'Review the repository' });
    const complete = waiting.getByRole('button', { name: 'Complete', exact: true });
    const clock = waiting.getByRole('button', { name: 'Queued — Stop now and complete' });
    const capture = (name: string, hover?: Locator) => shot(hung, `342-${name}${dark ? '-dark' : ''}`, hover);
    await capture('running');
    await capture('running-header-hover', hung.getByRole('main').getByRole('button', { name: 'Complete', exact: true }));
    await waiting.hover();
    await capture('running-hover', complete);
    await complete.click();
    await clock.waitFor();
    await capture('queued');
    await capture('queued-hover', clock);
    await capture('queued-header-hover', hung.getByRole('main').getByRole('button', { name: 'Queued — Stop now and complete' }));
    await clock.click({ button: 'right' });
    await hung.evaluate(type => dispatchEvent(new CustomEvent(type, { detail: { window: document.documentElement.dataset.menuCompletion, action: 'cancelCompletion' } })), ROW_EVENT);
    await clock.waitFor({ state: 'detached' });
    await hung.getByRole('textbox', { name: 'Message' }).focus();
    await capture('cancelled');
    await waiting.hover();
    await complete.click();
    await clock.waitFor();
    await control.request('command', { window, command: { type: 'release' } });
    await hung.getByRole('button', { name: /^Handing off \d+$/ }).waitFor();
    await shot(hung, dark ? '279-shelf-handing-off-dark' : '272-window-row-completing', waiting);
    if (!dark) {
      await waiting.getByRole('button').first().click();
      await hung.getByRole('main').getByRole('button', { name: 'Handing off…' }).waitFor();
      await shot(hung, '278-window-handing-off');
    }
    // The right click's Remove, which a page has no menu for: the event the desktop app's menu sends.
    await waiting.evaluate((row, type) => dispatchEvent(new CustomEvent(type, { detail: { window: row.getAttribute('data-row'), action: 'remove' } })), ROW_EVENT);
    await waiting.waitFor({ state: 'detached' });
    await hung.context().close();
  }
  // The reports of four agents that arrived together: as tabs (the setting's default), the same in the dark, the setting with its
  // preview of each, and as sections. The setting is put back after, as it is the app's and not the page's.
  for (const dark of [false, true]) {
    const page = await open(['grouped'], { dark: dark || allDark });
    await page.getByRole('tab', { name: 'Security review #11952' }).waitFor();
    await shot(page, dark ? '291-grouped-reports-tabs-dark' : '290-grouped-reports-tabs');
    if (dark) { await page.context().close(); continue; }
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Appearance' }).click();
    await page.getByRole('radiogroup', { name: 'Subagent reports' }).scrollIntoViewIfNeeded();
    await shot(page, '292-appearance-subagent-reports');
    await page.getByText('Sections', { exact: true }).click();
    await page.locator('[data-preview=sections]').waitFor();
    await shot(page, '292b-appearance-subagent-reports-sections');
    await page.getByRole('button', { name: 'Close the settings' }).click();
    await page.getByRole('region', { name: 'How T3 Code groups reports' }).waitFor();
    await shot(page, '293-grouped-reports-sections');
    await control.request('setSettings', { reports: 'tabs' });
    await page.context().close();
  }
  // The connected windows as the main chat says they were opened: one you are talking with, opened here, and one handed off with
  // its handoff under it; then, in the light, what the main chat was told of it unfolded.
  for (const dark of [false, true]) {
    const page = await open(['windowed'], { dark: dark || allDark }), line = page.getByRole('main').getByRole('button', { name: /Window “Look at why/ });
    if (!dark) {
      await page.getByRole('button', { name: 'New window' }).click();
      await page.getByRole('heading', { name: 'New connected window' }).waitFor();
      await say(page, ALERT);
      await page.getByRole('button', { name: 'Complete' }).first().waitFor();
      await page.getByRole('navigation', { name: 'Windows' }).getByText('Main chat', { exact: true }).click();
    }
    await line.getByText('Open', { exact: true }).waitFor();
    await shot(page, dark ? '295-window-lines-dark' : '294-window-lines');
    if (!dark) {
      await page.getByRole('button', { name: 'What the main chat was told' }).last().click();
      await shot(page, '296-window-line-told', line);
    }
    await page.context().close();
  }
  // The same after a restart, with the window gone with the app and its handoff written in the background by the main chat's Pi,
  // at work on your next message meanwhile: on the window's line, and on the sidebar's Handing off shelf.
  for (const dark of [false, true]) {
    const page = await open(['handoff'], { dark: dark || allDark });
    if (!dark) await say(page, 'Give me a demo of where things stand, and wait for me');
    await page.getByText('What I found').waitFor();
    await page.getByRole('navigation', { name: 'Windows' }).getByRole('button', { name: 'Handing off 1' }).waitFor();
    await shot(page, dark ? '297-window-handing-off-dark' : '297-window-handing-off');
    await page.context().close();
  }
  {
    const page = await open(['interrupted']);
    await page.getByRole('button', { name: 'Show handoffs after a restart' }).waitFor();
    await shot(page, '339-window-interrupted');
    await page.context().close();
  }
  // An agent-opened connected window: the clickable card with right arrow in the originating chat, and the attributed prompt card
  // in the connected window it opened.
  {
    const opened = (await control.request('open', { profile: 'agent-opened', role: 'connected' })).window;
    await control.request('rename', { window: opened.id, name: 'Nightly canary' });
    await control.request('prompt', { window: opened.id, text: '[Opened by Main chat agent, not the user]\n\nCheck why the nightly canary alert fires at 02:00 UTC.' });
    for (const dark of [false, true]) {
      const page = await open(['agent-opened'], { dark: dark || allDark });
      const card = page.getByRole('main').getByRole('button', { name: /Connected window.*Nightly canary/ });
      await card.waitFor();
      await shot(page, dark ? '341-agent-opened-card-dark' : '340-agent-opened-card');
      await card.click();
      await page.getByText('Opened by Main chat agent', { exact: false }).waitFor();
      await shot(page, dark ? '343-agent-opened-prompt-dark' : '342-agent-opened-prompt');
      await page.context().close();
    }
  }
  // A connected window's own agents: under the call that started them and over the composer, its panel with their list (none of
  // the main chat's, and no GitHub), one of them opened, and the list in the dark.
  {
    const page = await open(['delegating']), mine = page.getByLabel('Agents', { exact: true }).last();
    await page.getByRole('button', { name: 'New window' }).click();
    await page.getByRole('heading', { name: 'New connected window' }).waitFor();
    await say(page, 'Find out why the session-api alert fires every night at 02:00; delegate it');
    await page.getByRole('button', { name: /1 agent working/ }).waitFor();
    await shot(page, '330-window-agents-in-chat');
    await page.getByRole('button', { name: 'Agents', exact: true }).click();
    await mine.getByRole('button', { name: /Pull last night/ }).waitFor();
    await shot(page, '331-window-agents-panel');
    await mine.getByRole('button', { name: /Find what runs at 02:00/ }).click();
    await mine.getByRole('textbox', { name: 'Tell the agent' }).waitFor();
    await mine.getByText(/^Find what runs against session-api/).waitFor();
    await shot(page, '332-window-agent-opened');
    const dark = await open(['delegating'], { dark: true });
    await dark.getByRole('navigation', { name: 'Windows' }).getByText(/^Find out why the session-api alert/).click();
    await dark.getByRole('button', { name: 'Agents', exact: true }).click();
    await dark.getByLabel('Agents', { exact: true }).last().getByRole('button', { name: /Pull last night/ }).waitFor();
    await shot(dark, '333-window-agents-panel-dark');
    await Promise.all([page.context().close(), dark.context().close()]);
  }
  // The updates: a Pi of yours and a pi-optchat from npm that are behind what is out, and the app's own update ready. The
  // popover the update button opens, Update all under way, one that failed, everything up to date, and a checkout of yours.
  const updating = join(home, 'updating'), folder = join(updating, 'pi'), state = join(folder, 'state.json'), optchat = join(folder, 'pi-optchat');
  const released = { pi: '1.6.0', optchat: '0.12.8' }, own = { command: join(updating, 'pi.sh'), args: [] }, write = (more: object) => writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), ...more }));
  mkdirSync(optchat, { recursive: true });
  createProfile(join(updating, 'home'), 'work');
  writeFileSync(join(optchat, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
  writeFileSync(state, JSON.stringify({ version: '1.5.2', latest: '1.6.0', optchat: '0.12.8', providers: ['anthropic'], packages: { 'npm:pi-optchat': optchat } }));
  writeFileSync(own.command, `#!/bin/sh\nFAKE_PI_HOME="${folder}" exec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(own.command, 0o755);
  const outdated = await startServer({ home: join(updating, 'home'), app: join(updating, 'app'), cwd: home, pi: own, latest: async what => released[what], update: () => {} });
  try {
    outdated.updating({ state: 'ready', version: '1.4.0' });
    const popover = async (page: Page) => { await page.getByRole('button', { name: /^Updates/ }).click(); return page.getByRole('dialog', { name: 'Updates' }); };
    for (const dark of [false, true]) {
      const page = await open(['work'], { at: outdated.page, width: 900, height: 520, dark: dark || allDark });
      await (await popover(page)).getByText('0.12.2 → 0.12.8').waitFor();
      await shot(page, dark ? '311-updates-available-dark' : '310-updates-available');
      if (!dark) {
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Settings' }).click();
        await page.getByText('0.12.8 is available. Update it here, or in a terminal:').waitFor();
        await shot(page, '312-updates-setup');
      }
      await page.context().close();
    }
    // Update all, under way: Pi first, then pi-optchat on the Pi that is there by then.
    write({ slow: 1500 });
    const page = await open(['work'], { at: outdated.page, width: 900, height: 520 }), shown = await popover(page);
    await shown.getByRole('button', { name: 'Update all' }).click();
    await shown.getByText(/^Running: .* update self$/).waitFor();
    await shot(page, '313-updates-installing');
    await shown.getByText('0.12.8 · Up to date').waitFor({ timeout: 15_000 });
    outdated.updating({ state: 'idle', looked: true });
    await shown.getByText('Up to date', { exact: true }).waitFor();
    await shot(page, '314-updates-up-to-date');
    // A Pi that cannot update itself says so in its own words.
    released.pi = '1.7.0';
    write({ latest: '1.7.0', stuck: true, slow: 0 });
    await shown.getByRole('button', { name: 'Check for updates' }).click();
    await shown.getByRole('button', { name: 'Update Pi' }).click();
    await shown.getByText(/cannot self-update this installation/).waitFor();
    await shot(page, '315-updates-failed');
    // Ask my agent: the same failure in Setup, a broken theme, and the window that opens with a draft, not a sent message.
    const themeFolder = join(updating, 'app', 'themes');
    mkdirSync(themeFolder, { recursive: true });
    writeFileSync(join(themeFolder, 'sunset.json'), JSON.stringify({ version: 1, name: 'Sunset', appearance: 'dark', colors: { background: 'sunset' } }));
    for (const dark of [false, true]) {
      const suffix = dark ? '-dark' : '', profile = dark ? 'notes' : 'studio';
      createProfile(join(updating, 'home'), profile);
      const ask = await open([profile], { at: outdated.page, width: 920, height: 660, dark: dark || allDark });
      const button = ask.getByRole('button', { name: 'Ask my agent' });
      await popover(ask);
      await button.waitFor();
      await shot(ask, `335-ask-update${suffix}`);
      await ask.keyboard.press('Escape');
      await ask.getByRole('button', { name: 'Settings' }).click();
      await button.waitFor();
      await shot(ask, `336-ask-setup${suffix}`);
      await ask.getByRole('tab', { name: 'Appearance' }).click();
      await ask.locator('[data-theme="sunset.json"]').waitFor();
      await ask.getByText('Theme', { exact: true }).evaluate(title => title.scrollIntoView());
      await shot(ask, `337-ask-theme${suffix}`);
      await button.click();
      await ask.getByRole('list', { name: 'Cited in the message' }).waitFor();
      await shot(ask, `338-ask-draft${suffix}`);
      await ask.context().close();
    }
    // A pi-optchat that is a folder of yours is only told of: no button, no mark.
    write({ version: '1.7.0', stuck: false, packages: { '../pi-optchat': optchat } });
    writeFileSync(join(optchat, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
    await shown.getByRole('button', { name: 'Check for updates' }).click();
    await shown.getByText(/folder of yours/).waitFor();
    await shot(page, '316-updates-checkout');
    await page.context().close();
  } finally { await outdated.close(); }
}
