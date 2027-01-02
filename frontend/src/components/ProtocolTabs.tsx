import type { ReactNode } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon, LockMark } from '@/components/Icon';
import { ParamField, sectionedParams } from '@/components/ParamField';
import { YamlEditor } from '@/components/YamlEditor';
import { useEscape } from '@/hooks/useEscape';
import { hasNativeConfig, protocolLabel } from '@/lib/viewers/registry';
import { leaves, scalarText, type Tree } from '@/lib/kasmvnc';
import { SETTING_ROW } from '@/pages/admin/templates/fields';
import { parseDocument } from 'yaml';
import type { ParamMeta, ProtocolMeta } from '@/types';

/**
 * Why a protocol tab cannot be removed right now, or null when it can.
 * Pure on purpose (tested): every tabs consumer shares the exact same
 * edge-case behavior — a locked protocol (imposed by the template) is
 * never removable, and the LAST protocol of a set is only removable
 * when the consumer declares an empty set valid (`allowEmpty`): the
 * template editor does (emptying the list is the way out of an
 * exclusive-protocol template such as a kasmvnc-only one; its save is
 * held until a protocol is added), a remote machine does not (zero
 * endpoints is not a reachable machine, and the API rejects it).
 */
export function protocolRemovalBlock(opts: {
  count: number;
  locked?: boolean;
  allowEmpty?: boolean;
}): 'last' | 'locked' | null {
  if (opts.locked) return 'locked';
  if (!opts.allowEmpty && opts.count <= 1) return 'last';
  return null;
}

/**
 * Tab bar over the protocols of a workspace/template: one tab per
 * protocol (VNC/RDP/SSH — whatever is configured) instead of one endless
 * vertical form. Used by the user connection settings, the create
 * dialogs AND the admin template editor, so all always look and behave
 * the same.
 *
 * The add/remove mechanic is OPT-IN and shared: `addable`+`onAdd` render
 * a "+" opening the list of protocols not configured yet (explicit
 * choice — never "add the first unused one"); `onRemove` renders a ✕ on
 * the active tab, confirmation included. Removal guards (last protocol,
 * template-locked protocol) are centralized in protocolRemovalBlock.
 */
export function ProtocolTabs({
  protocols,
  active,
  onSelect,
  badge,
  trailing,
  addable,
  onAdd,
  onRemove,
  locked,
  allowEmpty,
}: {
  protocols: string[];
  active: string;
  onSelect: (protocol: string) => void;
  /** Optional marker rendered inside a tab (e.g. ● on the chosen one),
   * and next to a protocol of the "+" menu. */
  badge?: (protocol: string) => ReactNode;
  /** Optional element after the tabs. */
  trailing?: ReactNode;
  /** Protocols offered by the "+" menu (not configured yet + allowed). */
  addable?: string[];
  onAdd?: (protocol: string) => void;
  /** When set, the active tab gets a confirm-guarded remove button. */
  onRemove?: (protocol: string) => void;
  /** Template-imposed protocols: shown with a lock, never removable. */
  locked?: (protocol: string) => boolean;
  /** The consumer has a valid zero-protocol state: the last tab stays
   * removable (template editor); leave unset where at least one
   * protocol must remain (remote machines). */
  allowEmpty?: boolean;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  useEscape(menuOpen, () => setMenuOpen(false));

  const removeButton = (p: string) => {
    if (!onRemove) return null;
    const block = protocolRemovalBlock({
      count: protocols.length,
      locked: locked?.(p),
      allowEmpty,
    });
    if (block === 'locked') {
      return <LockMark label={t('protocolTabs.locked')} />;
    }
    const label =
      block === 'last'
        ? t('protocolTabs.lastProtocol')
        : t('protocolTabs.remove', { protocol: protocolLabel(p) });
    return (
      <button
        type="button"
        disabled={Boolean(block)}
        title={label}
        aria-label={label}
        onClick={() => {
          if (block) return;
          if (window.confirm(t('protocolTabs.removeConfirm', { protocol: protocolLabel(p) }))) {
            onRemove(p);
          }
        }}
        className={`focus-ring -mr-1 rounded-chip px-1 text-xs pointer-coarse:min-h-11 ${
          block ? 'cursor-not-allowed opacity-30' : 'text-muted hover:bg-error-bg hover:text-danger'
        }`}
      >
        ✕
      </button>
    );
  };

  return (
    <div className="flex items-center gap-1 border-b border-line">
      {protocols.map((p) => {
        const remove = p === active && removeButton(p);
        return (
          <div
            key={p}
            className={`-mb-px flex items-center gap-1.5 rounded-t-control border-x border-t text-sm font-medium ${
              remove ? 'pr-3' : ''
            } ${
              p === active
                ? 'border-line bg-surface text-primary-ink'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            <button
              type="button"
              aria-current={p === active ? 'true' : undefined}
              onClick={() => onSelect(p)}
              className={`focus-ring flex items-center gap-1.5 py-1.5 pl-3 pointer-coarse:min-h-11 ${remove ? '' : 'pr-3'}`}
            >
              {protocolLabel(p)}
              {badge?.(p)}
            </button>
            {remove}
          </div>
        );
      })}
      {onAdd && (addable?.length ?? 0) > 0 && (
        <span className="relative pb-1">
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            className="focus-ring text-sm text-primary-ink hover:underline pointer-coarse:min-h-11"
          >
            + {t('protocolTabs.add')}
          </button>
          {menuOpen && (
            <span className="menu absolute left-0 top-full z-20 mt-1 flex min-w-28 flex-col overflow-hidden">
              {addable!.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onAdd(p);
                  }}
                  className="focus-ring flex items-center gap-1.5 px-3 py-1.5 text-left text-sm text-ink hover:bg-soft focus-visible:-outline-offset-2 pointer-coarse:min-h-11"
                >
                  {protocolLabel(p)}
                  {badge?.(p)}
                </button>
              ))}
            </span>
          )}
        </span>
      )}
      {trailing && <span className="ml-auto pb-1">{trailing}</span>}
    </div>
  );
}

/**
 * True when the form's enable-audio resolves to true: the user/admin
 * value wins, an unset value ("" = inherit) falls back to the template's
 * locked value (placeholders). Exported for its unit tests.
 */
export function audioEnabled(
  protocol: string,
  values: Record<string, string>,
  placeholders?: Record<string, string>,
): boolean {
  if (protocol !== 'vnc') return false;
  const value = values['enable-audio'] ?? '';
  return value !== '' ? value === 'true' : placeholders?.['enable-audio'] === 'true';
}

/**
 * Read-only viewer of the admin-managed KasmVNC configuration. KasmVNC
 * deliberately has no connect-time parameter — its config does not
 * travel through guacd — but a config still exists and applies (that is
 * where a read-only session or a resolution lives), so users get to SEE
 * it instead of the misleading "no tunable parameters" message. Two
 * variants for the two read paths: 'template' = the admin's raw text
 * (creation dialog, workspace not born yet), 'effective' = the merged
 * content the operator materialized for the workspace (template + policy
 * clipboard layer). Never editable here: the shared YamlEditor renders
 * it read-only — same highlighting and gutter as the admin editor,
 * typing blocked.
 */
export function KasmVNCConfigView({
  config,
  variant,
  heading = true,
}: {
  config: string;
  variant: 'template' | 'effective';
  /** Off where the caller already titles it. */
  heading?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      {heading && <h3 className="block-title">{t('portal.kasmvncManagedConfig')}</h3>}
      <p className="text-hint opacity-60">
        {variant === 'effective'
          ? t('portal.kasmvncManagedConfigHintEffective')
          : t('portal.kasmvncManagedConfigHintTemplate')}
      </p>
      {config.trim() !== '' ? (
        // Same YAML rendering as the admin editor, typing blocked. Frame
        // sized to the content, between 10 lines (never an empty-looking
        // box) and 20, with the textarea's native scroll past that.
        <YamlEditor
          value={config}
          onChange={() => {}}
          readOnly
          rows={Math.max(8, Math.min(20, config.trimEnd().split('\n').length + 1))}
        />
      ) : (
        <p className="text-hint italic opacity-60">{t('portal.kasmvncManagedConfigEmpty')}</p>
      )}
    </div>
  );
}

/**
 * The settings of a protocol that stand in for connect-time params (only
 * protocols without any have them), narrowed to the delegated names
 * (undefined = all of them: admins, template editor).
 */
export function delegatedSettings(
  meta: ProtocolMeta[] | undefined,
  protocol: string,
  allowList?: string[],
): ParamMeta[] {
  const served = meta?.find((m) => m.name === protocol);
  if (!served || served.params?.length) return [];
  return (served.settings ?? []).filter((s) => !allowList || allowList.includes(s.name));
}

/**
 * The user's own values for the delegated settings of a workspace (stored
 * in its overrides, not in the profile). Nothing delegated = nothing shown.
 */
export function UserSettingsForm({
  meta,
  protocol,
  allowList,
  templateConfig,
  values,
  onChange,
}: {
  meta: ProtocolMeta[] | undefined;
  protocol: string;
  allowList?: string[];
  /** The template's native config, what an unset value falls back to;
   * undefined = template unknown, nothing is claimed. */
  templateConfig?: string;
  values: Record<string, string>;
  onChange: (name: string, value: string) => void;
}) {
  const { t } = useTranslation();
  const params = delegatedSettings(meta, protocol, allowList);
  if (params.length === 0) return null;
  const inForce = Object.fromEntries(
    Object.entries(leaves((parseDocument(templateConfig ?? '').toJS() ?? {}) as Tree)).map(
      ([key, value]) => [key, scalarText(value)],
    ),
  );
  return (
    <ProtocolParamsForm
      title={t('portal.userSettings')}
      hint={t('portal.userSettingsHint')}
      meta={meta?.map((m) => (m.name === protocol ? { ...m, params } : m))}
      protocol={protocol}
      values={values}
      onChange={onChange}
      placeholders={inForce}
      unset={templateConfig === undefined ? undefined : t('paramField.imageDefault')}
    />
  );
}

/**
 * The registry-driven parameter form of ONE protocol, grouped into the
 * registry's thematic sections (display, audio, …): the simple params are
 * always visible, the advanced ones of every section sit behind a single
 * disclosure. Values are re-validated server-side. Shared
 * between the workspace settings page (instance context: the
 * template's resolved allow-list applies, admins bypass) and the
 * template editor (admin context: no allow-list, plus per-param and
 * per-section extra slots for the delegation controls).
 */
export function ProtocolParamsForm({
  meta,
  protocol,
  title,
  hint,
  values,
  onChange,
  allowList,
  placeholders,
  unset,
  renderParamExtra,
  delegated,
  renderSectionExtra,
  audioPortExposed,
  onAudioPortChange,
  kasmvncConfig,
}: {
  meta: ProtocolMeta[] | undefined;
  protocol: string;
  /** "<protocol> settings" when omitted. */
  title?: string;
  /** Said once, under the title. */
  hint?: string;
  values: Record<string, string>;
  /** Absent: the params are listed without value inputs. */
  onChange?: (name: string, value: string) => void;
  /** Tunable names — pass the server-resolved flat list
   * (resolvedUserParams: cat: selectors already expanded); undefined =
   * every non-platform parameter (admin/owner). */
  allowList?: string[];
  /** Defaults shown as placeholders (e.g. the template's locked params). */
  placeholders?: Record<string, string>;
  /** See ParamField. */
  unset?: string;
  renderParamExtra?: (param: ParamMeta) => ReactNode;
  /** Template editor only: the param is open to the users. */
  delegated?: (param: ParamMeta) => boolean;
  /** Template editor only: extra control in a section's heading row
   * (the "allow the whole category" toggle). */
  renderSectionExtra?: (category: ParamMeta['category']) => ReactNode;
  /** Whether the template exposes the PulseAudio port (4713). */
  audioPortExposed?: boolean;
  /**
   * Template editor only: makes the audio-port section an editable
   * checkbox driving the CR's exposeAudioPort. Absent (user dialogs),
   * the section is a read-only status — users cannot mutate the
   * template, they get told whether audio can actually stream.
   */
  onAudioPortChange?: (exposed: boolean) => void;
  /**
   * kasmvnc only: the admin-managed configuration shown read-only —
   * {content, variant} per KasmVNCConfigView. When absent (remote
   * machines, other protocols) the form keeps its usual behavior,
   * including the no-tunable-params message.
   */
  kasmvncConfig?: { content: string; variant: 'template' | 'effective' };
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const all = sectionedParams(meta, protocol, allowList);
  const sections = open ? all : all.filter((s) => s.simple.length > 0);
  const advanced = all.flatMap((s) => s.advanced);
  const hiddenCount = open ? 0 : advanced.filter((p) => values[p.name] || delegated?.(p)).length;
  // First cross-field conditional rendering in the param forms: the
  // audio-port section only exists while enable-audio resolves to true.
  // Deliberately a hardcoded `enable-audio && <section>` — one registry
  // param gating one CR field — NOT a generic inter-field dependency
  // mechanism; revisit if more of these appear.
  const showAudioPort = audioEnabled(protocol, values, placeholders);
  // Rendered INSIDE the audio section (right below enable-audio) so the
  // control is seen where the decision is made; the audio section can be
  // absent while showAudioPort is true (allow-list without audio params
  // but template-locked enable-audio) — bottom-of-form fallback then.
  const audioPortControl = !showAudioPort ? null : onAudioPortChange ? (
    <label className="flex items-start gap-2 text-sm text-muted">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={audioPortExposed ?? false}
        onChange={(e) => onAudioPortChange(e.target.checked)}
      />
      <span>
        {t('protocolTabs.exposeAudioPort')}
        <span className="block text-hint text-muted">{t('protocolTabs.exposeAudioPortHint')}</span>
      </span>
    </label>
  ) : audioPortExposed ? (
    <p className="text-hint text-muted">{t('protocolTabs.audioPortExposed')}</p>
  ) : (
    <p className="rounded-control bg-wait-bg px-2 py-1.5 text-hint text-wait-fg">
      {t('protocolTabs.audioPortMissing')}
    </p>
  );
  const hasAudioSection = sections.some((s) => s.category === 'audio');

  const renderField = (pm: ParamMeta) => (
    <ParamField
      key={pm.name}
      meta={pm}
      inherited={placeholders?.[pm.name]}
      unset={unset}
      value={values[pm.name] ?? ''}
      onChange={onChange && ((value) => onChange(pm.name, value))}
      extra={renderParamExtra?.(pm)}
    />
  );

  const nativeConfig = hasNativeConfig(protocol) ? kasmvncConfig : undefined;
  // Without a title, a line of text is no block.
  const titled = nativeConfig !== undefined || all.length > 0;
  return (
    <div className={`space-y-5 ${titled ? 'block-section' : ''}`}>
      {nativeConfig ? (
        // Not "no parameters": the kasmvnc config exists and applies, it
        // just does not travel through userParams/guacd — show it.
        <KasmVNCConfigView config={nativeConfig.content} variant={nativeConfig.variant} />
      ) : all.length > 0 ? (
        <>
          <div>
            <h3 className="block-title">
              {title ?? t('protocolTabs.settingsTitle', { protocol: protocolLabel(protocol) })}
            </h3>
            {hint && <p className="text-hint text-muted">{hint}</p>}
          </div>
          {sections.map((section) => (
            <section key={section.category} className="category-section space-y-3">
              {(sections.length > 1 || renderSectionExtra) && (
                <div className={SETTING_ROW}>
                  <h4 className="category-title sm:col-span-2">
                    {t(`protocolTabs.paramCategory.${section.category}`, section.category)}
                  </h4>
                  {renderSectionExtra?.(section.category)}
                </div>
              )}
              {section.simple.map(renderField)}
              {section.category === 'audio' && audioPortControl}
              {open && section.advanced.map(renderField)}
            </section>
          ))}
          {advanced.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="focus-ring flex items-center gap-2 rounded-control text-left text-sm font-semibold text-muted hover:text-ink"
            >
              <Icon name="chevron" className={`size-4 shrink-0 ${open ? '' : '-rotate-90'}`} />
              <span>
                {t(open ? 'protocolTabs.hideAdvanced' : 'protocolTabs.showAdvanced')}
                {hiddenCount > 0 &&
                  ` (${t(delegated ? 'protocolTabs.changedOrEditable' : 'protocolTabs.changed', {
                    count: hiddenCount,
                  })})`}
              </span>
            </button>
          )}
        </>
      ) : (
        <p className="text-hint text-muted">{t('portal.noTunableParams')}</p>
      )}
      {!hasAudioSection && audioPortControl}
    </div>
  );
}
