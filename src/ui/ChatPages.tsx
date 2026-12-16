import { useCallback, useEffect, useImperativeHandle, useMemo, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Part } from './transcript.ts';

// Group by message number so neither prepending history nor streaming at the end moves an existing row
// into another group, losing its open tools, selection or focus. A reply with many tools is still one row.
const SIZE = 8, ESTIMATE = 90;
const pageOf = (part: Part) => Math.floor(part.key / SIZE);
function pages(blocks: readonly Part[]) {
  const groups = new Map<number, Part[]>();
  for (const block of blocks) {
    const page = pageOf(block), rows = groups.get(page);
    if (rows) rows.push(block); else groups.set(page, [block]);
  }
  return [...groups];
}

/** Open a chat at its tail without building the whole log's Markdown and tool trees. Give unseen pages
 * space on the scrollbar and draw them a screen ahead of the reader. Once visited, keep a page until
 * the chat closes: browser selections, expanded tools and the ranges Find highlights all live in it. */
export function ChatPages({ blocks, scroller, ref, children }: { blocks: readonly Part[]; scroller: RefObject<HTMLElement | null>; ref: Ref<{ all: () => void }>; children: (part: Part) => ReactNode }) {
  const groups = useMemo(() => pages(blocks), [blocks]);
  const [tail] = useState(() => pageOf(blocks.at(-SIZE) ?? blocks[0]));
  const [seen, setSeen] = useState<Set<number> | 'all'>(() => new Set());
  const show = useCallback((gaps: HTMLElement[], all = false) => {
    const box = scroller.current;
    if (!box || !all && !gaps.length) return;
    // Measure either side of one commit. Save the old scroll position *before* making a page shorter:
    // the browser itself clamps scrollTop when the end moves up.
    const top = box.scrollTop, end = box.scrollHeight - top - box.clientHeight < 1;
    const frame = box.getBoundingClientRect();
    const above = gaps.filter(gap => gap.getBoundingClientRect().bottom <= frame.top);
    const height = () => above.reduce((sum, page) => sum + page.getBoundingClientRect().height, 0);
    const before = height(), ids = gaps.map(gap => Number(gap.dataset.gap));
    flushSync(() => setSeen(seen => all || seen === 'all' ? 'all' : new Set([...seen, ...ids])));
    if (end) box.scrollTop = box.scrollHeight;
    else if (above.length) box.scrollTop = top + height() - before;
  }, [scroller]);
  // Find and jumps across the chat need the actual text and exact positions, not placeholders.
  const gaps = useCallback(() => [...scroller.current?.querySelectorAll<HTMLElement>('[data-gap]') ?? []], [scroller]);
  useImperativeHandle(ref, () => ({ all: () => show(gaps(), true) }), [show, gaps]);
  // New gaps can only arrive at the start of the chat, never with the tokens of a streaming reply.
  const first = blocks[0].key;
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      const near: HTMLElement[] = [];
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        if (target instanceof HTMLElement && target.dataset.gap) near.push(target);
      }
      show(near);
    }, { root: scroller.current, rootMargin: '800px 0px' });
    for (const gap of gaps()) observer.observe(gap);
    return () => observer.disconnect();
  }, [scroller, gaps, show, first]);
  return groups.map(([id, rows]) => id >= tail || seen === 'all' || seen.has(id)
    ? <div key={id}>{rows.map(children)}</div>
    : <div key={id} data-gap={id} style={{ height: rows.length * ESTIMATE }} />);
}
