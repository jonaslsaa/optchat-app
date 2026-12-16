import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, CornerLeftUpIcon, FolderIcon, FolderOpenIcon, LaptopIcon, ServerIcon, Settings2Icon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Machine, Result } from '../protocol.ts';
import { MACHINE, useOverlay, walk } from './keys.ts';
import { app, type State } from './store.ts';
import { Button, cn, ROW, Spinner } from './ui.tsx';

const row = cn(ROW, 'hover:bg-accent focus-visible:bg-accent');
type OpenWindow = (machine?: string, cwd?: string) => void;

/** The second half of New window. The ordinary button and shortcut never change destination. */
export function WindowPicker({ state, profile, onPick, onMachines }: { state: State; profile: string; onPick: () => void; onMachines: () => void }) {
  const machines = state.machines?.filter(machine => machine.profiles.includes(profile));
  return machines?.length ? <Destinations machines={machines} profile={profile} local={state.settings?.cwd ?? '~'} onMachines={onMachines}
    open={(machine, cwd) => { onPick(); void app.newWindow(profile, { machine, cwd }); }} /> : null;
}

function Destinations({ machines, profile, local, open, onMachines }: { machines: Machine[]; profile: string; local: string; open: OpenWindow; onMachines: () => void }) {
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const [shown, show] = useState(false), [folder, browse] = useState<string>();
  const close = () => { show(false); browse(undefined); };
  useOverlay(shown, close, root, button);
  const machine = machines.find(item => item.id === folder);
  const pick: OpenWindow = (id, cwd) => { close(); open(id, cwd); };
  return (
    <div ref={root}>
      <Button ref={button} variant="ghost-muted" size="icon-xs" aria-label="Choose where to open a window" title="Choose where to open a window" aria-expanded={shown} aria-haspopup="dialog"
        className="w-5 aria-expanded:bg-accent art:text-white/80 art:hover:bg-white/15 art:aria-expanded:bg-white/15" onClick={() => shown ? close() : show(true)}><ChevronDownIcon /></Button>
      {shown && <div role="dialog" aria-label="New connected window" onKeyDown={walk}
        className="enter enter-grow absolute inset-x-2.5 top-[calc(100%-4px)] z-50 max-h-[min(28rem,70dvh)] origin-top-right overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg [-webkit-app-region:no-drag]">
        {machine ? <Folders key={machine.id} profile={profile} machine={machine} back={() => browse(undefined)} open={pick} /> : <>
          <p className="px-2 pt-1.5 pb-2 font-medium text-muted-foreground text-xs">New connected window</p>
          <button autoFocus type="button" className={row} onClick={() => pick()}>
            <LaptopIcon className="size-4 shrink-0 text-muted-foreground" /><Place name={`This ${MACHINE}`} cwd={local} />
          </button>
          {machines.map(({ id, name = id, cwd = '~' }) => (
            <div key={id} className="flex items-center rounded-sm hover:bg-accent">
              <button type="button" className={cn(row, 'min-w-0 flex-1')} onClick={() => pick(id)}>
                <ServerIcon className="size-4 shrink-0 text-muted-foreground" /><Place name={name} cwd={cwd} />
              </button>
              <Button variant="ghost-muted" size="icon-sm" className="me-1 hover:bg-foreground/10" aria-label={`Choose folder on ${name}`} title={`Choose folder on ${name}`} onClick={() => browse(id)}><FolderOpenIcon /></Button>
            </div>
          ))}
          <div className="mt-1.5 border-t pt-1.5"><button type="button" className={row} onClick={onMachines}><Settings2Icon className="size-4 text-muted-foreground" />Manage machines…</button></div>
        </>}
      </div>}
    </div>
  );
}

function Place({ name, cwd }: { name: string; cwd: string }) {
  return <span className="min-w-0" title={`${name} · ${cwd}`}><span className="block truncate">{name}</span><span className="block truncate font-mono text-muted-foreground text-xs">{cwd}</span></span>;
}

/** Resolve on the machine, including ~. Only open a path the machine has shown us. */
function Folders({ profile, machine, back, open }: { profile: string; machine: Machine; back: () => void; open: OpenWindow }) {
  const input = useRef<HTMLInputElement>(null);
  const [typed, type] = useState(machine.cwd ?? '~');
  const [view, setView] = useState<Result<'remoteFolders'> | { error: string }>();
  const visit = async (cwd: string) => {
    input.current?.focus();
    type(cwd); setView(undefined);
    const result = await app.remoteFolders({ profile, machine: machine.id, cwd });
    setView(result);
    if ('cwd' in result) type(result.cwd);
  };
  useEffect(() => { void visit(typed); }, []);
  const listing = view && 'cwd' in view ? view : undefined;
  const submit = () => {
    if (!typed || !view) return;
    if (typed === listing?.cwd) open(machine.id, typed); else void visit(typed);
  };
  return <>
    <div className="flex items-center gap-1 p-1 text-sm font-medium"><Button size="icon-xs" variant="ghost-muted" aria-label="Back to machines" onClick={back}><ArrowLeftIcon /></Button>
      <span className="truncate">Folder on {machine.name ?? machine.id}</span></div>
    <form className="m-1 mb-2 flex items-center gap-1 rounded-md border border-input p-0.5 has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring/60" onSubmit={event => { event.preventDefault(); submit(); }}>
      <Button variant="ghost-muted" size="icon-xs" aria-label="Parent folder" disabled={!listing?.parent} onClick={() => listing?.parent && visit(listing.parent)}><CornerLeftUpIcon /></Button>
      <input ref={input} aria-label="Folder path" readOnly={!view} spellCheck={false} className="min-w-0 flex-1 pe-1 font-mono text-xs outline-none" value={typed} onChange={event => type(event.target.value)} />
      {view && typed !== listing?.cwd && <Button type="submit" size="xs" variant="ghost-muted" disabled={!typed}>Go</Button>}
    </form>
    {!view ? <p role="status" className="p-2 text-muted-foreground text-xs"><Spinner className="me-1 inline" />Reading folders…</p>
      : 'error' in view ? <p role="alert" className="p-2 text-error-foreground text-xs [overflow-wrap:anywhere]">{view.error}</p>
      : <div key={view.cwd} className="max-h-[min(15rem,32dvh)] overflow-y-auto overscroll-contain">
        {view.folders.map(name => <button key={name} type="button" className={row} onClick={() => visit(`${view.cwd.replace(/\/$/, '')}/${name}`)}>
          <FolderIcon className="size-4 shrink-0 text-muted-foreground" /><span className="flex-1 truncate">{name}</span><ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
        </button>)}
        {!view.folders.length && <p className="p-2 text-muted-foreground text-xs">No subfolders</p>}
      </div>}
    <div className="mt-1.5 flex justify-end border-t px-1 pt-2 pb-1">
      <Button size="xs" disabled={typed !== listing?.cwd} onClick={() => open(machine.id, typed)}>Open here</Button>
    </div>
  </>;
}
