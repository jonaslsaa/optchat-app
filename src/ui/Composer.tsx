import { CircleAlertIcon, CornerUpRightIcon, ImagePlusIcon, ListPlusIcon, PencilIcon, PlayIcon, QuoteIcon, WifiOffIcon, XIcon } from 'lucide-react';
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentRef, type MouseEvent, type Ref } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { PiRecord, WindowState } from '../protocol.ts';
import { command } from '../window.ts';
import { anchorOf, CiteCommentPopover, useMarks, type CiteAnchor } from './Cite.tsx';
import { called, cited, citing, commented, joined, paired, skillNames, type Cite } from './cite.ts';
import { useCommands, useMentions, useSkills } from './Commands.tsx';
import { skillsOf } from './commands.ts';
import { dropped, runType } from './drop.ts';
import { address, image, KINDS, type Image } from './images.ts';
import { escapes, label, matches, useHeld, useShortcuts } from './keys.ts';
import { Model } from './Model.tsx';
import { app, machineName, type State } from './store.ts';
import { failure, news, recalled, type Item, type Live, type Notice } from './transcript.ts';
import { Button, cn, Kbd, Spinner } from './ui.tsx';
import { Picture } from './Picture.tsx';
import { conversationsIn } from './prompt.ts';
import { Prompt, type PromptBox } from './Prompt.tsx';

/** A question from Pi or one of its extensions (`extension_ui_request`): a choice, a yes or no, or a line of text. Esc in it
 * says no, or cancels, as its first button does and as Esc does in Pi's terminal; the run it belongs to goes on. */
function Dialog({ window, dialog }: { window: string; dialog: PiRecord }) {
  const id = String(dialog.id), options = Array.isArray(dialog.options) ? dialog.options.filter(option => typeof option === 'string') : [];
  const [value, setValue] = useState(typeof dialog.prefill === 'string' ? dialog.prefill : '');
  const answer = (response: { value?: string; confirmed?: boolean; cancelled?: boolean }) => void app.answer(window, { id, ...response });
  const cancel = () => answer(dialog.method === 'confirm' ? { confirmed: false } : { cancelled: true });
  return (
    <div role="dialog" aria-label={String(dialog.title ?? 'Question')} onKeyDown={event => escapes(event, cancel)} className="enter rounded-2xl border border-warning/32 bg-warning-surface px-3.5 py-3 text-sm">
      <p className="font-medium">{String(dialog.title ?? 'Pi asks')}</p>
      {typeof dialog.message === 'string' && <p className="mt-0.5 text-muted-foreground">{dialog.message}</p>}
      {dialog.method === 'editor' && (
        <textarea autoFocus rows={4} aria-label={String(dialog.title ?? 'Answer')} value={value} onChange={event => setValue(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) answer({ value }); }} className="mt-2 block max-h-64 w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      )}
      {dialog.method === 'input' && (
        <input autoFocus aria-label={String(dialog.title ?? 'Answer')} value={value} placeholder={typeof dialog.placeholder === 'string' ? dialog.placeholder : ''} onChange={event => setValue(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) answer({ value }); }} className="mt-2 h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      )}
      <div className="mt-2.5 flex flex-wrap justify-end gap-2">
        <Button variant="ghost-muted" onClick={cancel}>{dialog.method === 'confirm' ? 'No' : 'Cancel'}</Button>
        {dialog.method === 'confirm' && <Button size="sm" autoFocus onClick={() => answer({ confirmed: true })}>Yes</Button>}
        {dialog.method === 'select' && options.map((option, index) => <Button key={option} variant="outline" size="sm" autoFocus={index === 0} onClick={() => answer({ value: option })}>{option}</Button>)}
        {(dialog.method === 'input' || dialog.method === 'editor') && <Button size="sm" onClick={() => answer({ value })}>Send</Button>}
      </div>
    </div>
  );
}

/** Why the window's Pi is not running, and what to do about it. */
function Failure({ error }: { error: string }) {
  const { title, detail, next } = failure(error);
  return (
    <div role="alert" className="enter flex gap-2.5 rounded-xl border border-error/24 bg-error-surface px-3.5 py-2.5 text-sm [overflow-wrap:anywhere]">
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-error-foreground" />
      <div className="min-w-0">
        <p className="font-medium text-error-foreground">{title}</p>
        <p className="mt-0.5 whitespace-pre-wrap text-foreground/80">{detail}</p>
        <p className="mt-1 text-muted-foreground">{next}</p>
      </div>
    </div>
  );
}

const TONES = { info: 'border-border', warning: 'border-warning/32 bg-warning-surface', error: 'border-error/24 bg-error-surface' };
/** What Pi or one of its extensions said in passing: why it did not take your message, a warning, a thing it did. */
function Said({ notice: { text, kind }, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} className={cn('enter flex shrink-0 items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm [overflow-wrap:anywhere]', TONES[kind])}>
      <p className="min-w-0 flex-1 whitespace-pre-wrap text-foreground/80">{text}</p>
      <button type="button" aria-label="Dismiss" onClick={onDismiss} className="rounded-sm p-0.5 text-muted-foreground hover:bg-foreground/10"><XIcon className="size-3.5" /></button>
    </div>
  );
}

/** How long one Esc keeps the stop armed for the next. */
const ARMED_MS = 3000;
const CHIP_ACTION = 'shrink-0 rounded-[5px] p-[3px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 dark:hover:bg-white/9';
/** The round button that sends what is typed: to an agent in a run (`steer`) it is a message on its way in, and with ⌘ or Ctrl
 * down (`queue`) one that waits for the run to end. With nothing typed it can resume a paused queue instead. */
export function SendButton({ steer, queue = false, resume = false, ...props }: { steer: boolean; queue?: boolean | 'offline'; resume?: boolean; disabled: boolean; onClick: (event: MouseEvent) => void }) {
  const [name, keys] = resume ? ['Resume queue', 'Resume queued messages'] : queue === 'offline' ? ['Queue until reconnect', `Queue (${label('enter')})`] : queue ? ['Queue the message for after this run', `Queue (${label('mod+enter')})`] : steer ? ['Steer the agent', `Steer (${label('enter')})`] : ['Send', `Send (${label('enter')})`];
  return (
    <button type="button" aria-label={name} title={keys} {...props}
      className="relative isolate flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-message-action text-message-action-foreground shadow-xs transition-all duration-150 enabled:inset-shadow-control-highlight hover:scale-105 hover:bg-message-action-hover active:shadow-none disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none">
      {resume ? <PlayIcon className="size-3.5 fill-current" /> : queue ? <ListPlusIcon className="size-3.5" /> : steer ? <CornerUpRightIcon className="size-3.5" /> : <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5" /></svg>}
    </button>
  );
}
/** Where you type. You can always type: while the agent runs, Enter steers it and ⌘Enter queues your message for when it has
 * stopped, and Esc pressed twice stops it. The line under it says only what is news: how to steer a run, that Pi is starting, agents at
 * work. ↑ in an empty box brings back what you said last in the `chat`, and ↑ and ↓ go on through it (`recalled`), from the
 * first and the last line of what is in the box. Beside the button that
 * sends is the model the agent runs on, which is picked there. The look is T3 Code's composer
 * (MIT, see THIRD_PARTY_NOTICES.md), over a box of plain text where the skills and files a message names are chips (`Prompt`).
 * What the message cites (`ref.cite` adds to it) stands over the box as chips, as its images do, and is sent in front of what
 * is typed (`citing`). */
export function Composer({ state, window, live, chat, resumeSlot, onMachines, onSend, ref }: { resumeSlot: HTMLSpanElement | null; state: State; window: WindowState; live: Live; chat: readonly Item[]; onMachines: () => void; onSend?: () => void; ref?: Ref<{ cite: (cite: Cite, anchor?: CiteAnchor) => void; closeComment: () => void }> }) {
  // The message as it would be sent: what is typed, under what it cites. The box holds the one, and the chips are the other.
  const edit = state.edits[window.id];
  const [draft, setDraft] = useState(() => edit?.text ?? app.draft(window.id)), [sending, setSending] = useState(false), { cites, text } = useMemo(() => cited(draft), [draft]);
  // Which citation chip's comment popover is open (`fresh` removes it on Cancel/Esc; `above` opens over a chip in the composer).
  const [editing, setEditing] = useState<{ index: number; anchor: CiteAnchor; fresh: boolean; above: boolean; opener?: Element | null }>();
  const popover = useRef<ComponentRef<typeof CiteCommentPopover>>(null);
  // The words each citation was selected from, while they are on the page: a citation the message no longer has leaves its
  // mark behind (`paired`), however it went (a draft brought back with ↑, sent), and so does one whose words left the page
  // (the memory view took the chat's place). A chip taken off takes its own mark (`unmark`), not that of another with the
  // same words. A citation of a whole line, or from before the page was opened, has none.
  const marks = useRef<{ cite: Cite; range: Range }[]>([]);
  const ranges = useMemo(() => {
    const now = paired(cites, marks.current.filter(mark => !mark.range.collapsed));
    marks.current = now.filter(mark => mark !== undefined);
    return now.map(mark => mark?.range);
  }, [cites]);
  const unmark = (index: number) => { marks.current = marks.current.filter(mark => mark.range !== ranges[index]); };
  // A click on them opens their comment there, as the pencil on the chip does: once more on the one open, it stays open.
  useMarks(ranges, (index, anchor) => {
    if (editing?.index === index) return popover.current?.focus();
    popover.current?.commit();
    setEditing({ index, anchor, fresh: false, above: false });
  });
  const attached = () => (edit ? app.state.edits[window.id]?.images : app.state.attached[window.id]) ?? [];
  const attach = (images: Image[]) => edit ? app.changeEdit(window.id, edit.id, { images }) : app.attach(window.id, images);
  const images = attached(), [refused, setRefused] = useState<string>(), [reading, setReading] = useState(0);
  const area = useRef<PromptBox>(null), chips = useRef<HTMLUListElement>(null), picker = useRef<HTMLInputElement>(null), root = useRef<HTMLDivElement>(null), [caret, setCaret] = useState(0);
  const offline = window.offline, machine = window.machine && machineName(state, window.machine);
  const running = !offline && window.status === 'running', queued = live.queued.steering.length + live.queued.followUp.length + (window.queue?.items.length ?? 0);
  // ⌘ or Ctrl down: the button, as ⌘↵, queues the message for after the run or behind a paused queue.
  const queueing = useHeld(event => event.metaKey || event.ctrlKey) && (running || !!window.queue);
  // It is kept as it is typed (`app.draft`): while you look at another window, and when the page is opened again.
  const keep = (message: string) => {
    setDraft(message);
    if (edit) app.changeEdit(window.id, edit.id, { text: message });
    else app.keep(window.id, message);
  };
  const change = (typed: string) => keep(citing(cites, typed));
  /** Files that were pasted, dropped or chosen go with the message as images, and others are named in it where the caret is,
   * as `@path` (in the desktop app, which knows their paths); one that can be neither says why, and the rest still go. Nothing
   * is sent while an image is being read, so a message never leaves without the image that was given first. */
  const add = async (files: Iterable<File>) => {
    const { taken, refused, paths } = dropped(files, attached(), window, globalThis.optchat?.pathOf);
    if (paths.length) area.current?.insert(paths.map(path => ({ kind: 'file', path })));
    setRefused(refused.join(' ') || undefined);
    if (!taken.length) return;
    setReading(count => count + 1);
    const added = await Promise.all(taken.map(image)).finally(() => setReading(count => count - 1));
    attach([...attached(), ...added]);
  };
  useEffect(() => area.current?.place(Infinity), [window.id]);
  // An `@` where the caret is lists files, and the list of commands is then shut.
  const mentions = useMentions(window, offline ? '' : text, caret, area, root);
  // A message that cites begins with what it cites, which is no command to Pi: a `/` is then a letter, and lists nothing.
  const commands = useCommands(state, window, offline || cites.length || mentions.active ? '' : text, area, root);
  // A `/` further on, or in a message that cites, lists the skills, which can be named anywhere in it.
  const skills = useSkills(state, window, text, caret, commands, !!offline || mentions.active, area, root);
  // The skills the window's Pi lists, which are chips where the message names them.
  // A message that names a skill (a draft after a reload, one brought back) asks for them, for its chips.
  const known = state.commands[window.id], named = useMemo(() => skillsOf(known ?? []).map(skill => skill.name), [known]), naming = skillNames(text).length > 0;
  useEffect(() => { if (!offline && naming && !known) void app.readCommands(window.id); }, [offline, naming, !!known, window.id]);
  // What was cited in the chat or in the memory view is one more chip, and opens its comment popover. Words selected are right
  // where the Cite button was, marked, so the popover opens there, under them. A thing cited whole by its button (a message, a
  // line of the memory) has nothing marked to point at, and that button is small and far from the box: its popover opens over
  // the new chip, with the quote in it, as the chip's pencil opens it, and is still a fresh one (↵ cite, Esc takes it off).
  useImperativeHandle(ref, () => ({
    cite: (cite, anchor) => {
      const next = [...cites, cite], index = next.length - 1;
      if (anchor?.range) marks.current.push({ cite, range: anchor.range });
      flushSync(() => keep(citing(next, text)));
      const chip = anchor && !anchor.range ? chips.current?.children[index] : undefined;
      if (chip) setEditing({ index, anchor: anchorOf(chip), fresh: true, above: true, opener: chip.querySelector('[data-cite-action]') });
      else if (anchor) setEditing({ index, anchor, fresh: true, above: false });
      else area.current?.focus();
    },
    closeComment: () => {
      popover.current?.commit();
      setEditing(undefined);
    },
  }));
  const empty = !text.trim() && !images.length && !cites.length;
  const unbound = offline && !edit && (!window.agent || window.completing || window.completed);
  const blocked = unbound || offline && !cites.length && command(text.trim());
  // With a draft, Send keeps its place and Resume moves to the pause notice in the chat.
  const paused = !offline && window.queue?.paused && (window.status === 'idle' || window.status === 'stopped');
  const resume = () => void app.queueAction({ window: window.id, action: 'resume' });
  const resumeDisabled = !!(window.queue?.editing || window.queue?.sending || reading || sending);
  const placeholder = edit ? 'Edit queued message' : unbound ? 'Draft a message for when you’re back online' : offline ? `Queue a message for ${machine}` : running ? 'Steer the agent, or queue a message for later' : window.role === 'main' ? 'Message the main chat' : window.completed ? 'A message starts a new connected window' : 'Message this window';

  const send = async (later: boolean, override?: string) => {
    const message = override ?? citing(cites, text.trim()).trim();
    if (blocked || (!override && empty) || sending || reading) return;
    if (edit) {
      setSending(true);
      await app.finishEdit(window.id, edit.id, { text: message, images });
      setSending(false);
      return;
    }
    const marked = marks.current;
    setEditing(undefined); setSending(true); keep(''); app.attach(window.id, []); setRefused(undefined); onSend?.();
    // A message the server refused goes back where it was typed, with its images and marks, before what was typed since.
    if (!await app.send(window.id, message, later, images)) { marks.current = [...marked, ...marks.current]; keep(joined([message, app.draft(window.id)])); app.attach(window.id, [...images, ...attached()]); }
    setSending(false);
  };
  const edited = editing && cites[editing.index];
  const saveComment = (comment: string, focus: boolean) => {
    if (!editing || !cites[editing.index]) return;
    const next = cites.map((item, at) => at === editing.index ? commented(item, comment) : item);
    keep(citing(next, text));
    setEditing(undefined);
    if (focus) area.current?.focus();
  };
  const saveAndSend = (comment: string) => {
    if (!editing || !cites[editing.index] || sending || reading > 0) return;
    const next = cites.map((item, at) => at === editing.index ? commented(item, comment) : item);
    keep(citing(next, text));
    const message = citing(next, text.trim()).trim();
    void send(false, message);
  };
  const cancelComment = () => {
    if (!editing) return;
    if (editing.fresh) { unmark(editing.index); keep(citing(cites.filter((_, at) => at !== editing.index), text)); }
    setEditing(undefined);
    area.current?.focus();
  };
  // Both stop and ⌥↑ restore Pi’s unread messages before the draft. Only ⌥↑ also takes back app-held follow-ups.
  const takeBack = async (method: 'abort' | 'dequeue') => {
    const waiting = await app.takeBack(window.id, method);
    if (!waiting.length) return;
    keep(joined([...waiting, app.draft(window.id)]));
    // The caret is at the end, once the box holds it: also where only its citations changed, which leave the text as it was.
    requestAnimationFrame(() => area.current?.place(Infinity));
  };
  // One Esc only arms the stop, and says so under the box: a stray press must not end a run, and a few did. A second Esc while
  // it is armed stops the run; on its own it lets go after a few seconds, when the run ends or another window is shown. The
  // button stops at once: a click is never a stray.
  const [armedIn, arm] = useState<string>(), armed = running && armedIn === window.id;
  useEffect(() => { if (!armedIn) return; const timer = setTimeout(() => arm(undefined), ARMED_MS); return () => clearTimeout(timer); }, [armedIn]);
  useEffect(() => arm(undefined), [running, window.id]);
  const stop = () => {
    // The button that stops is gone once it has: the focus is where the next message is typed.
    area.current?.focus();
    arm(undefined);
    return takeBack('abort');
  };
  // The button that dismissed is gone with its notice: the focus is where the next message is typed.
  const quiet = (text?: string) => { area.current?.focus(); app.quiet(window.id, text); };
  // Esc stops the agent (twice, as above) while the keys are the chat's, as they are here: not from the panel beside it, nor
  // from the memory view. With no run to stop it takes what Pi said off the page.
  const cancelEdit = () => { if (edit && !sending) void app.finishEdit(window.id, edit.id); };
  useShortcuts((): Record<string, () => void> => edit ? { escape: cancelEdit } : running ? { escape: () => armed ? void stop() : arm(window.id) } : live.notices.length ? { escape: () => quiet() } : {}, [running, armed, window.id, live.notices.length, edit?.id, sending], 'chat');
  return (
    <div data-keys="chat" className="shrink-0 px-3 pb-3 sm:px-12 sm:pb-4">
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2">
        {paused && !empty && !edit && resumeSlot && createPortal(
          <Button size="xs" variant="outline" className="ms-2 align-middle" aria-label="Resume queue" disabled={resumeDisabled} onClick={resume}>Resume</Button>, resumeSlot,
        )}
        {!offline && live.dialogs.map(dialog => <Dialog key={String(dialog.id)} window={window.id} dialog={dialog} />)}
        {window.error && (machine ? <p role="alert" className="rounded-lg bg-error-surface px-3 py-2 text-error-foreground text-sm [overflow-wrap:anywhere]">
          {window.error} <button type="button" className="font-medium underline underline-offset-2" onClick={onMachines}>Check {machine} in Machines</button>
        </p> : window.status === 'stopped' && <Failure error={window.error} />)}
        {/* However much Pi says, the box you type in stays on the page: past a few lines they scroll. */}
        {live.notices.length > 0 && <div className="flex max-h-40 flex-col gap-2 overflow-y-auto">{live.notices.map(notice => <Said key={notice.text} notice={notice} onDismiss={() => quiet(notice.text)} />)}</div>}
        <div onDragOver={event => {
          if (event.dataTransfer.types.includes(runType(window.profile))) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
          else if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        }} onDropCapture={event => {
          const [found] = conversationsIn(event.dataTransfer.getData(runType(window.profile)));
          if (!found) return;
          event.preventDefault(); event.stopPropagation();
          area.current?.insert([found.chip]);
        }} onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void add(event.dataTransfer.files); } }}
          className="relative isolate rounded-2xl bg-card shadow-composer after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border after:border-black/8 dark:bg-(--surface-raised) dark:shadow-none dark:after:border-white/8">
          {images.length > 0 && (
            <ul data-gallery="" aria-label="Images to send" className="flex flex-wrap gap-2.5 px-4 pt-3.5">
              {images.map((picture, at) => (
                <li key={at} className="relative">
                  <Picture src={address(picture)} className="size-14 rounded-lg object-cover" />
                  <button type="button" aria-label="Remove the image" onClick={() => attach(images.filter(other => other !== picture))} className="absolute -end-1.5 -top-1.5 rounded-full border bg-popover p-0.5 text-muted-foreground shadow-xs hover:text-foreground"><XIcon className="size-3" /></button>
                </li>
              ))}
            </ul>
          )}
          {cites.length > 0 && (
            <ul ref={chips} aria-label="Cited in the message" className="flex flex-wrap gap-1.5 px-4 pt-3.5">
              {cites.map((cite, at) => (
                <li key={at} title={cite.text ? cite.text : undefined} className="enter flex h-6.5 min-w-0 max-w-64 items-center gap-1.5 rounded-[7px] border border-border bg-background ps-2 pe-[3px] text-xs dark:border-white/12">
                  <QuoteIcon className="size-3 shrink-0 text-cite-ink" />
                  <span className={cn('min-w-0 truncate', cite.comment ? 'text-foreground' : 'text-muted-foreground')}>{called(cite)}</span>
                  <button type="button" data-cite-action aria-label={cite.comment ? 'Edit citation comment' : 'Add comment to citation'} title={cite.comment ? 'Edit comment' : 'Add comment'} aria-pressed={editing?.index === at}
                    onClick={event => {
                      if (editing?.index === at) { popover.current?.commit(); area.current?.focus(); return; }
                      popover.current?.commit();
                      setEditing({ index: at, anchor: { ...anchorOf(event.currentTarget.closest('li') ?? event.currentTarget), range: ranges[at] }, fresh: false, above: true, opener: event.currentTarget });
                    }}
                    className={cn(CHIP_ACTION, editing?.index === at && 'bg-accent text-foreground dark:bg-white/9')}><PencilIcon className="size-3" /></button>
                  <button type="button" data-cite-action aria-label="Remove the citation" onClick={() => {
                    const updated = editing && editing.index !== at ? popover.current?.draft() : undefined;
                    const next = cites.map((item, index) => updated !== undefined && index === editing?.index ? commented(item, updated) : item).filter((_, index) => index !== at);
                    setEditing(undefined);
                    unmark(at);
                    keep(citing(next, text));
                    area.current?.focus();
                  }} className={CHIP_ACTION}><XIcon className="size-3" /></button>
                </li>
              ))}
            </ul>
          )}
          {edited && editing && (
            <CiteCommentPopover
              ref={popover}
              key={`${editing.index}-${editing.fresh}-${editing.anchor.top}-${editing.anchor.right}`}
              item={edited} anchor={editing.anchor} above={editing.above} showQuote={editing.above} fresh={editing.fresh} opener={editing.opener} canSend={!sending && reading === 0}
              onSave={(comment, focus) => saveComment(comment, focus)}
              onSaveAndSend={saveAndSend}
              onCancel={cancelComment}
            />
          )}
          {refused && <p role="alert" className="px-4 pt-3 text-error-foreground text-xs">{refused}</p>}
          <div ref={root} className="relative px-4 pt-3.5 pb-2">
            {commands.menu}{mentions.menu}{skills.menu}
            {!text && <p aria-hidden className="pointer-events-none absolute inset-x-4 top-3.5 truncate text-placeholder text-sm leading-relaxed">{placeholder}</p>}
            <Prompt
              ref={area} value={text} skills={named}
              attributes={{ 'aria-label': 'Message', 'aria-placeholder': placeholder, ...mentions.active ? mentions.field : skills.open ? skills.field : commands.field }}
              className="block max-h-52 min-h-[2lh] w-full overflow-y-auto bg-transparent text-foreground text-sm leading-relaxed focus:outline-none"
              onChange={(typed, at) => { change(typed); setCaret(at); }}
              onCaret={setCaret}
              onFiles={files => void add(files)}
              onKey={event => {
                // The list a `/` or an `@` opens gets its keys first: the arrows, Tab and Enter.
                if (mentions.keyed(event) || commands.keyed(event) || skills.keyed(event)) return;
                // Backspace in an empty box takes the last citation off, as it would the letter before the caret.
                if (event.key === 'Backspace' && !text && cites.length) { event.preventDefault(); unmark(cites.length - 1); keep(citing(cites.slice(0, -1), '')); return; }
                // ⌥↑ takes the messages still waiting back into the box, to be edited and sent again; the run goes on.
                if (!offline && queued && !window.queue?.editing && !edit && matches(event, 'alt+arrowup') && !event.isComposing) { event.preventDefault(); void takeBack('dequeue'); return; }
                if (event.shiftKey || event.altKey || event.isComposing) return;
                if (event.key === 'Enter') { event.preventDefault(); void send(event.metaKey || event.ctrlKey); return; }
                if (edit) return;
                // ↑ on the first line and ↓ on the last go through what you said; on a line between, they move in the text.
                const up = event.key === 'ArrowUp', { start, end } = area.current?.selection() ?? { start: 0, end: 0 }, edge = !(up ? text.slice(0, start) : text.slice(end)).includes('\n');
                const past = (up || event.key === 'ArrowDown') && edge && !event.metaKey && !event.ctrlKey ? recalled(chat, draft, up) : undefined;
                if (past !== undefined) { event.preventDefault(); keep(past); }
              }}
            />
          </div>
          <div className="flex min-w-0 items-center gap-2 px-2 pb-2">
            <p className="min-w-0 flex-1 truncate ps-2 text-muted-foreground text-xs">
              {blocked && !unbound ? 'Commands need a connection.'
                : edit ? <><PencilIcon className="me-1 inline size-3" />Editing queued message</>
                : offline ? <button type="button" title="Check connection in Machines" onClick={onMachines} className="inline-flex max-w-full cursor-pointer items-center gap-1.5 align-middle text-foreground hover:underline">
                  <WifiOffIcon className="size-3.5 shrink-0 text-warning-foreground" /><span className="truncate">{machine} is offline</span><span className="text-muted-foreground max-sm:hidden">· Machines…</span>
                </button>
                : window.status === 'starting' ? <span className="inline-flex items-center gap-1.5"><Spinner />Starting Pi…</span>
                : running && armed ? <span role="status" className="text-destructive-foreground"><Kbd className="text-destructive-foreground">Esc</Kbd> again to stop</span>
                : running ? <><Kbd>{label('enter')}</Kbd> steer · <Kbd>{label('mod+enter')}</Kbd> queue · <Kbd>Esc</Kbd><Kbd className="ms-0.5">Esc</Kbd> stop</>
                : window.status === 'stopped' ? null
                : news(live.status.optchat).join(' · ')}
            </p>
            <input ref={picker} type="file" hidden multiple accept={KINDS.join()} onChange={event => { void add(event.target.files ?? []); event.target.value = ''; }} />
            <Button variant="ghost-muted" size="icon-sm" aria-label="Attach an image" title="Attach an image" onClick={() => picker.current?.click()}><ImagePlusIcon /></Button>
            {!edit && <Model state={state} window={window} />}
            {edit ? <>
              <Button variant="ghost-muted" title="Cancel (Esc)" disabled={sending} onClick={cancelEdit}>Cancel</Button>
              <Button title={`Save (${label('enter')})`} disabled={blocked || empty || sending || reading > 0} onClick={() => void send(false)}>Save</Button>
            </> : paused && empty ? (
              <SendButton steer={false} resume disabled={resumeDisabled} onClick={resume} />
            ) : running && empty ? (
              <button type="button" aria-label="Stop the agent" title="Stop (Esc Esc)" onClick={() => void stop()} className={cn('flex size-8 shrink-0 items-center justify-center rounded-full bg-destructive/90 text-white shadow-destructive/24 shadow-xs inset-shadow-control-highlight transition-colors duration-150 hover:bg-destructive active:shadow-none', armed && 'outline-2 outline-destructive/45 outline-offset-2')}>
                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1.5" /></svg>
              </button>
            ) : (
              <SendButton steer={running} queue={offline ? 'offline' : queueing} disabled={blocked || empty || sending || reading > 0} onClick={event => void send(event.metaKey || event.ctrlKey)} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
