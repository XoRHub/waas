import { useTranslation } from 'react-i18next';
import type { TemplateProtocolInput } from '@/hooks/useApi';
import { Icon } from '@/components/Icon';
import { InfoTip } from '@/components/InfoTip';
import { delegatedSettings, ProtocolParamsForm, ProtocolTabs } from '@/components/ProtocolTabs';
import { AMBER_PILL_CLASS } from '@/lib/badges';
import { protocolLabel, protocolMetaOf } from '@/lib/viewers/registry';
import { categoryDelegated, paramDelegated, toggleCategory, toggleName } from '@/lib/userParams';
import type { ParamMeta, ProtocolMeta } from '@/types';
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
  const delegated = (pm: ParamMeta) =>
    paramDelegated(currentProto?.userParams, pm.name, pm.category);

  return (
    <fieldset className="block-section space-y-3 min-w-0">
      <legend className="block-title">{t('admin.templatesPage.protocols')}</legend>
      {/* relative: the InfoTip bubble spans its nearest positioned ancestor. */}
      <p className="relative text-hint text-muted">
        {t('admin.templatesPage.protocolsHint')}{' '}
        <InfoTip label={t('admin.templatesPage.protocolsHelpLabel')}>
          {t('admin.templatesPage.protocolsHelp')}
        </InfoTip>
      </p>
      <ProtocolTabs
        protocols={protocols.map((p) => p.name)}
        active={active}
        onSelect={onSelect}
        badge={(p) => (
          <>
            {protocols.find((x) => x.name === p)?.default && (
              <span className="text-xs" title={t('portal.protocolDefault')}>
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
        <p className="text-hint text-wait-fg">{t('admin.templatesPage.noProtocolsYet')}</p>
      )}
      {osRejected.length > 0 && (
        <p className="text-hint text-wait-fg">
          {t('admin.templatesPage.protocolsOsMismatch', {
            protocols: osRejected.join(', '),
            os,
          })}
        </p>
      )}
      {currentProto ? (
        <div className="flex flex-col gap-4">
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
            <p className="text-hint text-muted">{t('admin.templatesPage.settingsHint')}</p>
          )}
          {settings.length > 0 &&
            settings.some(delegated) &&
            !allowedFields?.includes('protocolParams') && (
              <p className="text-hint text-wait-fg">
                {t('admin.templatesPage.settingsNeedOverride')}
              </p>
            )}
          {/* Same registry-driven form as the user connection settings,
                with the admin extras: a per-param delegation checkbox
                plus a per-section "allow the whole
                category" toggle that writes a cat:X selector into
                userParams (individual names of the category are then
                absorbed). Editor placement stays tier-driven; the raw
                list (cat: intact) is what gets edited — the api-server
                resolves it for the connect-time forms. */}
          <ProtocolParamsForm
            key={currentProto.name}
            meta={formMeta}
            protocol={currentProto.name}
            hint={t('admin.templatesPage.editableHint')}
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
            renderSectionExtra={(category) => (
              <label
                className="flex items-center gap-2 text-sm text-ink lg:whitespace-nowrap"
                title={t('admin.templatesPage.allowCategoryHint')}
              >
                <input
                  type="checkbox"
                  aria-label={`${t('admin.templatesPage.allowCategory')} ${t(
                    `protocolTabs.paramCategory.${category}`,
                    category,
                  )}`}
                  checked={categoryDelegated(currentProto.userParams, category)}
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
                {t('admin.templatesPage.allowCategory')}
              </label>
            )}
            delegated={delegated}
            renderParamExtra={(pm) => {
              // A cat:X selector delegates the whole section: the
              // per-param checkbox goes inert (visibly delegated, not
              // hidden) until the category one is released.
              const viaCategory = categoryDelegated(currentProto.userParams, pm.category);
              return (
                <label className={`flex items-center gap-2 ${viaCategory ? 'opacity-50' : ''}`}>
                  <input
                    type="checkbox"
                    checked={delegated(pm)}
                    disabled={viaCategory}
                    onChange={(e) =>
                      onPatchActive({
                        userParams: toggleName(currentProto.userParams, pm.name, e.target.checked),
                      })
                    }
                  />
                  {t('admin.templatesPage.editable')}
                </label>
              );
            }}
          />
        </div>
      ) : null}
    </fieldset>
  );
}
