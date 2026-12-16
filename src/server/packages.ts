import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import type { PackageChange, PiPackage } from '../protocol.ts';
import type { Launch } from './setup.ts';

// Only portable sources, never arbitrary Pi flags, local paths, or URLs with credentials.
const npm = /^npm:((?:@[\w~-][\w.~-]*\/)?[\w~][\w.~-]*)(?:@([\w.+~^-]+))?$/;
// Pi identifies a Git checkout by host and path, not its manifest name, transport, or ref.
const git = /^([\w.-]+)\/((?:\w[\w.-]*\/)+\w[\w.-]*)(?:@([\w./-]+))?$/;
function portable(source: string) {
  const registry = npm.exec(source);
  if (registry) return { kind: 'npm' as const, name: registry[1], identity: `npm:${registry[1]}`, pinned: /^v?\d+\.\d+\.\d+(?:[-+].+)?$/.test(registry[2] ?? '') };
  if (!/^(git:|https:\/\/|ssh:\/\/git@)/.test(source)) return;
  // Only SSH accepts a user, and only the literal git user. Never forward HTTPS userinfo.
  const url = source.replace(/^git:git@([\w.-]+):/, '$1/').replace(/^git:/, '').replace(/^(https:\/\/|ssh:\/\/git@)/, '');
  const repo = git.exec(url);
  if (!repo || !/^[a-z0-9]/i.test(repo[1])) return;
  const path = repo[2].replace(/\.git$/, '');
  return { kind: 'git' as const, name: basename(path), identity: `git:${repo[1].toLowerCase()}/${path}`, pinned: !!repo[3] };
}

function manifest(folder: string) {
  try {
    const { name, version }: { name?: unknown; version?: unknown } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    return { name: typeof name === 'string' ? name : undefined, version: typeof version === 'string' ? version : undefined };
  } catch { return {}; } // Pi also accepts plain folders without a manifest.
}

/** `pi list --no-approve` prints each configured source, then its installed path if present. Only the
 * machine running Pi needs the path. Don't forward arbitrary Git URLs (they can include credentials). */
export function inventory(output: string): PiPackage[] {
  const rows: PiPackage[] = [], lines = output.split(/\r?\n/);
  const start = lines.indexOf('User packages:');
  if (start < 0) {
    if (lines.includes('No packages installed.') || lines.includes('Project packages:')) return [];
    throw new Error('Could not read the package list. Check pi list on this machine.');
  }
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] === 'Project packages:') break;
    if (!/^  \S/.test(lines[i])) continue;
    const raw = lines[i].trim(), source = raw.replace(/ \(filtered\)$/, ''), spec = portable(source);
    const folder = lines[i + 1]?.startsWith('    ') ? lines[i + 1].trim() : '';
    const { name, version } = isAbsolute(folder) ? manifest(folder) : {};
    const local = /^(?:[.~]?\/|\.\.\/)/.test(source);
    rows.push({ name: name ?? spec?.name ?? (local ? basename(source) : 'Other package'), version,
      kind: spec?.kind ?? (local ? 'folder' : 'other'), source: spec ? source : undefined, identity: spec?.identity,
      required: name === 'pi-optchat' || spec?.name === 'pi-optchat', pinned: !!spec?.pinned, filtered: raw !== source, installed: !!folder });
  }
  return rows;
}

const run = promisify(execFile);
/** Same commands on either side of SSH. Recheck the selected source before changing Pi's user settings. */
export async function packages({ command, args }: Launch, cwd: string, change?: PackageChange) {
  const ask = async (verb: 'list' | PackageChange['action'], source?: string) => {
    const job = run(command, [...args, verb, ...source ? [source] : [], '--no-approve'], { cwd, timeout: verb === 'list' ? 20_000 : 180_000 });
    job.child.stdin?.end();
    try { return stripVTControlCharacters((await job).stdout); }
    catch { throw new Error(`pi ${verb} failed. Check Pi and the package source on this machine, then refresh.`); }
  };
  const before = inventory(await ask('list'));
  if (!change) return { packages: before };
  const { action, source } = change, spec = portable(source);
  if (!spec) throw new Error('Enter an npm package name or a Git repository URL without credentials.');
  if (spec.name === 'pi-optchat') throw new Error('Manage pi-optchat through Setup.');
  const match = before.find(pkg => pkg.source === source);
  if (action === 'install') {
    if (match?.installed || before.some(pkg => (pkg.identity === spec.identity || (!pkg.identity && pkg.name === spec.name)) && pkg.source !== source)) throw new Error('That package is already configured. Refresh to see its source.');
  } else if (!match || match.required || (action === 'update' && match.pinned)) {
    throw new Error('That package cannot be changed here. Refresh to see its source.');
  }
  const output = await ask(action, source);
  if (action === 'update' && /was not updated|Skipped package updates/.test(output)) throw new Error('Pi skipped this update. Check the source on this machine.');
  const after = inventory(await ask('list'));
  if (action === 'remove' ? after.some(pkg => pkg.source === source) : !after.some(pkg => pkg.source === source && pkg.installed)) {
    throw new Error(`Could not confirm pi ${action}. Refresh to see what changed.`);
  }
  return { packages: after };
}
