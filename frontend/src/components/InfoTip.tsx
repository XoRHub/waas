import { useId } from 'react';

/** A small "?" button whose bubble shows on hover and keyboard focus (not hover-only). */
export function InfoTip({ label, children }: { label: string; children: string }) {
  const id = useId();
  return (
    <span className="group inline-flex align-middle normal-case tracking-normal">
      <button
        type="button"
        aria-label={label}
        aria-describedby={id}
        className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center rounded-full bg-slate-200 text-[9px] font-semibold text-slate-600 dark:bg-slate-600 dark:text-slate-200"
      >
        ?
      </button>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none absolute inset-x-0 z-30 mt-5 hidden whitespace-normal break-words rounded-md border border-slate-600 bg-slate-800 px-3 py-2 text-left text-xs font-normal text-white shadow-lg group-focus-within:block group-hover:block dark:bg-slate-950"
      >
        {children}
      </span>
    </span>
  );
}
