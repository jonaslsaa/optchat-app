import { CheckIcon, ChevronDownIcon, MessageSquareIcon, MessagesSquareIcon, ServerIcon, SquarePenIcon, WifiOffIcon, XIcon } from 'lucide-react';
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { ROW_EVENT } from '../menu.ts';
import type { Handing, WindowState } from '../protocol.ts';
import { canComplete } from '../window.ts';
import { dragRun } from './drop.ts';
import { Art } from './Art.tsx';
import { Complete } from './Complete.tsx';
import { label, NEW_WINDOW_SHORTCUT, useHeld, useOverlay } from './keys.ts';
import { Rename } from './Rename.tsx';
import { isObject } from './transcript.ts';
import { app, automaticTitle, called, machineName, shelf, shelved, title, UNTITLED, type Shelf, type State } from './store.ts';
import { Button, cn, Kbd, Spinner, WindowDot } from './ui.tsx';
import { WindowPicker } from './WindowPicker.tsx';
import { UpdateButton } from './Update.tsx';

const MIN = 208;
const resized = (changed: () => void) => { addEventListener('resize', changed); return () => removeEventListener('resize', changed); };

/** Preview locally so dragging doesn't redraw the chat or save every intermediate width. Below the minimum,
 * slide the sidebar off the left edge. Releasing it more than halfway out hides it without replacing the saved width. */
export function SidebarFrame({ ref, wide, panel, width, children }: { ref: Ref<HTMLDivElement>; wide: boolean; panel: boolean; width: number; children: ReactNode }) {
  const [drag, setDrag] = useState<number>();
  const offset = useRef(0);
  const viewport = useSyncExternalStore(resized, () => innerWidth);
  if (!wide) return <div ref={ref} className="enter enter-from-left fixed inset-y-0 left-0 z-40 w-(--sidebar-width) shadow-xl">{children}</div>;
  // Leave 640px for chat, or 352px alongside the 416px panel, without squeezing the default sidebar.
  const max = Math.min(420, Math.max(256, viewport - (panel ? 768 : 640)));
  const clamp = (value: number) => Math.max(MIN, Math.min(max, value));
  const size = clamp(drag ?? width);
  const position = (x: number) => Math.max(0, Math.round(x + offset.current));
  return (
    <div ref={ref} className="relative shrink-0" style={{ width: size, marginLeft: Math.min(0, (drag ?? size) - MIN) }}>
      {children}
      <div role="separator" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin={MIN} aria-valuemax={max} aria-valuenow={size} tabIndex={0}
        className="absolute inset-y-0 -right-1 z-10 w-2 touch-none cursor-col-resize select-none outline-none [-webkit-app-region:no-drag] after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 hover:after:bg-primary/50 focus-visible:after:bg-primary active:after:bg-primary"
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          offset.current = size - event.clientX;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setDrag(position(event.clientX));
        }}
        onPointerUp={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const end = position(event.clientX);
          if (end < MIN / 2) app.toggleSidebar();
          else if (clamp(end) !== clamp(width)) app.resizeSidebar(clamp(end));
        }}
        onLostPointerCapture={() => setDrag(undefined)}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          app.resizeSidebar(clamp(size + (event.key === 'ArrowLeft' ? -16 : 16)));
        }} />
    </div>
  );
}

/** The profile's windows: its main chat on top, connected windows below, and at the foot the shelves of those being handed to
 * the main chat and those it has (`list`, from `shelved`: the profile's, as ⌥ and a digit pick them too), under a top row as high as the chat's, where a new window is opened, and over the
 * update button. A row shows its ⌥ digit while ⌥ is
 * held. `onPick`: a window was picked or a new one asked for, which is what the sidebar was opened for where it lies over the
 * chat. A double-click on a connected window's name, F2 on its row, or the desktop app's right-click Rename, renames it (`Rename`), and its
 * right-click Remove removes it. The shelves are T3 Code's "Working" and "Settled" ones, and the row and its states are T3 Code's sidebar thread row (MIT, see THIRD_PARTY_NOTICES.md). */
export function Sidebar({ state, profile, list: { top, shelves, rows }, selected, onPick, onMachines }: { state: State; profile: string; list: ReturnType<typeof shelved>; selected: string; onPick: () => void; onMachines: () => void }) {
  const hints = useHeld(event => event.altKey), [renaming, setRenaming] = useState<string>();
  useEffect(() => {
    const asked = ({ detail }: Event & { detail?: unknown }) => {
      if (!isObject(detail) || typeof detail.window !== 'string') return;
      if (detail.action === 'rename') setRenaming(detail.window);
      if (detail.action === 'regenerate') void app.regenerateTitle(detail.window);
      if (detail.action === 'remove') void app.closeWindow(detail.window);
    };
    // Which row a right click was on, for the desktop app's menu to ask (main.ts): the page's own target, whatever it is zoomed to.
    const clicked = ({ target }: MouseEvent) => {
      const marks = target instanceof Element ? target.closest<HTMLElement>('[data-row]')?.dataset : undefined;
      const menu = document.documentElement.dataset;
      if (marks?.row) menu.menuRow = marks.row; else delete menu.menuRow;
      if (marks?.regenerate) menu.menuTitle = marks.regenerate; else delete menu.menuTitle;
    };
    addEventListener(ROW_EVENT, asked); addEventListener('contextmenu', clicked, true);
    return () => { removeEventListener(ROW_EVENT, asked); removeEventListener('contextmenu', clicked, true); delete document.documentElement.dataset.menuRow; delete document.documentElement.dataset.menuTitle; };
  }, []);
  const handing = state.agents[profile]?.handing;
  const row = (window: WindowState) => {
    const active = window.id === selected, name = title(window, state), connected = window.role === 'connected', index = rows.indexOf(window), on = shelf(window, handing);
    const machine = window.machine && machineName(state, window.machine);
    const run = connected && !active && window.agent;
    const started = window.agent && (window.name ? automaticTitle(window, state) : name) !== UNTITLED;
    // Complete while it can be; ✕ for a window that has nothing to hand off and is on no shelf (its Pi stopped or failed). One
    // on a shelf has neither: what is handed off stays, and a right click removes it (or a Pi that never answers Complete).
    // Offline the only action is a confirmed local removal, even for windows on a shelf.
    const clock = window.completionQueued && !window.offline;
    const end = !connected ? undefined : window.offline || window.closeFailed ? 'forget' : canComplete(window) ? 'complete' : on ? undefined : 'close';
    return (
      <li key={window.id} data-row={connected && !window.offline ? window.id : undefined} data-completion={clock ? window.id : undefined} data-regenerate={window.titling ? 'busy' : started ? 'ready' : undefined} className="group/row relative">
        <button type="button" aria-current={active || undefined} onClick={() => { onPick(); app.select(window.id); }}
          draggable={!!run} title={run ? 'Drag into the message to reference this conversation' : undefined}
          onDragStart={event => { if (run) dragRun(event.dataTransfer, profile, { kind: 'window', run }); }}
          aria-keyshortcuts={connected ? 'F2' : undefined} onKeyDown={event => { if (connected && event.key === 'F2') { event.preventDefault(); setRenaming(window.id); } }}
          className={cn('flex h-9 w-full select-none items-center gap-2.5 overflow-hidden rounded-md px-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
            active ? 'bg-sidebar-row-active light:ring-1 light:ring-sidebar-border/70 light:ring-inset' : 'hover:bg-sidebar-row-hover')}>
          {!connected ? <MessagesSquareIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
            : on === 'completing' ? <span title="Handing off to the main chat" className="flex"><Spinner className="size-4 shrink-0 text-sidebar-muted-foreground" /></span>
            : window.completed ? <span title="Completed: handed to the main chat" className="flex"><CheckIcon aria-label="Completed" className="size-4 shrink-0 text-sidebar-muted-foreground" /></span>
            : machine ? <RemoteIcon machine={machine} offline={window.offline} />
            : <MessageSquareIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />}
          {/* The queued clock stays visible. Other actions show on hover or focus, and always where there is no
              pointer to hover with. The title gives it room, so it is cut short before it. */}
          <span onDoubleClick={connected ? () => setRenaming(window.id) : undefined} className={cn('min-w-0 flex-1 truncate text-sm', window.titling && 'opacity-55', active ? 'font-medium text-foreground' : 'text-sidebar-foreground/80', (window.completed || name === UNTITLED) && 'text-sidebar-muted-foreground',
            clock ? 'pe-4' : end && 'group-focus-within/row:pe-4 group-hover/row:pe-4 pointer-coarse:pe-4')}>{name}</span>
          <span className={cn('flex h-6 shrink-0 items-center justify-end gap-1', clock ? 'invisible' : end && 'group-focus-within/row:invisible group-hover/row:invisible pointer-coarse:invisible')}>
            <WindowDot windows={[window]} />{hints && index < 9 && <Kbd className="bg-transparent text-2xs text-sidebar-muted-foreground/70 max-md:hidden">{label(`alt+${index + 1}`)}</Kbd>}
          </span>
        </button>
        {renaming === window.id ? <Rename window={window.id} name={name} done={() => setRenaming(undefined)} className="absolute inset-y-1 right-1.5 left-8" /> : end && (
          <span className={cn('absolute inset-y-0 right-1.5 flex items-center motion-safe:transition-opacity motion-safe:duration-150', !clock && 'invisible opacity-0 group-focus-within/row:visible group-focus-within/row:opacity-100 group-hover/row:visible group-hover/row:opacity-100 pointer-coarse:visible pointer-coarse:opacity-100')}>
            {end === 'complete' ? <Complete window={window} compact onHandOff={active ? onPick : undefined} />
              : end === 'forget' && machine ? <ForgetWindow window={window} name={name} machine={machine} />
              : <Button variant="ghost-muted" size="icon-xs" aria-label="Close window" title="Close window" onClick={() => void app.closeWindow(window.id)}><XIcon /></Button>}
          </span>
        )}
      </li>
    );
  };
  return (
    <nav aria-label="Windows" className="relative flex h-full w-full shrink-0 flex-col border-sidebar-border border-r bg-sidebar text-sidebar-foreground">
      {/* A theme's drawing, under the top row: what is on it is white, since the sky is dark in light and dark alike. */}
      <Art />
      <div className="window-bar window-start max-md:window-corner relative flex h-(--topbar-height) shrink-0 items-center justify-between ps-4.5 pe-2.5">
        <span className="text-sidebar-muted-foreground text-xs art:text-white/75"><b className="font-semibold text-sidebar-foreground art:text-white">Opt</b>Chat</span>
        <div className="flex items-center">
          <Button variant="ghost-muted" size="icon-sm" aria-label="New window" title={`New window (${label(NEW_WINDOW_SHORTCUT)})`} onClick={() => { onPick(); void app.newWindow(profile); }}
            className="art:text-white/80 art:hover:bg-white/15 art:hover:text-white"><SquarePenIcon /></Button>
          <WindowPicker key={selected} state={state} profile={profile} onPick={onPick} onMachines={onMachines} />
        </div>
      </div>
      <ul className="relative flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 pb-2">
        {top.map(row)}
        {/* The first shelf's header takes the room that is left, so the shelves are at the foot. */}
        {shelves.map(({ name, count, open, rows, background }, at) => <Fragment key={name}>
          <li className={cn(at === 0 && 'mt-auto')}><ShelfHeader shelf={name} count={count} open={open} /></li>
          {rows.map(row)}
          {background.map(handoff => <Background key={handoff.id} handoff={handoff} />)}
        </Fragment>)}
      </ul>
      {/* The update button is at the sidebar's foot: Pi's and pi-optchat's updates, and the app's own where it updates itself. */}
      <div className="flex shrink-0 px-2.5 pb-2.5"><UpdateButton state={state} onOpen={onPick} /></div>
    </nav>
  );
}

function RemoteIcon({ machine, offline }: { machine: string; offline?: boolean }) {
  const Icon = offline ? WifiOffIcon : ServerIcon, label = offline ? `${machine} is offline` : `On ${machine}`;
  return <span title={label} className="flex"><Icon aria-label={label} className="size-4 shrink-0 text-sidebar-muted-foreground" /></span>;
}

/** Mounted while offline or after a failed close of a stopped window. A reconnect dismisses the question rather than changing what the button does. */
function ForgetWindow({ window, name, machine }: { window: WindowState; name: string; machine: string }) {
  const box = useRef<HTMLDialogElement>(null), inside = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const [shown, show] = useState(false), close = () => box.current?.close();
  useEffect(() => { if (shown) box.current?.showModal(); }, [shown]);
  useOverlay(shown, close, inside, button);
  return <>
    <Button ref={button} variant="ghost-muted" size="icon-xs" aria-label="Forget window" title="Forget window…" aria-haspopup="dialog"
      onClick={() => show(true)}><XIcon /></Button>
    {shown && <dialog ref={box} aria-label="Forget window" onClose={() => show(false)}
      className="enter enter-grow m-auto w-96 max-w-[calc(100vw-2rem)] rounded-xl border bg-popover p-0 text-popover-foreground shadow-xl outline-none backdrop:enter backdrop:bg-black/20 dark:backdrop:bg-black/60">
      <div ref={inside} className="p-4 text-sm [overflow-wrap:anywhere]">
        <h2 className="font-medium">Forget “{name}”?</h2>
        <p className="mt-1 text-muted-foreground">This removes the window from OptChat. It won’t stop Pi on {machine} or reconnect to this window.</p>
        {window.queue && <p className="mt-2 text-warning-foreground">Remove the queued messages or wait for them to send first.</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost-muted" onClick={close}>Cancel</Button>
          <Button variant="outline" className="text-error-foreground" disabled={!!window.queue} onClick={() => { close(); void app.forgetWindow(window.id); }}>Forget window</Button>
        </div>
      </div>
    </dialog>}
  </>;
}

/** A handoff the main chat's Pi writes in the background, on the Handing off shelf: a window's row as it looks there, but no
 * window to pick, rename or remove, since the app has none of it left after a restart. It goes once the main chat has it. */
function Background({ handoff: { task } }: { handoff: Handing }) {
  return (
    <li title="Handing off to the main chat" className="flex h-9 select-none items-center gap-2.5 overflow-hidden rounded-md px-2.5">
      <Spinner className="size-4 shrink-0 text-sidebar-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-sidebar-muted-foreground text-sm">{called(task) || UNTITLED}</span>
    </li>
  );
}
const SHELF: Record<Shelf, string> = { completing: 'Handing off', completed: 'Completed' };
/** A shelf's header, which opens and closes it, with how many windows are on it: T3 Code's `CollapsibleSectionHeader`. */
function ShelfHeader({ shelf, count, open }: { shelf: Shelf; count: number; open: boolean }) {
  return (
    <button type="button" aria-expanded={open} onClick={() => app.toggleShelf(shelf)}
      className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left font-medium text-sidebar-muted-foreground text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
      <span className="min-w-0 flex-1 truncate">{SHELF[shelf]}</span>
      <span className="font-normal tabular-nums">{count}</span>
      <ChevronDownIcon aria-hidden="true" className={cn('size-3 shrink-0 transition-transform', !open && '-rotate-90')} />
    </button>
  );
}
