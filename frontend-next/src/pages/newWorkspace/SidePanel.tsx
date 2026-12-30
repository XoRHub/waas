import { useTranslation } from 'react-i18next';
import { AppIcon } from '@/components/ImageOptionCard';
import { RightsPanel, panelHeading } from '@/components/RightsPanel';
import { CardScreen } from '@/components/SessionCard';
import { protocolLabel } from '@/lib/viewers/registry';
import type { WorkspaceTemplate } from '@/types';

/** What is being created, and what its owner may change afterwards. */
export function SidePanel({
  template,
  icon,
  name,
  size,
  protocol,
  rights,
  isAdmin,
}: {
  template: WorkspaceTemplate;
  icon?: string;
  name: string;
  size: string;
  protocol: string;
  rights: string[];
  isAdmin: boolean;
}) {
  const { t } = useTranslation();
  return (
    <aside className="space-y-7 text-sm text-muted">
      {/* Narrow screens: it would push the form's own content away. */}
      <section className="hidden lg:block">
        <h2 className={panelHeading}>{t('portal.create.preview')}</h2>
        <div className="panel [--stage:var(--waas-stage-ok)]">
          <div className="card-stage flex h-[122px] flex-col rounded-t-card">
            <CardScreen label={template.displayName}>
              <AppIcon icon={icon} os={template.os} size={36} />
            </CardScreen>
          </div>
          <div className="card-body space-y-1.5 rounded-b-card p-4.5 pt-4">
            <p className="text-[17px] font-bold break-words text-ink">{name}</p>
            {template.description && <p>{template.description}</p>}
            <p className="flex flex-wrap justify-between gap-x-3 font-mono text-[13px]">
              <span>{size}</span>
              <span>{protocolLabel(protocol)}</span>
            </p>
          </div>
        </div>
      </section>
      <RightsPanel title={t('portal.create.rights')} rights={rights} isAdmin={isAdmin} />
    </aside>
  );
}
