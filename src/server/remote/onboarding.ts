import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { posix } from 'node:path';
import { REMOTE_PROTOCOL } from 'pi-optchat/files';
import type { Machine, MachineCheck, Params } from '../../protocol.ts';
import { reason } from '../pi.ts';
import { MINIMUM_PI, older, shown } from '../setup.ts';
import { batch, destination, quote, remotePath } from './bootstrap.ts';
import type { Check } from './probe.ts';
import { missingNode, type Transport } from './transport.ts';

/** The sole step that cannot run through the helper. A private Node distribution with its own npm; no sudo,
 * changes to startup files, or pipe from a download into a shell. Only publish a complete, working install. */
const nodeInstall = `set -eu
umask 077
cd "$HOME"
mkdir -p .optchat-remote
cd .optchat-remote
test ! -x node/bin/node || exit 0
case "$(uname -sm)" in
  'Linux x86_64') arch=x64 ;;
  'Linux aarch64') arch=arm64 ;;
  *) echo 'Install Node.js 22.19 or later on this platform and check again.' >&2; exit 1 ;;
esac
fetch() {
  url="https://nodejs.org/dist/latest-v24.x/$1"
  if command -v curl >/dev/null; then curl -fsSL --max-time 90 "$url" -o "$1"
  elif command -v wget >/dev/null; then wget -T 90 -t 1 -O "$1" "$url"
  else echo 'Install curl or wget and try again.' >&2; exit 1; fi
}
tmp=$(mktemp -d ./install-XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
(
  cd "$tmp"
  fetch SHASUMS256.txt
  grep " node-v24[.][0-9.]*-linux-$arch[.]tar[.]gz$" SHASUMS256.txt > checksum
  fetch "$(awk '{print $2}' checksum)"
  sha256sum -c checksum
  tar -xzf *.tar.gz
  node-*/bin/node --version
  mv -T node-*/ ../node
)
`;

type LaunchSSH = (args: string[]) => ChildProcessWithoutNullStreams;
async function installNode(machine: Machine, signal: AbortSignal, launch: LaunchSSH = args => spawn('ssh', args)) {
  const ssh = launch(batch(machine, '/bin/sh -s'));
  const stop = () => ssh.kill(), timeout = setTimeout(stop, 210_000);
  signal.addEventListener('abort', stop);
  let tail = '';
  ssh.stdout.resume();
  ssh.stderr.setEncoding('utf8').on('data', chunk => { tail = (tail + chunk).slice(-1000); });
  ssh.stdin.on('error', () => {}).end(nodeInstall);
  try {
    const [code] = await once(ssh, 'close');
    if (code !== 0) throw new Error(`Could not install Node.js. ${tail.trim() || 'Check access to nodejs.org, or install Node.js 22.19 or later yourself.'}`);
  } finally { clearTimeout(timeout); signal.removeEventListener('abort', stop); }
}

/** Same Node and Pi lookup as non-interactive SSH. The provider and destination come from validated server data,
 * never an arbitrary line sent back from a renderer. */
export function remotePi(machine: Machine) {
  const { node, pi } = machine;
  const prefix = !node ? '$HOME/.optchat-remote/node/bin:' : '';
  const custom = node?.includes('/') ? `${remotePath(posix.dirname(node))}:` : '';
  return `/usr/bin/env PATH=${custom}"${prefix}$PATH:$HOME/.optchat-remote/pi/node_modules/.bin" ${pi ? remotePath(pi) : 'pi'}`;
}

export function signInCommand(machine: Machine, provider?: Params<'signInMachine'>['provider']) {
  const command = remotePi(machine) + ' ' + (provider ? `auth login ${provider} --no-browser` : '--no-session --no-extensions');
  return shown({ command: 'ssh', args: ['-t', ...destination(machine), `/bin/sh -c ${quote(command)}`] });
}

/** Without a terminal launcher, offer the same commands for copying. Other providers use interactive Pi. */
export function machineLogin(machine: Machine, terminal: boolean): MachineCheck {
  const signIns = terminal ? undefined : {
    anthropic: signInCommand(machine, 'anthropic'),
    'openai-codex': signInCommand(machine, 'openai-codex'),
    'github-copilot': signInCommand(machine, 'github-copilot'),
  };
  return { status: 'login', terminal, command: signInCommand(machine), signIns, message: 'Sign in to Pi on the machine.' };
}

const steps = {
  node: 'Install Node.js 24 in ~/.optchat-remote, plus Pi and pi-optchat if missing. Pi uses this SSH account’s settings.',
  all: 'Install Pi in ~/.optchat-remote and add pi-optchat to this SSH account’s Pi settings if missing.',
  plugin: 'Install pi-optchat in this SSH account’s Pi with pi install npm:pi-optchat.',
  update: 'Update this SSH account’s pi-optchat with pi update npm:pi-optchat.',
};

/** Re-evaluate a confirmation against the current destination and what's missing. A different SSH account,
 * a different action (e.g. an update instead of an install), or a stale confirmation gets a new offer. */
export async function checkMachine(machine: Machine, transport: Transport, terminal: boolean, signal: AbortSignal, confirmed?: string, launch?: LaunchSSH): Promise<MachineCheck> {
  const plan = (step: keyof typeof steps) => createHash('sha256').update(JSON.stringify([machine, step])).digest('hex');
  const offer = (step: keyof typeof steps) => ({ status: 'install' as const, message: steps[step], plan: plan(step) });
  const spec: Check = { protocol: REMOTE_PROTOCOL, cwd: machine.cwd };
  try {
    const connection = await transport.connect().catch(async error => {
      if (machine.node || !missingNode.test(reason(error))) throw error;
      if (confirmed !== plan('node')) return;
      signal.throwIfAborted();
      await installNode(machine, signal, launch);
      signal.throwIfAborted();
      spec.install = 'all';
      return transport.connect();
    });
    if (!connection) return offer('node');
    let result = await connection.check(spec);
    if (result.need && confirmed === plan(result.need)) result = await connection.check({ ...spec, install: result.need });
    const { need, login, ...versions } = result;
    if (versions.pi && older(versions.pi, MINIMUM_PI)) return { ...versions, status: 'error', message: `Pi ${versions.pi} is too old. Run pi update self on the machine, then check again.` };
    if (need && confirmed === plan(need)) throw new Error('Pi still cannot use pi-optchat. Check pi list and the installed versions on the machine.');
    if (need) return { ...versions, ...offer(need) };
    if (login) return { ...versions, ...machineLogin(machine, terminal) };
    return { ...versions, status: 'ready', message: 'Connected. Pi is ready.' };
  } catch (error) {
    const message = reason(error).replace(/^Error: /, '');
    if (/permission denied|host key|host identification|authentication failures/i.test(message)) {
      return { status: 'error', message: `${message} Verify the host and make sure SSH works without a password, then check again.`, command: shown({ command: 'ssh', args: destination(machine) }) };
    }
    return { status: 'error', message };
  }
}
