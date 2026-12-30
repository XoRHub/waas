import { useTranslation } from 'react-i18next';
import type { SessionTarget } from '@/lib/target';

// Quick switch, any kind.
export function ProtocolSwitchSection({
  protocols,
  active,
  disabled,
  onSwitch,
}: {
  protocols: SessionTarget['protocols'];
  active: string;
  disabled: boolean;
  onSwitch: (protocol: string) => void;
}) {
  const { t } = useTranslation();
  if (protocols.length < 2) return null;
  return (
    <section className="space-y-2">
      <h4 className="text-xs uppercase tracking-wide text-slate-400">{t('overlay.protocol')}</h4>
      <div className="flex gap-1">
        {protocols.map((p) => (
          <button
            key={p.name}
            aria-pressed={p.name === active}
            onClick={() => onSwitch(p.name)}
            disabled={disabled}
            className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium uppercase ${
              p.name === active
                ? 'bg-blue-600 text-white'
                : 'bg-slate-700/70 text-slate-300 hover:bg-slate-600'
            }`}
          >
            {p.name}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-slate-500">{t('overlay.switchHint')}</p>
    </section>
  );
}
