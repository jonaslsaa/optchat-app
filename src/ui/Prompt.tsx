import { Extension, Node, type JSONContent } from '@tiptap/core';
import { Fragment, Slice, type Node as PmNode } from '@tiptap/pm/model';
import { closeHistory, history, redo, undo } from '@tiptap/pm/history';
import { Plugin, TextSelection, type EditorState } from '@tiptap/pm/state';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type ReactNodeViewProps } from '@tiptap/react';
import { FileIcon, FolderIcon } from 'lucide-react';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import { fresh, offsetAt, parsed, posAt, written, type Chip, type Lines, type Token } from './prompt.ts';
import { matches } from './keys.ts';
import { SkillChip } from './Skill.tsx';
import { cn } from './ui.tsx';

/** What the composer asks of the box it is typed in: where the caret is in the message (`selection`), and to put it, or the
 * message, somewhere else. Offsets are the message's, where a chip is the text it stands for. */
export interface PromptBox {
  focus: () => void;
  selection: () => { start: number; end: number };
  /** Puts the caret at `caret`, and the focus in the box. */
  place: (caret: number) => void;
  /** Makes the message `text`, with the caret at `caret`: a pick from a list, which can be undone. */
  replace: (text: string, caret: number) => void;
  /** Puts chips where the caret is, a space between them and the words beside them. */
  insert: (chips: readonly Chip[]) => void;
}

const chipOf = (node: PmNode): Chip | undefined => {
  const { name, path } = node.attrs;
  return node.type.name === 'skill' && typeof name === 'string' ? { kind: 'skill', name } : node.type.name === 'file' && typeof path === 'string' ? { kind: 'file', path } : undefined;
};
/** The text of a piece of the document, chips as what they stand for: the message, and what is copied. */
const textOf = (content: Fragment) => content.textBetween(0, content.size, '\n', leaf => { const chip = chipOf(leaf); return chip ? written(chip) : ''; });
const linesOf = (doc: PmNode): Lines => {
  const lines: Token[][] = [];
  doc.forEach(paragraph => { const line: Token[] = []; paragraph.forEach(node => { const chip = chipOf(node); if (node.isText && node.text) line.push(node.text); else if (chip) line.push(chip); }); lines.push(line); });
  return lines;
};
const json = (chip: Chip): JSONContent => chip.kind === 'skill' ? { type: 'skill', attrs: { name: chip.name } } : { type: 'file', attrs: { path: chip.path } };
const docOf = (lines: Lines): JSONContent => ({ type: 'doc', content: lines.map(line => ({ type: 'paragraph', content: line.map(token => typeof token === 'string' ? { type: 'text', text: token } : json(token)) })) });

const Document = Node.create({ name: 'doc', topNode: true, content: 'paragraph+' });
const Paragraph = Node.create({ name: 'paragraph', group: 'block', content: 'inline*', parseHTML: () => [{ tag: 'p' }], renderHTML: () => ['p', 0] });
const Text = Node.create({ name: 'text', group: 'inline' });

/** A chip in the words: one place in the document, deleted, selected and copied whole. */
const chip = (name: Chip['kind'], attribute: string, View: (props: ReactNodeViewProps) => ReactNode) => Node.create({
  name, group: 'inline', inline: true, atom: true, selectable: true, draggable: false,
  addAttributes: () => ({ [attribute]: { default: '', parseHTML: element => element.getAttribute(`data-${attribute}`), renderHTML: attributes => ({ [`data-${attribute}`]: attributes[attribute] }) } }),
  parseHTML: () => [{ tag: `span[data-${name}-chip]` }],
  renderHTML: ({ HTMLAttributes }) => ['span', { [`data-${name}-chip`]: '', ...HTMLAttributes }],
  renderText: ({ node }) => { const found = chipOf(node); return found ? written(found) : ''; },
  addNodeView: () => ReactNodeViewRenderer(View, { as: 'span' }),
});
const CHIP = 'mx-px rounded-sm [.ProseMirror-selectednode>&]:bg-accent [.ProseMirror-selectednode>&]:ring-2 [.ProseMirror-selectednode>&]:ring-ring/50';
const SkillView = ({ node }: ReactNodeViewProps) => {
  const found = chipOf(node);
  return <NodeViewWrapper as="span" contentEditable={false} data-text={found && written(found)}>{found?.kind === 'skill' && <SkillChip skill={{ name: found.name }} className={CHIP} />}</NodeViewWrapper>;
};
/** A file as the composer shows the `@path` it names: its icon and its name, the whole path on hover. */
const FileView = ({ node }: ReactNodeViewProps) => {
  const found = chipOf(node);
  if (found?.kind !== 'file') return null;
  const dir = found.path.endsWith('/'), name = found.path.replace(/\/$/, '').split('/').at(-1) ?? found.path, Icon = dir ? FolderIcon : FileIcon;
  return (
    <NodeViewWrapper as="span" contentEditable={false} data-text={written(found)} title={found.path}>
      <span className={cn('inline whitespace-nowrap font-medium text-file-ink', CHIP)}><Icon aria-hidden className="me-[0.2em] inline size-[1em] align-[-0.14em]" />{name}{dir && '/'}</span>
    </NodeViewWrapper>
  );
};
const Skill = chip('skill', 'name', SkillView), File = chip('file', 'path', FileView);

/** Where you type a message: plain text in lines, where the skills and files it names are chips (`prompt.ts`). The message is
 * its text (`value`, `onChange`): a chip is that text shown, and copies and sends as it. A message given to it (↑, one sent
 * back, a draft) shows what it names as chips; what is typed becomes one once it is typed out (a space after it), and a pick
 * from a list at once. Keys go to `onKey` first, which says it took one by `preventDefault`. */
export function Prompt({ value, skills, attributes, className, onChange, onCaret, onKey, onFiles, ref }: {
  value: string; skills: readonly string[]; attributes: Record<string, string | undefined>; className?: string;
  onChange: (text: string, caret: number) => void; onCaret: (caret: number) => void; onKey: (event: KeyboardEvent) => void; onFiles: (files: FileList) => void;
  ref?: Ref<PromptBox>;
}) {
  // The editor is made once: what it calls back reads these, which are always the latest.
  const latest = useRef({ skills, onChange, onCaret, onKey, onFiles });
  latest.current = { skills, onChange, onCaret, onKey, onFiles };
  const editor = useEditor({
    extensions: [Document, Paragraph, Text, Skill, File, Extension.create({
      name: 'lines',
      // A new line with Shift or ⌥ and Enter: Enter alone sends (`onKey`).
      addKeyboardShortcuts() {
        const line = () => this.editor.commands.splitBlock(), view = () => this.editor.view;
        return { 'Shift-Enter': line, 'Alt-Enter': line, 'Mod-z': () => undo(view().state, view().dispatch), 'Shift-Mod-z': () => redo(view().state, view().dispatch), 'Mod-y': () => redo(view().state, view().dispatch) };
      },
      addProseMirrorPlugins: () => [history(), new Plugin({
        // What was typed out becomes its chip, in the same step of undo.
        appendTransaction: (transactions, _, state) => transactions.some(transaction => transaction.docChanged) ? chipped(state, latest.current.skills, transactions.some(transaction => transaction.getMeta('paste'))) : undefined,
      })],
    })],
    content: docOf(parsed(value, skills)),
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', spellcheck: 'true', class: className ?? '' },
      handleKeyDown: (_, event) => { latest.current.onKey(event); return event.defaultPrevented; },
      // The editor takes Esc and ⌘B for itself (to keep the browser from doing anything with them), and they are the page's: Esc
      // closes a list or stops the run, and ⌘B the sidebar.
      handleDOMEvents: { keydown: (_, event) => event.key === 'Escape' || matches(event, 'mod+b') },
      // A file that was copied is attached, and its name, which Finder copies with it, is not typed. Copied cells are text, a
      // table and a picture of them: there the text is what is pasted. Text is pasted as text, with what it names as chips.
      handlePaste: (view, event) => {
        const data = event.clipboardData;
        if (!data) return false;
        if (data.files.length && !(data.types.includes('text/plain') && data.types.includes('text/html'))) { latest.current.onFiles(data.files); return true; }
        const text = data.getData('text/plain');
        if (!text) return false;
        const paragraphs = docOf(parsed(text.replace(/\r\n?/g, '\n'), latest.current.skills)).content ?? [];
        const slice = new Slice(Fragment.fromArray(paragraphs.map(paragraph => view.state.schema.nodeFromJSON(paragraph))), 1, 1);
        view.dispatch(closeHistory(view.state.tr).replaceSelection(slice).setMeta('paste', true).scrollIntoView());
        return true;
      },
      // Files dropped on the words are the composer's (`onFiles`, by its drop), as files dropped beside them are.
      handleDrop: (_, event) => !!event.dataTransfer?.files.length,
      clipboardTextSerializer: slice => textOf(slice.content),
    },
    onUpdate: ({ editor, transaction }) => { if (!transaction.getMeta('given')) latest.current.onChange(textOf(editor.state.doc.content), caretOf(editor.state)); },
    onSelectionUpdate: ({ editor }) => latest.current.onCaret(caretOf(editor.state)),
  }, []);
  // A message given from outside (↑, one taken back, sent, a draft): what it names are chips, and the caret is at its end.
  useLayoutEffect(() => {
    const { state } = editor;
    if (value === textOf(state.doc.content)) return;
    const doc = state.schema.nodeFromJSON(docOf(parsed(value, latest.current.skills)));
    const transaction = closeHistory(state.tr).replaceWith(0, state.doc.content.size, doc.content).setMeta('given', true);
    editor.view.dispatch(transaction.setSelection(TextSelection.atEnd(transaction.doc)).scrollIntoView());
    latest.current.onCaret(value.length);
  }, [value, editor]);
  // A skill Pi says it has now is a chip where it was named.
  useEffect(() => { const transaction = chipped(editor.state, skills, false); if (transaction) editor.view.dispatch(transaction); }, [skills.join(), editor]);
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
      replace: (text, caret) => {
        const { state } = editor, lines = parsed(text, latest.current.skills, caret), doc = state.schema.nodeFromJSON(docOf(lines));
        const transaction = closeHistory(state.tr).replaceWith(0, state.doc.content.size, doc.content);
        editor.view.dispatch(transaction.setSelection(TextSelection.create(transaction.doc, posAt(lines, caret))).scrollIntoView());
        editor.view.focus();
      },
      insert: chips => {
        const { state } = editor, { $from, $to } = state.selection, before = $from.nodeBefore, after = $to.nodeAfter;
        const spaced = (node: PmNode | null | undefined, edge: (text: string) => boolean) => !node || node.isText && edge(node.text ?? '');
        const nodes = chips.flatMap((one, k) => [...k ? [state.schema.text(' ')] : [], state.schema.nodeFromJSON(json(one))]);
        if (!spaced(before, text => /\s$/.test(text))) nodes.unshift(state.schema.text(' '));
        if (!spaced(after, text => /^\s/.test(text)) || !after) nodes.push(state.schema.text(' '));
        editor.view.dispatch(closeHistory(state.tr).replaceWith($from.pos, $to.pos, nodes).scrollIntoView());
        editor.view.focus();
      },
    };
  }, [editor]);
  return <EditorContent editor={editor} />;
}

/** Where the caret is in the message. */
const caretOf = (state: EditorState) => offsetAt(linesOf(state.doc), state.selection.head);
/** The step that makes chips of what names one in the words, if anything does: but what the caret is in, or right after,
 * which is still being typed, unless it was pasted. */
function chipped(state: EditorState, skills: readonly string[], pasted: boolean) {
  const lines = linesOf(state.doc), found = fresh(lines, skills, pasted ? undefined : caretOf(state));
  if (!found.length) return;
  const transaction = state.tr;
  for (const { from, to, chip } of found.toReversed()) transaction.replaceWith(posAt(lines, from), posAt(lines, to), state.schema.nodeFromJSON(json(chip)));
  return transaction;
}
