import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ParamMeta } from '@/types';

const fieldClass =
  'mt-0.5 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white';

/**
 * Usual values offered by the hybrid dropdown of non-enum parameters that
 * document a guacd default (see DefaultingField). Display-side sugar only:
 * the registry stays the contract, and anything typed under "Custom…" is
 * still validated server-side against kind/min/max. The parameter's own
 * default is filtered out — it is already the "(default: X)" option.
 */
const SUGGESTED_VALUES: Record<string, string[]> = {
  'font-size': ['10', '12', '14', '16', '18', '24'],
  scrollback: ['1000', '5000', '10000', '100000'],
  backspace: ['127', '8'],
  'terminal-type': ['linux', 'xterm', 'xterm-256color', 'vt100', 'screen'],
};

/** Segmented control: one button per choice, exactly one pressed. */
export function Segmented({
  segments,
  value,
  onChange,
  disabled,
}: {
  segments: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <span className="mt-0.5 flex w-full divide-x divide-slate-300 overflow-hidden rounded-md border border-slate-300 dark:divide-slate-600 dark:border-slate-600">
      {segments.map((s) => (
        <button
          key={s.value}
          type="button"
          aria-pressed={value === s.value}
          disabled={disabled}
          onClick={() => onChange(s.value)}
          className={`flex-1 px-2 py-1.5 text-xs ${
            value === s.value
              ? 'bg-blue-600 font-medium text-white'
              : 'bg-white text-slate-600 hover:bg-slate-100 dark:bg-slate-700 dark:text-slate-300 dark:hover:bg-slate-600'
          } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
        >
          {s.label}
        </button>
      ))}
    </span>
  );
}

/**
 * Tri-state segmented control for KindBool. A binary toggle cannot say
 * "no preference, let guacd decide" — and that third state matters: an
 * admin forcing `false` on a param whose guacd default is `true`
 * (ignore-cert) is NOT the same as leaving it unset. The wire contract is
 * untouched: "" (inherit) / "true" / "false", exactly like the old
 * tri-state <select>, but all three states are now visible at a glance.
 * Exported for the KasmVNC editor, whose bool options follow the same
 * contract (empty = the image default).
 */
export function BoolField({
  defaultValue,
  unset,
  value,
  onChange,
  disabled,
}: {
  /** Shown in the Default segment; empty renders as "—". */
  defaultValue?: string;
  /** Replaces the whole Default label when there is no default value. */
  unset?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const segments = [
    {
      value: '',
      label:
        !defaultValue && unset
          ? unset
          : t('paramField.boolDefault', { value: defaultValue || '—' }),
    },
    { value: 'true', label: t('paramField.boolOn') },
    { value: 'false', label: t('paramField.boolOff') },
  ];
  return <Segmented segments={segments} value={value} onChange={onChange} disabled={disabled} />;
}

/** Sentinel select value for the free-input branch of DefaultingField —
 * never sent to the backend, only "" or a real value is. */
const CUSTOM = '__custom__';

/**
 * Hybrid dropdown for non-enum params that document a default: the
 * default is an explicitly selectable "(default: X)" option (same model
 * as enum/bool), a few usual values (SUGGESTED_VALUES) follow, and
 * "Custom…" reveals the native text/number input (keeping min/max and
 * the numeric keyboard). Chosen over <datalist>, whose rendering on
 * type=number is inconsistent across browsers and which cannot express
 * "empty = inherit the default" as a pickable option.
 */
function DefaultingField({
  meta,
  value,
  onChange,
  disabled,
}: {
  meta: ParamMeta;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const suggestions = (SUGGESTED_VALUES[meta.name] ?? []).filter((v) => v !== meta.default);
  // Sticky: once in custom mode, clearing the input (value "") must not
  // snap the select back to the default option mid-typing.
  const [customMode, setCustomMode] = useState(false);
  const isCustom = customMode || (value !== '' && !suggestions.includes(value));
  return (
    <>
      <select
        className={fieldClass}
        value={isCustom ? CUSTOM : value}
        disabled={disabled}
        onChange={(e) => {
          if (e.target.value === CUSTOM) {
            setCustomMode(true);
          } else {
            setCustomMode(false);
            onChange(e.target.value);
          }
        }}
      >
        <option value="">{t('paramField.defaultOption', { value: meta.default })}</option>
        {suggestions.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
        <option value={CUSTOM}>{t('paramField.custom')}</option>
      </select>
      {isCustom && (
        <input
          type={meta.kind === 'int' ? 'number' : 'text'}
          className={fieldClass}
          value={value}
          min={meta.min}
          max={meta.max}
          placeholder={meta.default}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          aria-label={t('paramField.customValue', { name: meta.name })}
        />
      )}
    </>
  );
}

/**
 * One guacd parameter input, rendered from the platform registry entry
 * (GET /api/v1/meta/protocols). Kind → widget mapping:
 *   enum → select with the default as first, empty-valued option;
 *   bool → tri-state segmented control (BoolField — empty = guacd default);
 *   int/string WITH a default → hybrid dropdown (DefaultingField — the
 *     default is a real option, "Custom…" opens the free input);
 *   int/string without one → native number/text input.
 * Every form that touches guacd params goes through this component, so a
 * new registry entry needs zero form code — and a widget change here
 * lands on every screen (connection settings, create dialogs, template
 * editor, session overlay) at once, deliberately: a bool means the same
 * thing everywhere. The value contract is untouched everywhere: "" means
 * "inherit the default", anything else is sent verbatim.
 *
 * Fields render independently of each other: any cross-field conditional
 * lives one level up, in ProtocolParamsForm (today only the audio-port
 * section gated by enable-audio — see audioEnabled in ProtocolTabs.tsx).
 */
export function ParamField({
  meta: registryMeta,
  inherited,
  unset,
  value,
  onChange,
  disabled,
}: {
  meta: ParamMeta;
  /** What a layer above the form sets for this param (the template's
   * locked value on the connect-time forms): the default an empty value
   * really inherits, shown in place of the registry's. Leave unset where
   * nothing sits above (template editor, remote machines). */
  inherited?: string;
  /** What an empty bool or number input says when there is no default. */
  unset?: string;
  value: string;
  /** Absent: no value input, only the bounds (a setting the template
   * delegates, whose value does not live in its params). */
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  const meta = inherited ? { ...registryMeta, default: inherited } : registryMeta;
  // Settings are named after config keys: show words, keep the key on hover.
  const { t } = useTranslation();
  const label = t(`settingLabels.${meta.name}`, { defaultValue: '' });
  const input = (onChange: (value: string) => void) => {
    switch (meta.kind) {
      case 'enum':
        return (
          <select
            className={fieldClass}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled}
          >
            <option value="">{meta.default ? `(${meta.default})` : '—'}</option>
            {meta.enum?.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        );
      case 'bool':
        return (
          <BoolField
            defaultValue={meta.default}
            unset={unset}
            value={value}
            onChange={onChange}
            disabled={disabled}
          />
        );
      case 'int':
        if (meta.default) {
          return (
            <DefaultingField meta={meta} value={value} onChange={onChange} disabled={disabled} />
          );
        }
        return (
          <input
            type="number"
            className={fieldClass}
            value={value}
            min={meta.min}
            max={meta.max}
            placeholder={unset}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled}
          />
        );
      default:
        if (meta.default) {
          return (
            <DefaultingField meta={meta} value={value} onChange={onChange} disabled={disabled} />
          );
        }
        return (
          <input
            className={fieldClass}
            value={value}
            placeholder={meta.default}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled}
          />
        );
    }
  };

  // A <label> around the bool segments would forward every click on the
  // name/description to the first button (labels activate their first
  // labelable descendant), silently resetting the value to "Default".
  const Wrapper = meta.kind === 'bool' || !onChange ? 'div' : 'label';
  return (
    <Wrapper className="block">
      <span className="flex items-baseline justify-between">
        {label ? (
          <span className="text-xs text-slate-600 dark:text-slate-300" title={meta.name}>
            {label}
          </span>
        ) : (
          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{meta.name}</span>
        )}
        {meta.live && (
          <span className="rounded bg-emerald-100 px-1 text-[10px] uppercase text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">
            live
          </span>
        )}
      </span>
      {onChange
        ? input(onChange)
        : meta.min !== undefined && (
            <span className="block text-xs text-slate-600 dark:text-slate-300">
              {meta.min}–{meta.max}
            </span>
          )}
      <span className="mt-0.5 block text-[11px] leading-tight text-slate-400 dark:text-slate-500">
        {meta.description}
      </span>
    </Wrapper>
  );
}

/** The registry entries for one protocol, filtered by tier and (optionally)
 * an allow-list of names. */
export function paramsFor(
  meta: { name: string; params: ParamMeta[] | null }[] | undefined,
  protocol: string,
  tiers: ParamMeta['tier'][],
  allowList?: string[],
): ParamMeta[] {
  const entry = meta?.find((m) => m.name === protocol);
  if (!entry) return [];
  // Defensive on top of the API contract ("params is always an array"):
  // a protocol without registry entries (kasmvnc) crashed every param
  // form here when the backend leaked null.
  return (entry.params ?? []).filter(
    (p) => tiers.includes(p.tier) && (!allowList || allowList.includes(p.name)),
  );
}

/** One thematic section of a protocol's param form. */
export interface ParamSection {
  category: ParamMeta['category'];
  /** Always visible. */
  simple: ParamMeta[];
  /** Behind the section's advanced disclosure. */
  advanced: ParamMeta[];
}

/**
 * Groups a protocol's tunable params into thematic sections, in payload
 * order (the backend sorts by category, so the section order is the
 * registry's canonical one). Within a section, `simple` is always shown
 * and `advanced` sits behind the section's disclosure; callers only
 * render the disclosure when `advanced` is non-empty — otherwise it
 * would look inert (the old "show advanced parameters does nothing"
 * bug: templates rarely delegate advanced-tier params, so with an
 * allow-list there was nothing to reveal, and admins were wrongly kept
 * inside the allow-list too).
 *
 * Placement is purely tier-driven; the allow-list only filters. It is
 * matched literally against parameter NAMES — a raw `cat:X` entry never
 * belongs here (the api-server resolves selectors into
 * resolvedUserParams before the list reaches a form). Empty sections
 * are dropped.
 */
export function sectionedParams(
  meta: { name: string; params: ParamMeta[] | null }[] | undefined,
  protocol: string,
  allowList?: string[],
): ParamSection[] {
  const sections: ParamSection[] = [];
  const byCategory = new Map<ParamMeta['category'], ParamSection>();
  for (const p of paramsFor(meta, protocol, ['ui', 'advanced'], allowList)) {
    let section = byCategory.get(p.category);
    if (!section) {
      section = { category: p.category, simple: [], advanced: [] };
      byCategory.set(p.category, section);
      sections.push(section);
    }
    (p.tier === 'advanced' ? section.advanced : section.simple).push(p);
  }
  return sections;
}
