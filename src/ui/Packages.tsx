import { ArrowUpRightIcon, BoxIcon, DownloadIcon, FolderIcon, GitBranchIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Machine, PackageChange, PiPackage } from '../protocol.ts';
import { MACHINE } from './keys.ts';
import { address } from './machines.ts';
import { app } from './store.ts';
import { Button, Spinner } from './ui.tsx';

const here = `This ${MACHINE}`;
const verbs = { install: 'Install', update: 'Update', remove: 'Remove' };
const field = 'h-8 min-w-0 rounded-[var(--control-radius)] border border-input bg-popover px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-input/32';

export function Packages({ machines = [] }: { machines?: Machine[] }) {
  const [id, choose] = useState(''), target = machines.find(m => m.id === id);
  // A changed destination discards the old list and any unconfirmed action along with it.
  return <Account key={target && JSON.stringify([id, address(target), target.node, target.pi])} machine={target} picker={busy =>
    <select aria-label="Package destination" value={target?.id ?? ''} disabled={busy} onChange={e => choose(e.target.value)} className={`${field} max-w-full font-medium`}>
      <option value="">{here}</option>
      {machines.map(m => <option key={m.id} value={m.id}>{m.name ? `${m.name} · ${address(m)}` : address(m)}</option>)}
    </select>} />;
}

function Row({ pkg, children }: { pkg: PiPackage; children: ReactNode }) {
  const Icon = pkg.kind === 'folder' ? FolderIcon : pkg.kind === 'git' ? GitBranchIcon : BoxIcon;
  return <li className="flex items-center gap-2.5 px-3 py-2.5">
    <Icon className="size-4 shrink-0 text-muted-foreground" />
    <div className="min-w-0 flex-1 wrap-anywhere">
      <span className="font-medium">{pkg.name}</span> <span className="text-muted-foreground text-xs">{pkg.version}</span>
      <p className="text-muted-foreground text-xs">{pkg.source ?? (pkg.kind === 'folder' ? 'Local folder' : 'Managed in Pi')}{pkg.filtered && ' · Filtered'}{!pkg.installed && ' · Not installed'}</p>
    </div>
    {children}
  </li>;
}

type Plan = { action: PackageChange['action']; sources: string[] };
function Account({ machine, picker }: { machine?: Machine; picker: (busy: boolean) => ReactNode }) {
  const id = machine?.id, target = machine ? address(machine) : `this ${MACHINE}`;
  const [list, show] = useState<PiPackage[]>(), [local, suggest] = useState<PiPackage[] | null>();
  const [plan, confirm] = useState<Plan>(), [input, type] = useState(''), [busy, wait] = useState('Reading packages…');
  const [error, fail] = useState<string>(), [changed, notify] = useState(false);
  const load = async () => {
    wait('Reading packages…'); fail(undefined); confirm(undefined);
    if (id) void app.packages().then(suggest, () => suggest(null));
    try { show(await app.packages(machine)); }
    catch (error) { show(undefined); fail(error instanceof Error ? error.message : String(error)); }
    finally { wait(''); }
  };
  const started = useRef(false);
  useEffect(() => { if (!started.current) { started.current = true; void load(); } }, []);
  const available = local?.filter(pkg => pkg.source && pkg.installed && !pkg.filtered && !pkg.required &&
    !list?.some(p => p.identity === pkg.identity || (!p.identity && p.name === pkg.name))) ?? [];
  const add = (items: PiPackage[]) => confirm({ action: 'install', sources: items.flatMap(pkg => pkg.source ?? []) });
  const manual = plan?.sources.length === 0;
  const apply = async () => {
    if (!plan || busy) return;
    const { action } = plan, source = input.trim();
    const sources = manual ? [source.startsWith('git@') ? `git:${source}` : source.includes(':') ? source : `npm:${source}`] : plan.sources;
    fail(undefined);
    let done = 0;
    try {
      for (const source of sources) {
        wait(`${verbs[action]} ${source}…`);
        show(await app.packages(machine, { action, source }));
        done++; notify(true);
      }
      type(''); confirm(undefined);
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      fail(sources.length > 1 ? `Stopped at ${sources[done]} (${done} of ${sources.length} installed). ${problem}` : problem);
      if (!manual) confirm(undefined);
    } finally { wait(''); }
  };
  return <section className="space-y-4 py-5 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      {picker(!!busy)}
      <Button variant="ghost-muted" size="icon-sm" aria-label="Refresh packages" disabled={!!busy} onClick={() => void load()}><RefreshCwIcon /></Button>
      <Button className="ms-auto" disabled={!list || !!busy || manual} onClick={() => confirm({ action: 'install', sources: [] })}><PlusIcon />Install package</Button>
    </div>
    {plan && <form key={JSON.stringify(plan)} className="space-y-3 rounded-lg border bg-muted/30 p-3 wrap-anywhere" onSubmit={e => { e.preventDefault(); void apply(); }}>
      <h2 className="font-medium">{verbs[plan.action]} {manual ? 'a package' : plan.sources.length > 1 ? `${plan.sources.length} packages` : plan.sources[0]} {plan.action === 'remove' ? 'from' : 'on'} {target}{manual ? '' : '?'}</h2>
      {manual ? <input autoFocus aria-label="Package source" placeholder="npm package name or Git URL" value={input} onChange={e => type(e.target.value)} disabled={!!busy} className={`${field} w-full`} spellCheck={false} maxLength={512} /> :
        plan.sources.length > 1 && <p className="font-mono text-xs">{plan.sources.join(', ')}</p>}
      {plan.action !== 'remove' && <p className="text-muted-foreground">Only install packages you trust. They can run code on {target}.</p>}
      <div className="flex justify-end gap-2">
        <Button autoFocus={!manual} variant="ghost-muted" disabled={!!busy} onClick={() => { confirm(undefined); fail(undefined); }}>Cancel</Button>
        <Button type="submit" disabled={!!busy || (manual && !input.trim())}>{verbs[plan.action]}</Button>
      </div>
    </form>}
    {busy && <p role="status" className="flex items-center gap-2 text-muted-foreground wrap-anywhere"><Spinner />{busy}</p>}
    {error && <p role="alert" className="text-error-foreground wrap-anywhere">{error}</p>}
    {changed && !busy && <p role="status">Restart running Pi sessions on {target} to load changes.</p>}
    {list && <>
      <div>
        <h2 className="mb-2 font-medium">Installed</h2>
        {list.length ? <ul aria-label="Installed packages" className="divide-y rounded-lg border">
          {list.map((pkg, i) => {
            const { source } = pkg;
            return <Row key={i} pkg={pkg}>
              {pkg.required ? <span className="text-muted-foreground text-xs">Required</span> : source && <>
                {!pkg.pinned && pkg.installed && <Button variant="ghost-muted" size="xs" disabled={!!busy} onClick={() => confirm({ action: 'update', sources: [source] })}>Update</Button>}
                <Button variant="ghost-muted" size="icon-xs" aria-label={`Remove ${pkg.name}`} disabled={!!busy} onClick={() => confirm({ action: 'remove', sources: [source] })}><Trash2Icon /></Button>
              </>}
            </Row>;
          })}
        </ul> : <p className="text-muted-foreground">No user packages on {target}.</p>}
      </div>
      {local === null && <p className="text-muted-foreground">Couldn’t read packages on this {MACHINE}. Refresh to try again.</p>}
      {!!available.length && <div>
        <div className="mb-2 flex items-center justify-between"><h2 className="font-medium">Available from this {MACHINE}</h2>
          {available.length > 1 && <Button variant="outline" size="xs" disabled={!!busy} onClick={() => add(available)}>Install all</Button>}
        </div>
        <ul aria-label="Available packages" className="divide-y rounded-lg border">
          {available.map(pkg => <Row key={pkg.source} pkg={pkg}><Button variant="ghost-muted" size="xs" disabled={!!busy} onClick={() => add([pkg])}><DownloadIcon />Install</Button></Row>)}
        </ul>
        <p className="mt-2 text-muted-foreground text-xs">Versions shown are local. Pi fetches each source on {target}, skipping local folders and filtered packages.</p>
      </div>}
    </>}
    <a href="https://pi.dev/packages" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">Browse Pi packages <ArrowUpRightIcon className="size-3.5" /></a>
  </section>;
}
