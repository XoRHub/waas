import type { TFunction } from 'i18next';
import type { ReviewGroup } from '@/components/ReviewList';
import { protocolLabel, protocolMetaOf } from '@/lib/viewers/registry';
import type { ProtocolMeta, RemoteProtocol } from '@/types';
import { isSftp, type CredentialKey } from './credentials';
import type { Machine } from './MachineSection';

// Settings first: the RDP security set there says whether a login is required.
export const SECTIONS = ['machine', 'settings', 'credentials', 'files'] as const;
export type Section = (typeof SECTIONS)[number];

/** What a new machine is about to be, section by section. Of the credentials,
 * which ones were entered, never what they hold. */
export function machineReview({
  t,
  onEdit,
  machine,
  protocols,
  meta,
  held,
}: {
  t: TFunction;
  onEdit: (section: Section) => void;
  machine: Machine;
  protocols: RemoteProtocol[];
  meta: ProtocolMeta[] | undefined;
  held: CredentialKey[];
}): ReviewGroup[] {
  const names = (sftp: boolean) =>
    held
      .filter((key) => isSftp(key) === sftp)
      .map((key) => t(`remote.${key}`))
      .join(', ');
  const perProtocol = (
    list: RemoteProtocol[],
    said: (p: RemoteProtocol) => string,
  ): ReviewGroup['rows'] => list.map((p) => [protocolLabel(p.name), said(p)]);
  const served = protocols.filter((p) => protocolMetaOf(meta, p.name)?.remoteSftp);

  const rows: Record<Section, ReviewGroup['rows']> = {
    machine: [
      [t('remote.name'), machine.name],
      [t('remote.hostname'), machine.hostname],
      ...(machine.macAddress.trim()
        ? ([[t('remote.mac'), machine.macAddress.trim()]] as ReviewGroup['rows'])
        : []),
      [
        t('admin.templatesPage.protocols'),
        protocols
          .map((p) =>
            [
              `${protocolLabel(p.name)} (${p.port})`,
              ...(p.default && protocols.length > 1 ? [t('portal.protocolDefault')] : []),
            ].join(' '),
          )
          .join(', '),
      ],
    ],
    credentials: [[t('remote.entered'), names(false) || t('remote.noCredentials')]],
    files: [
      ...(served.length > 0
        ? perProtocol(served, (p) => t(p.files ? 'paramField.yes' : 'paramField.no'))
        : ([[t('remote.files'), t('remote.filesNone')]] as ReviewGroup['rows'])),
      ...(names(true) ? ([[t('remote.sftpLogin'), names(true)]] as ReviewGroup['rows']) : []),
    ],
    settings: perProtocol(protocols, ({ params }) => {
      const changed = Object.keys(params ?? {}).join(', ');
      return changed
        ? t('portal.create.settingsChanged', { names: changed })
        : t('remote.settingsDefault');
    }),
  };
  return SECTIONS.map((id) => ({
    title: t(`remote.sections.${id}`),
    onEdit: () => onEdit(id),
    rows: rows[id],
  }));
}
