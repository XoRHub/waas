import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { protocolLabel, protocolMetaOf } from '@/lib/viewers/registry';
import type { ProtocolMeta } from '@/types';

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

/** An object's protocols, its default one (if it has one) standing out. */
export function ProtocolBadges({
  protocols,
  meta,
}: {
  protocols?: { name: string; default?: boolean }[];
  meta?: ProtocolMeta[];
}) {
  return (
    <span className="flex flex-wrap gap-1">
      {(protocols ?? []).map((p) => (
        <span
          key={p.name}
          className={`${PROTOCOL_BADGE} ${p.default ? 'bg-ink text-surface' : 'bg-soft text-muted'}`}
        >
          {protocolLabel(p.name)}
          {protocolMetaOf(meta, p.name)?.experimental && (
            <ExperimentalMark className={p.default ? 'text-flask' : 'text-wait-fg'} />
          )}
        </span>
      ))}
    </span>
  );
}

/** What the flask means, once above the list. */
export function ExperimentalLegend() {
  const { t } = useTranslation();
  return (
    <p className="flex items-center gap-2 text-sm text-muted">
      <Icon name="flask" className="size-4 text-wait-fg" />
      {t('admin.templatesPage.experimentalLegend')}
    </p>
  );
}
