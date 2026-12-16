import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/** Exactly the same standalone file for the source server, the fake SSH tests and the packaged app. */
export async function buildHelper() {
  const result = await build({ configFile: false, logLevel: 'silent', ssr: { noExternal: true }, build: {
    ssr: fileURLToPath(new URL('../src/server/remote/helper.ts', import.meta.url)), target: 'node22', write: false, minify: false,
  } });
  if (!('output' in result) || result.output.length !== 1) throw new Error('Expected one remote helper');
  return result.output[0].code;
}
