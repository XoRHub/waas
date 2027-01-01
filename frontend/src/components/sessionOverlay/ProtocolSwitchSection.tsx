import { useTranslation } from 'react-i18next';
import { Section } from '@/components/sessionOverlay/Section';
import { viewerFor } from '@/lib/viewers/registry';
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
  const label = (name: string) => viewerFor(name).nativeClient ?? name.toUpperCase();
  return (
    <Section icon="swap" title={t('overlay.protocol')} value={label(active)}>
      <div className="flex flex-wrap gap-1">
        {protocols.map((p) => (
          <button
            key={p.name}
            type="button"
            aria-pressed={p.name === active}
            onClick={() => onSwitch(p.name)}
            disabled={disabled}
            className={`focus-ring flex-1 rounded-control px-2 py-2 font-semibold disabled:opacity-50 ${
              p.name === active
                ? 'bg-primary text-on-primary'
                : 'bg-soft text-ink hover:bg-tint hover:text-on-tint'
            }`}
          >
            {label(p.name)}
          </button>
        ))}
      </div>
      <p className="text-muted">{t('overlay.switchHint')}</p>
    </Section>
  );
}
