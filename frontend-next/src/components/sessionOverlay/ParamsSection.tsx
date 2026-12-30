import { useTranslation } from 'react-i18next';
import { ParamField } from '@/components/ParamField';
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
  return (
    <section className="space-y-2">
      <h4 className="text-xs uppercase tracking-wide text-slate-400">
        {t('overlay.protocolParams', { protocol: protocol.toUpperCase() })}
      </h4>
      {params.map((pm) => (
        <ParamField
          key={pm.name}
          meta={pm}
          inherited={inherited?.[pm.name]}
          value={draft[pm.name] ?? saved[pm.name] ?? ''}
          onChange={(value) => onChange(pm.name, value)}
        />
      ))}
      <button
        onClick={onApply}
        disabled={Object.keys(draft).length === 0 || pending}
        className="w-full rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 disabled:opacity-40"
      >
        {t('overlay.applyReconnect')}
      </button>
      <p className="text-[11px] text-slate-500">{t('overlay.reconnectHint')}</p>
    </section>
  );
}
