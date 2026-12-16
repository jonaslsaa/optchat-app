import { glob, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Value } from 'typebox/value';
import { Machine } from '../../protocol.ts';

/** Only Host and Include arguments. Keep quoted paths and escaped spaces together. */
function words(text: string) {
  const args: string[] = [];
  let word = '', quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && quote !== "'" && i + 1 < text.length && /["'\\ ]/.test(text[i + 1])) word += text[++i];
    else if (quote) { if (c === quote) quote = ''; else word += c; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '#' && !word) break;
    else if (/\s/.test(c)) { if (word) args.push(word); word = ''; }
    else word += c;
  }
  if (word) args.push(word);
  return quote ? [] : args;
}

/** Just offer literal aliases. OpenSSH, not the app, interprets Match, HostName and the rest when connecting. */
export async function sshHosts(file?: string, home = homedir()) {
  const config = resolve(file ?? join(home, '.ssh', 'config')), root = dirname(config);
  const seen = new Set<string>(), hosts = new Set<string>();
  async function visit(path: string, depth: number) {
    if (depth > 16) return;
    let text: string;
    try {
      const actual = await realpath(path);
      if (seen.has(actual)) return;
      seen.add(actual);
      const info = await stat(actual);
      if (!info.isFile() || info.size > 1024 * 1024) return;
      text = await readFile(actual, 'utf8');
    } catch { return; } // No config, or an unreadable Include.
    for (const line of text.split('\n')) {
      const match = /^\s*(host|include)(?:\s*=\s*|\s+)(.*)$/i.exec(line.trimEnd());
      if (!match) continue;
      for (const arg of words(match[2])) {
        if (match[1].toLowerCase() === 'host') {
          // The same check as a manual destination: no wildcards, negations or options.
          if (Value.Check(Machine.properties.host, arg)) hosts.add(arg);
        } else {
          // Even in nested files, relative Includes start at the config's folder (~/.ssh). SSH's ** is not a recursive glob.
          const pattern = arg.startsWith('~/') ? join(home, arg.slice(2)) : resolve(root, arg);
          try {
            for await (const included of glob(pattern.replace(/\*+/g, '*'))) await visit(included, depth + 1);
          } catch { /* An unreadable pattern need not hide aliases in the rest of the file. */ }
        }
      }
    }
  }
  await visit(config, 0);
  return [...hosts].sort();
}
