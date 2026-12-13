import { ArrowUpRightIcon, BotIcon, CircleDotIcon, FileIcon, FolderIcon, GitCommitHorizontalIcon, GitPullRequestIcon, GlobeIcon, MessageSquareIcon, PenToolIcon } from 'lucide-react';
import { createContext, useContext, useEffect } from 'react';
import type { Agent } from '../protocol.ts';
import { isMac } from './keys.ts';
import { linkLabel } from './links.ts';
import { written, type Chip, type Conversation } from './prompt.ts';
import { agentName, app, title, type State } from './store.ts';
import { cn } from './ui.tsx';

const icons = { pull: GitPullRequestIcon, issues: CircleDotIcon, commit: GitCommitHorizontalIcon, message: MessageSquareIcon, design: PenToolIcon, web: GlobeIcon };
const glyph = 'me-[0.2em] inline size-[1em] align-[-0.14em]';
/** A reference looks the same in a draft and once sent. For web links, a plain click in the editor belongs to the editor. */
export function Reference({ chip, editing = false, className }: { chip: Exclude<Chip, { kind: 'skill' }>; editing?: boolean; className?: string }) {
  const look = cn('inline-block max-w-[min(18rem,60vw)] truncate align-bottom font-medium text-file-ink select-all', className);
  if ('run' in chip) return <ConversationBadge chip={chip} className={look} editing={editing} />;
  if (chip.kind === 'file') {
    const folder = chip.path.endsWith('/'), Icon = folder ? FolderIcon : FileIcon;
    return <span className={look} title={chip.path} data-reference={written(chip)}><Icon aria-hidden className={glyph} />{folder ? chip.path : chip.path.split('/').at(-1)}</span>;
  }
  const label = linkLabel(chip.href);
  if (!label) return chip.href;
  const Icon = icons[label.icon];
  return <a href={chip.href} data-reference={chip.href} title={chip.href} target="_blank" rel="noreferrer" draggable={false}
    tabIndex={editing ? -1 : undefined} className={cn(look, 'hover:underline underline-offset-2', editing && 'cursor-text')}
    onClick={event => { if (editing && !(isMac ? event.metaKey : event.ctrlKey)) event.preventDefault(); }}>
    <Icon aria-hidden className={glyph} />{label.text}<ArrowUpRightIcon aria-hidden className="inline size-[0.86em] align-[-0.06em] opacity-70" />
  </a>;
}

/** A click opens the run in this chat's panel, or the exact conversation still on a sidebar row. */
export const Conversations = createContext<{ profile: string; state: State; agents?: readonly Agent[]; openAgent?: (id: string) => void } | undefined>(undefined);
function ConversationBadge({ chip, editing, className }: { chip: Conversation; editing: boolean; className: string }) {
  const { profile, state, agents, openAgent } = useContext(Conversations) ?? {}, { run, kind } = chip, text = written(chip);
  const window = state?.windows.find(w => w.profile === profile && w.agent === run);
  const name = window && state ? title(window, state) : agentName(agents, run) ?? (profile && state?.refs[profile]?.runs[run]);
  // A saved draft or an older message can name a run no longer in either list. Only ask for its name, not its chat.
  useEffect(() => {
    if (profile && !name && state?.connection === 'open') app.refer(profile, { lines: [], runs: [run] });
  }, [profile, name, run, state?.connection]);
  const Icon = kind === 'window' ? MessageSquareIcon : BotIcon;
  const open = kind === 'window' ? window && (() => app.select(window.id)) : openAgent && (() => openAgent(run));
  return <button type="button" data-reference={text} tabIndex={editing ? -1 : undefined} disabled={!open}
    title={open ? `Open ${name || text}` : `This conversation is no longer open · ${text}`} onClick={open}
    className={cn(className, 'enabled:cursor-pointer enabled:hover:underline underline-offset-2')}>
    <Icon aria-hidden className={glyph} />{name || text}
  </button>;
}

/** A selection from a sent message copies and cites the address, not the shortened label. Only change selections inside
 * one plain-text message; for rich replies and selections across rows the browser knows where the line breaks go. */
export function referenceText(range: Range) {
  const node = range.commonAncestorContainer, parent = node instanceof Element ? node : node.parentElement;
  if (!parent?.closest('[data-typed]')) return;
  const one = parent.closest<HTMLElement>('[data-reference]');
  if (one) return one.dataset.reference;
  const copy = range.cloneContents(), badges = copy.querySelectorAll<HTMLElement>('[data-reference]');
  if (!badges.length) return;
  for (const badge of badges) badge.replaceWith(badge.dataset.reference ?? '');
  return copy.textContent;
}
