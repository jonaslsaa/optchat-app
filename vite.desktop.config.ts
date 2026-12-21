import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { buildHelper } from './scripts/remote-helper.ts';

/** The desktop app's main process: `src/desktop/main.ts` with the server and everything it imports, in dist/desktop.
 * The server chunk loads after loginEnvironment(). Electron's Node does not run TypeScript, and a packaged app then needs no node_modules. */
export default defineConfig({
  build: { ssr: 'src/desktop/main.ts', outDir: 'dist/desktop', emptyOutDir: true, target: 'node22', minify: false, rollupOptions: { output: { entryFileNames: 'main.js' } } },
  ssr: { noExternal: true, external: ['electron'] },
  // The pi-optchat the app is built with, as it is in node_modules now: the packaged app has none to read it from (setup.ts).
  define: { __BUILT_REMOTE__: JSON.stringify(await buildHelper()), __BUILT_OPTCHAT__: JSON.stringify(JSON.parse(readFileSync('node_modules/pi-optchat/package.json', 'utf8')).version) },
});
