import { CheckIcon, ChevronsUpDownIcon, HistoryIcon, PlusIcon, XIcon } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { TAB_EVENT } from '../menu.ts';
import { PROFILE_NAME } from '../protocol.ts';
import { badge } from './badge.ts';
import { BringHistory } from './Import.tsx';
import type { Source } from './imports.ts';
import { useOverlay, walk } from './keys.ts';
import { NameBox } from './Rename.tsx';
import { missing } from './Setup.tsx';
import { app, byName, profileName, slug, type State } from './store.ts';
import { isObject } from './transcript.ts';
import { Button, cn, Spinner, WindowDot } from './ui.tsx';

/** A new profile: the name it is shown by, and its id, which pi-optchat makes it under and says why when it will not (an id
 * that will not do, or one there is already), which is said under the fields. The id follows the name as it is typed
 * (`slug`) until it is typed itself, and again once it is emptied. A name that is the id is no name: the profile is shown
 * by its id. Once made it is opened, beside those that are open. The first profile is named with it, in the setup, and every
 * later one in the New Profile dialog, which has a way out (`onCancel`). `onMade`: the profile is there, and is opened next. */
export function NewProfile({ onMade, onCancel }: { onMade?: (profile: string) => void; onCancel?: () => void }) {
  const [name, setName] = useState(''), [typed, setTyped] = useState(''), [making, setMaking] = useState(false), [refused, setRefused] = useState<string>(), idField = useRef<HTMLInputElement>(null), hint = useId();
  const id = typed || slug(name);
  const make = (event: FormEvent) => {
    event.preventDefault();
    const made = id.trim(), shown = name.trim();
    setMaking(true);
    void app.createProfile(made, shown).then(why => {
      setMaking(false);
      setRefused(why);
      // The button is off while it is asked, and loses the focus with that: an id that was refused is put right in its field.
      if (why !== undefined) return idField.current?.focus();
      onMade?.(made);
      void app.openProfile(made);
    });
  };
  const field = 'h-7 w-full rounded-md border bg-background px-2 text-sm outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <form onSubmit={make} className={cn('mt-3 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2', !onCancel && 'max-w-sm')}>
      <span aria-hidden="true" className="text-muted-foreground text-xs">Name</span>
      <input aria-label="Profile name" value={name} onChange={event => { setName(event.target.value); setRefused(undefined); }} placeholder="Work" maxLength={PROFILE_NAME} className={field} />
      <span aria-hidden="true" className="text-muted-foreground text-xs">ID</span>
      <input ref={idField} aria-label="Profile ID" aria-describedby={hint} value={id} onChange={event => { setTyped(event.target.value); setRefused(undefined); }} placeholder="work" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={64} className={cn(field, 'font-mono text-xs')} />
      <p id={hint} className="col-start-2 -mt-1 text-muted-foreground text-xs">Used on disk and in the terminal. Lowercase letters, digits, hyphens and underscores.</p>
      {refused && <p role="alert" className="enter col-span-2 text-error-foreground text-xs">{refused}</p>}
      <div className={cn('col-span-2 mt-1 flex items-center gap-2', onCancel && 'justify-end')}>
        {onCancel && <Button variant="ghost-muted" onClick={onCancel}>Cancel</Button>}
        <Button type="submit" variant="outline" disabled={making || !id.trim()}>{making ? <Spinner /> : <PlusIcon />}Create profile</Button>
      </div>
    </form>
  );
}
/** New Profile…: another profile's name, in a dialog over the page, and then what history it brings (`BringHistory`): "Start
 * empty", or the Import page on the sources picked (`onImport`); not while the setup lacks something (`missing`), which
 * nothing could be imported with: the dialog closes on the new chat. The first profile is named on the first page, and the dialog
 * opens on its second step (`made`). Esc, Cancel or a press beside it puts it away, and Esc does nothing else (`useOverlay`):
 * on the first step nothing is made, and on the second it starts empty. A run in the chat behind it goes on, as it does while
 * the profile is made and opened behind it. */
export function NewProfileDialog({ state, made: named, onClose, onMade, onImport }: { state: State; made?: string; onClose: (made?: string) => void; onMade: () => void; onImport: (from: Source[]) => void }) {
  const box = useRef<HTMLDialogElement>(null), inside = useRef<HTMLDivElement>(null), close = () => box.current?.close(), [made, setMade] = useState(named);
  // Opened on its second step, the keys are on the way to the Import page, as they are when the first step leads there.
  useEffect(() => { box.current?.showModal(); if (named) box.current?.querySelector<HTMLElement>('[type=submit]')?.focus(); }, []);
  // Closed as a dialog is, which is what gives the focus back to where it was: there is no button of its own to give it to.
  useOverlay(true, close, inside, useRef(null));
  return (
    <dialog ref={box} aria-label={made ? 'Bring your history' : 'New profile'} onClose={() => onClose(made)}
      className={cn('enter enter-grow m-auto max-w-[calc(100vw-2rem)] rounded-xl border bg-popover p-0 text-popover-foreground shadow-xl outline-none backdrop:enter backdrop:bg-black/20 dark:backdrop:bg-black/60', made ? 'w-[32rem]' : 'w-80')}>
      <div ref={inside} className="p-4">
        {named === undefined && <p aria-hidden="true" className="mb-2 flex gap-1">{[0, 1].map(step => <span key={step} className={cn('h-1 w-5 rounded-full', (made ? 1 : 0) >= step ? 'bg-foreground/60' : 'bg-foreground/15')} />)}</p>}
        {made === undefined ? <>
          <h2 className="font-medium text-sm">New profile</h2>
          <p className="mt-1 text-muted-foreground text-xs">Each profile is an ongoing chat with its own memory and instructions.</p>
          <NewProfile onMade={profile => { onMade(); if (missing(state)) onClose(profile); else setMade(profile); }} onCancel={close} />
        </> : <div key="bring" className="enter">
          <h2 className="font-medium text-sm">Bring your history?</h2>
          <BringHistory state={state} profile={made} onEmpty={close} onChoose={from => { onImport(from); close(); }} />
        </div>}
      </div>
    </dialog>
  );
}

/** A button that opens the list of profiles, by the names they are shown by. Picking one opens it, in a tab of its own beside those already open, and under
 * them is where a new one is made (`onNew`). The arrows walk the list, round its ends; Esc closes it and nothing else
 * (`useOverlay`). */
export function ProfilePicker({ state, label, className, children, onNew, onImport }: { state: State; label: string; className?: string; children: ReactNode; onNew: () => void; onImport: () => void }) {
  const [open, setOpen] = useState(false), menu = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null);
  useOverlay(open, () => setOpen(false), menu, opener);
  return (
    <div ref={menu} className="relative shrink-0">
      <button ref={opener} type="button" aria-label={label} title={label} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)} className={className}>{children}</button>
      {open && (
        <ul role="listbox" aria-label="Profiles" onKeyDown={walk} className="enter enter-grow absolute top-full left-0 z-50 mt-1 max-h-80 w-56 origin-top-left scroll-pb-20 overflow-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg">
          {byName(state).map(name => (
            <li key={name} role="option" aria-selected={name === state.profile}>
              <button type="button" autoFocus={name === state.profile} onClick={() => { setOpen(false); void app.openProfile(name); }} className="flex h-8 w-full items-center gap-2 rounded-[3px] px-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
                <span className="min-w-0 flex-1 truncate">{profileName(state, name)}</span>
                {profileName(state, name) !== name && <span className="max-w-[45%] shrink-0 truncate font-mono text-muted-foreground text-xs">{name}</span>}
                {name === state.profile && <CheckIcon className="size-3.5 shrink-0 text-muted-foreground" />}
              </button>
            </li>
          ))}
          {/* Always in sight, under however many profiles the list scrolls through, which keeps a profile with the focus above
              it (`scroll-pb-20`). The focus goes back to the button first,
              which is where it is again once the dialog or the Import page is closed. */}
          <li role="presentation" className="sticky -bottom-1 mt-1 border-t bg-popover py-1">
            <button type="button" onClick={() => { setOpen(false); opener.current?.focus(); onNew(); }} className="flex h-8 w-full items-center gap-2 rounded-[3px] px-2 text-left text-muted-foreground text-sm hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:outline-none">
              <PlusIcon className="size-3.5" />New profile…
            </button>
            {state.profile && (
              <button type="button" title={`Import another tool's history into ${profileName(state, state.profile)}`} onClick={() => { setOpen(false); opener.current?.focus(); onImport(); }} className="flex h-8 w-full items-center gap-2 rounded-[3px] px-2 text-left text-muted-foreground text-sm hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:outline-none">
                <HistoryIcon className="size-3.5" /><span className="min-w-0 truncate">Import history…</span>
              </button>
            )}
          </li>
        </ul>
      )}
    </div>
  );
}
/** A profile's badge: its letters in its colour, on a tint of that, from the name it is shown by. Drawn as T3 Code draws a project's (`ProjectMonogram`): text
 * in an SVG is set on its baseline, so the capitals stand in the tile's middle, which a centred line of text does not give.
 * It is there to tell profiles apart at a glance, and says nothing the name beside it does not. */
export function ProfileBadge({ name }: { name: string }) {
  const { letters, colour } = badge(name);
  return (
    <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center">
      <svg viewBox="0 0 16 16" className={cn('size-full select-none overflow-hidden rounded-[25%] font-mono', colour)} style={{ backgroundColor: 'color-mix(in srgb, currentColor 14%, transparent)' }}>
        <text x="8" y="10.8" textAnchor="middle" fill="currentColor" fontSize="8.25" fontWeight="700" textLength={letters.length === 1 ? 6 : 12} lengthAdjust="spacingAndGlyphs" textRendering="geometricPrecision">{letters}</text>
      </svg>
    </span>
  );
}
/** The one open profile, named in the title bar: with a single profile there is no tab bar, and this is where a second one is opened. */
export function ProfileName({ state, profile, onNew, onImport }: { state: State; profile: string; onNew: () => void; onImport: () => void }) {
  return (
    <ProfilePicker state={state} label="Open a profile" onNew={onNew} onImport={onImport} className="flex h-7 max-w-40 items-center gap-1.5 rounded-md px-1.5 text-muted-foreground text-sm hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      <ProfileBadge name={profileName(state, profile)} /><span className="min-w-0 truncate">{profileName(state, profile)}</span><ChevronsUpDownIcon className="size-3 shrink-0" />
    </ProfilePicker>
  );
}
/** Motion is left out for those who asked for less. */
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** How far a pressed tab goes before it is dragged rather than clicked, in pixels. */
const SLOP = 4;
/** The open profiles, as tabs, and a button to open another. They are shown only once there are two: a profile is something
 * you pick once. The tab in front looks like part of the page under it, and a tab says when a window of its profile is working
 * or has failed, since its windows are out of sight. A tab is dragged along the bar to another place, as a browser's is: it
 * follows the pointer, and takes a neighbour's place once its edge is past the middle of it, which slides into the place it
 * left. The order is the tabs' (`moveTab`), kept with them; a tab pressed and let go where it was is clicked. The desktop app's
 * right-click Rename on a tab opens its name in a box (`NameBox`), whose name is the app's: an empty one, or the id, shows the
 * profile by its id again. */
export function Tabs({ state, onNew, onImport }: { state: State; onNew: () => void; onImport: () => void }) {
  // Where the dragged tab was pressed (`x`), where its place started then (`left`) and where the pointer is now (`at`): a
  // tab that moved is drawn that far from its place, wherever its place is now. One let go after it moved makes a click, which
  // is swallowed (`dropped`).
  const press = useRef<{ tab: string; x: number; left: number; moved: boolean }>(undefined), dropped = useRef(false), [drag, setDrag] = useState<{ tab: string; at: number }>();
  const tabs = useRef(new Map<string, HTMLDivElement>()), places = useRef(new Map<string, number>()), [renaming, setRenaming] = useState<string>();
  useEffect(() => {
    const asked = ({ detail }: Event & { detail?: unknown }) => { if (isObject(detail) && typeof detail.profile === 'string') setRenaming(detail.profile); };
    // Which tab a right click was on, for the desktop app's menu to ask (main.ts), as the sidebar notes its rows.
    const clicked = ({ target }: MouseEvent) => {
      const tab = target instanceof Element ? target.closest<HTMLElement>('[data-tab]')?.dataset.tab : undefined;
      if (tab) document.documentElement.dataset.menuTab = tab; else delete document.documentElement.dataset.menuTab;
    };
    addEventListener(TAB_EVENT, asked); addEventListener('contextmenu', clicked, true);
    return () => { removeEventListener(TAB_EVENT, asked); removeEventListener('contextmenu', clicked, true); delete document.documentElement.dataset.menuTab; };
  }, []);
  // Only while a tab is dragged: the bar is drawn again with every change of the page, and measuring it each time is waste.
  useLayoutEffect(() => {
    if (!drag || !press.current) return;
    for (const [tab, element] of tabs.current) {
      const was = places.current.get(tab), now = element.offsetLeft;
      places.current.set(tab, now);
      if (tab === drag.tab) element.style.transform = `translateX(${drag.at - press.current.x - (now - press.current.left)}px)`;
      // A neighbour the dragged tab took the place of slides into the one it left.
      else if (was !== undefined && was !== now && !still()) element.animate([{ transform: `translateX(${was - now}px)` }, { transform: 'none' }], { duration: 150, easing: 'ease-out' });
    }
  }, [drag, state.tabs]);
  const down = (tab: string, event: PointerEvent<HTMLButtonElement>) => {
    const element = tabs.current.get(tab);
    if (event.button !== 0 || !element) return;
    press.current = { tab, x: event.clientX, left: element.offsetLeft, moved: false };
    dropped.current = false;
    places.current = new Map([...tabs.current].map(([name, at]) => [name, at.offsetLeft]));
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const held = press.current, element = held && tabs.current.get(held.tab);
    if (!held || !element || (!held.moved && Math.abs(event.clientX - held.x) < SLOP)) return;
    held.moved = true;
    const order = app.state.tabs, i = order.indexOf(held.tab), start = held.left + event.clientX - held.x, end = start + element.offsetWidth;
    const middle = (tab: string | undefined) => { const at = tab === undefined ? undefined : tabs.current.get(tab); return at ? at.offsetLeft + at.offsetWidth / 2 : NaN; };
    // Past every neighbour whose middle it crossed, in one move: those further on stay where they are until it passes them.
    let to = i;
    while (end > middle(order[to + 1])) to++;
    if (to === i) while (start < middle(order[to - 1])) to--;
    // At once, so the next move measures the tabs where they are now.
    flushSync(() => {
      app.moveTab(held.tab, to);
      setDrag({ tab: held.tab, at: event.clientX });
    });
  };
  const up = () => {
    const element = drag && tabs.current.get(drag.tab);
    if (element) {
      // It settles into its place from where it was let go.
      const from = element.style.transform;
      element.style.transform = '';
      if (!still()) element.animate([{ transform: from }, { transform: 'none' }], { duration: 150, easing: 'ease-out' });
    }
    dropped.current = press.current?.moved ?? false;
    press.current = undefined;
    setDrag(undefined);
  };
  return (
    <div className="window-bar window-start window-end flex h-10 shrink-0 items-center gap-1 border-b bg-sidebar px-2 in-data-shell:h-(--topbar-height)">
      <div role="tablist" aria-label="Profiles" className="flex min-w-0 items-center gap-1">
        {state.tabs.map(tab => (
          <div key={tab} data-tab={tab} ref={element => { if (element) tabs.current.set(tab, element); else tabs.current.delete(tab); }}
            className={cn('group/tab relative flex h-7 max-w-48 min-w-0 items-center rounded-md border text-sm', tab === renaming && 'min-w-40', tab === state.profile ? 'border-border bg-background text-foreground shadow-xs' : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground', tab === drag?.tab && 'relative z-10 cursor-grabbing bg-background shadow-md')}>
            <button type="button" role="tab" aria-selected={tab === state.profile} onPointerDown={event => down(tab, event)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
              onClick={() => { if (dropped.current) dropped.current = false; else void app.openProfile(tab); }} className="flex min-w-0 select-none items-center gap-1.5 rounded-md py-1 pr-1 pl-2.5 font-medium focus-visible:ring-2 focus-visible:ring-ring">
              <ProfileBadge name={profileName(state, tab)} /><WindowDot windows={state.windows.filter(window => window.profile === tab)} /><span className="min-w-0 truncate">{profileName(state, tab)}</span>
            </button>
            <button type="button" aria-label={`Close ${profileName(state, tab)}`} onClick={() => app.closeTab(tab)} className="mr-1 rounded-sm p-0.5 opacity-0 hover:bg-foreground/10 focus-visible:opacity-100 group-hover/tab:opacity-100"><XIcon className="size-3" /></button>
            {tab === renaming && <NameBox label="Tab name" name={profileName(state, tab)} max={PROFILE_NAME} done={() => setRenaming(undefined)}
              keep={typed => void app.saveSettings({ names: { [tab]: typed.trim() || null } })} className="absolute inset-y-0.5 right-0.5 left-8 font-medium" />}
          </div>
        ))}
      </div>
      <ProfilePicker state={state} label="Open a profile" onNew={onNew} onImport={onImport} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <PlusIcon className="size-4" />
      </ProfilePicker>
    </div>
  );
}
