import type { Machine, MachineCheck, Setup } from '../protocol.ts';
import { cite, citing } from './cite.ts';
import { address } from './machines.ts';
import type { Unread } from './themes.ts';

/** The same short snapshot goes to Copy and Cite. The first line labels the chip; the comment is the user's. */
function diagnostic(problem: string, ...lines: (string | undefined)[]) {
  const snapshot = cite(lines.filter(Boolean).join('\n'));
  const prompt = `Find the cause of ${problem}. Fix and verify local issues, asking before risky changes. For an OptChat bug, explain it and ask if I’d like a workaround or an issue draft for jonaslsaa/optchat-app.`;
  return { text: snapshot.text, draft: citing([snapshot], prompt) };
}

export type Snapshot = ReturnType<typeof diagnostic>;

export function setupDiagnostic(setup: Setup, job: NonNullable<Setup['job']>) {
  const name = job.what === 'pi' ? 'Pi' : 'pi-optchat', need = setup[job.what];
  const step = need.state === 'missing' ? 'install' : 'update';
  // Setup already bounds the output to the last 4,000 characters. A one-line error may be in the summary in full.
  return diagnostic(`this failed ${name} ${step} in OptChat`,
    `${name} ${step} failed`,
    `Pi: ${setup.pi.version ?? setup.pi.state} · pi-optchat: ${setup.optchat.version ?? setup.optchat.state}`,
    job.command && `Command: ${job.command}`,
    job.line,
    job.output && !job.line.includes(job.output) ? `Output:\n${job.output}` : undefined);
}

export function themeDiagnostic(folder: string, { id, error }: Unread) {
  // Quoting also keeps a path with an @ (a home directory named after an email address) one file badge.
  const file = `${folder}/${id}`;
  return diagnostic(`the error in my OptChat theme @"${file}"`,
    `Invalid theme: ${id}`, `Error: ${error}`, `File: ${file}`,
    'Expected: version 1, name, appearance (light or dark), and colors with literal color values.');
}

/** SSH stderr can include output from a login shell or proxy. Omit key blocks and whole lines
 * with credentials instead of guessing where a particular password or token ends. */
function machineDetails(text: string) {
  const keys = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g;
  const credentials = /\b\w+=|(?:password|passphrase|token|secret|api[_-]?key|authorization|cookie)["']?\s*[:=]|\bBearer\s|:\/\/[^/\s]*@|\b(?:sk-|gh[oprsu]_|github_pat_)[\w-]+/i;
  return text.replace(keys, '[redacted]').split('\n').map(line => credentials.test(line) ? '[redacted]' : line).join('\n');
}

/** Use only the SSH destination, path overrides and versions. No sign-in commands, install plan or profile list. */
export function machineDiagnostic(machine: Machine, check: MachineCheck, signInError?: string) {
  const { cwd, node, pi } = machine;
  const versions = [check.node && `Node ${check.node}`, check.pi && `Pi ${check.pi}`, check.optchat && `pi-optchat ${check.optchat}`];
  const details = [
    `${signInError ? 'Sign-in' : 'Setup'} failed: ${machine.name ?? machine.host}`, `SSH: ${address(machine)}`,
    cwd && `Folder: ${cwd}`, node && `Node path: ${node}`, pi && `Pi path: ${pi}`,
    versions.filter(Boolean).join(' · '), signInError ?? check.message,
  ];
  return diagnostic('this failed remote machine setup in OptChat', machineDetails(details.filter(Boolean).join('\n')));
}
