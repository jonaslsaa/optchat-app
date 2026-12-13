/** The address is the source of the label, not a request to the site. Keep the original spelling for Pi and the clipboard. */
export function linkLabel(href: string) {
  let url: URL;
  try { url = new URL(href); } catch { return; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
  const { host, pathname } = url;
  if (host === 'github.com') {
    const [, repo, kind, id] = /^\/[\w.-]+\/([\w.-]+)\/(pull|issues|commit)\/([\da-f]+)(?:\/|$)/i.exec(pathname) ?? [];
    if (kind === 'commit' && id.length >= 7) return { icon: 'commit', text: `${repo} ${id.slice(0, 7)}` } as const;
    if ((kind === 'pull' || kind === 'issues') && /^\d+$/.test(id)) return { icon: kind, text: `${repo} #${id}` } as const;
  }
  if (host.endsWith('.slack.com') && /^\/archives\/\w+\/p\d+\/?$/.test(pathname)) return { icon: 'message', text: 'Slack message' } as const;
  if (host === 'www.figma.com' || host === 'figma.com') {
    const [, slug] = /^\/(?:design|file|proto|board|slides)\/[^/]+\/([^/]+)/.exec(pathname) ?? [];
    if (slug) {
      try { return { icon: 'design', text: `Figma · ${decodeURIComponent(slug).replaceAll('-', ' ')}` } as const; }
      catch { /* A malformed escape in the title: show the host instead. */ }
    }
  }
  return { icon: 'web', text: host } as const;
}

/** Bare web links, not Markdown targets. Keep balanced parentheses (Wikipedia, for instance), not surrounding punctuation. */
export function* linksIn(text: string, caret?: number) {
  for (const match of text.matchAll(/(?<=^|\s|\()https?:\/\/[^\s<>"`]+/gi)) {
    const from = match.index, raw = match[0];
    if (caret !== undefined && from < caret && caret <= from + raw.length) continue;
    if (from >= 2 && text.startsWith('](', from - 2)) continue;
    let href = raw.replace(/[.,;:!?]+$/, '');
    const extra = href.split(')').length - href.split('(').length;
    if (extra > 0) href = href.replace(/\)+$/, tail => tail.slice(extra));
    if (linkLabel(href)) yield { from, to: from + href.length, chip: { kind: 'link', href } as const };
  }
}
