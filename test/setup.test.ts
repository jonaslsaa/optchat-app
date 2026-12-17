import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { test, type TestContext } from 'node:test';
import { connect } from '../src/client.ts';
import type { Push, Setup } from '../src/protocol.ts';
import { startServer, type ServerOptions } from '../src/server/server.ts';
import { appHome, readSettings } from '../src/server/settings.ts';
import { newest, unrunnable } from '../src/server/setup.ts';
import { createProfile, temporaryHome } from './support.ts';

const home = temporaryHome();
createProfile(home, 'work');
const node = (script: string) => ({ command: process.execPath, args: [join(import.meta.dirname, script)] });
const nowhere = { command: join(home, 'no-such-pi'), args: [] };

/** A server with its own app folder and its own fake Pi folder (which says which Pi the fake one is), and a client that keeps
 * the setups it was pushed. */
async function setup(t: TestContext, options: Partial<ServerOptions> = {}, pi?: object) {
  const app = mkdtempSync(join(home, 'app-')), folder = process.env.FAKE_PI_HOME = mkdtempSync(join(home, 'pi-'));
  if (pi) writeFileSync(join(folder, 'state.json'), JSON.stringify(pi));
  // A window's Pi gets flags, and after flags Pi reads a word such as `list` as a message to the agent: the setup's commands
  // must never get them. The fake Pi reads its command from its first word, as Pi does.
  const server = await startServer({ home, app, cwd: home, pi: node('fake-pi.ts'), npm: node('fake-npm.ts'), flags: ['--model', 'a-model'], ...options });
  const pushed: Setup[] = [], waiting = new Set<() => void>();
  const client = await connect(server.url, (push: Push) => { if (push.push === 'setup') pushed.push(push.setup); for (const check of waiting) check(); });
  t.after(async () => { client.close(); await server.close(); });
  /** The first setup pushed, from the last one on, that `wanted` is. */
  const heard = (wanted: (setup: Setup) => boolean) => new Promise<Setup>(resolve => {
    const check = () => { const last = pushed.at(-1); if (last && wanted(last)) { waiting.delete(check); resolve(last); } };
    waiting.add(check); check();
  });
  const ended = () => heard(({ job }) => job !== undefined && job.state !== 'running');
  return { app, folder, pushed, heard, ended, request: client.request, url: server.url };
}

test('the settings are kept in the app\'s own folder, reach every page, and name where new windows run', async t => {
  const { app, request } = await setup(t), elsewhere = mkdtempSync(join(home, 'elsewhere-'));
  assert.deepEqual(await request('settings', {}), { theme: 'system', art: true, awake: true, reports: 'tabs' });
  assert.equal((await request('open', { profile: 'work', role: 'connected' })).window.cwd, home);

  // Each is changed by itself: the theme stays when only the folder is named. A folder is kept as its whole path.
  assert.deepEqual(await request('setSettings', { theme: 'dark' }), { theme: 'dark', art: true, awake: true, reports: 'tabs' });
  assert.deepEqual(await request('setSettings', { cwd: relative(process.cwd(), elsewhere) }), { theme: 'dark', cwd: elsewhere, art: true, awake: true, reports: 'tabs' });
  assert.deepEqual(await request('setSettings', { awake: false, reports: 'tabs' }), { theme: 'dark', cwd: elsewhere, art: true, awake: false, reports: 'tabs' });
  // The themes drawn in light and dark, and the sidebar's drawing, are kept as the rest are.
  assert.deepEqual(await request('setSettings', { palette: { dark: 'grove' }, art: false }), { theme: 'dark', palette: { dark: 'grove' }, cwd: elsewhere, art: false, awake: false, reports: 'tabs' });
  assert.deepEqual(await request('setSettings', { palette: { light: 'iris' } }), { theme: 'dark', palette: { light: 'iris', dark: 'grove' }, cwd: elsewhere, art: false, awake: false, reports: 'tabs' });
  assert.deepEqual(await request('setSettings', { palette: { light: null, dark: null }, art: true }), { theme: 'dark', cwd: elsewhere, art: true, awake: false, reports: 'tabs' });
  assert.deepEqual(await request('setSettings', { reports: 'sections' }), { theme: 'dark', cwd: elsewhere, art: true, awake: false, reports: 'sections' });
  assert.deepEqual(await request('setSettings', { reports: 'tabs' }), { theme: 'dark', cwd: elsewhere, art: true, awake: false, reports: 'tabs' });
  assert.deepEqual(JSON.parse(readFileSync(join(app, 'settings.json'), 'utf8')), { theme: 'dark', cwd: elsewhere, art: true, awake: false, reports: 'tabs' });
  assert.equal((await request('open', { profile: 'work', role: 'connected' })).window.cwd, elsewhere);
  // A folder that is not there is refused, and what was kept stays.
  await assert.rejects(request('setSettings', { theme: 'light', cwd: join(home, 'missing') }), /No such directory/);
  assert.deepEqual(await request('settings', {}), { theme: 'dark', cwd: elsewhere, art: true, awake: false, reports: 'tabs' });

  // A folder that is gone since it was kept does not stop a window from opening: it runs where it would with none kept.
  rmSync(elsewhere, { recursive: true });
  assert.equal((await request('open', { profile: 'work', role: 'connected' })).window.cwd, home);
  assert.deepEqual(await request('setSettings', { cwd: null }), { theme: 'dark', art: true, awake: false, reports: 'tabs' });
  // A file from before a setting was there keeps what it has, and has that setting as it is before it is changed.
  writeFileSync(join(app, 'settings.json'), JSON.stringify({ theme: 'light', cwd: home }));
  assert.deepEqual(readSettings(app), { theme: 'light', cwd: home, art: true, awake: true, reports: 'tabs' });
  // And a file that is no settings at all is none.
  writeFileSync(join(app, 'settings.json'), '["dark"]');
  assert.deepEqual(readSettings(app), { theme: 'system', art: true, awake: true, reports: 'tabs' });

  // The app's own folder may be named with `~` too, as in a file that sets the environment.
  const kept = process.env.OPTCHAT_APP_HOME;
  t.after(() => { process.env.OPTCHAT_APP_HOME = kept; });
  process.env.OPTCHAT_APP_HOME = '~/somewhere';
  assert.equal(appHome(), join(homedir(), 'somewhere'));
});

test('a profile\'s name is the app\'s own: kept trimmed, by its id, and gone when emptied or the id itself', async t => {
  const { app, request } = await setup(t), names = async () => (await request('settings', {})).names;
  assert.deepEqual((await request('setSettings', { names: { work: '  Kahoot Work ' } })).names, { work: 'Kahoot Work' });
  // Each profile's is changed by itself, and the rest of the settings stay.
  assert.deepEqual(await request('setSettings', { names: { home: 'Home' } }), { theme: 'system', art: true, awake: true, reports: 'tabs', names: { work: 'Kahoot Work', home: 'Home' } });
  assert.deepEqual(JSON.parse(readFileSync(join(app, 'settings.json'), 'utf8')).names, { work: 'Kahoot Work', home: 'Home' });
  // Empty, blank, `null` or the id itself: the profile is shown by its id again, and nothing is kept for it.
  await request('setSettings', { names: { home: '   ' } });
  assert.deepEqual(await names(), { work: 'Kahoot Work' });
  await request('setSettings', { names: { work: 'work' } });
  assert.equal(await names(), undefined);
  await request('setSettings', { names: { work: 'Work' } });
  await request('setSettings', { names: { work: null } });
  assert.deepEqual(await request('settings', {}), { theme: 'system', art: true, awake: true, reports: 'tabs' });
  // A name is no longer than an id can be.
  await assert.rejects(request('setSettings', { names: { work: 'x'.repeat(65) } }));
});

test('setup tells a Pi that is ready from one that lacks pi-optchat, has an old one, or has no login', async t => {
  const { folder, request } = await setup(t, {}, { version: '1.5.2', providers: [], packages: {} });
  const bare = await request('setup', {});
  assert.partialDeepStrictEqual(bare, { pi: { state: 'ok', version: '1.5.2' }, optchat: { state: 'missing', installable: true }, login: { state: 'missing', providers: [] } });
  assert.equal(bare.pi.shell, undefined);
  assert.match(bare.optchat.command ?? '', / install npm:pi-optchat$/);
  assert.match(bare.login.command ?? '', / auth login anthropic$/);

  // pi-optchat from a folder of yours is read where it is, and is not the app's to update.
  const checkout = join(folder, 'checkout');
  mkdirSync(checkout);
  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.11.11' }));
  // It is found however many packages Pi lists after it.
  const others = Object.fromEntries(Array.from({ length: 150 }, (_, at) => [`npm:something-else-${at}`, folder]));
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: '1.4.0', providers: ['openai', 'anthropic'], packages: { '../checkout': checkout, ...others } }));
  assert.equal((await request('setup', {})).optchat.state, 'missing', 'what was found is kept until it is asked for afresh');
  const old = await request('setup', { fresh: true });
  assert.partialDeepStrictEqual(old, { pi: { state: 'old', version: '1.4.0' }, optchat: { state: 'old', version: '0.11.11', path: checkout }, login: { state: 'ok', providers: ['anthropic', 'openai'] } });
  assert.equal(old.optchat.installable, undefined);
  await assert.rejects(request('install', { what: 'optchat' }), /A folder of yours/);
  // A Pi of yours that is too old updates itself when asked, and says which command does that in a terminal.
  assert.equal(old.pi.installable, true);
  assert.match(old.pi.command ?? '', / update self$/);
  assert.equal((await request('setup', { fresh: true })).job, undefined);
});

test('the app installs pi-optchat with Pi\'s own installer, and says how it went', async t => {
  const { pushed, ended, request } = await setup(t, {}, { version: '1.5.2', providers: ['anthropic'], packages: {} });
  await request('install', { what: 'optchat' });
  const done = await ended();
  assert.partialDeepStrictEqual(done, { optchat: { state: 'ok', version: '0.12.2' }, job: { what: 'optchat', state: 'done' } });
  assert.match(pushed[0].job?.line ?? '', /^Running: .* install npm:pi-optchat$/);
  await assert.rejects(request('install', { what: 'optchat' }), /installed already/);
});

test('with no Pi on the machine the app installs one into its own folder, and windows run that one', async t => {
  // The folder is named from where the server runs, and has in its name what a shell would read as more than a name.
  const folder = join(mkdtempSync(join(home, 'app-')), `it's "$HOME" \`here\``);
  const { ended, request } = await setup(t, { pi: nowhere, app: relative(process.cwd(), folder) });
  assert.partialDeepStrictEqual(await request('setup', {}), { pi: { state: 'missing', installable: true }, optchat: { state: 'unknown' }, login: { state: 'unknown' } });
  const { window } = await request('open', { profile: 'work' });
  await assert.rejects(request('prompt', { window: window.id, text: 'hello' }), /Pi is not installed/);

  await request('install', { what: 'pi' });
  const bin = join(folder, 'pi', 'node_modules', '.bin'), { pi, job, optchat } = await ended();
  assert.partialDeepStrictEqual({ pi, job }, { pi: { state: 'ok', path: join(bin, 'pi') }, job: { what: 'pi', state: 'done' } });
  assert.deepEqual(await request('prompt', { window: window.id, text: 'hello' }), { disposition: 'started' });
  // The line for your shell's profile puts that folder on the PATH as it is, and a command the page shows runs that Pi.
  const sh = (line: string) => execFileSync('/bin/sh', ['-c', line], { encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } }).trim();
  assert.equal(sh(`${pi.shell}; command -v pi`), join(bin, 'pi'));
  assert.match(optchat.command ?? '', / install npm:pi-optchat$/);
  assert.equal(sh(optchat.command!.replace(/ install npm:pi-optchat$/, ' --version')), '1.5.2');
});

test('the pi on the PATH is run by its whole path, and a PATH entry that is not a whole path is passed over', async t => {
  const bin = mkdtempSync(join(home, 'bin-')), script = `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, 'fake-pi.ts')}' "$@"\n`;
  for (const name of ['pi-whole', 'pi-part']) { writeFileSync(join(bin, name), script); chmodSync(join(bin, name), 0o755); }
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });

  // A window runs in its own folder, where an entry such as `bin` would be another folder: such a pi is not one to run.
  process.env.PATH = `${relative(process.cwd(), bin)}${delimiter}${path}`;
  const part = await setup(t, { pi: { command: 'pi-part', args: [] } }, { version: '1.5.2', providers: [], packages: {} });
  assert.equal((await part.request('setup', {})).pi.state, 'missing');

  process.env.PATH = `${bin}${delimiter}${path}`;
  const whole = await setup(t, { pi: { command: 'pi-whole', args: [] } }, { version: '1.5.2', providers: [], packages: {} });
  assert.partialDeepStrictEqual(await whole.request('setup', {}), { pi: { state: 'ok', path: join(bin, 'pi-whole') } });
  const { window } = await whole.request('open', { profile: 'work' });
  assert.deepEqual(await whole.request('prompt', { window: window.id, text: 'hello' }), { disposition: 'started' });
});

test('the app\'s own Pi stays the app\'s to update once its folder is on your PATH', async t => {
  const app = mkdtempSync(join(home, 'app-')), bin = join(app, 'pi', 'node_modules', '.bin'), path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = bin; // As after adding the line the page shows to your shell's profile: `pi` is the app's.
  const { ended, request } = await setup(t, { app, pi: { command: 'pi', args: [] } });
  await request('install', { what: 'pi' });
  const { pi } = await ended();
  assert.partialDeepStrictEqual(pi, { state: 'ok', path: join(bin, 'pi') });
  assert.equal(pi.shell, undefined);

  writeFileSync(join(app, 'pi', 'home', 'state.json'), JSON.stringify({ version: '1.4.0', providers: [], packages: {} }));
  assert.partialDeepStrictEqual((await request('setup', { fresh: true })).pi, { state: 'old', installable: true });
});

test('a pi on the PATH that does not run is passed over, and never changed', async t => {
  // It fails whatever it is asked, and notes what that was.
  const asked = join(home, 'asked.txt'), broken = { command: join(home, 'broken-pi'), args: [] };
  writeFileSync(broken.command, `#!/bin/sh\necho "$@" >> '${asked}'\necho 'broken 9.9.9' >&2\nexit 1\n`);
  chmodSync(broken.command, 0o755);
  const { app, pushed, ended, request } = await setup(t, { pi: broken });
  assert.partialDeepStrictEqual(await request('setup', {}), { pi: { state: 'missing', installable: true } });
  await request('install', { what: 'pi' });
  assert.partialDeepStrictEqual(await ended(), { pi: { state: 'ok', path: join(app, 'pi', 'node_modules', '.bin', 'pi') }, job: { what: 'pi', state: 'done' } });
  assert.match(pushed[0].job?.line ?? '', / install --prefix /);
  assert.deepEqual([...new Set(readFileSync(asked, 'utf8').trim().split('\n'))], ['--version']);
});

test('a Pi installed in a terminal meanwhile is found by the next prompt, and the page hears of it', async t => {
  const later = join(home, 'later-pi');
  const { pushed, request } = await setup(t, { pi: { command: later, args: [] } }, { version: '1.5.2', providers: ['anthropic'], packages: {} });
  const { window } = await request('open', { profile: 'work' });
  await assert.rejects(request('prompt', { window: window.id, text: 'hello' }), /Pi is not installed/);
  writeFileSync(later, `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, 'fake-pi.ts')}' "$@"\n`);
  chmodSync(later, 0o755);
  assert.deepEqual(await request('prompt', { window: window.id, text: 'hello' }), { disposition: 'started' });
  assert.partialDeepStrictEqual(await request('setup', {}), { pi: { state: 'ok', path: later } });
  assert.equal(pushed.at(-1)?.pi.state, 'ok');
});

test('a sign-in opens a terminal with Pi\'s own login, for a provider the app knows and no other', async t => {
  // In place of macOS's `open`: it notes which file it was asked to open.
  const opened = join(home, 'opened.txt'), opener = { command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(opened)}, process.argv[1])`] };
  process.env.PI_CODING_AGENT_DIR = join(home, `pi's folder`);
  t.after(() => { delete process.env.PI_CODING_AGENT_DIR; });
  const { app, folder, request } = await setup(t, { opener }, { version: '1.5.2', providers: [], packages: {} });
  assert.partialDeepStrictEqual(await request('setup', {}), { login: { state: 'missing', terminal: true } });
  assert.deepEqual(await request('signedIn', { provider: 'anthropic' }), { status: 'not_ready' });

  // Anything but one of the three is refused before a file is written, whatever is in it.
  const file = join(app, 'sign-in-anthropic.command');
  for (const provider of ['openai', 'anthropic; touch /tmp/nope', '$(id)']) await assert.rejects(request('signIn', { provider: provider as 'anthropic' }), /Invalid signIn request/);
  assert.equal(existsSync(file), false);

  await request('signIn', { provider: 'anthropic' });
  assert.equal(readFileSync(opened, 'utf8'), file);
  assert.equal(statSync(file).mode & 0o777, 0o700);
  // Pi's own login and nothing else, with Pi's folder where the app's Pi has it, and no flag of a window's.
  assert.deepEqual(readFileSync(file, 'utf8').split('\n').slice(0, 3), ['#!/bin/sh', `export PI_CODING_AGENT_DIR='${home}/pi'\\''s folder'`, `${process.execPath} ${join(import.meta.dirname, 'fake-pi.ts')} auth login anthropic`]);
  // Run as the terminal would run it, it is Pi's login that runs (which here finds no terminal), and then the last line.
  const ran = spawnSync('/bin/sh', [file], { encoding: 'utf8' });
  assert.match(ran.stderr, /requires an interactive terminal/);
  assert.match(ran.stdout, /You can close this window and go back to OptChat\.\n$/);
  // The file is the server's own each time, whatever was put in its place.
  writeFileSync(file, 'something else');
  chmodSync(file, 0o644);
  await request('signIn', { provider: 'anthropic' });
  assert.match(readFileSync(file, 'utf8'), / auth login anthropic\n/);
  assert.equal(statSync(file).mode & 0o777, 0o700);
  // Each provider has a file of its own: a second sign-in leaves what the first terminal runs as it was.
  await request('signIn', { provider: 'github-copilot' });
  assert.match(readFileSync(join(app, 'sign-in-github-copilot.command'), 'utf8'), / auth login github-copilot\n/);
  assert.match(readFileSync(file, 'utf8'), / auth login anthropic\n/);

  // Pi says when the sign-in is done; the app reads no credential to know.
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: '1.5.2', providers: ['anthropic'], packages: {} }));
  assert.deepEqual(await request('signedIn', { provider: 'anthropic' }), { status: 'ready' });
  // A Pi that cannot read its own logins is no answer: the command that shows it asks the same Pi, with its files where they are.
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: '1.5.2', providers: [], packages: {}, broken: true }));
  const refused = await request('signedIn', { provider: 'anthropic' }).catch((error: Error) => error.message);
  assert.equal(refused, `Pi could not say whether it is signed in. Try in a terminal: PI_CODING_AGENT_DIR='${home}/pi'\\''s folder' ${process.execPath} ${join(import.meta.dirname, 'fake-pi.ts')} auth check --provider anthropic`);
  assert.match(spawnSync('/bin/sh', ['-c', String(refused).split('terminal: ')[1]], { encoding: 'utf8' }).stdout, /"status":"invalid"/);
});

test('without a way to open a terminal, a sign-in says which command to run', async t => {
  const { request } = await setup(t, {}, { version: '1.5.2', providers: [], packages: {} });
  const { login } = await request('setup', {});
  assert.equal(login.terminal, false);
  assert.match(login.command ?? '', / auth login anthropic$/);
  await assert.rejects(request('signIn', { provider: 'github-copilot' }), /cannot open a terminal on this system\. Run this in one: .* auth login github-copilot$/);
});

test('an install that fails says why, with the end of what it printed', async t => {
  process.env.FAKE_NPM_FAILS = '1';
  t.after(() => { delete process.env.FAKE_NPM_FAILS; });
  const { ended, request } = await setup(t, { pi: nowhere });
  await request('install', { what: 'pi' });
  const { pi, job } = await ended();
  assert.equal(pi.state, 'missing');
  assert.partialDeepStrictEqual(job, { what: 'pi', state: 'failed' });
  assert.match(job?.line ?? '', /ended with code 1: npm error/);
  assert.match(job?.output ?? '', /ENOTFOUND/);
});

test('an install that says all is well and leaves nothing there has failed', async t => {
  process.env.FAKE_NPM_FAILS = 'quietly';
  t.after(() => { delete process.env.FAKE_NPM_FAILS; });
  const { ended, request } = await setup(t, { pi: nowhere });
  await request('install', { what: 'pi' });
  const { pi, job } = await ended();
  assert.equal(pi.state, 'missing');
  assert.partialDeepStrictEqual(job, { what: 'pi', state: 'failed' });
  assert.match(job?.line ?? '', /ran to its end, but Pi is not there\.$/);
});

test('what is out is only told of, and nothing updates by itself: not a Pi of yours, not the app\'s own, not pi-optchat', async t => {
  const app = mkdtempSync(join(home, 'app-')), npm = node('fake-npm.ts');
  execFileSync(npm.command, [...npm.args, 'install', '--prefix', join(app, 'pi'), 'pi@latest']); // The app's own Pi 1.5.2.
  process.env.FAKE_NPM_PUBLISHED = '1.5.2,1.5.3';
  t.after(() => { delete process.env.FAKE_NPM_PUBLISHED; });
  const out = { pi: '1.5.3', optchat: '0.12.8' }, optchat = join(home, 'optchat-from-npm');
  mkdirSync(optchat, { recursive: true });
  writeFileSync(join(optchat, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
  for (const pi of [nowhere, undefined]) {
    const { folder, heard } = await setup(t, { app, ...pi && { pi }, latest: async what => out[what] }, { version: '1.5.2', providers: [], packages: { 'npm:pi-optchat': optchat }, latest: '1.5.3', optchat: '0.12.8' });
    const told = await heard(({ pi }) => pi.latest !== undefined);
    assert.partialDeepStrictEqual(told.pi, { state: 'ok', version: '1.5.2', latest: '1.5.3', installable: true });
    assert.equal(told.job, undefined);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(JSON.parse(readFileSync(pi ? join(app, 'pi', 'home', 'state.json') : join(folder, 'state.json'), 'utf8')).version, '1.5.2');
    if (!pi) assert.partialDeepStrictEqual(told.optchat, { state: 'ok', version: '0.12.2', latest: '0.12.8', installable: true });
  }
  assert.equal(JSON.parse(readFileSync(join(optchat, 'package.json'), 'utf8')).version, '0.12.2');
});

test('a failed update retires once a terminal reaches its target, even when a newer release follows', async t => {
  let latest = '1.6.0';
  const pi = { version: '1.5.2', providers: [], packages: {}, stuck: true };
  const { folder, request } = await setup(t, { latest: async what => what === 'pi' ? latest : undefined }, pi);
  await request('setup', { fresh: true });
  assert.deepEqual(await request('install', { what: 'pi', wait: true }), { done: false });
  assert.equal((await request('setup', { fresh: true })).job?.state, 'failed');

  // A patch arrived while the user was installing 1.6.0 in a terminal. It was not the target of the failed update.
  latest = '1.6.1';
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ ...pi, version: '1.6.0' }));
  assert.equal((await request('setup', { fresh: true })).job, undefined);
  latest = '1.7.0';
  const next = await request('setup', { fresh: true });
  assert.equal(next.pi.latest, latest);
  assert.equal(next.job, undefined);
});

test('a newer Pi of yours is told of, Update runs Pi\'s own updater, and nothing is said while what is out cannot be learned', async t => {
  let latest: string | undefined; // Offline: nothing is learned.
  const { folder, ended, heard, request } = await setup(t, { latest: async what => what === 'pi' ? latest : undefined }, { version: '1.5.2', providers: [], packages: {}, latest: '1.6.0', stuck: true });
  assert.partialDeepStrictEqual((await request('setup', {})).pi, { state: 'ok', version: '1.5.2' });
  assert.equal((await request('setup', { fresh: true })).pi.message, undefined);
  latest = '1.6.0';
  const { pi } = await request('setup', { fresh: true });
  // It stays fine, says what is out, and can be updated here or with the command it shows.
  assert.partialDeepStrictEqual(pi, { state: 'ok', version: '1.5.2', latest: '1.6.0', installable: true, message: '1.6.0 is available. Update it here, or in a terminal:' });
  assert.match(pi.command ?? '', / update self$/);
  // Gone offline since, the app keeps what it last heard.
  latest = undefined;
  assert.equal((await request('setup', { fresh: true })).pi.latest, '1.6.0');

  // A Pi that cannot update itself says so, in its own words, and the command stays there to run.
  await request('install', { what: 'pi' });
  const failed = await ended();
  assert.partialDeepStrictEqual(failed, { pi: { version: '1.5.2', installable: true }, job: { what: 'pi', state: 'failed' } });
  assert.match(failed.job?.line ?? '', /ended with code 1: error: pi cannot self-update this installation\.$/);
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8')), stuck: false }));
  await request('install', { what: 'pi' });
  assert.partialDeepStrictEqual(await heard(({ job }) => job?.state === 'done'), { pi: { state: 'ok', version: '1.6.0' }, job: { what: 'pi', state: 'done' } });
  assert.equal((await request('setup', {})).pi.installable, undefined);
});

test('a pi-optchat from npm that is behind has Update, a checkout of yours or a pinned one is only told of, and Update all does Pi first', async t => {
  const checkout = join(home, 'optchat-checkout');
  mkdirSync(checkout, { recursive: true });
  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.2' }));
  const latest = async (what: 'pi' | 'optchat') => ({ pi: '1.5.2', optchat: '0.12.8' })[what];
  for (const [source, installable, message] of [['../checkout', undefined, 'A folder of yours: update it there.'], ['npm:pi-optchat@0.12.2', undefined, 'Pinned to its version in Pi\'s settings: change it there.'], ['npm:pi-optchat (filtered)', true, '0.12.8 is available. Update it here, or in a terminal:']] as const) {
    const ours = await setup(t, { latest }, { version: '1.5.2', providers: [], packages: { [source]: checkout } });
    const { optchat } = await ours.request('setup', { fresh: true });
    assert.partialDeepStrictEqual(optchat, { state: 'ok', version: '0.12.2', latest: '0.12.8', message }, source);
    assert.equal(optchat.installable, installable, source);
    if (!installable) await assert.rejects(ours.request('install', { what: 'all' }), /up to date/);
  }

  // From npm: Pi's own `pi update` brings it to what is out. With Pi behind too, Update all does Pi, then pi-optchat on it.
  const { folder, pushed, ended, heard, request } = await setup(t, { latest: async what => ({ pi: '1.6.0', optchat: '0.12.8' })[what] }, { version: '1.5.2', providers: [], packages: {}, latest: '1.6.0', optchat: '0.12.2' });
  await request('install', { what: 'optchat' });
  await ended();
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8')), optchat: '0.12.8' }));
  const behind = await request('setup', { fresh: true });
  assert.partialDeepStrictEqual(behind, { pi: { latest: '1.6.0', installable: true }, optchat: { state: 'ok', version: '0.12.2', latest: '0.12.8', installable: true } });
  assert.match(behind.optchat.command ?? '', / update npm:pi-optchat$/);
  const from = pushed.length;
  // Asked to wait, it answers once both are done, with whether all went well.
  assert.deepEqual(await request('install', { what: 'all', wait: true }), { done: true });
  const done = await heard(({ job }) => job?.what === 'optchat' && job.state !== 'running');
  assert.deepEqual(done.targets, { pi: '1.6.0', optchat: '0.12.8' }); // Still visible to remote machines, even though this one caught up.
  assert.partialDeepStrictEqual(done, { pi: { version: '1.6.0' }, optchat: { state: 'ok', version: '0.12.8' }, job: { state: 'done' } });
  assert.equal(done.pi.installable ?? done.optchat.installable, undefined);
  const ran = pushed.slice(from).map(({ job }) => job?.state === 'running' && job.line.startsWith('Running:') ? job.line.split(' ').slice(-2).join(' ') : undefined).filter(Boolean);
  assert.deepEqual([...new Set(ran)], ['update self', 'update npm:pi-optchat']);
});

test('Update all worked only if each reached the version that was out, and else stops and says where it is', async t => {
  const optchat = join(home, 'optchat-behind');
  mkdirSync(optchat, { recursive: true });
  const short = (name: string, at: string, out: string) => new RegExp(`^.*ran to its end, but ${name} is at ${at.replaceAll('.', '\\.')}, not ${out.replaceAll('.', '\\.')}\\.$`);
  const cases = [
    // npm gives an older pi-optchat than the one that was out (a mirror behind, a range in the way): that is not done.
    { feed: '1.5.2', pi: { optchat: '0.12.4' }, what: 'optchat', line: short('pi-optchat', '0.12.4', '0.12.8') },
    // The same for one that was not there, or too old to run: what is out is what it is to reach, not only a version that runs.
    { feed: '1.5.2', pi: { optchat: '0.12.4', packages: {} }, what: 'optchat', line: short('pi-optchat', '0.12.4', '0.12.8') },
    { feed: '1.5.2', has: '0.11.11', pi: { optchat: '0.12.4' }, what: 'optchat', line: short('pi-optchat', '0.12.4', '0.12.8') },
    // And for a Pi too old for the app, which updates itself to a Pi that runs but is not the one that was out.
    { feed: '1.6.0', pi: { version: '1.4.0', latest: '1.5.3' }, what: 'pi', line: short('Pi', '1.5.3', '1.6.0') },
    // The new Pi has pi-optchat pinned at the version it had: not up to date, and not the app's to change.
    { feed: '1.6.0', pi: { latest: '1.6.0', then: { packages: { 'npm:pi-optchat@0.12.2': optchat } } }, what: 'optchat', line: /^pi-optchat is at 0\.12\.2, not 0\.12\.8\. Pinned to its version in Pi's settings: change it there\.$/ },
    // The new Pi cannot list its packages.
    { feed: '1.6.0', pi: { latest: '1.6.0', then: { unlisted: true } }, what: 'optchat', line: /^Pi did not list its packages\.$/ },
  ] as const;
  for (const { feed, pi, what, line, ...more } of cases) {
    writeFileSync(join(optchat, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: 'has' in more ? more.has : '0.12.2' }));
    const { request } = await setup(t, { latest: async what => ({ pi: feed, optchat: '0.12.8' })[what] }, { version: '1.5.2', providers: [], packages: { 'npm:pi-optchat': optchat }, ...pi });
    await request('setup', { fresh: true });
    assert.deepEqual(await request('install', { what: 'all', wait: true }), { done: false }, String(line));
    const { job } = await request('setup', {});
    assert.partialDeepStrictEqual(job, { what, state: 'failed' });
    assert.match(job?.line ?? '', line);
  }
});

test('the app\'s own Pi updates with npm when asked, and a chat opened meanwhile waits for it', async t => {
  const app = mkdtempSync(join(home, 'app-')), npm = node('fake-npm.ts');
  execFileSync(npm.command, [...npm.args, 'install', '--prefix', join(app, 'pi'), 'pi@latest']); // Pi 1.5.2, put there before.
  process.env.FAKE_NPM_PUBLISHED = '1.5.2,1.6.0';
  process.env.FAKE_NPM_DELAY = '1000';
  t.after(() => { delete process.env.FAKE_NPM_PUBLISHED; delete process.env.FAKE_NPM_DELAY; });
  const { pushed, heard, ended, request } = await setup(t, { app, pi: nowhere, latest: async what => what === 'pi' ? '1.6.0' : undefined });
  const told = await heard(({ pi }) => pi.latest !== undefined);
  assert.partialDeepStrictEqual(told.pi, { state: 'ok', version: '1.5.2', installable: true, message: '1.6.0 is available.' });
  await request('install', { what: 'pi' });
  await heard(({ job }) => job?.state === 'running');
  assert.match(pushed.at(-1)?.job?.line ?? '', / install --prefix .*@latest'?$/);
  const { window } = await request('open', { profile: 'work' });
  assert.deepEqual(await request('prompt', { window: window.id, text: 'hello' }), { disposition: 'started' });
  assert.partialDeepStrictEqual(await request('setup', {}), { pi: { version: '1.6.0' }, job: { state: 'done' } });
  assert.partialDeepStrictEqual(await ended(), { pi: { state: 'ok', version: '1.6.0' }, job: { what: 'pi', state: 'done' } });
});

test('what is out is never older than the pi-optchat the app is built with, and what was heard is kept while no feed answers', async t => {
  let heard: string | undefined;
  const optchat = join(home, 'optchat-built');
  mkdirSync(optchat, { recursive: true });
  writeFileSync(join(optchat, 'package.json'), JSON.stringify({ name: 'pi-optchat', version: '0.12.8' }));
  const { request } = await setup(t, { built: '0.12.8', latest: async what => what === 'optchat' ? heard : undefined }, { version: '1.5.2', providers: [], packages: { 'npm:pi-optchat': optchat } });
  // Nothing heard yet: the one the app is built with is out, but nobody said what is newest, so nothing is up to date yet.
  const { optchat: first, pi } = await request('setup', { fresh: true });
  assert.deepEqual([first.version, first.checked, first.latest, pi.checked], ['0.12.8', undefined, undefined, undefined]);
  heard = '0.12.9';
  assert.partialDeepStrictEqual((await request('setup', { fresh: true })).optchat, { version: '0.12.8', checked: true, latest: '0.12.9', installable: true });
  // Offline since: the 0.12.9 that was heard stays, and the one the app is built with does not take its place.
  heard = undefined;
  assert.partialDeepStrictEqual((await request('setup', { fresh: true })).optchat, { checked: true, latest: '0.12.9' });
  // Pi stays offline, as it is told (`PI_OFFLINE`): no feed is asked.
  const kept = process.env.PI_OFFLINE;
  t.after(() => { if (kept === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = kept; });
  process.env.PI_OFFLINE = '1';
  assert.deepEqual([await newest('pi'), await newest('optchat')], [undefined, undefined]);
});

test('without npm, or with a Node.js older than Pi runs on, Pi is not offered to be installed but what to do instead', async t => {
  /** A folder of commands, each a script that says what it is told to. */
  const commands = (name: string, scripts: Record<string, string>) => {
    const bin = mkdtempSync(join(home, `${name}-`));
    for (const [command, script] of Object.entries(scripts)) { writeFileSync(join(bin, command), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, command), 0o755); }
    return bin;
  };
  // npm and Pi run on the PATH's Node.js (`#!/usr/bin/env node`), not on the one beside npm: here Ubuntu's own, 18, is first on
  // the PATH, and a newer one is beside npm, as nvm puts them.
  const apt = commands('apt', { node: 'echo v18.19.1' }), nvm = commands('nvm', { node: 'echo v24.1.0', npm: 'exit 1' });
  // A shim that says a version and fails, as a version manager's does with no version picked.
  const shim = commands('shim', { node: 'echo v24.1.0; exit 1' });
  const kept = process.env.PATH;
  t.after(() => { process.env.PATH = kept; });
  process.env.PATH = [apt, nvm, kept].join(delimiter);
  const { request } = await setup(t, { pi: nowhere, npm: { command: 'npm', args: [] } });
  assert.deepEqual((await request('setup', {})).pi, { state: 'missing', message: 'Not installed. Pi needs Node.js 22.19 or newer, and this machine has 18.19.1. Install a newer one from nodejs.org or with nvm, then quit and open OptChat again.' });
  process.env.PATH = [shim, nvm, kept].join(delimiter);
  assert.match((await request('setup', { fresh: true })).pi.message ?? '', /none was found/);
  process.env.PATH = [nvm, apt, kept].join(delimiter);
  assert.deepEqual((await request('setup', { fresh: true })).pi, { state: 'missing', installable: true, message: 'Not installed. The app can install it into its own folder, where it changes nothing else on this machine.' });
  assert.equal(unrunnable(false, '24.1.0'), 'Not installed. Pi needs Node.js 22.19 or newer with npm, and none was found on this machine. Install it from nodejs.org or with nvm, then quit and open OptChat again.');
  for (const version of ['22.19.0', '24.1.0']) assert.equal(unrunnable(true, version), undefined);
});

test('package changes use the configured Pi, leave pinned and required packages alone and re-read the installed version', async t => {
  const folder = mkdtempSync(join(home, 'git-'));
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: '@example/pi-tools', version: '2.0.0' }));
  const { request } = await setup(t, {}, { packages: {
    'npm:pi-optchat': join(home, 'required'), 'npm:tool@1.2.3': join(home, 'tool'),
    'git:git@github.com:example/tools.git@v2': folder, 'https://user:private@github.com/other/project': folder,
  } });
  const change = (action: 'install' | 'update' | 'remove', source: string) => request('packages', { change: { action, source } });
  await assert.rejects(change('remove', 'npm:pi-optchat'), /Setup/);
  await assert.rejects(change('update', 'npm:tool@1.2.3'), /cannot be changed/);
  for (const invalid of ['--local', 'git:github.com/example/tools@-bad', 'npm:example@-bad']) {
    await assert.rejects(change('install', invalid), /npm package/);
  }
  await assert.rejects(change('install', 'https://github.com/example/tools'), /already configured/);
  assert.doesNotMatch(JSON.stringify(await request('packages', {})), /private/);
  const name = 'npm:@scope/example';
  const result = await change('install', name);
  assert.equal(result.packages.find(pkg => pkg.source === name)?.version, '0.12.2');
  assert.equal((await change('remove', name)).packages.some(pkg => pkg.source === name), false);
});

test('only the requesting socket can see or answer a one-shot provider challenge', async t => {
  const { url } = await setup(t, {}, { version: '1.10.0', providers: [], packages: {} });
  const seen: Push[] = [], observer = await connect(url, push => seen.push(push));
  let next = Promise.withResolvers<Extract<Push, { push: 'challenge' }>>();
  const client = await connect(url, push => { if (push.push === 'challenge') next.resolve(push); });
  t.after(() => { client.close(); observer.close(); });
  const first = client.request('providerLogin', { attempt: 'one', provider: 'anthropic' });
  assert.match((await next.promise).url, /^https:\/\/claude.ai\//);
  await observer.request('providerReply', { attempt: 'one' });
  await client.request('providerReply', { attempt: 'one', code: 'test-only' });
  assert.equal((await first).status, 'done');
  next = Promise.withResolvers();
  const second = client.request('providerLogin', { attempt: 'two', provider: 'github-copilot' });
  assert.equal((await next.promise).code, 'TEST-CODE');
  await client.request('providerReply', { attempt: 'two' });
  assert.equal((await second).status, 'cancelled');
  const failed = await client.request('providerLogin', { attempt: 'three', provider: 'openai-codex' });
  assert.equal(failed.status, 'failed');
  assert.match(failed.command, /auth login openai-codex$/);
  assert.doesNotMatch(JSON.stringify(failed), /private login error/);
  assert(!seen.some(push => push.push === 'challenge'));
});

test('a replacement sign-in and server shutdown wait for the previous Pi to exit', async t => {
  const folder = process.env.FAKE_PI_HOME = mkdtempSync(join(home, 'login-'));
  const server = await startServer({ home, app: join(folder, 'app'), cwd: home, pi: node('fake-pi.ts') });
  let next = Promise.withResolvers<void>();
  const client = await connect(server.url, push => { if (push.push === 'challenge') next.resolve(); });
  t.after(() => { client.close(); delete process.env.FAKE_PI_HOME; });
  const start = (attempt: string) => client.request('providerLogin', { attempt, provider: 'anthropic' });
  const file = () => readFileSync(join(folder, 'latest-login'), 'utf8');
  const first = start('first');
  await next.promise;
  const before = file();
  assert(existsSync(before));
  next = Promise.withResolvers();
  const second = start('second');
  await next.promise;
  assert(!existsSync(before));
  assert.equal((await first).status, 'cancelled');
  const after = file();
  assert(existsSync(after));
  await server.close();
  assert(!existsSync(after));
  assert.equal((await second).status, 'cancelled');
});
