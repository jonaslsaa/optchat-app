/** What the desktop app's menu bar asks of the page. The shell says it with an event of this name on the page's window, whose
 * `detail` is one of these (`src/desktop/menu.ts`), and the page does it with what its own shortcut for it runs (`useMenu` in
 * `src/ui/keys.ts`). */
export const MENU_EVENT = 'optchat-menu';
export const MENU_ACTIONS = ['settings', 'usage', 'newProfile', 'import', 'newWindow', 'find', 'search', 'memory', 'sidebar'] as const;
export type MenuAction = typeof MENU_ACTIONS[number];
/** What the desktop app's right click offers on a connected window's row (`data-row`, the window's id): said with an event of
 * this name, whose `detail` is `{ window, action }`, and the sidebar renames the window, regenerates its title, or removes it
 * as its ✕ does. */
export const ROW_EVENT = 'optchat-row';
export type RowAction = 'rename' | 'regenerate' | 'remove';
/** What the desktop app's right click offers on a profile's tab (`data-tab`, the profile's id): Rename, said with an event of
 * this name whose `detail` is `{ profile }`, and the tab opens its name to be renamed. */
export const TAB_EVENT = 'optchat-tab';
