import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { protocolMetaOf } from '@/lib/viewers/registry';
import type { TemplateInput } from '@/hooks/useApi';
import { AgentFieldset } from './AgentFieldset';
import { KasmVNCConfigFieldset } from './KasmVNCConfigFieldset';
import { ProtocolsFieldset } from './ProtocolsFieldset';
import { SelkiesSettingsFieldset } from './SelkiesSettingsFieldset';

/**
 * The Protocols tab: the protocol list, then the active entry's extras.
 * The selection and the list stay in TemplateEditor.
 */
export function ProtocolsTab({
  image,
  env,
  onEnv,
  ...list
}: ComponentProps<typeof ProtocolsFieldset> & {
  image: TemplateInput['image'];
  env: TemplateInput['env'];
  onEnv: (env: TemplateInput['env']) => void;
}) {
  const { t } = useTranslation();
  const { protocols, meta, active, os, onPatchActive } = list;
  const activeEntry = protocols.find((p) => p.name === active);
  const activeMeta = activeEntry && protocolMetaOf(meta, activeEntry.name);
  return (
    <>
      <ProtocolsFieldset {...list} />
      {/* The active entry's viewer options and config file, as far as its
          protocol declares them (served optionKeys / configAllowed; the
          webhook refuses anything else). A cached pre-lot-5 body lacks
          both: nothing is shown. */}
      {activeEntry &&
        (activeMeta?.optionKeys ?? []).map((key) => (
          <label key={key} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={activeEntry.options?.[key] === 'true'}
              onChange={(event) =>
                onPatchActive({
                  options: {
                    ...activeEntry.options,
                    [key]: event.target.checked ? 'true' : 'false',
                  },
                })
              }
            />
            {t(`admin.templatesPage.protocolOptions.${activeEntry.name}.${key}`, key)}
          </label>
        ))}
      {/* The agent is a sidecar of a linux pod: a windows VM has none. */}
      {activeEntry && os !== 'windows' && (
        <AgentFieldset
          agent={activeEntry.agent}
          meta={activeMeta}
          onChange={(agent) => onPatchActive({ agent })}
        />
      )}
      {activeEntry && (activeMeta?.configAllowed ?? false) && (
        <KasmVNCConfigFieldset
          value={activeEntry.config ?? ''}
          onChange={(text) => onPatchActive({ config: text })}
          image={image}
          protocol={activeEntry.name}
        />
      )}
      {activeEntry?.name === 'selkies' && <SelkiesSettingsFieldset env={env} onChange={onEnv} />}
    </>
  );
}
