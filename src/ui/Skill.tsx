import { BoxIcon } from 'lucide-react';
import { createContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { chipsIn } from './prompt.ts';
import { Reference, referenceText } from './Reference.tsx';
import type { Piece, Skill } from './cite.ts';
import { escapes } from './keys.ts';
import { Markdown } from './Markdown.tsx';
import { cn } from './ui.tsx';

/** A skill as a message shows it: the box icon and its name in the skill's colour, in the words like one of them (T3 Code's
 * skill chip, MIT, see THIRD_PARTY_NOTICES.md). Where Pi has sent the skill's file (`body`), the name opens it in a popover;
 * a message Pi has not read yet has only the name. */
export function SkillChip({ skill, className }: { skill: Skill; className?: string }) {
  const [open, setOpen] = useState(false), chip = useRef<HTMLButtonElement>(null);
  // Inline, and not a box of its own: the sentence it is in reads, selects and copies on through it as through its words.
  const look = cn('inline whitespace-nowrap rounded-sm font-medium text-skill-ink', className);
  const name = <><BoxIcon aria-hidden className="me-[0.2em] inline size-[1em] align-[-0.14em]" />{skill.name}</>;
  if (!skill.body) return <span data-skill-name data-reference={`/skill:${skill.name}`} className={look}>{name}</span>;
  return (
    <>
      <button ref={chip} type="button" data-skill data-reference={`/skill:${skill.name}`} aria-haspopup="dialog" aria-expanded={open} title={skill.path} onClick={() => setOpen(!open)}
        className={cn(look, 'cursor-pointer underline decoration-transparent underline-offset-[0.2em] outline-none transition-colors hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring/70')}>{name}</button>
      {open && chip.current && <SkillFile skill={skill} chip={chip.current} onClose={focus => { setOpen(false); if (focus) chip.current?.focus(); }} />}
    </>
  );
}

/** Where the popover goes: under the chip, or over it where there is no room, inside the window. */
function placed(chip: Element, width: number, height: number) {
  const { left, top, bottom } = chip.getBoundingClientRect(), gap = 6, edge = 12;
  const x = Math.min(Math.max(left, edge), Math.max(edge, innerWidth - width - edge));
  const y = bottom + gap + height <= innerHeight - edge ? bottom + gap : Math.max(edge, top - height - gap);
  return { left: x, top: y };
}
/** A skill's file as Pi sent it, by its chip: its name, where it is, and what it says. Esc closes it and is not the chat's (no
 * run is stopped), and so does a press or a scroll anywhere else; a press on its chip closes it too, by the chip's own click. */
function SkillFile({ skill, chip, onClose }: { skill: Skill; chip: Element; onClose: (focus: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null), [at, setAt] = useState(() => placed(chip, 384, 240)), close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => { if (box.current) setAt(placed(chip, box.current.offsetWidth, box.current.offsetHeight)); }, [chip]);
  useEffect(() => {
    const outside = (target: EventTarget | null) => !(target instanceof Node && (box.current?.contains(target) || chip.contains(target)));
    const away = (event: PointerEvent) => { if (outside(event.target)) close.current(false); };
    const wheeled = (event: WheelEvent) => { if (outside(event.target)) close.current(false); };
    const pressed = (event: KeyboardEvent) => { if (!document.querySelector('dialog:modal') || box.current?.closest('dialog:modal')) escapes(event, () => close.current(true)); };
    addEventListener('pointerdown', away, true); addEventListener('wheel', wheeled, { capture: true, passive: true }); addEventListener('keydown', pressed, true);
    return () => { removeEventListener('pointerdown', away, true); removeEventListener('wheel', wheeled, true); removeEventListener('keydown', pressed, true); };
  }, [chip]);
  return createPortal(
    <div ref={box} role="dialog" aria-label={`Skill ${skill.name}`} style={at}
      className="enter enter-grow fixed z-50 flex max-h-[min(24rem,calc(100vh-1.5rem))] w-[min(24rem,calc(100vw-1.5rem))] flex-col rounded-[15px] border bg-popover text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]">
      <div className="flex min-w-0 flex-col gap-0.5 border-b px-3 pt-2.5 pb-2">
        <p className="flex min-w-0 items-center gap-1.5 font-medium text-skill-ink text-sm"><BoxIcon aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{skill.name}</span></p>
        {skill.path && <p title={skill.path} className="truncate font-mono text-2xs text-muted-foreground">{skill.path}</p>}
      </div>
      <div tabIndex={0} className="min-h-0 overflow-y-auto px-3 py-2.5 outline-none"><Markdown text={skill.body ?? ''} className="skill-file text-foreground/80 text-xs" /></div>
    </div>,
    document.body,
  );
}

/** The skills the window's Pi lists (by their names), which name skills in a message it has not read yet: the one just
 * sent, before Pi's copy of it is in the chat. */
export const KnownSkills = createContext<readonly string[]>([]);
/** The skills a message runs and does not name in what was typed (the one it began with), in a row over it (`inlined`). */
export function Skills({ skills, className }: { skills: readonly Skill[]; className?: string }) {
  return skills.length > 0 && <p className={cn('flex flex-wrap gap-x-3 gap-y-0.5 text-sm leading-relaxed', className)}>{skills.map((skill, at) => <SkillChip key={at} skill={skill} />)}</p>;
}
/** The same references as in the box. Skills have already been matched to Pi's copy of each skill (`inlined`). */
function references(text: string) {
  const parts = [];
  let at = 0;
  for (const { from, to, chip } of chipsIn(text, { skills: [], files: [] })) {
    if (chip.kind === 'skill') continue;
    parts.push(text.slice(at, from), <Reference key={from} chip={chip} />);
    at = to;
  }
  return [...parts, text.slice(at)];
}
export function Typed({ pieces, ...props }: { pieces: readonly Piece[] } & ComponentProps<'p'>) {
  return (
    <p {...props} data-typed onCopy={event => {
      const selection = getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const text = referenceText(selection.getRangeAt(0));
      if (text) { event.preventDefault(); event.clipboardData.setData('text/plain', text); }
    }}>
      {pieces.map((piece, at) => typeof piece === 'string' ? references(piece) : <SkillChip key={at} skill={piece} />)}
    </p>
  );
}
