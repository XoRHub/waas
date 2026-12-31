import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';

export const PROTOCOL_BADGE = 'chip inline-flex items-center gap-1 text-[13px]';

/** The flask inside a protocol badge, with its text alternative. */
export function ExperimentalMark({ className = 'text-flask' }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Icon name="flask" className={`size-3.5 ${className}`} strokeWidth={2.2} />
      <span className="sr-only">{t('admin.templatesPage.experimental')}</span>
    </>
  );
}
