import type { BrowserWindowConstructorOptions, ContextMenuParams, MenuItemConstructorOptions, TitleBarOverlayOptions } from 'electron';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import type { RowAction } from '../menu.ts';
import { destination } from './links.ts';

/** What the window does that Electron leaves to the app, as far as it needs no window: where it opens, whether its page is
 * loaded again after a crash, and what a right click offers. `main.ts` has the rest. */

const Bounds = Type.Object({ x: Type.Integer(), y: Type.Integer(), width: Type.Integer({ minimum: 1 }), height: Type.Integer({ minimum: 1 }) });
type Bounds = Type.Static<typeof Bounds>;
/** Where the window was when it was last closed (`saved`, as it was kept), if it is still whole on one of the screens there
 * are now: a window kept from a screen that is gone would open where nobody sees it. A window at a screen's edge can be a
 * pixel past it, as T3 Code found. Without a place the window opens as a new one does. On Wayland a window does not know
 * where it is (it was kept at 0, 0) and is put where the desktop puts it: only its size is kept, if a screen is that large. */
export function placed(saved: unknown, screens: readonly Bounds[], wayland = false): Bounds | Pick<Bounds, 'width' | 'height'> | undefined {
  if (!Value.Check(Bounds, saved)) return undefined;
  const { x, y, width, height } = saved;
  if (wayland) return screens.some(screen => width <= screen.width + 1 && height <= screen.height + 1) ? { width, height } : undefined;
  return screens.some(screen => x >= screen.x - 1 && y >= screen.y - 1 && x + width <= screen.x + screen.width + 1 && y + height <= screen.y + screen.height + 1) ? { x, y, width, height } : undefined;
}

/** The height of the page's top row (`--topbar-height`), which the window's own buttons stand in the middle of. */
const TOP = 52;
/** The window's buttons drawn over the page on Linux, as T3 Code has them (`apps/desktop/src/window/DesktopWindow.ts`): on
 * nothing of their own, so the page's top row is behind them (a colour with no alpha at all is drawn black on Linux), in the
 * page's ink. */
export const overlay = (dark: boolean): TitleBarOverlayOptions => ({ color: '#01000000', symbolColor: dark ? '#f8fafc' : '#1f2937', height: TOP });
/** The window's frame. On macOS it has no title bar: the page's top row is it, with the three buttons inset in it. Elsewhere
 * it has none either, and its buttons are drawn over the page's top right corner (`overlay`), whose rows leave them their room
 * (`env(titlebar-area-*)`, index.css); there is no menu bar, whose keys still work, and the window has the app's icon. */
export function frame(platform: NodeJS.Platform, dark: boolean, icon: string): BrowserWindowConstructorOptions {
  return platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 19 } }
    : { titleBarStyle: 'hidden', titleBarOverlay: overlay(dark), autoHideMenuBar: true, icon };
}

/** Says, each time the page's process is gone, after how long the page is loaded again: half a second, then one, then two,
 * and not at all after three times in a minute (as T3 Code does; the longer waits are ours), since a page that crashes as it loads would be loaded
 * for ever. A process that was ended on purpose (`clean-exit`), or that could not start, is not loaded again either. */
export function recovery(most = 3, within = 60_000) {
  let times: number[] = [];
  return (reason: string, now = Date.now()) => {
    times = times.filter(time => now - time < within);
    if (!['crashed', 'oom', 'killed', 'abnormal-exit'].includes(reason) || times.length >= most) return undefined;
    return 500 * 2 ** (times.push(now) - 1);
  };
}

/** What a right click offers, as T3 Code has it (`apps/desktop/src/window/DesktopWindow.ts`): the spellings for a word that is
 * marked as wrong, Copy Link on a link the app would open, Copy Image on a picture, and cut, copy, paste and select all, each
 * only where it can be done. Electron has no such menu of its own. */
export function contextMenu(
  { misspelledWord, dictionarySuggestions, linkURL, mediaType, editFlags }: Pick<ContextMenuParams, 'misspelledWord' | 'dictionarySuggestions' | 'linkURL' | 'mediaType' | 'editFlags'>,
  page: string, does: { replace(word: string): void; copyLink(): void; copyImage(): void; row?: (action: RowAction) => void; regenerate?: 'ready' | 'busy'; cancelCompletion?: () => void; tab?: () => void },
): MenuItemConstructorOptions[] {
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  return [
    ...does.cancelCompletion ? [{ label: 'Cancel queued completion', click: does.cancelCompletion }, separator] : [],
    // On a connected window's row in the sidebar (main.ts).
    ...does.row ? [
      { label: 'Rename', click: () => does.row?.('rename') },
      { label: does.regenerate === 'busy' ? 'Regenerating…' : 'Regenerate title', enabled: does.regenerate === 'ready', click: () => does.row?.('regenerate') },
      { label: 'Remove', click: () => does.row?.('remove') }, separator,
    ] : [],
    // On a profile's tab.
    ...does.tab ? [{ label: 'Rename', click: does.tab }, separator] : [],
    ...misspelledWord ? [...dictionarySuggestions.slice(0, 5).map(word => ({ label: word, click: () => does.replace(word) })), ...dictionarySuggestions.length ? [] : [{ label: 'No suggestions', enabled: false }], separator] : [],
    ...destination(linkURL, page) !== 'nowhere' ? [{ label: 'Copy Link', click: does.copyLink }, separator] : [],
    ...mediaType === 'image' ? [{ label: 'Copy Image', click: does.copyImage }, separator] : [],
    { role: 'cut', enabled: editFlags.canCut }, { role: 'copy', enabled: editFlags.canCopy }, { role: 'paste', enabled: editFlags.canPaste }, { role: 'selectAll', enabled: editFlags.canSelectAll },
  ];
}
