import { useTranslation } from 'react-i18next';

// § 4.2: a denial nothing applies on this protocol is never shown as protected.
export function UnenforcedWarning({ protocol }: { protocol: string }) {
  const { t } = useTranslation();
  return (
    <p className="text-[11px] text-amber-300/90">
      {t('overlay.unenforcedDenial', { protocol: protocol.toUpperCase() })}
    </p>
  );
}
