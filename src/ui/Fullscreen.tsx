import { useLayoutEffect, useRef, type KeyboardEventHandler, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useOverlay } from './keys.ts';

/** Pictures and tables can open over a sheet or each other. React bubbles clicks and close events through
 * portals, so keep both here: closing the top dialog must not close the one that opened it. */
export function Fullscreen({ label, opener, initialFocus, onClose, onKeyDown, className, children }: {
  label: string;
  opener: RefObject<HTMLElement | null>;
  initialFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLDialogElement>;
  className: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    box.current?.showModal();
    (initialFocus?.current ?? box.current)?.focus();
  }, [initialFocus]);
  useOverlay(true, () => box.current?.close(), box, opener);
  return createPortal(
    <dialog ref={box} tabIndex={-1} aria-label={label} onKeyDown={onKeyDown} onClick={event => event.stopPropagation()}
      onClose={event => {
        event.stopPropagation();
        if (event.target !== event.currentTarget) return;
        onClose();
        opener.current?.focus({ preventScroll: true });
      }}
      onPointerDown={event => { if (event.target === event.currentTarget) { event.preventDefault(); event.currentTarget.close(); } }}
      className={`enter fixed inset-0 m-0 size-full max-h-none max-w-none items-center justify-center outline-none backdrop:bg-transparent open:flex ${className}`}>
      {children}
    </dialog>, document.body,
  );
}
