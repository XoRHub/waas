import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/components/InfoTip';
import { KeyRemapEditor } from '@/components/KeyRemapEditor';
import type { MenuSection } from '@/lib/viewers/menu';

// DesktopPane applies the remap per key where the protocol offers it;
// elsewhere the server's reason is shown, never a silent absence.
export function KeyRemapSection({
  section,
  value,
  onChange,
  error,
}: {
  section: Extract<MenuSection, { id: 'keyRemap' }>;
  value: Record<string, string>;
  onChange: (value: Record<string, string>) => void;
  error: Error | null;
}) {
  const { t } = useTranslation();
  return (
    <section className="relative space-y-2">
      <h4 className="text-xs uppercase tracking-wide text-slate-400">
        {t('keyRemap.title')}{' '}
        <InfoTip label={t('keyRemap.helpLabel')}>{t('keyRemap.help')}</InfoTip>
      </h4>
      {section.state === 'unavailable' ? (
        <p className="flex gap-1.5 rounded-md bg-slate-800/60 px-3 py-1.5 text-[11px] text-slate-400">
          <span className="text-xs">🔒</span>
          <span>{section.reason}</span>
        </p>
      ) : (
        <>
          <KeyRemapEditor value={value} onChange={onChange} />
          {error && <p className="text-xs text-red-500">{error.message}</p>}
          <p className="text-[11px] text-slate-500">{t('keyRemap.hint')}</p>
        </>
      )}
    </section>
  );
}
