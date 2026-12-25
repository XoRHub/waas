import { useId, type ReactNode } from 'react';

// Shared input styling for the template editor sections. One definition
// for the whole folder — new sections import these instead of pasting
// the class string again (audit-2 C10: the copy count only ever grew).
export const field =
  'mt-1 w-full rounded-md border border-slate-300 px-3 py-2 dark:border-slate-600 dark:bg-slate-700 dark:text-white';
export const fieldSm =
  'mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white';

/** Label + control + hint, laid out like ParamField (which can't host
 * a friendly label: its label IS the parameter name). A labelled group,
 * so the segmented buttons inside read with their row's name. */
export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="block" role="group" aria-labelledby={id}>
      <span id={id} className="text-xs text-slate-500 dark:text-slate-400">
        {label}
      </span>
      {children}
      {hint && (
        <span className="mt-0.5 block font-mono text-[11px] leading-tight text-slate-400 dark:text-slate-500">
          {hint}
        </span>
      )}
    </div>
  );
}
