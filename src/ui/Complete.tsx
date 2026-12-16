import { CheckIcon, Clock3Icon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ROW_EVENT } from '../menu.ts';
import type { WindowState } from '../protocol.ts';
import { app } from './store.ts';
import { isObject } from './transcript.ts';
import { Button, cn } from './ui.tsx';

/** Both the window row and the title bar mark the target for Electron's menu. The title bar also works
 * when the sidebar is closed. A right click alone never changes the queue. */
export function useCompletionMenu() {
  useEffect(() => {
    const menu = document.documentElement.dataset;
    const clicked = ({ target }: MouseEvent) => {
      const id = target instanceof Element && target.closest<HTMLElement>('[data-completion]')?.dataset.completion;
      if (id) menu.menuCompletion = id; else delete menu.menuCompletion;
    };
    const asked = ({ detail }: Event & { detail?: unknown }) => {
      if (isObject(detail) && detail.action === 'cancelCompletion' && typeof detail.window === 'string') void app.complete(detail.window, 'cancel');
    };
    addEventListener(ROW_EVENT, asked); addEventListener('contextmenu', clicked, true);
    return () => { removeEventListener(ROW_EVENT, asked); removeEventListener('contextmenu', clicked, true); delete menu.menuCompletion; };
  }, []);
}

/** The same action in the title bar and the sidebar. Show the clock after clicking, even while the pointer is
 * still on the button. Coming back to it previews the interrupt instead. */
export function Complete({ window, compact, onHandOff }: { window: WindowState; compact?: boolean; onHandOff?: () => void }) {
  const [preview, setPreview] = useState<'pointer' | 'keyboard'>();
  const queued = !!window.completionQueued, running = window.status === 'running', force = queued && !!preview;
  if (!queued && preview) setPreview(undefined);
  // Stack the faces in one grid cell: the longest label sets the width, even mid-transition.
  const face = (label: string, shown: boolean, Icon: typeof CheckIcon) => (
    <span aria-hidden className={cn('col-start-1 row-start-1 inline-flex items-center gap-1.5 motion-safe:transition-[opacity,scale,visibility] motion-safe:ease-out',
      shown ? 'motion-safe:delay-50 motion-safe:duration-100' : 'invisible opacity-0 motion-safe:scale-90 motion-safe:duration-75')}>
      <Icon />{!compact && label}
    </span>
  );
  const title = window.offline ? 'Reconnect to complete this window' : queued ? `Completion queued · Click to stop and complete now · ${globalThis.optchat ? 'Right-click' : 'Shift-click'} to cancel`
    : running ? 'Complete when the agent finishes' : 'Complete: hand this conversation to the main chat';
  return (
    <Button variant={compact ? 'ghost-muted' : 'outline'} size={compact ? 'icon-xs' : 'sm'} disabled={window.offline} title={title}
      aria-label={queued ? 'Queued — Stop now and complete' : 'Complete'}
      className={cn('transition duration-150 ease-out motion-reduce:transition-none',
        queued && !force && 'border-violet-500/20 bg-violet-500/10 text-violet-700 hover:bg-violet-500/15 hover:text-violet-700 dark:bg-violet-400/12 dark:text-violet-300 dark:hover:bg-violet-400/15 dark:hover:text-violet-300',
        force && 'border-destructive/25 bg-destructive/10 text-destructive-foreground hover:bg-destructive/15 hover:text-destructive-foreground dark:bg-destructive/15 dark:hover:bg-destructive/20')}
      onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}
      onFocus={event => { if (queued && event.currentTarget.matches(':focus-visible')) setPreview('keyboard'); }}
      onBlur={() => { if (preview === 'keyboard') setPreview(undefined); }}
      onMouseEnter={() => { if (queued && !preview) setPreview('pointer'); }}
      onMouseLeave={() => { if (preview === 'pointer') setPreview(undefined); }}
      data-completion={!compact && !window.offline && queued ? window.id : undefined}
      onClick={event => {
        if (event.detail > 1) return; // A double-click on Complete is not consent to interrupt.
        if (queued && event.shiftKey) { void app.complete(window.id, 'cancel'); return; }
        if (!running || queued) onHandOff?.();
        void app.complete(window.id, queued ? 'force' : undefined);
      }}>
      <span className="grid place-items-center">
        {face('Complete', !queued, CheckIcon)}
        {face('Queued', queued && !force, Clock3Icon)}
        {face('Stop now', force, CheckIcon)}
      </span>
    </Button>
  );
}
