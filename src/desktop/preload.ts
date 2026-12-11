import { contextBridge, webUtils } from 'electron';
import type { Desktop } from '../protocol.ts';

// All the page gets from the desktop app (`window.optchat`): the path of a file dropped on it, which a sandboxed page has no
// other way to know, for the composer to name it as `@path`.
const desktop: Desktop = { pathOf: file => webUtils.getPathForFile(file) };
contextBridge.exposeInMainWorld('optchat', desktop);
