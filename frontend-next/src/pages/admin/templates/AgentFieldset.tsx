import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/components/InfoTip';
import type { ProtocolAgent, ProtocolMeta } from '@/types';
import { ResourcesFieldset } from './ResourcesFieldset';

/** Only what differs from the defaults reaches the CR: an emptied field
 * is unset, `enabled` is only ever written as false, and an entirely
 * default block leaves the payload (undefined, never a persisted {}),
 * except on an opt-in protocol, where the block itself is the switch. */
function prune(agent: ProtocolAgent): ProtocolAgent | undefined {
  const next: ProtocolAgent = {};
  if (agent.enabled === false) next.enabled = false;
  const resources: NonNullable<ProtocolAgent['resources']> = {};
  for (const kind of ['requests', 'limits'] as const) {
    const values = agent.resources?.[kind];
    if (values && Object.keys(values).length > 0) resources[kind] = values;
  }
  if (Object.keys(resources).length > 0) next.resources = resources;
  if (agent.files?.maxUploadSize) next.files = { maxUploadSize: agent.files.maxUploadSize };
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Whether the waas-agent runs for a protocol entry. Opt-in (vnc): once the
 * block is declared, an empty one included; elsewhere unless the block turns
 * it off. Never on a protocol whose served entry lists no agent feature.
 */
export const agentEnabled = (agent: ProtocolAgent | undefined, meta: ProtocolMeta | undefined) =>
  (meta?.agentFeatures ?? []).length > 0 &&
  agent?.enabled !== false &&
  (!meta?.agentOptIn || agent !== undefined);

/**
 * A protocol entry's waas-agent block, for a protocol whose served
 * registry entry lists agent features (the webhook refuses the block
 * elsewhere, and on a windows template: the form shows none there);
 * nothing is shown otherwise, cached pre-agent body included.
 * The placeholders are the served defaults. The server stays the gate.
 */
export function AgentFieldset({
  agent,
  meta,
  onChange,
}: {
  agent: ProtocolAgent | undefined;
  /** The entry's protocol, as /meta/protocols serves it. */
  meta: ProtocolMeta | undefined;
  onChange: (agent: ProtocolAgent | undefined) => void;
}) {
  const { t } = useTranslation();
  const uploadHintId = useId();
  const features = meta?.agentFeatures ?? [];
  if (features.length === 0) return null;
  const optIn = !!meta?.agentOptIn;
  const enabled = agentEnabled(agent, meta);
  const defaults = meta?.agentDefaults;
  const patch = (p: Partial<ProtocolAgent>) =>
    onChange(prune({ ...agent, ...p }) ?? (optIn ? {} : undefined));

  return (
    // relative: the InfoTip bubble spans its nearest positioned ancestor.
    <fieldset className="relative space-y-2 min-w-0">
      <legend className="mb-2 text-[17px] font-bold text-ink">
        {t('admin.templatesPage.agent')}
      </legend>
      <div className="flex items-center gap-2 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) =>
              optIn
                ? onChange(e.target.checked ? {} : undefined)
                : patch({ enabled: e.target.checked ? undefined : false })
            }
          />
          {t('admin.templatesPage.agentEnable')}
        </label>
        <InfoTip label={t('admin.templatesPage.agentHelpLabel')}>
          {t('admin.templatesPage.agentHelp')}
        </InfoTip>
      </div>
      {!enabled && (
        <p className="text-xs text-muted">{t('admin.templatesPage.agentDisabledHint')}</p>
      )}
      {enabled && features.includes('files') && (
        <div>
          <label className="block sm:w-1/4">
            <span className="text-xs text-muted">{t('admin.templatesPage.agentMaxUpload')}</span>
            <input
              className="field-sm mt-0.5 font-mono"
              aria-describedby={uploadHintId}
              placeholder={defaults?.maxUploadSize}
              value={agent?.files?.maxUploadSize ?? ''}
              onChange={(e) => patch({ files: { maxUploadSize: e.target.value || undefined } })}
            />
          </label>
          {/* Outside the label: a hint is a description, not part of the name. */}
          <p id={uploadHintId} className="text-xs text-muted">
            {t('admin.templatesPage.agentMaxUploadHint', { size: defaults?.maxUploadSize })}
          </p>
        </div>
      )}
      {enabled && (
        <>
          <ResourcesFieldset
            compact
            requests={agent?.resources?.requests}
            limits={agent?.resources?.limits}
            placeholders={defaults?.resources}
            onPatch={(resources) => patch({ resources: { ...agent?.resources, ...resources } })}
          />
          <p className="text-xs text-muted">{t('admin.templatesPage.agentResourcesHint')}</p>
        </>
      )}
    </fieldset>
  );
}
