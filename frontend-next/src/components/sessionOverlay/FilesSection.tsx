import { useTranslation } from 'react-i18next';
import { SessionFiles } from '@/components/SessionFiles';
import { Section } from '@/components/sessionOverlay/Section';
import { UnenforcedWarning } from '@/components/sessionOverlay/UnenforcedWarning';
import type { FilesTransport } from '@/lib/sessionFiles';
import type { MenuSection } from '@/lib/viewers/menu';

export function FilesSection({
  section,
  protocol,
  transport,
  maxUploadBytes,
  onActivity,
}: {
  section: Extract<MenuSection, { id: 'files' }>;
  protocol: string;
  transport: FilesTransport | null;
  maxUploadBytes?: number;
  onActivity: () => void;
}) {
  const { t } = useTranslation();
  const controls = section.controls && !!transport;
  if (!controls && !section.unenforced) return null;
  return (
    <Section icon="folder" title={t('overlay.files')}>
      {controls && (
        <SessionFiles
          transport={transport}
          canUpload={section.upload}
          canDownload={section.download}
          maxUploadBytes={maxUploadBytes}
          onActivity={onActivity}
        />
      )}
      {section.unenforced && <UnenforcedWarning protocol={protocol} />}
    </Section>
  );
}
