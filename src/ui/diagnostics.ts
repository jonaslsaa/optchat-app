import type { Setup } from '../protocol.ts';
import { cite, citing } from './cite.ts';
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
