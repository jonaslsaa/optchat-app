import { ArrowUpIcon, CornerUpRightIcon, ImageIcon, ListPlusIcon, PencilIcon, XIcon } from 'lucide-react';
import { useContext, useState, type Ref } from 'react';
import type { WindowState } from '../protocol.ts';
import { CiteGroup } from './Cite.tsx';
import { inlined, previewed, yours } from './cite.ts';
import { label } from './keys.ts';
import { KnownSkills, Skills, Typed } from './Skill.tsx';
import { app } from './store.ts';
import { Button, cn, Kbd } from './ui.tsx';

/** The cite card sits 5px in from the dashed border so its 10px corners follow the bubble's 16px ones. */
const QUEUED_BLEED = '-mx-[7px] first:-mt-[3px] last:-mb-[3px]';

function Actions({ window, id, busy }: { window: WindowState; id: string; busy: boolean }) {
  if (window.queue?.editing === id) return <><PencilIcon className="size-3" />Editing</>;
  if (window.queue?.sending === id) return 'Sending…';
  return <>
    <Button size="xs" variant="ghost-muted" disabled={busy} aria-label="Edit queued message" title="Edit queued message" onClick={() => void app.editQueued(window.id, id)}>
      <ListPlusIcon />{window.queue?.paused ? 'Queued' : window.offline ? 'Queued until reconnect' : 'Queued for after this run'}<PencilIcon className="ms-0.5 size-3" />
    </Button>
    {!window.offline && <Button size="xs" variant="ghost-muted" disabled={busy} title={window.status === 'running' ? 'Steer the agent with this message' : 'Start a run with this message'} onClick={() => void app.queueAction({ window: window.id, action: 'send', id })}>
      <ArrowUpIcon />Send now
    </Button>}
    <Button size="icon-xs" variant="ghost-muted" disabled={busy} aria-label="Remove queued message" title="Remove queued message" onClick={() => void app.queueAction({ window: window.id, action: 'remove', id })}><XIcon /></Button>
  </>;
}

/** Pi already has `messages`, including any native follow-ups (`later`). Only the app's follow-ups have an id and
 * can be changed one by one. The agent panel has no window and only the first kind of message. */
export function Queued({ messages, later = 0, window, resumeSlot }: { messages: readonly string[]; later?: number; window?: WindowState; resumeSlot?: Ref<HTMLSpanElement> }) {
  const [expanded, setExpanded] = useState(!!window?.queue?.editing), known = useContext(KnownSkills);
  const queue = window?.queue, items = queue?.items ?? [], busy = !!(queue?.editing || queue?.sending);
  const count = messages.length + items.length, folds = count > 3, shown = folds && !expanded ? 2 : count;
  return (
    <ol data-no-find aria-label="Messages waiting for the agent" className="flex flex-col items-end gap-2 pb-1">
      {Array.from({ length: shown }, (_, index) => {
        const item = index < messages.length ? undefined : items[index - messages.length], steer = index < messages.length - later;
        const { skills, cites, text } = item ? previewed(yours(item.text), known) : yours(messages[index]);
        const { pieces, above } = inlined(text, skills), images = item?.images;
        const editing = item && queue?.editing === item.id;
        return (
          <li key={item?.id ?? index} className="flex min-w-0 max-w-[80%] flex-col items-end gap-0.5">
            <span className="me-1 flex flex-wrap items-center justify-end gap-1 text-muted-foreground text-xs leading-none">
              {window && item ? <Actions window={window} id={item.id} busy={busy} /> : <>
                {steer ? <><CornerUpRightIcon className="size-3" />Steer · waiting to be read</> : <><ListPlusIcon className="size-3" />Queued for after this run</>}
                {window && !window.offline && !index && !busy && <> · <Kbd>{label('alt+↑')}</Kbd> take back all</>}
              </>}
            </span>
            <div className={cn('flex min-w-0 flex-col gap-1.5 rounded-2xl border border-muted-foreground/40 border-dashed px-3 py-2 text-muted-foreground text-sm [overflow-wrap:anywhere]', editing && 'border-solid bg-accent text-foreground')}>
              <Skills skills={above} />
              {cites.length > 0 && <CiteGroup cites={cites} queued className={QUEUED_BLEED} />}
              {text && <Typed pieces={pieces} className="whitespace-pre-wrap" />}
              {images ? <span className="flex items-center gap-1 text-xs"><ImageIcon className="size-3.5" />{images} {images === 1 ? 'image' : 'images'}</span> : !text && !cites.length && !skills.length && <p>Image</p>}
            </div>
          </li>
        );
      })}
      {folds && <li><Button variant="ghost-muted" size="xs" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer messages' : `Show ${count - shown} more messages`}
      </Button></li>}
      {queue?.paused && <li className="text-end text-muted-foreground text-xs [overflow-wrap:anywhere]">
        <span role="status">Queue paused · {queue.paused}</span><span ref={resumeSlot} />
      </li>}
    </ol>
  );
}
