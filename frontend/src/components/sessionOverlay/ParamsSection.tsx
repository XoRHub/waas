import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ParamField } from '@/components/ParamField';
import { Section } from '@/components/sessionOverlay/Section';
import type { ParamMeta } from '@/types';
import { protocolLabel } from '@/lib/viewers/registry';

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
  const advanced = params.filter((p) => p.tier === 'advanced');
  // Shown too when one of them holds the change that is not applied yet.
  const [open, setOpen] = useState(() => advanced.some((p) => p.name in draft));
  if (params.length === 0) return null;
  // Applied with the rest, so said when hidden. A reset is "" in the draft.
  const hiddenCount = open ? 0 : advanced.filter((p) => p.name in draft || saved[p.name]).length;
  const changed = Object.keys(draft).length > 0;
  return (
    <Section
      icon="sliders"
      title={t('overlay.protocolParams', { protocol: protocolLabel(protocol) })}
      // Unfolded over a change that is not applied yet.
      open={changed}
      wide
    >
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(11rem,100%),1fr))] items-end gap-x-4 gap-y-3.5">
        {(open ? params : params.filter((p) => p.tier !== 'advanced')).map((pm) => (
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
      <div className="flex flex-wrap items-center gap-2">
        {advanced.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="focus-ring rounded-control py-2 text-left underline underline-offset-4"
          >
            {open
              ? t('protocolTabs.hideAdvanced')
              : t('overlay.showAdvanced', { count: advanced.length })}
            {hiddenCount > 0 && ` (${t('protocolTabs.changed', { count: hiddenCount })})`}
          </button>
        )}
        <button
          type="button"
          onClick={onApply}
          disabled={!changed || pending}
          className="btn-outline ml-auto px-4 py-2 text-base"
        >
          {t('overlay.applyReconnect')}
        </button>
      </div>
      <p className="text-muted">{t('overlay.reconnectHint')}</p>
    </Section>
  );
}
