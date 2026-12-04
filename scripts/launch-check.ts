import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, type ElectronApplication } from 'playwright-core';

/** Opens a packaged app as you would, in a home of its own with nothing in it, and checks it gets as far as its first page: a
 * build that packs fine can still not start (a module left out, a server that will not listen). On Linux it also checks what
 * only a real window tells: that the window's buttons are over the page's top right, which the page leaves room for. The
 * release workflow runs it on the AppImage itself under Xvfb, unpacked by its runtime (`APPIMAGE_EXTRACT_AND_RUN`, where
 * FUSE is not to be had), so the AppImage's own start runs: its `AppRun` adds `--no-sandbox` where Chromium's sandbox is not
 * allowed, as on Ubuntu 24.04. After T3 Code's `scripts/smoke-desktop-app.ts`. It keeps a picture of the page and of the whole
 * screen. Chromium's folder and Pi's are throwaway ones too, so an OptChat that is open is never found or touched.
 *
 *   node scripts/launch-check.ts <the app's executable, or its AppImage> [<folder for the pictures>] */
const [executable, pictures = 'launch-check'] = process.argv.slice(2);
if (!executable) throw new Error('Usage: node scripts/launch-check.ts <executable> [<folder for the pictures>]');
const home = mkdtempSync(join(tmpdir(), 'optchat-launch-')), out = resolve(pictures), timeout = 60_000;
mkdirSync(out, { recursive: true });
let step = 'starting the app', app: ElectronApplication | undefined;
try {
  app = await _electron.launch({
    executablePath: resolve(executable),
    args: [`--user-data-dir=${join(home, 'chromium')}`],
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), OPTCHAT_HOME: join(home, '.optchat'), OPTCHAT_APP_HOME: join(home, '.optchat-app'), PI_CODING_AGENT_DIR: join(home, '.pi') },
    timeout,
  });
  // What the app was started with, and where it found its AppImage: an AppImage's `AppRun` adds `--no-sandbox` where it must.
  console.log('The app:', JSON.stringify(await app.evaluate(() => ({ argv: process.argv.slice(1), appImage: process.env.APPIMAGE, appDir: process.env.APPDIR, executable: process.execPath }))));
  step = 'waiting for its window';
  const page = await app.firstWindow({ timeout });
  step = 'waiting for the first run\'s page';
  await page.getByRole('textbox', { name: 'Profile name' }).waitFor({ timeout });
  // Once what comes onto the page has come in (`enter`, 150 ms) and the setup has been looked at.
  await page.waitForTimeout(2000);
  await page.screenshot({ path: join(out, 'page.png') });
  if (process.platform === 'linux') {
    step = 'looking at the window\'s buttons';
    const seen = await page.evaluate(() => {
      // Chromium's, not in TypeScript's DOM yet.
      type Overlay = { visible: boolean; getTitlebarAreaRect(): DOMRect };
      const { shell, buttons } = document.documentElement.dataset, overlay = (navigator as Navigator & { windowControlsOverlay?: Overlay }).windowControlsOverlay;
      const room = getComputedStyle(document.documentElement).getPropertyValue('--window-controls');
      return { shell, buttons, visible: overlay?.visible, area: overlay?.getTitlebarAreaRect().toJSON(), room, width: innerWidth };
    });
    console.log('The window:', JSON.stringify(seen));
    if (seen.shell !== 'windowed' || seen.buttons !== 'end' || !seen.visible || !seen.area?.width || seen.area.width >= seen.width) throw new Error(`The window's buttons are not over the page: ${JSON.stringify(seen)}`);
    // The window with its buttons, which a picture of the page leaves out.
    try { execFileSync('import', ['-window', 'root', join(out, 'screen.png')]); } catch { console.log('No picture of the screen: ImageMagick\'s import is not there.'); }
  }
  console.log('The app opened on its first page.');
} catch (error) {
  console.error(`The app did not open: it failed ${step}.`);
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  if (app) {
    // An app that hangs as it quits is killed, so the job does not wait for its timeout.
    const child = app.process();
    await Promise.race([app.close().catch(() => {}), new Promise(done => setTimeout(done, 10_000).unref())]);
    child.kill('SIGKILL');
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
