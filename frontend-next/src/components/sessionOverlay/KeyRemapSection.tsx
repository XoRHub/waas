import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { InfoTip } from '@/components/InfoTip';
import { KeyRemapEditor } from '@/components/KeyRemapEditor';
import { Section } from '@/components/sessionOverlay/Section';
import type { MenuSection } from '@/lib/viewers/menu';

// DesktopPane applies the remap per key where the protocol offers it;
// elsewhere the server's reason is shown, never a silent absence.
export function KeyRemapSection({
  section,
  value,
  onChange,
  draft,
  error,
}: ComponentProps<typeof KeyRemapEditor> & {
  section: Extract<MenuSection, { id: 'keyRemap' }>;
  error: Error | null;
}) {
  const { t } = useTranslation();
  const unavailable = section.state === 'unavailable';
  return (
    <Section
      icon="keyboard"
      title={t('keyRemap.title')}
      value={unavailable ? undefined : t('keyRemap.rules', { count: Object.keys(value).length })}
    >
      {unavailable ? (
        <p className="flex gap-1.5 text-muted">
          <Icon name="lock" className="size-4" />
          <span>{section.reason}</span>
        </p>
      ) : (
        <>
          <p className="text-muted">
            {t('keyRemap.hint')}{' '}
            <InfoTip label={t('keyRemap.helpLabel')}>{t('keyRemap.help')}</InfoTip>
          </p>
          <KeyRemapEditor value={value} onChange={onChange} draft={draft} />
          {error && <p className="text-danger">{error.message}</p>}
        </>
      )}
    </Section>
  );
}
