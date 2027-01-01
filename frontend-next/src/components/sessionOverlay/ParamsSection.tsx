import { useTranslation } from 'react-i18next';
import { ParamField } from '@/components/ParamField';
import { Section } from '@/components/sessionOverlay/Section';
import type { ParamMeta } from '@/types';

// Reconnect-scoped protocol params.
export function ParamsSection({
  protocol,
  params,
  inherited,
  saved,
  draft,
  pending,
  onChange,
  onApply,
}: {
  protocol: string;
  params: ParamMeta[];
  inherited?: Record<string, string>;
  saved: Record<string, string>;
  draft: Record<string, string>;
  pending: boolean;
  onChange: (name: string, value: string) => void;
  onApply: () => void;
}) {
  const { t } = useTranslation();
  if (params.length === 0) return null;
  const changed = Object.keys(draft).length > 0;
  return (
    <Section
      icon="sliders"
      title={t('overlay.protocolParams', { protocol: protocol.toUpperCase() })}
      // Unfolded over a change that is not applied yet.
      open={changed}
      wide
    >
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(15rem,100%),1fr))] gap-x-6 gap-y-3">
        {params.map((pm) => (
          <ParamField
            key={pm.name}
            stacked
            meta={pm}
            inherited={inherited?.[pm.name]}
            value={draft[pm.name] ?? saved[pm.name] ?? ''}
            onChange={(value) => onChange(pm.name, value)}
          />
        ))}
      </div>
      <button
        type="button"
        onClick={onApply}
        disabled={!changed || pending}
        className="btn-primary w-full py-2 text-base"
      >
        {t('overlay.applyReconnect')}
      </button>
      <p className="text-muted">{t('overlay.reconnectHint')}</p>
    </Section>
  );
}
