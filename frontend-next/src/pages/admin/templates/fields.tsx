import { cloneElement, useId, type ReactElement, type ReactNode } from 'react';
import { toggleGroup } from '@/components/GroupsPicker';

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

/** A row of the page: what stands left names what stands right, and sits
 * above it on narrow screens. */
export const FIELD_ROW = 'grid items-baseline gap-x-6 gap-y-1 sm:grid-cols-[11rem_minmax(0,1fr)]';
export const FIELD_LABEL = 'text-sm font-semibold text-ink';
/** In the control's column, under it. */
export const FIELD_HINT = 'text-xs text-muted sm:col-start-2';

/** Several controls of the page under one label on the left: a group, so
 * that each reads with the name of its row. */
export function FieldGroup({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const hintId = useId();
  return (
    <div
      className={FIELD_ROW}
      role="group"
      aria-labelledby={id}
      aria-describedby={hint ? hintId : undefined}
    >
      <span id={id} className={FIELD_LABEL}>
        {label}
      </span>
      <div className="min-w-0">{children}</div>
      {hint && (
        <p id={hintId} className={FIELD_HINT}>
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * One control of the page with its label on the left. `children` is the
 * control alone: the hint stays out of the label, so out of its name.
 */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactElement<{ 'aria-describedby'?: string }>;
}) {
  const hintId = useId();
  return (
    <div className={FIELD_ROW}>
      {/* contents: the label's two halves are cells of the row's grid. */}
      <label className="contents">
        <span className={FIELD_LABEL}>{label}</span>
        {hint ? cloneElement(children, { 'aria-describedby': hintId }) : children}
      </label>
      {hint && (
        <p id={hintId} className={FIELD_HINT}>
          {hint}
        </p>
      )}
    </div>
  );
}

/** Known choices, then the ones a stored object holds beyond them: shown,
 * so that they can be seen and dropped. */
export const withStored = (known: string[], stored: string[]) => [
  ...new Set([...known, ...stored]),
];

/** Several choices of a list, each a checkbox. */
export function Checks({
  options,
  value,
  onChange,
  label = (option) => option,
  title,
}: {
  options: string[];
  value: string[];
  onChange: (value: string[]) => void;
  label?: (option: string) => string;
  /** What an option means, on hover. */
  title?: (option: string) => string | undefined;
}) {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {options.map((option) => (
        <label
          key={option}
          title={title?.(option)}
          className="flex items-center gap-2 text-sm text-ink"
        >
          <input
            type="checkbox"
            checked={value.includes(option)}
            onChange={() => onChange(toggleGroup(value, option))}
          />
          {label(option)}
        </label>
      ))}
    </div>
  );
}

/** Kubernetes quantities side by side, each under its name. */
export function Quantities<K extends string>({
  fields,
  value,
  onChange,
}: {
  fields: readonly (readonly [key: K, label: string, placeholder: string])[];
  value: Partial<Record<K, string>> | undefined;
  onChange: (value: Partial<Record<K, string>>) => void;
}) {
  return (
    <div
      className={`grid grid-cols-2 gap-3 ${fields.length > 2 ? 'max-w-xl sm:grid-cols-3' : 'max-w-sm'}`}
    >
      {fields.map(([key, label, placeholder]) => (
        <label key={key} className="block">
          <span className="text-xs text-muted">{label}</span>
          <input
            className="field-sm mt-0.5 font-mono"
            value={value?.[key] ?? ''}
            placeholder={placeholder}
            onChange={(e) =>
              onChange({ ...value, [key]: e.target.value } as Partial<Record<K, string>>)
            }
          />
        </label>
      ))}
    </div>
  );
}
