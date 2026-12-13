import { ArrowUpRightIcon, CircleDotIcon, FileIcon, FolderIcon, GitCommitHorizontalIcon, GitPullRequestIcon, GlobeIcon, MessageSquareIcon, PenToolIcon } from 'lucide-react';
import { isMac } from './keys.ts';
import { linkLabel } from './links.ts';
import { written, type Chip } from './prompt.ts';
import { cn } from './ui.tsx';

const icons = { pull: GitPullRequestIcon, issues: CircleDotIcon, commit: GitCommitHorizontalIcon, message: MessageSquareIcon, design: PenToolIcon, web: GlobeIcon };
const glyph = 'me-[0.2em] inline size-[1em] align-[-0.14em]';
/** A reference looks the same in a draft and once sent. A plain click in the editor belongs to the editor. */
export function Reference({ chip, editing = false, className }: { chip: Exclude<Chip, { kind: 'skill' }>; editing?: boolean; className?: string }) {
  const look = cn('inline-block max-w-[min(18rem,60vw)] truncate align-bottom font-medium text-file-ink select-all', className);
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
