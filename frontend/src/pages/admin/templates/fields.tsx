import { cloneElement, useId, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toggleGroup } from '@/components/GroupsPicker';
import { InfoTip } from '@/components/InfoTip';

/** The columns of a setting: its name, its control, what goes with it; one
 * above the other on narrow screens. The controls start where those of
 * FIELD_ROW do (11.75 + 0.75 = 11 + 1.5rem). */
const STACKED_ROW = 'grid grid-cols-1 items-baseline gap-x-3 gap-y-1';
export const SETTING_ROW = `${STACKED_ROW} sm:grid-cols-[11.75rem_15.5rem_minmax(0,1fr)]`;

/** One setting per line: its name, its control, then what goes with the
 * control; one above the other on narrow screens. A labelled group, so that
 * all of it reads with the name of its row. */
export function Row({
  name,
  label = name,
  help,
  extra,
  stacked,
  children,
}: {
  name: string;
  /** The name as shown, when it is more than its text. */
  label?: ReactNode;
  /** What the setting is, in a bubble next to its name. */
  help?: string;
  extra?: ReactNode;
  /** A cell of a grid: always one above the other, and the bubble spans the
   * positioned box around the grid. */
  stacked?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    // relative: the InfoTip bubble spans its nearest positioned ancestor.
    <div
      role="group"
      aria-labelledby={id}
      className={stacked ? STACKED_ROW : `relative ${SETTING_ROW}`}
    >
      <div className="text-label wrap-anywhere text-ink">
        <span id={id}>{label}</span>{' '}
        {help && <InfoTip label={t('paramField.about', { name })}>{help}</InfoTip>}
      </div>
      <div className="min-w-0 space-y-1">{children}</div>
      {extra && <div className="text-sm text-muted">{extra}</div>}
    </div>
  );
}

/** A row of the page: what stands left names what stands right, and sits
 * above it on narrow screens. */
export const FIELD_ROW = 'grid items-baseline gap-x-6 gap-y-1 sm:grid-cols-[11rem_minmax(0,1fr)]';
export const FIELD_LABEL = 'text-label font-semibold text-ink';
/** In the control's column, under it. */
export const FIELD_HINT = 'text-hint text-muted sm:col-start-2';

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
          <span className="text-label text-muted">{label}</span>
          <input
            className="field mt-0.5 font-mono"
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
