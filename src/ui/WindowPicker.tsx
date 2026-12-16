import { ArrowLeftIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, CornerLeftUpIcon, FolderIcon, FolderOpenIcon, LaptopIcon, ServerIcon, Settings2Icon } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Result, WindowState } from '../protocol.ts';
import { MACHINE, useOverlay, walk } from './keys.ts';
import { app, machineName, type State } from './store.ts';
import { Button, cn, ROW, Spinner } from './ui.tsx';

const row = cn(ROW, 'hover:bg-accent focus-visible:bg-accent');
type Place = { id?: string; name: string; cwd: string };
type OpenWindow = (machine?: string, cwd?: string) => void;
const here = `This ${MACHINE}`;

/** Only remote windows need a location. The name can change without a change to the window. */
export function WindowMachine({ machine, cwd, className }: { machine: string; cwd: string; className?: string }) {
  const name = useSyncExternalStore(app.subscribe, () => machineName(app.state, machine));
  return <span title={`${name} · ${cwd}`} className={cn('inline-flex max-w-1/3 min-w-0 items-center gap-1 rounded-full border px-2 py-0.5 text-2xs text-muted-foreground', className)}>
    <ServerIcon className="size-3 shrink-0" /><span className="truncate">{name}</span>
  </span>;
}

/** In the sidebar, the second half of New window: the ordinary button and shortcut always open locally.
 * In an unused connected window, the current machine and path are both buttons into the same picker. */
export function WindowPicker({ state, profile, window, onPick, onMachines }: { state: State; profile: string; window?: WindowState; onPick?: () => void; onMachines: () => void }) {
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const [shown, show] = useState<'machines' | Place>();
  const close = () => show(undefined);
  useOverlay(!!shown, close, root, button);
  const machines = state.machines?.filter(({ profiles, id }) => {
    if (!profiles.includes(profile)) return false;
    // An idle SSH connection isn't offline. Saved opt-ins work without another setup check on launch.
    if (!window || id === window.machine) return true;
    const check = state.machineChecks?.[id];
    return state.connections?.[id] !== 'offline' && (!check || typeof check === 'object' && check.status === 'ready');
  }) ?? [];
  if (!window && !machines.length) return null;
  const current = window && { id: window.machine, name: window.machine ? machineName(state, window.machine) : here, cwd: window.cwd };
  const places: Place[] = [{ name: here, cwd: state.settings?.cwd ?? '~' }, ...machines.map(({ id, name = id, cwd = '~' }) => ({ id, name, cwd }))];
  const pick: OpenWindow = (id, cwd) => {
    close();
    if (window) {
      if (id !== window.machine || cwd && cwd !== window.cwd) void app.changeDestination(window, id, cwd);
    } else { onPick?.(); void app.newWindow(profile, { machine: id, cwd }); }
  };
  const toggle = (opener: HTMLButtonElement, target: 'machines' | Place) => {
    button.current = opener;
    const expanded = target === 'machines' ? shown === 'machines' : typeof shown === 'object';
    show(expanded ? undefined : target);
  };
  const Icon = current?.id ? ServerIcon : LaptopIcon;
  const title = current ? 'Change destination' : 'New connected window';
  return (
    <div ref={root} className={current ? 'relative mt-2 flex w-full max-w-2xl items-center justify-center gap-1 text-left' : undefined}>
      {current ? <>
        <Button size="xs" variant="ghost-muted" aria-label={`Change machine: ${current.name}`} aria-haspopup="dialog" aria-expanded={shown === 'machines'}
          className="max-w-[40%] gap-1.5 text-foreground/80 aria-expanded:bg-accent" onClick={event => toggle(event.currentTarget, 'machines')}>
          <Icon /><span className="truncate">{current.name}</span><ChevronDownIcon className="size-3 text-muted-foreground" />
        </Button>
        <span className="h-3 w-px shrink-0 bg-border" />
        <Button size="xs" variant="ghost-muted" aria-label={`Change folder: ${current.cwd}`} aria-haspopup="dialog" aria-expanded={typeof shown === 'object'}
          className="h-auto min-h-6 min-w-0 shrink gap-1.5 py-1 text-left aria-expanded:bg-accent" onClick={event => toggle(event.currentTarget, current)}>
          <FolderIcon /><span className="max-h-16 overflow-y-auto font-mono font-normal whitespace-pre-wrap [overflow-wrap:anywhere]">{current.cwd}</span><ChevronDownIcon className="size-3" />
        </Button>
      </> : <Button variant="ghost-muted" size="icon-xs" aria-label="Choose where to open a window" title="Choose where to open a window" aria-expanded={!!shown} aria-haspopup="dialog"
        className="w-5 aria-expanded:bg-accent art:text-white/80 art:hover:bg-white/15 art:aria-expanded:bg-white/15" onClick={event => shown ? close() : toggle(event.currentTarget, 'machines')}><ChevronDownIcon /></Button>}
      {shown && <div role="dialog" aria-label={title} onKeyDown={walk}
        className={cn('enter enter-grow absolute z-50 overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg [-webkit-app-region:no-drag]',
          current ? 'top-full mt-1 max-h-[min(28rem,49dvh)] w-full max-w-96 origin-top' : 'inset-x-2.5 top-[calc(100%-4px)] max-h-[min(28rem,70dvh)] origin-top-right')}>
        {shown !== 'machines' ? <Folders profile={profile} place={shown} back={() => show('machines')} open={pick} /> : <>
          <p className="px-2 pt-1.5 pb-2 font-medium text-muted-foreground text-xs">{title}</p>
          {places.map(place => {
            const selected = !!current && current.id === place.id, { id, name, cwd } = selected ? current : place;
            const Device = id ? ServerIcon : LaptopIcon;
            return <div key={id ?? ''} className="flex items-center rounded-sm hover:bg-accent">
              <button autoFocus={current ? selected : !id} type="button" className={cn(row, 'min-w-0 flex-1')} onClick={() => pick(id)}>
                <Device className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1" title={`${name} · ${cwd}`}><span className="block truncate">{name}</span><span className="block truncate font-mono text-muted-foreground text-xs">{cwd}</span></span>
                {selected && <CheckIcon className="size-3.5 shrink-0" />}
              </button>
              <Button variant="ghost-muted" size="icon-sm" className="me-1 hover:bg-foreground/10" aria-label={`Choose folder on ${name}`} title={`Choose folder on ${name}`} onClick={() => show({ id, name, cwd })}><FolderOpenIcon /></Button>
            </div>;
          })}
          <div className="mt-1.5 border-t pt-1.5"><button type="button" className={row} onClick={onMachines}><Settings2Icon className="size-4 text-muted-foreground" />Manage machines…</button></div>
        </>}
      </div>}
    </div>
  );
}

/** Resolve on the machine, including ~. Only open a path the machine has shown us. */
function Folders({ profile, place, back, open }: { profile: string; place: Place; back: () => void; open: OpenWindow }) {
  const input = useRef<HTMLInputElement>(null);
  const [typed, type] = useState(place.cwd);
  const [view, setView] = useState<Result<'remoteFolders'> | { error: string }>();
  const visit = async (cwd: string) => {
    input.current?.focus();
    type(cwd); setView(undefined);
    const result = await app.remoteFolders({ profile, machine: place.id, cwd });
    setView(result);
    if ('cwd' in result) type(result.cwd);
  };
  useEffect(() => { void visit(typed); }, []);
  const listing = view && 'cwd' in view ? view : undefined;
  const submit = () => {
    if (!typed || !view) return;
    if (typed === listing?.cwd) open(place.id, typed); else void visit(typed);
  };
  return <>
    <div className="flex items-center gap-1 p-1 text-sm font-medium"><Button size="icon-xs" variant="ghost-muted" aria-label="Back to machines" onClick={back}><ArrowLeftIcon /></Button>
      <span className="truncate">Folder on {place.name}</span></div>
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
      <Button size="xs" disabled={typed !== listing?.cwd} onClick={() => open(place.id, typed)}>Open here</Button>
    </div>
  </>;
}
