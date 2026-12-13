import { Extension, Node, type JSONContent } from '@tiptap/core';
import { Fragment, Slice, type Node as PmNode } from '@tiptap/pm/model';
import { closeHistory, history, redo, undo, undoDepth } from '@tiptap/pm/history';
import { EditorState, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type ReactNodeViewProps } from '@tiptap/react';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import type { Mention } from '../protocol.ts';
import { offsetAt, parsed, posAt, settled, written, type Chip, type Known, type Lines, type Token, type Typing } from './prompt.ts';
import { pasteText, snippets } from './snippets.ts';
import { matches } from './keys.ts';
import { Reference } from './Reference.tsx';
import { SkillChip } from './Skill.tsx';

/** What the composer asks of the box it is typed in: where the caret is in the message (`selection`), and to put it, or the
 * message, somewhere else. Offsets are the message's, where a chip is the text it stands for. */
export interface PromptBox {
  focus: () => void;
  selection: () => { start: number; end: number };
  /** Puts the caret at `caret`, and the focus in the box. */
  place: (caret: number) => void;
  /** Makes the message `text`, with the caret at `caret`: a pick from a list, which can be undone, and which is a chip at
   * once. A folder stays text under the caret to let you keep browsing. */
  replace: (text: string, caret: number, mention?: Mention) => void;
  /** Puts chips where the caret is, a space between them and the words beside them, and the caret after them. */
  insert: (chips: readonly Chip[]) => void;
}

const chipOf = (node: PmNode): Chip | undefined => {
  const { name, path, quoted, href, run } = node.attrs;
  if ((node.type.name === 'window' || node.type.name === 'agent') && typeof run === 'string') return { kind: node.type.name, run };
  if (node.type.name === 'link' && typeof href === 'string') return { kind: 'link', href };
  if (node.type.name === 'skill' && typeof name === 'string') return { kind: 'skill', name };
  if (node.type.name === 'file' && typeof path === 'string') return { kind: 'file', path, ...quoted === true && { quoted } };
};
const chipText = (node: PmNode) => { const chip = chipOf(node); return chip ? written(chip) : ''; };
/** The text of a piece of the document, chips as what they stand for: the message, and what is copied. */
const textOf = (content: Fragment) => content.textBetween(0, content.size, '\n', chipText);
const linesOf = (doc: PmNode): Lines => {
  const lines: Token[][] = [];
  doc.forEach(paragraph => { const line: Token[] = []; paragraph.forEach(node => { const chip = chipOf(node); if (node.isText && node.text) line.push(node.text); else if (chip) line.push(chip); }); lines.push(line); });
  return lines;
};
const json = ({ kind, ...attrs }: Chip): JSONContent => ({ type: kind, attrs });
const inline = (line: readonly Token[]): JSONContent[] => line.map(token => typeof token === 'string' ? { type: 'text', text: token } : json(token));
const docOf = (lines: Lines): JSONContent => ({ type: 'doc', content: lines.map(line => ({ type: 'paragraph', content: inline(line) })) });

const Document = Node.create({ name: 'doc', topNode: true, content: 'paragraph+' });
const Paragraph = Node.create({ name: 'paragraph', group: 'block', content: 'inline*', parseHTML: () => [{ tag: 'p' }], renderHTML: () => ['p', 0] });
const Text = Node.create({ name: 'text', group: 'inline' });

/** A chip in the words: one place in the document, deleted, selected and copied whole. */
const chip = (name: Chip['kind'], attribute: string, View: (props: ReactNodeViewProps) => ReactNode) => Node.create({
  name, group: 'inline', inline: true, atom: true, selectable: true, draggable: false,
  addAttributes: () => ({
    [attribute]: { default: '', parseHTML: element => element.getAttribute(`data-${attribute}`), renderHTML: attributes => ({ [`data-${attribute}`]: attributes[attribute] }) },
    ...name === 'file' && { quoted: { default: false, parseHTML: element => element.hasAttribute('data-quoted'), renderHTML: attributes => attributes.quoted ? { 'data-quoted': '' } : {} } },
  }),
  parseHTML: () => [{ tag: `span[data-${name}-chip]` }],
  // Rich editors paste the HTML side of the clipboard, so the atom needs its text there too.
  renderHTML: ({ node, HTMLAttributes }) => ['span', { [`data-${name}-chip`]: '', ...HTMLAttributes }, chipText(node)],
  renderText: ({ node }) => chipText(node),
  addNodeView: () => ReactNodeViewRenderer(View, { as: 'span' }),
});
const CHIP = 'mx-px rounded-sm [.ProseMirror-selectednode>&]:bg-accent [.ProseMirror-selectednode>&]:ring-2 [.ProseMirror-selectednode>&]:ring-ring/50';
const SkillView = ({ node }: ReactNodeViewProps) => {
  const found = chipOf(node);
  return <NodeViewWrapper as="span" contentEditable={false} data-text={found && written(found)}>{found?.kind === 'skill' && <SkillChip skill={{ name: found.name }} className={CHIP} />}</NodeViewWrapper>;
};
const ReferenceView = ({ node }: ReactNodeViewProps) => {
  const found = chipOf(node);
  if (!found || found.kind === 'skill') return null;
  return <NodeViewWrapper as="span" contentEditable={false} data-text={written(found)}><Reference chip={found} editing className={CHIP} /></NodeViewWrapper>;
};
const Agent = chip('agent', 'run', ReferenceView), Window = chip('window', 'run', ReferenceView);
const Skill = chip('skill', 'name', SkillView), File = chip('file', 'path', ReferenceView), Link = chip('link', 'href', ReferenceView);

/** Where you type a message: plain text in lines, where conversations, skills, links and paths are chips (`prompt.ts`). The message is
 * its text (`value`, `onChange`): a chip is that text shown, and copies and sends as it. A message given to it (↑, one sent
 * back, a draft) shows what it names as chips, and starts a new undo; what is typed becomes one once it is typed out (a space
 * after it), and a pick from a list or a paste at once. Chips are conversations, links, known skills and files or folders
 * named, picked or dropped here. Keys go to `onKey` first, which says it took one by `preventDefault`. */
export function Prompt({ value, skills, attributes, className, onChange, onCaret, onKey, onFiles, ref }: {
  value: string; skills: readonly string[]; attributes: Record<string, string | undefined>; className?: string;
  onChange: (text: string, caret: number) => void; onCaret: (caret: number) => void; onKey: (event: KeyboardEvent) => void; onFiles: (files: FileList) => void;
  ref?: Ref<PromptBox>;
}) {
  // The editor is made once: what it calls back reads these, which are always the latest. `picked` are the files picked or
  // dropped here, which need not have extensions, and `held` how what the box holds was last put there: given whole
  // (`undefined`), pasted (`{}`), typed, or by undo or redo, which is how a chip that comes late reads it.
  const latest = useRef({ skills, onChange, onCaret, onKey, onFiles }), picked = useRef(new Set<string>()), held = useRef<Typing | 'typed' | 'history'>(undefined);
  latest.current = { skills, onChange, onCaret, onKey, onFiles };
  const knownNow = (): Known => ({ skills: latest.current.skills, files: [...picked.current] });
  const editor = useEditor({
    extensions: [Document, Paragraph, Text, Skill, File, Link, Agent, Window, Extension.create({
      name: 'lines',
      // A new line with Shift or ⌥ and Enter: Enter alone sends (`onKey`).
      addKeyboardShortcuts() {
        const line = () => this.editor.commands.splitBlock(), view = () => this.editor.view;
        return { 'Shift-Enter': line, 'Alt-Enter': line, 'Mod-z': () => undo(view().state, view().dispatch), 'Shift-Mod-z': () => redo(view().state, view().dispatch), 'Mod-y': () => redo(view().state, view().dispatch) };
      },
      addProseMirrorPlugins: () => [history(), snippets(), new Plugin({
        // What was typed or pasted settles (`settled`), in the same step of undo: but not what undo or redo brings back, which is
        // as it was, nor what the box was given.
        appendTransaction: (transactions, _, state) => {
          if (!transactions.some(transaction => transaction.docChanged && !transaction.getMeta('given')) || transactions.some(transaction => transaction.getMeta('history$'))) return;
          return settling(state, knownNow(), transactions.some(transaction => transaction.getMeta('paste')) ? {} : { caret: caretOf(state) });
        },
      })],
    })],
    content: docOf(parsed(value, knownNow())),
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', spellcheck: 'true', class: className ?? '' },
      handleKeyDown: (_, event) => { latest.current.onKey(event); return event.defaultPrevented; },
      // The editor takes Esc and ⌘B for itself (to keep the browser from doing anything with them), and they are the page's: Esc
      // closes a list or stops the run, and ⌘B the sidebar.
      handleDOMEvents: { keydown: (_, event) => event.key === 'Escape' || matches(event, 'mod+b') },
      // A file that was copied is attached, and its name, which Finder copies with it, is not typed. Copied cells are text, a
      // table and a picture of them: there the text is what is pasted. Text is pasted as text, and what it names becomes chips
      // where it lands (in code, none).
      handlePaste: (view, event) => {
        const data = event.clipboardData;
        if (!data) return false;
        if (data.files.length && !(data.types.includes('text/plain') && data.types.includes('text/html'))) { latest.current.onFiles(data.files); return true; }
        const text = data.getData('text/plain');
        if (!text) return false;
        const pasted = pasteText(view.state, text.replace(/\r\n?/g, '\n'), data.getData('vscode-editor-data'));
        const paragraphs = pasted.split('\n').map(line => view.state.schema.node('paragraph', null, line ? view.state.schema.text(line) : undefined));
        view.dispatch(closeHistory(view.state.tr).replaceSelection(new Slice(Fragment.fromArray(paragraphs), 1, 1)).setMeta('paste', true).scrollIntoView());
        return true;
      },
      // Files dropped on the words are the composer's (`onFiles`, by its drop), as files dropped beside them are.
      handleDrop: (_, event) => !!event.dataTransfer?.files.length,
      clipboardTextSerializer: slice => textOf(slice.content),
    },
    onUpdate: ({ editor, transaction }) => {
      if (transaction.getMeta('given')) return;
      held.current = transaction.getMeta('history$') ? 'history' : transaction.getMeta('paste') ? {} : 'typed';
      latest.current.onChange(textOf(editor.state.doc.content), menuCaret(editor.state));
    },
    onSelectionUpdate: ({ editor }) => latest.current.onCaret(menuCaret(editor.state)),
  }, []);
  // A message given from outside (↑, one taken back, sent, a draft): what it names are chips, the caret is at its end, and
  // undo starts again from it: what was there before (a message just sent) is not undone back into the box.
  useLayoutEffect(() => {
    const { state } = editor;
    if (value === textOf(state.doc.content)) return;
    const doc = state.schema.nodeFromJSON(docOf(parsed(value, knownNow())));
    editor.view.updateState(EditorState.create({ doc, plugins: state.plugins, selection: TextSelection.atEnd(doc) }));
    editor.view.dispatch(editor.state.tr.scrollIntoView());
    held.current = undefined;
    latest.current.onCaret(menuCaret(editor.state));
  }, [value, editor]);
  // A skill Pi lists now is a chip where it was named: all of them in a message as it
  // was given or pasted, and else not the one being typed. The chip is part of the last step of undo, which takes it back with
  // the words it was made of (a chip of words from two steps cannot be undone apart); with nothing to undo, it is no step. After
  // an undo or a redo it waits for the next edit, which settles it: a step then would drop what redo holds, or be one of its own.
  useEffect(() => {
    if (held.current === 'history') return;
    const transaction = settling(editor.state, knownNow(), held.current === 'typed' ? { caret: caretOf(editor.state) } : held.current);
    if (!transaction) return;
    // `appendedTransaction` is how the history is told a step belongs to the one before it.
    editor.view.dispatch(undoDepth(editor.state) ? transaction.setMeta('appendedTransaction', transaction).setMeta('given', true) : transaction.setMeta('addToHistory', false).setMeta('given', true));
  }, [skills, editor]);
  // What the lists over the box say of it (which one, and which row), and what it is called.
  useLayoutEffect(() => {
    const dom = editor.view.dom;
    for (const [name, value] of Object.entries(attributes)) { if (value === undefined) dom.removeAttribute(name); else dom.setAttribute(name, value); }
  });
  useImperativeHandle(ref, () => {
    const at = (caret: number, state = editor.state) => TextSelection.create(state.doc, Math.min(posAt(linesOf(state.doc), caret), state.doc.content.size - 1));
    return {
      focus: () => editor.view.focus(),
      selection: () => { const { from, to } = editor.state.selection, lines = linesOf(editor.state.doc); return { start: offsetAt(lines, from), end: offsetAt(lines, to) }; },
      place: caret => { editor.view.dispatch(editor.state.tr.setSelection(at(caret)).scrollIntoView()); editor.view.focus(); },
      replace: (text, caret, mention) => {
        if (mention && !mention.dir) picked.current.add(mention.path);
        const { state } = editor, lines = parsed(text, knownNow(), mention?.dir ? { caret } : {}), doc = state.schema.nodeFromJSON(docOf(lines));
        const transaction = closeHistory(state.tr).replaceWith(0, state.doc.content.size, doc.content);
        editor.view.dispatch(transaction.setSelection(TextSelection.create(transaction.doc, posAt(lines, caret))).scrollIntoView());
        editor.view.focus();
      },
      insert: chips => {
        for (const one of chips) if (one.kind === 'file') picked.current.add(one.path);
        const { state } = editor, { $from, $to } = state.selection, before = $from.nodeBefore, after = $to.nodeAfter;
        const spaced = (node: PmNode | null | undefined, edge: (text: string) => boolean) => !node || node.isText && edge(node.text ?? '');
        const nodes = chips.flatMap((one, k) => [...k ? [state.schema.text(' ')] : [], state.schema.nodeFromJSON(json(one))]);
        if (!spaced(before, text => /\s$/.test(text))) nodes.unshift(state.schema.text(' '));
        if (!spaced(after, text => /^\s/.test(text)) || !after) nodes.push(state.schema.text(' '));
        const transaction = closeHistory(state.tr).replaceWith($from.pos, $to.pos, nodes);
        editor.view.dispatch(transaction.setSelection(TextSelection.near(transaction.doc.resolve(transaction.mapping.map($to.pos)), -1)).scrollIntoView());
        editor.view.focus();
      },
    };
  }, [editor]);
  return <EditorContent editor={editor} />;
}

/** Where the caret is in the message. */
const caretOf = (state: EditorState) => offsetAt(linesOf(state.doc), state.selection.head);
/** A pasted chip under the caret is complete. Don't offer to finish it (Enter should send, not pick a child of a folder). */
const menuCaret = (state: EditorState) => !state.selection.empty || state.selection.$head.nodeBefore?.type.name === 'file' ? 0 : caretOf(state);
/** The step that settles the message (`settled`), if it changes anything: each chip made or taken back is a step of its own,
 * so what undo holds of what was typed around it still finds its place. */
function settling(state: EditorState, known: Known, typing?: Typing): Transaction | undefined {
  const lines = linesOf(state.doc), { words, chips } = settled(lines, known, typing);
  if (!words.length && !chips.length) return;
  const transaction = state.tr, changes = [...words.map(found => ({ ...found, chipped: false })), ...chips.map(found => ({ ...found, chipped: true }))];
  // From the end back, so where each is in the document is still where it was.
  for (const { from, to, chip, chipped } of changes.toSorted((a, b) => b.from - a.from)) {
    const at = posAt(lines, from);
    if (chipped) transaction.replaceWith(at, posAt(lines, to), state.schema.nodeFromJSON(json(chip)));
    else transaction.replaceWith(at, at + 1, state.schema.text(written(chip)));
  }
  return transaction;
}
