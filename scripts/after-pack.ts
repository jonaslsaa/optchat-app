import { chmod, lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** electron-builder's `afterPack` (electron-builder.yml): Electron's Linux zips ship files anyone may write to (its binaries are
 * 0777), and electron-builder copies those modes into the AppImage as they are. So what is packed loses the write bits of its
 * group and of everyone else (0o022), as T3 Code's `scripts/linux-after-pack.ts` does (MIT, see THIRD_PARTY_NOTICES.md). The
 * mac app is left as it is: its signature covers it. */
export default async function afterPack({ appOutDir, electronPlatformName }: { appOutDir: string; electronPlatformName: string }) {
  if (electronPlatformName === 'linux') await own(appOutDir);
}
/** Walked by hand, and links are not followed: a recursive `readdir` would follow a link to a folder out of the app. */
export async function own(path: string): Promise<void> {
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) return;
  if (stat.mode & 0o022) await chmod(path, stat.mode & 0o7755);
  if (stat.isDirectory()) for (const entry of await readdir(path)) await own(join(path, entry));
}
