import { DownloadIcon, RefreshCwIcon, RotateCwIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Diagnostics } from './Diagnostics.tsx';
import { setupDiagnostic } from './diagnostics.ts';
import { useOverlay } from './keys.ts';
import { app, type State } from './store.ts';
import { Button, cn, Spinner } from './ui.tsx';
import { summary, updates, type Line } from './updates.ts';

// The ring a download fills, around the button: a circle whose line is as long as the part that is there.
const RADIUS = 14, AROUND = 2 * Math.PI * RADIUS;
const MARK = 'absolute top-0.5 right-0.5 size-1.5 rounded-full';

/** The icon of a button that looks for something, turning while it looks. A look is over in a moment: the turn it started is
 * finished, so the icon never jumps back. It is only there while the button has nothing else to show, so a turn is never
 * left over from a look that went on to a download. */
function Refresh({ looking }: { looking: boolean }) {
  const [turning, setTurning] = useState(false);
  useEffect(() => { if (looking) setTurning(true); }, [looking]);
  return <RefreshCwIcon className={cn(turning && 'motion-safe:animate-spin')} onAnimationIteration={() => { if (!looking) setTurning(false); }} />;
}

/** What a line's button does: it installs or updates Pi or pi-optchat, or hands the app's own update to the app, which asks
 * whether to restart into one that is ready, or opens the page of one you download yourself. */
function Act({ line: { action, name }, disabled, does }: { line: Line; disabled: boolean; does: (act: () => Promise<unknown>) => void }) {
  if (!action) return null;
  const label = action.kind === 'install' ? action.label : action.kind === 'restart' ? 'Restart' : 'Download';
  return <Button variant="outline" size="xs" disabled={disabled} aria-label={`${label} ${name}`} onClick={() => does(() => action.kind === 'install' ? app.install(action.what) : app.update())}>{label}</Button>;
}
/** The gap the popover keeps from the window's edges. */
const EDGE = 8;

/** The update button, at the sidebar's foot (or in the top row while the sidebar is closed, `below`, with its popover under
 * it): a small round one that shows what is going on with the app's own updates and with Pi's and pi-optchat's, and has a
 * mark when something is for you: an update (blue), or one that failed (amber). It turns while the app looks or installs,
 * and fills a ring while it downloads. A click opens what it is about: a line for each (`updates.ts`), with its own Update,
 * Update all where there are two (Pi and pi-optchat first, the app's own last, as it restarts; it stays, held, while they
 * install), and Check for updates. Pi and pi-optchat are updated only when you ask. The icons, the ring and the popover
 * are T3 Code's sidebar update button (MIT, see THIRD_PARTY_NOTICES.md). */
export function UpdateButton({ state, below = false, className, onOpen }: { state: State; onOpen?: () => void; below?: boolean; className?: string }) {
  const all = updates(state), { update } = state, text = summary(all), [open, setOpen] = useState(false), [checking, setChecking] = useState(false);
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), popover = useRef<HTMLDivElement>(null);
  // A click on an Update waits for the server's answer, by which the install is under way: a second one meanwhile is not sent.
  const [sending, setSending] = useState(false), does = (act: () => Promise<unknown>) => { setSending(true); void act().finally(() => setSending(false)); };
  // Esc closes it, and nothing else (a run in the chat goes on), and so does a click anywhere else (`useOverlay`).
  useOverlay(open, () => setOpen(false), box, button);
  useEffect(() => { if (open) popover.current?.focus(); }, [open]);
  // Held inside the window: on a narrow page, the button in the top row is too far right for it to open from its left edge.
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!open || !box.current || !popover.current) return;
    const { left } = box.current.getBoundingClientRect(), room = document.documentElement.clientWidth - EDGE - popover.current.offsetWidth;
    setShift(Math.max(EDGE, Math.min(left, room)) - left);
  }, [open]);
  const check = () => { setChecking(true); void app.checkUpdates().finally(() => setChecking(false)); };
  const held = all.installing || sending;
  const looking = update?.state === 'looking' || all.installing || checking, downloading = update?.state === 'downloading' ? update : undefined;
  return (
    <div ref={box} className={cn('relative', className)}>
      <Button ref={button} variant="ghost-muted" size="icon-sm" aria-label={text} title={open ? undefined : text} aria-expanded={open} aria-haspopup="dialog" data-update={update?.state ?? 'none'} data-updates={all.available}
        className={cn('rounded-full', open && 'bg-accent text-foreground', all.available > 0 && 'text-foreground')}
        // The second click of a double click does not close what the first opened.
        onClick={event => { if (event.detail < 2) setOpen(!open); }}>
        {downloading ? (
          <>
            <svg aria-hidden="true" viewBox="0 0 32 32" className="enter pointer-events-none absolute -inset-px size-7 -rotate-90">
              <circle cx="16" cy="16" r={RADIUS} fill="none" strokeWidth="1.5" className="stroke-current/20" />
              <circle cx="16" cy="16" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray={AROUND} strokeDashoffset={AROUND * (1 - downloading.percent / 100)}
                className="transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none" />
            </svg>
            <DownloadIcon className="enter size-3.5" />
          </>
        ) : !looking && update?.state === 'ready' ? <RotateCwIcon className="enter" />
          : !looking && all.available ? <DownloadIcon className="enter" />
          : <Refresh looking={looking} />}
        {all.failed ? <span className={cn(MARK, 'enter bg-warning')} />
          : all.available > 0 && <span className={cn(MARK, 'enter bg-sky-500 dark:bg-sky-300/80')} />}
      </Button>
      {open && (
        <div ref={popover} role="dialog" aria-label="Updates" tabIndex={-1} style={{ left: shift }}
          className={cn('enter enter-grow absolute z-50 w-[min(19rem,calc(100vw-1.5rem))] rounded-lg border bg-popover text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]',
            below ? 'top-full mt-2 origin-top-left' : 'bottom-full mb-2 origin-bottom-left')}>
          <p className="px-3 pt-2.5 pb-1 font-medium text-sm">Updates</p>
          <ul className="px-1.5">
            {all.lines.map(line => (
              <li key={line.name} className="flex items-start gap-2 rounded-md px-1.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline gap-2 text-sm"><span className="font-medium">{line.name}</span><span className="min-w-0 truncate text-muted-foreground text-xs tabular-nums">{line.says}</span></p>
                  {line.percent !== undefined && <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-foreground/60 transition-[width] duration-300" style={{ width: `${line.percent}%` }} /></span>}
                  {line.note && <p className={cn('mt-0.5 line-clamp-3 break-words text-xs', line.failed ? 'text-error-foreground' : 'text-muted-foreground')}>{line.note}</p>}
                  {line.failed && line.name !== 'OptChat' && state.setup?.job && <Diagnostics snapshot={setupDiagnostic(state.setup, state.setup.job)} onOpen={() => { setOpen(false); onOpen?.(); }} />}
                </div>
                {line.busy ? <Spinner className="mt-0.5 text-muted-foreground" /> : <Act line={line} disabled={held} does={does} />}
              </li>
            ))}
            {!all.lines.length && <li className="px-1.5 py-2 text-muted-foreground text-xs">Not known yet.</li>}
          </ul>
          <div className="mt-1 flex items-center gap-2 border-t px-1.5 py-1.5">
            <Button variant="ghost-muted" size="xs" disabled={looking} onClick={check}>{checking ? <Spinner className="size-3" /> : <RefreshCwIcon />}Check for updates</Button>
            <span className="flex-1" />
            {all.all > 1 && <Button size="xs" disabled={held} onClick={() => does(() => app.updateAll())}>Update all</Button>}
          </div>
        </div>
      )}
    </div>
  );
}
