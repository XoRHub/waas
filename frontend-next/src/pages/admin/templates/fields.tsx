import { useId, type ReactNode } from 'react';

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
      <span id={id} className="text-xs text-muted">
        {label}
      </span>
      {children}
      {hint && (
        <span className="mt-0.5 block font-mono text-[11px] leading-tight text-muted">{hint}</span>
      )}
    </div>
  );
}
