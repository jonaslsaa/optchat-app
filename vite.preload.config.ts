import { defineConfig } from 'vite';

/** The desktop window's preload (`src/desktop/preload.ts`), beside the main process in dist/desktop. A sandboxed preload is
 * one CommonJS file that needs nothing but `electron`. */
export default defineConfig({
  build: { ssr: 'src/desktop/preload.ts', outDir: 'dist/desktop', emptyOutDir: false, target: 'node22', minify: false, rollupOptions: { output: { format: 'cjs', entryFileNames: 'preload.cjs' } } },
  ssr: { noExternal: true, external: ['electron'] },
});
