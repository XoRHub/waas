import { useTranslation } from 'react-i18next';
import type { TemplateProtocolInput } from '@/hooks/useApi';
import { Icon } from '@/components/Icon';
import { delegatedSettings, ProtocolParamsForm, ProtocolTabs } from '@/components/ProtocolTabs';
import { AMBER_PILL_CLASS } from '@/lib/badges';
import { protocolLabel, protocolMetaOf } from '@/lib/viewers/registry';
import { categoryDelegated, paramDelegated, toggleCategory, toggleName } from '@/lib/userParams';
import type { ProtocolMeta } from '@/types';
import { Field } from './fields';

/** What choosing an experimental protocol means. A notice, never a gate:
 * the save goes through. */
export function ExperimentalNotice({ protocol }: { protocol: string }) {
  const { t } = useTranslation();
  return (
    <p className="flex items-start gap-2.5 rounded-control bg-wait-bg px-3.5 py-2.5 text-sm text-wait-fg">
      <Icon name="alert" className="mt-0.5 size-4.5" />
      {t('admin.templatesPage.experimentalHint', { protocol: protocolLabel(protocol) })}
    </p>
  );
}

/**
 * The protocols section of the template editor: one tab per configured
 * protocol (port, default radio, credentials secret, registry-driven
 * params with the admin delegation toggles). The protocol LIST and its
 * invariants (unique names, kasmvnc exclusivity, one default) are owned
 * by TemplateEditor — this component only renders and reports edits.
 */
export function ProtocolsFieldset({
  protocols,
  meta,
  active,
  onSelect,
  os,
  osRejected,
  allowedFields,
  addable,
  onAdd,
  onRemove,
  onPatchActive,
  onMakeDefault,
}: {
  protocols: TemplateProtocolInput[];
  meta: ProtocolMeta[] | undefined;
  active: string;
  onSelect: (name: string) => void;
  /** The template's OS, named in the OS-rule warning below. */
  os: string;
  /** Configured protocols the OS-bound rule rejects (TemplateEditor
   * decides; this only tells the admin which tabs to remove). */
  osRejected: string[];
  /** The template's overrides.allowedFields: delegated settings need
   * protocolParams in it. */
  allowedFields?: string[];
  /** Registry protocols not configured yet (OS rule and exclusivity
   * already applied). */
  addable: string[];
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
  /** Patch the ACTIVE protocol entry (the editor state stays authoritative). */
  onPatchActive: (patch: Partial<TemplateProtocolInput>) => void;
  /** Make the active protocol the template default. */
  onMakeDefault: () => void;
}) {
  const { t } = useTranslation();
  const currentProto = protocols.find((p) => p.name === active);
  // A protocol without connect-time params lists its delegable settings in
  // their place: same toggles, but no value (that goes in its config file).
  const settings = delegatedSettings(meta, currentProto?.name ?? '');
  const formMeta = settings.length
    ? meta?.map((m) => (m.name === currentProto?.name ? { ...m, params: settings } : m))
    : meta;

  return (
    <fieldset className="space-y-3 min-w-0">
      <legend className="mb-2 text-[17px] font-bold text-ink">
        {t('admin.templatesPage.protocols')}
      </legend>
      <p className="text-xs text-muted">{t('admin.templatesPage.protocolsHint')}</p>
      <ProtocolTabs
        protocols={protocols.map((p) => p.name)}
        active={active}
        onSelect={onSelect}
        badge={(p) => (
          <>
            {protocols.find((x) => x.name === p)?.default && (
              <span className="text-[10px]" title={t('portal.protocolDefault')}>
                ●
              </span>
            )}
            {/* Next to the choice, configured or still to add; the flag is
                the registry's, so a protocol that graduates loses it. */}
            {protocolMetaOf(meta, p)?.experimental && (
              <>
                {/* A real space: the accessible name reads "kasmvnc Experimental". */}{' '}
                <span className={`${AMBER_PILL_CLASS} normal-case`}>
                  {t('admin.templatesPage.experimental')}
                </span>
              </>
            )}
          </>
        )}
        addable={addable}
        onAdd={onAdd}
        onRemove={onRemove}
        // Zero protocols cannot be saved (TemplateEditor holds it back),
        // but the state must be reachable: it is the only way out of a
        // kasmvnc-only template, whose exclusivity blocks any addition.
        allowEmpty
      />
      {protocols.length === 0 && (
        <p className="text-xs text-wait-fg">{t('admin.templatesPage.noProtocolsYet')}</p>
      )}
      {osRejected.length > 0 && (
        <p className="text-xs text-wait-fg">
          {t('admin.templatesPage.protocolsOsMismatch', {
            protocols: osRejected.join(', '),
            os,
          })}
        </p>
      )}
      {currentProto ? (
        <div className="space-y-3">
          {protocolMetaOf(meta, currentProto.name)?.experimental && (
            <ExperimentalNotice protocol={currentProto.name} />
          )}
          <Field label={t('admin.templatesPage.port')}>
            <input
              type="number"
              className="field w-28"
              value={currentProto.port || ''}
              min={1}
              max={65535}
              onChange={(e) => onPatchActive({ port: Number(e.target.value) })}
              required
            />
          </Field>
          <label className="flex items-center gap-2 text-sm text-ink sm:ml-[12.5rem]">
            <input
              type="radio"
              name="default-protocol"
              checked={!!currentProto.default}
              onChange={onMakeDefault}
            />
            {t('portal.protocolDefault')}
          </label>
          <Field label={t('admin.templatesPage.credentialsSecret')}>
            <input
              className="field max-w-sm"
              value={currentProto.credentialsSecretRef ?? ''}
              onChange={(e) => onPatchActive({ credentialsSecretRef: e.target.value })}
              placeholder={t('admin.templatesPage.credentialsSecretHint')}
            />
          </Field>

          {settings.length > 0 && (
            <p className="text-xs text-muted">{t('admin.templatesPage.settingsHint')}</p>
          )}
          {settings.length > 0 &&
            settings.some((s) => paramDelegated(currentProto.userParams, s.name, s.category)) &&
            !allowedFields?.includes('protocolParams') && (
              <p className="text-xs text-wait-fg">
                {t('admin.templatesPage.settingsNeedOverride')}
              </p>
            )}
          {/* Same registry-driven form as the user connection settings,
                with the admin extras: a per-param delegation toggle
                (locked / user) plus a per-section "allow the whole
                category" toggle that writes a cat:X selector into
                userParams (individual names of the category are then
                absorbed). Editor placement stays tier-driven; the raw
                list (cat: intact) is what gets edited — the api-server
                resolves it for the connect-time forms. */}
          <ProtocolParamsForm
            key={currentProto.name}
            meta={formMeta}
            protocol={currentProto.name}
            values={currentProto.params ?? {}}
            onChange={
              settings.length
                ? undefined
                : (name, value) => {
                    const params = { ...currentProto.params };
                    if (value === '') delete params[name];
                    else params[name] = value;
                    onPatchActive({ params });
                  }
            }
            audioPortExposed={currentProto.exposeAudioPort ?? false}
            onAudioPortChange={(exposed) => onPatchActive({ exposeAudioPort: exposed })}
            renderSectionExtra={(category) => {
              const full = categoryDelegated(currentProto.userParams, category);
              return (
                <label
                  className={`flex items-center gap-1 text-[11px] ${
                    full ? 'font-medium text-primary-ink' : 'text-muted'
                  }`}
                  title={t('admin.templatesPage.allowCategoryHint')}
                >
                  <input
                    type="checkbox"
                    aria-label={`${t(
                      full
                        ? 'admin.templatesPage.categoryAllowed'
                        : 'admin.templatesPage.allowCategory',
                    )} ${t(`protocolTabs.paramCategory.${category}`, category)}`}
                    checked={full}
                    onChange={(e) => {
                      const categoryNames = (formMeta ?? [])
                        .find((m) => m.name === currentProto.name)
                        ?.params?.filter((p) => p.category === category)
                        .map((p) => p.name);
                      onPatchActive({
                        userParams: toggleCategory(
                          currentProto.userParams,
                          category,
                          categoryNames ?? [],
                          e.target.checked,
                        ),
                      });
                    }}
                  />
                  {full
                    ? t('admin.templatesPage.categoryAllowed')
                    : t('admin.templatesPage.allowCategory')}
                </label>
              );
            }}
            renderParamExtra={(pm) => {
              // A cat:X selector delegates the whole section: the
              // per-param toggle goes inert (visibly delegated, not
              // hidden) until the category toggle is released.
              const viaCategory = categoryDelegated(currentProto.userParams, pm.category);
              const level: 'locked' | 'user' =
                viaCategory || currentProto.userParams?.includes(pm.name) ? 'user' : 'locked';
              return (
                <div className="flex items-center gap-1.5 text-[11px] text-muted">
                  <span
                    role="group"
                    aria-label={pm.name}
                    className={`inline-flex divide-x divide-line-strong overflow-hidden rounded border border-line-strong ${
                      viaCategory ? 'opacity-50' : ''
                    }`}
                    title={viaCategory ? t('admin.templatesPage.categoryAllowed') : undefined}
                  >
                    {(['locked', 'user'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        aria-pressed={level === lvl}
                        disabled={viaCategory}
                        onClick={() =>
                          onPatchActive({
                            userParams: toggleName(
                              currentProto.userParams,
                              pm.name,
                              lvl === 'user',
                            ),
                          })
                        }
                        className={`px-1.5 py-0.5 text-[10px] ${
                          level === lvl
                            ? 'bg-primary font-medium text-on-primary'
                            : 'bg-surface text-muted hover:bg-soft'
                        } ${viaCategory ? 'cursor-not-allowed' : ''}`}
                      >
                        {t(`admin.templatesPage.override${lvl[0].toUpperCase()}${lvl.slice(1)}`)}
                      </button>
                    ))}
                  </span>
                  {pm.tier === 'advanced' && (
                    <span className="chip bg-wait-bg px-1 py-0 text-[10px] uppercase text-wait-fg">
                      {t('admin.templatesPage.advanced')}
                    </span>
                  )}
                </div>
              );
            }}
          />
        </div>
      ) : null}
    </fieldset>
  );
}
