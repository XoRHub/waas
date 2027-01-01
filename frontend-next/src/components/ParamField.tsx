import { Fragment, useId, useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Row, withStored } from '@/pages/admin/templates/fields';
import type { ParamMeta } from '@/types';

/**
 * Usual values offered by the hybrid dropdown of non-enum parameters that
 * document a guacd default (see DefaultingField). Display-side sugar only:
 * the registry stays the contract, and anything typed under "Custom…" is
 * still validated server-side against kind/min/max. The parameter's own
 * default is filtered out — it is already the "Default (X)" option.
 */
const SUGGESTED_VALUES: Record<string, string[]> = {
  'font-size': ['10', '12', '14', '16', '18', '24'],
  scrollback: ['1000', '5000', '10000', '100000'],
  backspace: ['127', '8'],
  'terminal-type': ['linux', 'xterm', 'xterm-256color', 'vt100', 'screen'],
};

/** Segmented control: one button per choice, exactly one pressed. */
function Segmented({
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
    <span className="mt-0.5 flex w-full divide-x divide-line-strong overflow-hidden rounded-control border border-line-strong">
      {segments.map((s) => (
        <button
          key={s.value}
          type="button"
          aria-pressed={value === s.value}
          disabled={disabled}
          onClick={() => onChange(s.value)}
          className={`flex-1 px-2 py-1.5 text-xs ${
            value === s.value
              ? 'bg-primary font-medium text-on-primary'
              : 'bg-surface text-muted hover:bg-soft'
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
 * (ignore-cert) is NOT the same as leaving it unset. The wire contract:
 * "" (inherit) / "true" / "false". The session menu only: the forms show
 * the same three states as a list (YesNoField).
 */
function BoolField({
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

type SelectProps = Omit<ComponentProps<'select'>, 'value' | 'onChange'> & {
  value: string;
  onChange: (value: string) => void;
};

/** A list whose first choice, the empty value, inherits. */
function ChoiceField({
  unset,
  options,
  label = (option) => option,
  value,
  onChange,
  ...select
}: SelectProps & { unset: string; options: string[]; label?: (option: string) => string }) {
  return (
    <select
      className="field-sm mt-0.5"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      {...select}
    >
      <option value="">{unset}</option>
      {withStored(options, value ? [value] : []).map((option) => (
        <option key={option} value={option}>
          {label(option)}
        </option>
      ))}
    </select>
  );
}

/** A yes / no as a list: same three states and contract as BoolField. */
export function YesNoField({
  defaultValue,
  unset,
  ...select
}: SelectProps & {
  defaultValue?: string;
  /** Replaces the whole Default label when there is no default value. */
  unset?: string;
}) {
  const { t } = useTranslation();
  const word = (value: string) =>
    value === 'true' ? t('paramField.yes') : value === 'false' ? t('paramField.no') : value;
  return (
    <ChoiceField
      {...select}
      unset={
        !defaultValue && unset
          ? unset
          : t('paramField.boolDefault', { value: word(defaultValue || '—').toLowerCase() })
      }
      options={['true', 'false']}
      label={word}
    />
  );
}

/** Sentinel select value for the free-input branch of DefaultingField —
 * never sent to the backend, only "" or a real value is. */
const CUSTOM = '__custom__';

/**
 * Hybrid dropdown for non-enum params that document a default: the
 * default is an explicitly selectable "Default (X)" option (same model
 * as enum/bool), a few usual values (SUGGESTED_VALUES) follow, and
 * "Custom…" reveals the native text/number input (keeping min/max and
 * the numeric keyboard). Chosen over <datalist>, whose rendering on
 * type=number is inconsistent across browsers and which cannot express
 * "empty = inherit the default" as a pickable option.
 */
function DefaultingField({
  id,
  meta,
  defaultLabel,
  value,
  onChange,
  disabled,
}: {
  id: string;
  meta: ParamMeta;
  defaultLabel: string;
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
        id={id}
        className="field-sm mt-0.5"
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
        <option value="">{defaultLabel}</option>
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
          className="field-sm mt-0.5"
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

/** Marks a setting that applies to the running session. */
export function LiveChip() {
  return <span className="chip bg-ok-bg px-1 py-0 text-[10px] uppercase text-ok-fg">live</span>;
}

/**
 * One guacd parameter input, rendered from the platform registry entry
 * (GET /api/v1/meta/protocols). Kind → widget mapping:
 *   enum → select with the default as first, empty-valued option;
 *   bool → tri-state list (YesNoField — empty = guacd default);
 *   int/string WITH a default → hybrid dropdown (DefaultingField — the
 *     default is a real option, "Custom…" opens the free input);
 *   int/string without one → native number/text input.
 * Every form that touches guacd params goes through this component, so a
 * new registry entry needs zero form code — and a widget change here
 * lands on every screen (connection settings, create dialogs, template
 * editor) at once, deliberately. Only the session menu, which is narrow,
 * stacks the name, the input and the description (`stacked`). The value
 * contract is untouched everywhere: "" means "inherit the default",
 * anything else is sent verbatim.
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
  stacked,
  extra,
}: {
  meta: ParamMeta;
  /** What a layer above the form sets for this param (the template's
   * locked value on the connect-time forms): the default an empty value
   * really inherits, shown in place of the registry's. Leave unset where
   * nothing sits above (template editor, remote machines). */
  inherited?: string;
  /** What an empty value says when there is no default. */
  unset?: string;
  value: string;
  /** Absent: no value input, only the bounds (a setting the template
   * delegates, whose value does not live in its params). */
  onChange?: (value: string) => void;
  disabled?: boolean;
  stacked?: boolean;
  /** What goes with the setting, at the end of its line. */
  extra?: ReactNode;
}) {
  const id = useId();
  const meta = inherited ? { ...registryMeta, default: inherited } : registryMeta;
  // Settings are named after config keys: show words, keep the key on hover.
  const { t } = useTranslation();
  const label = t(`settingLabels.${meta.name}`, { defaultValue: '' });
  const defaultLabel = !stacked
    ? !meta.default && unset
      ? unset
      : t('paramField.boolDefault', { value: meta.default || '—' })
    : meta.kind !== 'enum'
      ? t('paramField.defaultOption', { value: meta.default })
      : meta.default
        ? `(${meta.default})`
        : '—';
  const input = (onChange: (value: string) => void) => {
    switch (meta.kind) {
      case 'enum':
        return (
          <ChoiceField
            id={id}
            unset={defaultLabel}
            options={meta.enum ?? []}
            value={value}
            onChange={onChange}
            disabled={disabled}
          />
        );
      case 'bool':
        return stacked ? (
          <BoolField
            defaultValue={meta.default}
            unset={unset}
            value={value}
            onChange={onChange}
            disabled={disabled}
          />
        ) : (
          <YesNoField
            id={id}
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
            <DefaultingField
              id={id}
              meta={meta}
              defaultLabel={defaultLabel}
              value={value}
              onChange={onChange}
              disabled={disabled}
            />
          );
        }
        return (
          <input
            id={id}
            type="number"
            className="field-sm mt-0.5"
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
            <DefaultingField
              id={id}
              meta={meta}
              defaultLabel={defaultLabel}
              value={value}
              onChange={onChange}
              disabled={disabled}
            />
          );
        }
        return (
          <input
            id={id}
            className="field-sm mt-0.5"
            value={value}
            placeholder={unset}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled}
          />
        );
    }
  };

  const range = meta.min !== undefined && (
    <span className="block text-xs text-muted">
      {meta.min}–{meta.max}
    </span>
  );

  if (!stacked) {
    const name = label || meta.name;
    // A dotted config key breaks between its words first.
    const text =
      label ||
      meta.name.split(/(?<=[._])/).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {part}
        </Fragment>
      ));
    const shown = { className: label ? '' : 'font-mono text-xs', title: label && meta.name };
    return (
      <Row
        name={name}
        label={
          <>
            {onChange ? (
              <label htmlFor={id} {...shown}>
                {text}
              </label>
            ) : (
              <span {...shown}>{text}</span>
            )}
            {meta.live && (
              <>
                {' '}
                <LiveChip />
              </>
            )}
          </>
        }
        help={meta.description}
        extra={extra}
      >
        {onChange ? input(onChange) : range}
      </Row>
    );
  }

  // A <label> around the bool segments would forward every click on the
  // name/description to the first button (labels activate their first
  // labelable descendant), silently resetting the value to "Default".
  const Wrapper = meta.kind === 'bool' || !onChange ? 'div' : 'label';
  return (
    <Wrapper className="block">
      <span className="flex items-baseline justify-between">
        {label ? (
          <span className="text-xs text-muted" title={meta.name}>
            {label}
          </span>
        ) : (
          <span className="font-mono text-xs text-muted">{meta.name}</span>
        )}
        {meta.live && <LiveChip />}
      </span>
      {onChange ? input(onChange) : range}
      <span className="mt-0.5 block text-[11px] leading-tight text-muted">{meta.description}</span>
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
  /** Behind the form's single advanced disclosure. */
  advanced: ParamMeta[];
}

/**
 * Groups a protocol's tunable params into thematic sections, in payload
 * order (the backend sorts by category, so the section order is the
 * registry's canonical one). Within a section, `simple` is always shown
 * and `advanced` sits behind the form's single disclosure; callers only
 * render it when some section's `advanced` is non-empty — otherwise it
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
