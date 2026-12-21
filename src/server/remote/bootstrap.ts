import { createHash } from 'node:crypto';
import type { Machine } from '../../protocol.ts';

export type Target = Pick<Machine, 'host' | 'user' | 'port' | 'node' | 'pi'>;

declare const __BUILT_REMOTE__: string | undefined;
let built: Promise<Buffer> | undefined;
export function helper() {
  return built ??= typeof __BUILT_REMOTE__ === 'string' ? Promise.resolve(Buffer.from(__BUILT_REMOTE__))
    : import('../../../scripts/remote-helper.ts').then(async ({ buildHelper }) => Buffer.from(await buildHelper()))
      .catch(error => { built = undefined; throw error; });
}

/** Runs on the other end of SSH before its own copy of the helper is available. The sender waits for ready before
 * writing hello, so neither an upload nor unexpected shell startup output can consume part of a protocol frame. */
const install = String.raw`
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 19)) throw Error('OptChat needs Node.js 22.19 or newer');
const fs = require('node:fs'), path = require('node:path');
const [hash, size, marker] = process.argv.slice(1);
const root = path.join(require('node:os').homedir(), '.optchat-remote');
const file = path.join(root, 'server-' + hash + '.mjs');
fs.mkdirSync(root, { recursive: true, mode: 0o700 });
fs.chmodSync(root, 0o700);
if (!fs.existsSync(file)) {
  console.log('\n' + marker + ' upload');
  const data = Buffer.alloc(Number(size));
  for (let at = 0; at < data.length;) {
    const n = fs.readSync(0, data, at, data.length - at, null);
    if (!n) throw Error('Incomplete helper upload');
    at += n;
  }
  if (require('node:crypto').createHash('sha256').update(data).digest('hex') !== hash) throw Error('Invalid helper upload');
  const temp = file + '.' + process.pid;
  try {
    fs.writeFileSync(temp, data, { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
} else {
  try { const now = new Date(); fs.utimesSync(file, now, now); } catch {}
}
process.env.PATH = [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(':');
process.argv = [process.execPath, file, '--bridge'];
console.log('\n' + marker + ' ready');
import(require('node:url').pathToFileURL(file).href);
`;

export const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;
export const remotePath = (path: string) => path.startsWith('~/') ? `"$HOME"/${quote(path.slice(2))}` : quote(path);
export const destination = ({ host, user, port }: Target) => [...user ? ['-l', user] : [], ...port ? ['-p', String(port)] : [], '--', host];
export function batch(target: Target, command: string) {
  return ['-T', '-x', '-o', 'BatchMode=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ClearAllForwardings=yes',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=10', ...destination(target), command];
}
export function sshArgs(target: Target, body: Buffer, marker: string) {
  const hash = createHash('sha256').update(body).digest('hex');
  // A login shell such as tcsh cannot carry a multiline single-quoted argument.
  const run = `eval(Buffer.from("${Buffer.from(install).toString('base64')}","base64").toString())`;
  // No shell profile changes. A private Node must work on the next non-interactive SSH connection too.
  const node = target.node ? remotePath(target.node) : `/bin/sh -c 'PATH="$HOME/.optchat-remote/node/bin:$PATH"; exec node "$@"' sh`;
  return batch(target, `exec ${node} -e ${quote(run)} ${hash} ${body.length} ${marker}`);
}
