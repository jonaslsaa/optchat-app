import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { killTree } from './pi.ts';
import type { Launch } from './setup.ts';

const LINE = 1000;

/** Runs a command to its end, without a terminal: in its own session it cannot ask one a question, and is killed with what it
 * started when its time is up, or when `signal` says so. `missing`: there is no such command. `output` is everything it
 * printed, or with `tail` only that much of its end, for a command that may print without end. `onLine` gets each line as it
 * is printed. */
export function run({ command, args }: Launch, more: readonly string[], { cwd, timeout, signal, tail, onLine, stdoutOnly }: { cwd: string; timeout: number; stdoutOnly?: boolean; signal?: AbortSignal; tail?: number; onLine?: (line: string) => void }) {
  return new Promise<{ code: number | null; missing: boolean; output: string }>(resolve => {
    const child = spawn(command, [...args, ...more], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let output = '', rest = '';
    const say = (text: string) => { const line = stripVTControlCharacters(text).replace(/\s+/g, ' ').trim(); if (line) onLine?.(line); };
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      if (tail !== undefined) output = output.slice(-tail);
      // A progress bar redraws its line with a carriage return: each redraw is a line here.
      const lines = (rest + chunk.toString()).split(/\r\n|\r|\n/);
      rest = (lines.pop() ?? '').slice(-LINE); // A line that never ends is not kept whole.
      for (const line of lines) say(line);
    };
    child.stdout.on('data', read);
    if (stdoutOnly) child.stderr.resume(); else child.stderr.on('data', read);
    // Its output is let go of as well: something it started and left behind may hold that open after it is gone itself.
    const end = () => { killTree(child); child.stdout.destroy(); child.stderr.destroy(); }, kill = setTimeout(end, timeout);
    if (signal?.aborted) end(); else signal?.addEventListener('abort', end);
    const done = (code: number | null, missing = false) => { clearTimeout(kill); signal?.removeEventListener('abort', end); say(rest); resolve({ code, missing, output: stripVTControlCharacters(output).trim() }); };
    child.once('error', error => done(null, 'code' in error && error.code === 'ENOENT'));
    child.once('close', code => done(code));
  });
}
