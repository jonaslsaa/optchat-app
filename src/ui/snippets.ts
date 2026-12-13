import { closeHistory } from '@tiptap/pm/history';
import type { Node } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { fences } from './code.ts';
import { highlighter, painter } from './highlight.ts';

// A header and colours over ordinary paragraphs. The source (including both fences) stays in the document, so a
// selection across a folded block copies the original, and folding or loading a grammar never touches undo.
const languages = new Map(Object.entries({
  '': 'Plain text', ts: 'TypeScript', tsx: 'TSX', js: 'JavaScript', jsx: 'JSX', python: 'Python', bash: 'Shell',
  json: 'JSON', yaml: 'YAML', html: 'HTML', css: 'CSS', sql: 'SQL', go: 'Go', rust: 'Rust', java: 'Java',
  kotlin: 'Kotlin', swift: 'Swift', c: 'C', cpp: 'C++', csharp: 'C#', ruby: 'Ruby', php: 'PHP', diff: 'Diff', md: 'Markdown',
}));
const aliases = new Map(Object.entries({ typescript: 'ts', javascript: 'js', py: 'python', sh: 'bash', yml: 'yaml', rs: 'rust', markdown: 'md' }));
interface Block {
  start: number; end: number; language: string; tag: number; folded: boolean;
  lines: { at: number; text: string }[];
}
const key = new PluginKey<Block[]>('snippets');
function blocks(doc: Node, previous = new Map<number, boolean>()): Block[] {
  const rows: Block['lines'] = [];
  doc.forEach((node, pos) => rows.push({ at: pos + 1, text: node.textContent }));
  const found: Block[] = [];
  for (const { first, last, mark, closed } of fences(rows.map(row => row.text))) {
    if (!closed) continue;
    const { at: start, text } = rows[first], end = rows[last].at + rows[last].text.length;
    const prefix = text.indexOf(mark) + mark.length, info = text.slice(prefix).trimStart();
    const lines = rows.slice(first + 1, last);
    found.push({ start, end, tag: start + text.length - info.length, language: info.split(/\s/, 1)[0], lines,
      folded: previous.get(start) ?? lines.length > 12 });
  }
  return found;
}

function header({ start, end, language, tag, lines, folded }: Block) {
  const count = lines.length;
  return Decoration.widget(folded ? end : start, view => {
    const bar = document.createElement('span'), select = document.createElement('select'), toggle = document.createElement('button');
    bar.className = 'snippet-bar';
    bar.dataset.text = '';
    select.onkeydown = event => event.stopPropagation();
    select.setAttribute('aria-label', 'Code language');
    const selected = aliases.get(language) ?? language;
    if (!languages.has(selected)) select.add(new Option(language, language));
    for (const [value, name] of languages) select.add(new Option(name, value));
    select.value = selected;
    select.onchange = () => {
      const tr = closeHistory(view.state.tr).insertText(select.value, tag, tag + language.length);
      view.dispatch(tr);
      view.focus();
    };
    toggle.type = 'button';
    toggle.setAttribute('aria-label', folded ? 'Expand code' : 'Collapse code');
    toggle.setAttribute('aria-expanded', String(!folded));
    toggle.textContent = `${count} ${count === 1 ? 'line' : 'lines'}`;
    toggle.onclick = () => {
      const tr = view.state.tr.setMeta(key, start);
      if (!tr.selection.empty || (!folded && tr.selection.head >= start && tr.selection.head < end)) tr.setSelection(TextSelection.create(tr.doc, end));
      view.dispatch(tr);
      view.focus();
    };
    const label = document.createElement('span');
    label.append(select);
    bar.append(label, toggle);
    return bar;
  }, { side: -1, key: JSON.stringify([start, end, tag, language, count, folded]), stopEvent: () => true });
}

async function colours({ lines, language }: Block) {
  const lang = language.toLowerCase(), core = await highlighter(lang);
  const spans: Decoration[] = [];
  if (!core) return spans;
  try {
    const painted = painter(core, lang)(lines.map(line => line.text).join('\n') + '\n');
    for (const [i, { at }] of lines.entries()) {
      let pos = at;
      for (const token of painted[i]) {
        if (token.color && token.text) spans.push(Decoration.inline(pos, pos + token.text.length, { style: `color:${token.color}` }));
        pos += token.text.length;
      }
    }
  } catch { return []; } // No highlighting for a grammar Shiki couldn't run.
  return spans;
}

/** At the very end of a card typing should continue below it, not break its closing fence. */
export function afterCard(state: EditorState) {
  return state.selection.empty && key.getState(state)?.some(block => block.end === state.selection.head);
}

/** VS Code and Cursor put the source language on the clipboard. At a blank line outside code, paste a multiline
 * selection as Markdown. Never try to guess the language of arbitrary clipboard text, including logs and prose. */
export function pasteText(state: EditorState, text: string, metadata: string) {
  const { $from, empty } = state.selection;
  const below = afterCard(state), before = below ? '\n' : '';
  if (!metadata || !empty || (!below && $from.parent.content.size) || !text.trimEnd().includes('\n')) return before + text;
  let data: unknown;
  try { data = JSON.parse(metadata); } catch { return before + text; }
  if (!data || typeof data !== 'object' || !('mode' in data) || typeof data.mode !== 'string') return before + text;
  const language = aliases.get(data.mode) ?? data.mode;
  if (!language || language === 'md' || !languages.has(language)) return before + text;
  const lines: string[] = [];
  state.doc.forEach(node => lines.push(node.textContent));
  const at = $from.index(0);
  for (const { first, last } of fences(lines)) if (first < at && at <= last) return before + text;
  let mark = '```';
  for (const run of text.matchAll(/`{3,}/g)) if (run[0].length >= mark.length) mark = run[0] + '`';
  return `${before}${mark}${language}\n${text}${text.endsWith('\n') ? '' : '\n'}${mark}`;
}

/** Only complete fences get a card. Moving into a folded one opens it, and into a fence shows the marker for editing. */
export function snippets() {
  const paint = new WeakMap<Block, Decoration[]>();
  return new Plugin<Block[]>({
    key,
    state: {
      init: (_, state) => blocks(state.doc),
      apply(tr, before) {
        const toggle: number | undefined = tr.getMeta(key);
        if (!tr.docChanged && !tr.selectionSet && toggle === undefined) return before;
        const next = tr.docChanged ? blocks(tr.doc, new Map(before.map(b => [tr.mapping.map(b.start), b.folded]))) : before;
        const { head, empty } = tr.selection;
        const changed = next.map(block => {
          if (block.start === toggle) return { ...block, folded: !block.folded };
          if (block.folded && empty && head >= block.start && head < block.end) return { ...block, folded: false };
          return block;
        });
        return changed.some((block, i) => block !== next[i]) ? changed : next;
      },
    },
    props: {
      handleTextInput(view, from, to, text) {
        if (from !== to || !afterCard(view.state)) return false;
        view.dispatch(view.state.tr.split(from).insertText(text, from + 2).scrollIntoView());
        return true;
      },
      decorations(state) {
        const decorations: Decoration[] = [], { head, empty } = state.selection;
        for (const block of key.getState(state)!) {
          const { start, end, folded, lines } = block;
          const openEnd = (lines[0]?.at ?? state.doc.resolve(end).start()) - 2, close = state.doc.resolve(end).start();
          const row = (from: number, to: number, name: string) => Decoration.node(from - 1, to + 1, { class: name, spellcheck: 'false' });
          decorations.push(header(block), ...paint.get(block) ?? []);
          if (folded) {
            decorations.push(row(start, openEnd, 'hidden'), row(close, end, 'snippet folded'), Decoration.inline(close, end, { class: 'hidden' }));
          } else {
            decorations.push(row(start, openEnd, 'snippet opening'));
            if (!empty || head < start || head > openEnd) decorations.push(Decoration.inline(start, openEnd, { class: 'hidden' }));
            decorations.push(row(close, end, empty && head >= close && head < end ? 'snippet' : 'snippet-end'));
          }
          for (const { at, text } of lines) decorations.push(row(at, at + text.length, folded ? 'hidden' : 'snippet body'));
        }
        return DecorationSet.create(state.doc, decorations);
      },
    },
    view(view) {
      let current: Block[] | undefined;
      const update = () => {
        const list = key.getState(view.state)!;
        if (list === current) return;
        current = list;
        const missing = list.filter(block => !block.folded && block.language && !paint.has(block));
        if (!missing.length) return;
        void Promise.all(missing.map(async block => paint.set(block, await colours(block)))).then(() => {
          if (current === list && !view.isDestroyed) view.dispatch(view.state.tr);
        });
      };
      update();
      return { update };
    },
  });
}
