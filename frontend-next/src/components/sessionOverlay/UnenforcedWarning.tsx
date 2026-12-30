import { useTranslation } from 'react-i18next';

// § 4.2: a denial nothing applies on this protocol is never shown as protected.
export function UnenforcedWarning({ protocol }: { protocol: string }) {
  const { t } = useTranslation();
  return (
    <p className="rounded-control bg-wait-bg px-3 py-2 text-wait-fg">
      {t('overlay.unenforcedDenial', { protocol: protocol.toUpperCase() })}
    </p>
  );
}
