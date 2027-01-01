import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { sectionedParams } from '@/components/ParamField';
import {
  ProtocolParamsForm,
  ProtocolTabs,
  UserSettingsForm,
  delegatedSettings,
} from '@/components/ProtocolTabs';
import { hasNativeConfig } from '@/lib/viewers/registry';
import type { ProtocolMeta } from '@/types';

/** What the section reads of a protocol, a template's or a workspace's. */
interface ConnectionProtocol {
  name: string;
  port?: number;
  /** The values the template locks, shown in place of an unset one. */
  params?: Record<string, string>;
  exposeAudioPort?: boolean;
}

/** Something to choose about the connection, not only to read. */
export const hasConnectionChoice = <P extends ConnectionProtocol>(
  protocols: P[],
  meta: ProtocolMeta[] | undefined,
  settingsAllowList: (protocol: P) => string[] | undefined,
  paramsAllowList: (protocol: P) => string[] | undefined,
) =>
  protocols.length > 1 ||
  protocols.some(
    (p) =>
      delegatedSettings(meta, p.name, settingsAllowList(p)).length > 0 ||
      sectionedParams(meta, p.name, paramsAllowList(p)).length > 0,
  );

/**
 * How a workspace is reached, the same at creation and in the settings: the
 * protocol to connect with, its delegated settings (stored on the
 * workspace) and its connection parameters (stored in the profile). The
 * section only shows and reports: who may set what, and where it is saved,
 * is the page's.
 */
export function ConnectionSection<P extends ConnectionProtocol>({
  protocols,
  meta,
  tab,
  onTab,
  chosen,
  onChosen,
  defaultProtocol,
  settings,
  notice,
  params,
  nativeConfig,
}: {
  protocols: P[];
  meta: ProtocolMeta[] | undefined;
  /** The protocol shown, and the one the workspace is reached with. */
  tab: string;
  onTab: (protocol: string) => void;
  chosen: string;
  onChosen: (protocol: string) => void;
  defaultProtocol: string;
  settings: {
    /** The names open to the user; undefined = all of them. */
    allowList: (protocol: P) => string[] | undefined;
    /** See UserSettingsForm. */
    templateConfig: (protocol: P) => string | undefined;
    values: Record<string, string>;
    onChange: (name: string, value: string) => void;
  };
  /** Said between the settings and the parameters. */
  notice?: ReactNode;
  params: {
    /** Per protocol: switching tabs never loses edits. */
    values: Record<string, Record<string, string>>;
    onChange: (protocol: string, name: string, value: string) => void;
    allowList: (protocol: P) => string[] | undefined;
    columns?: 1 | 2;
  };
  /** The configuration shown read-only for a protocol that has one of its
   * own, in place of connection parameters. */
  nativeConfig: (protocol: P) => { content: string; variant: 'template' | 'effective' };
}) {
  const { t } = useTranslation();
  const radio = useId();
  const shown = protocols.find((p) => p.name === tab);
  const isDefault = <span className="text-xs text-muted">({t('portal.protocolDefault')})</span>;
  return (
    <>
      {protocols.length > 1 ? (
        <>
          <ProtocolTabs
            protocols={protocols.map((p) => p.name)}
            active={tab}
            onSelect={onTab}
            badge={(p) => (p === chosen ? <span className="text-[10px]">●</span> : null)}
          />
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="radio"
              name={radio}
              checked={chosen === tab}
              onChange={() => onChosen(tab)}
            />
            {t('portal.useThisProtocol')}
            {tab === defaultProtocol && isDefault}
          </label>
        </>
      ) : protocols.length === 1 ? (
        // Nothing to choose: said, so that the connection is never a mystery.
        <p className="text-sm text-muted">
          {t('portal.protocol')}:{' '}
          <span className="font-medium">{protocols[0].name.toUpperCase()}</span>
          {protocols[0].port ? (
            <>
              {' '}
              · {t('portal.port')} {protocols[0].port}
            </>
          ) : null}{' '}
          {isDefault}
        </p>
      ) : null}
      {shown && (
        <UserSettingsForm
          meta={meta}
          protocol={shown.name}
          allowList={settings.allowList(shown)}
          templateConfig={settings.templateConfig(shown)}
          values={settings.values}
          onChange={settings.onChange}
        />
      )}
      {shown && notice}
      {shown && (
        <ProtocolParamsForm
          key={shown.name}
          meta={meta}
          protocol={shown.name}
          values={params.values[shown.name] ?? {}}
          onChange={(name, value) => params.onChange(shown.name, name, value)}
          allowList={params.allowList(shown)}
          placeholders={shown.params}
          columns={params.columns}
          audioPortExposed={shown.exposeAudioPort ?? false}
          kasmvncConfig={hasNativeConfig(shown.name) ? nativeConfig(shown) : undefined}
        />
      )}
    </>
  );
}
