import { useTranslation } from 'react-i18next';
import { AppIcon } from '@/components/ImageOptionCard';
import { RightsPanel, panelHeading } from '@/components/RightsPanel';
import { CardScreen } from '@/components/SessionCard';
import { protocolLabel } from '@/lib/viewers/registry';
import type { WorkspaceTemplate } from '@/types';

/** The card its owner will see. Not on narrow screens: it would push the
 * form's own content away. */
export function CardPreview({
  title,
  label,
  icon,
  os,
  name,
  description,
  size,
  protocol,
}: {
  title: string;
  /** On the tab of the drawn screen. */
  label: string;
  icon?: string;
  os: string;
  name: string;
  description?: string;
  size: string;
  protocol: string;
}) {
  return (
    <section className="hidden text-sm text-muted lg:block">
      <h2 className={panelHeading}>{title}</h2>
      <div className="panel [--stage:var(--waas-stage-ok)]">
        <div className="card-stage flex h-[122px] flex-col rounded-t-card">
          <CardScreen label={label}>
            <AppIcon icon={icon} os={os} size={36} />
          </CardScreen>
        </div>
        <div className="card-body space-y-1.5 rounded-b-card p-4.5 pt-4">
          <p className="text-[17px] font-bold break-words text-ink">{name}</p>
          {description && <p className="break-words">{description}</p>}
          <p className="flex flex-wrap justify-between gap-x-3 font-mono text-[13px]">
            <span>{size}</span>
            <span>{protocolLabel(protocol)}</span>
          </p>
        </div>
      </div>
    </section>
  );
}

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
      <CardPreview
        title={t('portal.create.preview')}
        label={template.displayName}
        icon={icon}
        os={template.os}
        name={name}
        description={template.description}
        size={size}
        protocol={protocol}
      />
      <RightsPanel title={t('portal.create.rights')} rights={rights} isAdmin={isAdmin} />
    </aside>
  );
}
