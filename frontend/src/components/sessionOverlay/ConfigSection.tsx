import { useTranslation } from 'react-i18next';
import { KasmVNCConfigView } from '@/components/ProtocolTabs';
import { Section } from '@/components/sessionOverlay/Section';

// The effective admin-managed config.
export function ConfigSection({ config }: { config: string }) {
  const { t } = useTranslation();
  return (
    <Section icon="file" title={t('portal.kasmvncManagedConfig')} open={false} wide>
      <KasmVNCConfigView config={config} variant="effective" heading={false} />
    </Section>
  );
}
