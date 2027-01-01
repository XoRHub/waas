import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FIELD_ROW } from '@/pages/admin/templates/fields';
import type { RemoteProtocol } from '@/types';
import { ProtocolPanels } from './ProtocolPanels';

export interface Machine {
  name: string;
  hostname: string;
  macAddress: string;
}

/** Which machine, and the protocols it answers on. */
export function MachineSection({
  machine,
  onChange,
  onPatch,
  onMakeDefault,
  ...tabs
}: {
  machine: Machine;
  onChange: (change: Partial<Machine>) => void;
  onPatch: (protocol: string, change: Partial<RemoteProtocol>) => void;
  onMakeDefault: (protocol: string) => void;
} & Omit<ComponentProps<typeof ProtocolPanels>, 'children' | 'badge'>) {
  const { t } = useTranslation();
  return (
    <>
      <Field label={t('remote.name')}>
        <input
          required
          maxLength={100}
          className="field-sm max-w-sm"
          value={machine.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
      </Field>
      <Field label={t('remote.hostname')}>
        <input
          required
          className="field-sm max-w-sm font-mono"
          placeholder="203.0.113.10"
          value={machine.hostname}
          onChange={(e) => onChange({ hostname: e.target.value })}
        />
      </Field>
      <Field label={t('remote.mac')} hint={t('remote.macHint')}>
        <input
          className="field-sm max-w-sm font-mono"
          placeholder="aa:bb:cc:dd:ee:ff"
          value={machine.macAddress}
          onChange={(e) => onChange({ macAddress: e.target.value })}
        />
      </Field>
      <fieldset className="min-w-0 border-t border-line pt-5">
        <legend className="text-[17px] font-bold text-ink">
          {t('admin.templatesPage.protocols')}
        </legend>
        <ProtocolPanels
          {...tabs}
          badge={(name) =>
            tabs.protocols.find((p) => p.name === name)?.default ? (
              <span className="text-[10px]" title={t('portal.protocolDefault')}>
                ●
              </span>
            ) : null
          }
        >
          {(protocol) => (
            <>
              <Field label={t('admin.templatesPage.port')}>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  className="field-sm max-w-28"
                  value={protocol.port || ''}
                  onChange={(e) => onPatch(protocol.name, { port: Number(e.target.value) })}
                />
              </Field>
              <div className={FIELD_ROW}>
                <label className="flex w-fit items-center gap-2 text-sm text-ink sm:col-start-2">
                  <input
                    type="radio"
                    name="remote-default-protocol"
                    checked={!!protocol.default}
                    onChange={() => onMakeDefault(protocol.name)}
                  />
                  {t('portal.protocolDefault')}
                </label>
              </div>
            </>
          )}
        </ProtocolPanels>
      </fieldset>
    </>
  );
}
