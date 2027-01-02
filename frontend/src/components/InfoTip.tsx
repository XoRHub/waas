import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { useEscape } from '@/hooks/useEscape';

/**
 * A button explaining itself in a bubble, by default under the nearest
 * relative box so that it never overflows it. Shown on mouse hover, keyboard
 * focus and touch tap (iOS does not focus a tapped button); Escape closes it.
 */
export function Hint({
  tip,
  bubbleClassName = 'inset-x-2 top-full mt-1',
  children,
  onClick,
  ...button
}: { tip: ReactNode; bubbleClassName?: string } & ComponentProps<'button'>) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  // The pointer of the press under way, and whether the bubble was open then.
  const press = useRef<{ pointer: string; open: boolean }>(undefined);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  useEscape(open, close);
  // A tapped bubble has no hover or focus to lose: a press elsewhere closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return (
    <span
      ref={root}
      className="contents"
      onPointerEnter={(e) => e.pointerType === 'mouse' && setOpen(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && close()}
    >
      <button
        type="button"
        aria-describedby={id}
        onPointerDown={(e) => (press.current = { pointer: e.pointerType, open })}
        onClick={(e) => {
          // Not a flip of the current state: the tap may have focused it open.
          if (press.current && press.current.pointer !== 'mouse') setOpen(!press.current.open);
          press.current = undefined;
          onClick?.(e);
        }}
        // focus-visible: a mouse click leaves nothing open.
        onFocus={(e) => e.target.matches(':focus-visible') && setOpen(true)}
        onBlur={close}
        {...button}
        className={`focus-ring ${button.className ?? ''}`}
      >
        {children}
      </button>
      <span
        id={id}
        role="tooltip"
        className={`pointer-events-none absolute z-30 space-y-1 whitespace-normal break-words rounded-control bg-ink px-3 py-2 text-left text-sm font-normal text-surface shadow-lg ${bubbleClassName} ${
          open ? 'block' : 'hidden'
        }`}
      >
        {tip}
      </span>
    </span>
  );
}

/** A small "?" button carrying a Hint. */
export function InfoTip({ label, children }: { label: string; children: string }) {
  return (
    <span className="inline-flex align-middle">
      <Hint
        aria-label={label}
        tip={children}
        // No top: the bubble stays under the button, wherever it sits.
        bubbleClassName="inset-x-0 mt-5"
        // before: an area wide enough to tap around the small circle.
        className="relative inline-flex h-4 w-4 cursor-help items-center justify-center rounded-chip bg-line text-xs font-semibold text-ink before:absolute before:-inset-1.5 pointer-coarse:before:-inset-3.5"
      >
        ?
      </Hint>
    </span>
  );
}
