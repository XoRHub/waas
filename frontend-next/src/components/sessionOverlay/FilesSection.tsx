import { useTranslation } from 'react-i18next';
import { SessionFiles } from '@/components/SessionFiles';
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
    <section className="space-y-2">
      <h4 className="text-xs uppercase tracking-wide text-slate-400">{t('overlay.files')}</h4>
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
    </section>
  );
}
