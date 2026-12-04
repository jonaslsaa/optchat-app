import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { answer, asset, clicked, newer, offered, ownAppImage, relaunch, RELEASES, replaceable, updater, type Update } from '../src/desktop/update.ts';
import type { Updating } from '../src/protocol.ts';
import { temporaryHome } from './support.ts';

const home = temporaryHome(), mac = { skip: process.platform !== 'darwin' && 'The app is for macOS: its zip and its signature are macOS\'s.' };

test('a version is newer by its numbers, and one that is not three numbers is newer than nothing', () => {
  for (const [version, than] of [['0.10.0', '0.9.9'], ['v1.0.0', '0.99.99'], ['0.0.1', '0.0.0'], ['v2.3.4', 'v2.3.3']]) assert.equal(newer(version, than), true, `${version} > ${than}`);
  for (const [version, than] of [['0.9.0', '0.10.0'], ['1.2.3', '1.2.3'], ['v1.2.3', '1.2.3'], ['1.2.4-beta.1', '1.2.3'], ['latest', '0.0.0'], ['1.2', '1.1.0'], ['', '0.0.0']]) assert.equal(newer(version, than), false, `${version} > ${than}`);
});

test('a release is an update when it is newer and has a zip for this machine that GitHub has a sha256 of', () => {
  const sha256 = 'ab'.repeat(32), asset = (name: string, digest: string | null = `sha256:${sha256}`) => ({ name, size: 7, digest, browser_download_url: `https://example.com/${name}`, state: 'uploaded' });
  const page = 'https://github.com/jonaslsaa/optchat-app/releases/tag/v0.2.0', release = (...assets: object[]) => ({ tag_name: 'v0.2.0', html_url: page, draft: false, assets });
  const both = release(asset('OptChat-0.2.0-arm64.dmg'), asset('OptChat-0.2.0-x64.zip'), asset('OptChat-0.1.0-arm64.zip'), asset('OptChat-0.2.0-arm64.zip'));
  // The zip of this version and this machine's kind: not the dmg a person downloads, another machine's, or an older one's.
  assert.deepEqual(offered(both, '0.1.9', 'arm64'), { version: '0.2.0', page, url: 'https://example.com/OptChat-0.2.0-arm64.zip', size: 7, sha256 } satisfies Update);
  // The page is opened in your browser: one that is not this repository's on GitHub is not taken from the answer.
  for (const html_url of ['https://example.com/v0.2.0', 'https://github.com/jonaslsaa/optchat-app.evil.example/', 'file:///Applications', 'http://github.com/jonaslsaa/optchat-app/releases/tag/v0.2.0'])
    assert.equal(offered({ ...both, html_url }, '0.1.9', 'arm64')?.page, RELEASES, html_url);
  assert.equal(offered(both, '0.2.0', 'arm64'), undefined, 'the same version is not an update');
  assert.equal(offered(both, '0.3.0', 'arm64'), undefined, 'an older release is not an update');
  assert.equal(offered(release(asset('OptChat-0.2.0-arm64.dmg')), '0.1.0', 'arm64'), undefined, 'a release with only a dmg cannot be installed');
  // What cannot be checked is not taken: a file GitHub has no digest of, or another kind of digest.
  for (const digest of [null, 'sha512:' + sha256, 'sha256:xyz']) assert.equal(offered(release(asset('OptChat-0.2.0-arm64.zip', digest)), '0.1.0', 'arm64'), undefined);
  // GitHub's answer for a private repository, or for one with no release.
  for (const answer of [{ message: 'Not Found', status: '404' }, null, 'no', []]) assert.equal(offered(answer, '0.1.0', 'arm64'), undefined);
});

/** An app as macOS wants one, signed ad hoc as OptChat is: a real program in it (`/usr/bin/true`), a file that says which
 * version it is, and a link, as Electron's frameworks are full of. */
function bundle(folder: string, version: string) {
  const app = join(folder, 'OptChat.app'), contents = join(app, 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(join(contents, 'Resources'));
  writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>OptChat</string><key>CFBundleIdentifier</key><string>test.optchat</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`);
  copyFileSync('/usr/bin/true', join(contents, 'MacOS', 'OptChat'));
  writeFileSync(join(contents, 'Resources', 'version'), version);
  symlinkSync('version', join(contents, 'Resources', 'current'));
  execFileSync('/usr/bin/codesign', ['--sign', '-', '--force', '--deep', app], { stdio: 'ignore' });
  return app;
}
const versionOf = (app: string) => readFileSync(join(app, 'Contents', 'Resources', 'version'), 'utf8');
/** The zip the release workflow makes of an app (`ditto`, as the Finder compresses). */
function zipped(app: string, zip: string) { execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip]); return readFileSync(zip); }
/** GitHub, as far as the app asks it: the latest release at `/latest` and its zip. `served` is the zip as it is sent, which
 * may be another than the release says. */
async function feed(version: string, zip: Buffer, served: (zip: Buffer) => Buffer = zip => zip, name = asset(version, 'darwin', process.arch)) {
  let downloads = 0;
  const server = createServer((request, response) => {
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (request.url === '/latest') response.end(JSON.stringify({ tag_name: `v${version}`, html_url: `${RELEASES}/tag/v${version}`, assets: [
      { name: `OptChat-${version}-${process.arch}.dmg`, size: 1, digest: `sha256:${'0'.repeat(64)}`, browser_download_url: `${at}/dmg` },
      { name, size: zip.length, digest: `sha256:${createHash('sha256').update(zip).digest('hex')}`, browser_download_url: `${at}/${name}` },
    ] }));
    // In parts, as a long file comes: a first byte, which is not one percent of it yet, then half, then the rest.
    else if (request.url === `/${name}`) {
      downloads++;
      const file = served(zip), half = file.length >> 1;
      response.write(file.subarray(0, 1));
      setTimeout(() => response.write(file.subarray(1, half)), 30);
      setTimeout(() => response.end(file.subarray(half)), 60);
    }
    else if (request.url === '/limited') response.writeHead(403).end('{"message":"API rate limit exceeded"}');
    else response.writeHead(404).end('{"message":"Not Found"}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { latest: `${at}/latest`, missing: `${at}/none`, limited: `${at}/limited`, downloads: () => downloads, close: () => new Promise(resolve => server.close(resolve)) };
}
/** A folder with the app at `version` in it, an updater for it, and what the updater said. */
function installed(name: string, version: string, feed: string) {
  const folder = join(home, name);
  mkdirSync(folder);
  const app = bundle(folder, version), said: string[] = [], states: Updating[] = [], failed = join(folder, 'update-failed');
  const start = () => updater({ bundle: app, version, feed, failed, ready: update => said.push(`ready ${update.version}`), manual: update => said.push(`manual ${update.version} ${update.page}`), changed: state => states.push(state) });
  return { folder, app, said, states, start, beside: join(folder, '.OptChat-update') };
}
const release = (name: string, version: string) => { const folder = join(home, name); mkdirSync(folder); return zipped(bundle(folder, version), join(folder, 'app.zip')); };

test('a newer release is downloaded and made ready beside the app, and takes its place only when the app quits', mac, async () => {
  const github = await feed('0.2.0', release('new', '0.2.0')), { app, said, start, beside } = installed('installed', '0.1.0', github.latest), updates = start();
  try {
    assert.equal(updates.install(), false, 'nothing is ready, so quitting installs nothing');
    assert.equal(await updates.look(), 'found');
    assert.deepEqual(said, ['ready 0.2.0']);
    // The app that runs is untouched until it quits: it is what the agents at work run from.
    assert.equal(versionOf(app), '0.1.0');
    assert.deepEqual(readdirSync(beside), ['OptChat.app'], 'the zip is gone, and the new app waits');
    // Another look while one waits asks nobody and says nothing again.
    assert.equal(await updates.look(), 'found');
    assert.deepEqual([said.length, github.downloads()], [1, 1]);
    // A look you asked for says it again, and downloads nothing again.
    assert.equal(await updates.look('asked'), 'found');
    assert.deepEqual([said.splice(1), github.downloads()], [['ready 0.2.0'], 1]);

    assert.equal(updates.install(), true);
    assert.equal(versionOf(app), '0.2.0');
    // The app is whole where it now is: signed as macOS wants it, with its links still links.
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    assert.ok(lstatSync(join(app, 'Contents', 'Resources', 'current')).isSymbolicLink());
    assert.equal(versionOf(join(beside, 'replaced.app')), '0.1.0', 'the app it replaced is kept until the new one has opened');
    assert.equal(updates.install(), false, 'it is installed once');

    // The new app's first look removes the old one, and finds nothing newer than itself.
    const next = updater({ bundle: app, version: '0.2.0', feed: github.latest, failed: join(home, 'none'), ready: () => said.push('again'), manual: () => said.push('again') });
    assert.equal(await next.look('asked'), 'none');
    assert.equal(existsSync(beside), false);
    assert.equal(said.length, 1);
  } finally { await github.close(); }
});

test('a quiet look makes an update ready and asks nothing, and the restart is asked when you ask for it', mac, async () => {
  const github = await feed('0.2.0', release('quietly', '0.2.0')), { said, start } = installed('looked-quietly', '0.1.0', github.latest), updates = start();
  try {
    assert.equal(await updates.look('quiet'), 'found');
    assert.deepEqual([said, updates.state()], [[], { state: 'ready', version: '0.2.0' }]);
    assert.equal(await updates.look(), 'found');
    assert.deepEqual(said, []);
    assert.equal(await updates.look('asked'), 'found');
    assert.deepEqual(said, ['ready 0.2.0']);
  } finally { await github.close(); }
});

test('a download that is not the release\'s file, or an app that is not whole, is never put in place', mac, async () => {
  const zip = release('whole', '0.2.0'), other = release('other', '6.6.6');
  // An app changed after it was signed, in a zip that is the release's own: the sha256 is right, the signature is not.
  const tampered = join(home, 'tampered');
  mkdirSync(tampered);
  appendFileSync(join(bundle(tampered, '0.2.0'), 'Contents', 'MacOS', 'OptChat'), 'x');
  // What went wrong on the way may go right the next time. What is wrong with the release's own file stays wrong.
  const cases: [what: string, zip: Buffer, served: (zip: Buffer) => Buffer, stays: boolean][] = [
    ['cut off', zip, zip => zip.subarray(0, zip.length >> 1), false],
    // A whole, signed app, but not the file the release names: only the sha256 tells.
    ['another file', zip, () => other, false],
    ['not a zip of an app', Buffer.from('not a zip'), zip => zip, true],
    ['changed after signing', zipped(join(tampered, 'OptChat.app'), join(tampered, 'app.zip')), zip => zip, true],
  ];
  for (const [what, zip, served, stays] of cases) {
    const github = await feed('0.2.0', zip, served), { app, said, start, beside, folder } = installed(`refused ${what}`, '0.1.0', github.latest), updates = start();
    try {
      await assert.rejects(updates.look(), Error, what);
      assert.equal(updates.state().state, 'failed', what);
      assert.deepEqual([said, existsSync(beside), updates.install(), versionOf(app)], [[], false, false, '0.1.0'], what);
      if (stays) {
        // The same hundred megabytes are not downloaded again at every look to fail again: the release's page is offered.
        await updates.look();
        await start().look();
        assert.deepEqual([said, github.downloads()], [Array(2).fill(`manual 0.2.0 ${RELEASES}/tag/v0.2.0`), 1], what);
      } else {
        assert.deepEqual(readdirSync(folder), ['OptChat.app'], `${what}: nothing is left behind, and nothing is kept against the version`);
        // The next look tries again, as after a network that came back.
        await assert.rejects(updates.look());
        assert.equal(github.downloads(), 2, what);
      }
      assert.equal(versionOf(app), '0.1.0', what);
    } finally { await github.close(); }
  }
});

test('no answer is no update: a private repository, no release yet, or no network', mac, async () => {
  const github = await feed('0.2.0', Buffer.from('never asked for')), { said, start, app } = installed('quiet', '0.1.0', github.missing);
  try {
    assert.equal(await start().look(), 'none');
    // GitHub refuses, as when it was asked too often: that is no answer, and not "nothing newer", which a look you asked
    // for would say.
    await assert.rejects(updater({ bundle: app, version: '0.1.0', feed: github.limited, failed: join(home, 'none'), ready: () => {}, manual: () => {} }).look('asked'), /GitHub answered 403/);
    await github.close();
    // Nobody is there at all: the look fails, which the app lets pass in silence.
    await assert.rejects(start().look());
    assert.deepEqual([said, github.downloads(), versionOf(app)], [[], 0, '0.1.0']);
  } finally { await github.close(); }
});

test('an app that cannot be replaced where it is downloads nothing and offers the release\'s page, once', mac, async () => {
  const github = await feed('0.2.0', release('unwritable', '0.2.0')), { folder, app, said, start } = installed('read-only', '0.1.0', github.latest), updates = start();
  // As on the dmg it came in, or where macOS runs a copy it does not trust: the folder cannot be written to. What an earlier
  // update left there cannot be removed either, which is no reason not to say that there is a new one.
  mkdirSync(join(folder, '.OptChat-update', 'replaced.app'), { recursive: true });
  chmodSync(join(folder, '.OptChat-update'), 0o555);
  chmodSync(folder, 0o555);
  try {
    await updates.look();
    await updates.look();
    assert.deepEqual(said, [`manual 0.2.0 ${RELEASES}/tag/v0.2.0`]);
    // It is asked once, and shown for as long as it is so: the page's update button opens the release's page.
    assert.deepEqual(updates.state(), { state: 'manual', version: '0.2.0', page: `${RELEASES}/tag/v0.2.0` });
    // Asked for, the page is offered again.
    assert.equal(await updates.look('asked'), 'found');
    assert.equal(said.splice(1).length, 1);
    assert.deepEqual([github.downloads(), updates.install(), versionOf(app)], [0, false, '0.1.0']);
    // Offline since: the look fails, and the release's page is still offered. The menu's Check for Updates… says why it failed.
    await github.close();
    await assert.rejects(updates.look());
    assert.deepEqual(updates.state(), { state: 'manual', version: '0.2.0', page: `${RELEASES}/tag/v0.2.0` });
    const answered = await answer(updates.look('asked'), '0.1.0');
    assert.equal(answered?.message, 'OptChat could not update');
    assert.match(answered?.detail ?? '', /ECONNREFUSED/);
    assert.equal(updates.state().state, 'manual');
    // An app opened from where it was downloaded runs from a copy macOS makes elsewhere, which is gone when it quits.
    const copy = join(home, 'AppTranslocation', 'd');
    mkdirSync(copy, { recursive: true });
    assert.equal(replaceable(join(copy, 'OptChat.app')), false);
    chmodSync(folder, 0o755);
    assert.equal(replaceable(app), true);
  } finally { chmodSync(folder, 0o755); chmodSync(join(folder, '.OptChat-update'), 0o755); await github.close(); }
});

test('an update that could not be put in place leaves the app as it was, and its version is offered as a page from then on', mac, async () => {
  const github = await feed('0.2.0', release('refused', '0.2.0')), { app, said, start, beside } = installed('stuck', '0.1.0', github.latest), updates = start();
  try {
    await updates.look();
    // What macOS does when it refuses the app's change of itself, as far as a test can: the second rename fails.
    rmSync(join(beside, 'OptChat.app'), { recursive: true });
    assert.equal(updates.install(), false);
    assert.equal(versionOf(app), '0.1.0', 'the app is back where it was');
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    // The app as it opens next: the same version is not downloaded again to fail again.
    await start().look();
    assert.deepEqual([said, github.downloads()], [['ready 0.2.0', `manual 0.2.0 ${RELEASES}/tag/v0.2.0`], 1]);
  } finally { await github.close(); }
});

test('what the updater is doing is said as it changes: looking, each part of the download, ready, and why a look failed', mac, async () => {
  const github = await feed('0.2.0', release('shown', '0.2.0')), { app, states, start } = installed('watched', '0.1.0', github.latest), updates = start();
  try {
    assert.deepEqual(updates.state(), { state: 'idle', looked: false }, 'before the first look');
    await updates.look();
    // The download counts up from nothing to all of it, each percent said once, and is some way through before it is whole.
    const percents = states.flatMap(state => state.state === 'downloading' ? [state.percent] : []);
    assert.deepEqual([percents[0], percents.at(-1), percents.length > 2, percents.every((percent, index) => index === 0 || percent > percents[index - 1])], [0, 100, true, true], `${percents}`);
    assert.deepEqual(states.filter(state => state.state !== 'downloading'), [{ state: 'looking' }, { state: 'ready', version: '0.2.0' }]);
    assert.ok(states.slice(1, -1).every(state => state.state === 'downloading' && state.version === '0.2.0'));
    assert.deepEqual(updates.state(), states.at(-1));
    // A later look leaves what is ready as it is.
    await updates.look('asked');
    assert.equal(states.at(-1)?.state, 'ready');

    // Nothing newer: it has looked, and found none.
    const same = updater({ bundle: app, version: '0.2.0', feed: github.latest, failed: join(home, 'none'), ready: () => {}, manual: () => {} });
    await same.look();
    assert.deepEqual(same.state(), { state: 'idle', looked: true });
    // GitHub refuses: the look failed, in GitHub's words, until the next one finds its answer.
    const refused = updater({ bundle: app, version: '0.2.0', feed: github.limited, failed: join(home, 'none'), ready: () => {}, manual: () => {} });
    await assert.rejects(refused.look());
    assert.deepEqual(refused.state(), { state: 'failed', error: 'GitHub answered 403.' });
    await github.close();
    // Nobody is there: why is what the network said, not that "fetch failed".
    await assert.rejects(same.look());
    const failed = same.state();
    assert.ok(failed.state === 'failed' && /ECONNREFUSED/.test(failed.error), JSON.stringify(failed));
    // A click on the button looks, whatever the updater is doing, but for an update it cannot install: then it opens its page.
    const did: string[] = [], does = { open: (page: string) => did.push(`open ${page}`), look: () => did.push('look') };
    for (const state of [undefined, same.state(), updates.state(), failed, { state: 'manual', version: '0.3.0', page: `${RELEASES}/tag/v0.3.0` }] as const) clicked(state, does);
    assert.deepEqual(did, ['look', 'look', 'look', 'look', `open ${RELEASES}/tag/v0.3.0`]);
    // A name with two addresses, and nobody at either: the reason is the first one's, and is never empty.
    const twice = updater({ bundle: app, version: '0.2.0', feed: github.latest.replace('127.0.0.1', 'localhost'), failed: join(home, 'none'), ready: () => {}, manual: () => {} });
    await assert.rejects(twice.look());
    const both = twice.state();
    assert.ok(both.state === 'failed' && /ECONNREFUSED/.test(both.error), JSON.stringify(both));
  } finally { await github.close(); }
});

test('on Linux a release is an update when it has the AppImage for this machine, which is never the mac\'s file', () => {
  const sha256 = 'cd'.repeat(32), file = (name: string) => ({ name, size: 9, digest: `sha256:${sha256}`, browser_download_url: `https://example.com/${name}` });
  const release = { tag_name: 'v1.5.0', html_url: `${RELEASES}/tag/v1.5.0`, assets: ['OptChat-1.5.0-arm64.dmg', 'OptChat-1.5.0-arm64.zip', 'OptChat-1.5.0-linux-x86_64.AppImage', 'OptChat-1.5.0-linux-arm64.AppImage'].map(file) };
  // AppImages name x64 as x86_64.
  assert.equal(offered(release, '1.4.0', 'x64', 'linux')?.url, 'https://example.com/OptChat-1.5.0-linux-x86_64.AppImage');
  assert.equal(offered(release, '1.4.0', 'arm64', 'linux')?.url, 'https://example.com/OptChat-1.5.0-linux-arm64.AppImage');
  // The mac's arm64 zip is the mac's, and a release with only the mac's files is no update on Linux.
  assert.equal(offered(release, '1.4.0', 'arm64', 'darwin')?.url, 'https://example.com/OptChat-1.5.0-arm64.zip');
  assert.equal(offered({ ...release, assets: release.assets.slice(0, 2) }, '1.4.0', 'arm64', 'linux'), undefined);
});

/** An AppImage as far as the updater looks: an ELF file with the AppImage's mark, and the version it is after it. */
const appImage = (version: string) => Buffer.concat([Buffer.from('\x7fELF\x02\x01\x01\x00AI\x02', 'latin1'), Buffer.from(` OptChat ${version}`)]);
/** A folder with the AppImage at `version` in it, as `~/.local/bin` has it, and an updater for it. */
function linux(name: string, version: string, feed: string, file = true) {
  const bundle = file ? join(home, name, 'OptChat.AppImage') : undefined;
  const folder = join(home, name), said: string[] = [];
  mkdirSync(folder);
  if (bundle) { writeFileSync(bundle, appImage(version)); chmodSync(bundle, 0o755); }
  const start = () => updater({ bundle, system: 'linux', version, feed, failed: join(folder, 'update-failed'), ready: update => said.push(`ready ${update.version}`), manual: update => said.push(`manual ${update.version}`) });
  return { folder, bundle, said, start, beside: join(folder, '.OptChat-update') };
}

test('on Linux the AppImage is downloaded beside itself and replaced by one rename as the app quits, runnable', async () => {
  const name = asset('0.2.0', 'linux', process.arch), github = await feed('0.2.0', appImage('0.2.0'), undefined, name);
  const { bundle, said, start, beside } = linux('appimage', '0.1.0', github.latest), updates = start();
  try {
    assert.equal(await updates.look(), 'found');
    assert.deepEqual(said, ['ready 0.2.0']);
    assert.match(readFileSync(bundle!, 'latin1'), /OptChat 0\.1\.0$/, 'the AppImage that runs is untouched until the app quits');
    assert.deepEqual(readdirSync(beside), ['OptChat.AppImage']);
    assert.equal(updates.install(), true);
    assert.match(readFileSync(bundle!, 'latin1'), /OptChat 0\.2\.0$/);
    assert.equal(lstatSync(bundle!).mode & 0o777, 0o755);
    // The new app's first look clears what the update left, and finds nothing newer than itself.
    assert.equal(await updater({ bundle, system: 'linux', version: '0.2.0', feed: github.latest, failed: join(home, 'none'), ready: () => {}, manual: () => {} }).look(), 'none');
    assert.equal(existsSync(beside), false);
  } finally { await github.close(); }
});

test('on Linux a download that is not an AppImage is never put in place, and an app that is no AppImage of its own offers the page', async () => {
  const name = asset('0.2.0', 'linux', process.arch), github = await feed('0.2.0', Buffer.from('<html>not an AppImage</html>'), undefined, name);
  try {
    const { bundle, said, start, beside } = linux('not-appimage', '0.1.0', github.latest);
    await assert.rejects(start().look(), /cannot be installed from its release/);
    assert.deepEqual([existsSync(beside), readFileSync(bundle!, 'latin1').endsWith('0.1.0')], [false, true]);
    // The release's own file stays wrong: it is not downloaded again, and its page is offered.
    await start().look();
    assert.deepEqual([said, github.downloads()], [['manual 0.2.0'], 1]);
    // Unpacked, or run where `APPIMAGE` names nothing: there is no file to replace.
    const loose = linux('no-appimage', '0.1.0', github.latest, false);
    assert.equal(await loose.start().look(), 'found');
    assert.deepEqual([loose.said, github.downloads()], [['manual 0.2.0'], 1]);
    // In a folder that is not yours, as /opt is.
    const locked = linux('locked', '0.1.0', github.latest);
    chmodSync(locked.folder, 0o555);
    try { assert.equal(replaceable(locked.bundle, 'linux'), false); } finally { chmodSync(locked.folder, 0o755); }
    assert.equal(replaceable(locked.bundle, 'linux'), true);
    assert.equal(replaceable(locked.folder, 'linux'), false, 'a folder is no AppImage');
  } finally { await github.close(); }
});

test('the AppImage this app is replaced as is the one that mounted it, never one an AppImage it was started from names', () => {
  const folder = join(home, 'mounts'), ours = join(folder, 'ours'), editor = join(folder, 'editor'), program = join(ours, 'optchat');
  mkdirSync(ours, { recursive: true }); mkdirSync(editor); mkdirSync(`${ours}-not`);
  writeFileSync(program, '');
  assert.equal(ownAppImage({ APPIMAGE: '/home/me/OptChat.AppImage', APPDIR: ours }, program), '/home/me/OptChat.AppImage');
  // An unpacked OptChat started from the terminal of an editor that is an AppImage, which names the editor's.
  assert.equal(ownAppImage({ APPIMAGE: '/home/me/Editor.AppImage', APPDIR: editor }, program), undefined);
  assert.equal(ownAppImage({ APPIMAGE: '/home/me/Editor.AppImage', APPDIR: `${ours}-not` }, program), undefined, 'a folder whose name only begins as ours');
  assert.equal(ownAppImage({ APPIMAGE: '/home/me/OptChat.AppImage' }, program), undefined);
});

test('an AppImage that restarts is started again only once the app has ended', async () => {
  const folder = join(home, 'relaunch'), started = join(folder, 'started');
  mkdirSync(folder);
  const fake = join(folder, 'OptChat.AppImage');
  writeFileSync(fake, `#!/bin/sh\necho "$$" > '${started}'\n`);
  chmodSync(fake, 0o755);
  // The app, still quitting: a program that ends when it is told to.
  const app = spawn('sleep', ['30']);
  try {
    relaunch(fake, app.pid);
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(existsSync(started), false, 'not while the app is there');
    app.kill();
    for (let tries = 0; !existsSync(started) && tries < 50; tries++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(existsSync(started), true);
  } finally { app.kill(); }
});
