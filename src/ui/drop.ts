import { written, type Conversation } from './prompt.ts';
import type { Desktop, WindowState } from '../protocol.ts';
import { KINDS, sorted, type Image } from './images.ts';

// Set by the desktop app's preload, and by nothing in a browser.
declare global { var optchat: Desktop | undefined }

/** A file's path as an `@` names it: from the folder the window runs in when it is in it, as the `@` list has it, and else whole. */
export function relative(path: string, cwd: string) {
  const root = cwd.replace(/\/*$/, '/');
  return path.startsWith(root) && path.length > root.length ? path.slice(root.length) : path;
}
/** What becomes of files dropped on the composer: images go with the message (`taken`, beside the ones it has), and another
 * file is named in it by its path (`paths`), when the page can know it: in the desktop app, through its preload (`pathOf`),
 * and never in a browser or a remote window. One that can be neither says why (`refused`). */
export function dropped(files: Iterable<File>, has: readonly Image[], { cwd, machine }: Pick<WindowState, 'cwd' | 'machine'>, pathOf?: (file: File) => string) {
  const images: File[] = [], paths: string[] = [];
  let local = false;
  for (const file of files) {
    if (machine && !KINDS.includes(file.type)) { local = true; continue; }
    const path = KINDS.includes(file.type) ? '' : pathOf?.(file) ?? '';
    if (path) paths.push(relative(path, cwd)); else images.push(file);
  }
  const result = sorted(images, has);
  if (local) result.refused.push('Only images can be attached from this computer. Use @ to pick files on the remote machine.');
  return { ...result, paths };
}

/** Only a composer in the same profile accepts this drag. No plain-text fallback: the browser must not insert it too. */
export const runType = (profile: string) => `application/x-optchat-run-${profile}`;
export function dragRun(data: DataTransfer, profile: string, chip: Conversation) {
  data.effectAllowed = 'copy';
  data.setData(runType(profile), written(chip));
}
