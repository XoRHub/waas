import { useTranslation } from 'react-i18next';
import { AppIcon } from '@/components/ImageOptionCard';
import { ProtocolBadges } from '@/components/ProtocolBadge';
import { RightsPanel, panelHeading } from '@/components/RightsPanel';
import { CardScreen } from '@/components/SessionCard';
import { StatusBadge } from '@/components/StatusBadge';
import { protocolLabel } from '@/lib/viewers/registry';
import type { ProtocolMeta, WorkspaceTemplate } from '@/types';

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
  ready,
  meta,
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
  /** As the portal shows it once it runs: its state, its protocol's badge. */
  ready?: boolean;
  /** What the badge marks as experimental, with `ready`. */
  meta?: ProtocolMeta[];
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
        {/* With the badge, narrower sides: it holds on the line of the size. */}
        <div
          className={`card-body space-y-1.5 rounded-b-card pt-4 pb-4.5 ${ready ? 'px-2.5' : 'px-4.5'}`}
        >
          <p className="text-[17px] font-bold break-words text-ink">{name}</p>
          {description && (
            <p
              title={ready ? description : undefined}
              className={ready ? 'truncate' : 'break-words'}
            >
              {description}
            </p>
          )}
          {ready ? (
            <>
              <StatusBadge phase="Running" />
              <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-1 gap-y-1">
                <span className="font-mono text-[13px]">{size}</span>
                {protocol && (
                  <ProtocolBadges protocols={[{ name: protocol, default: true }]} meta={meta} />
                )}
              </div>
            </>
          ) : (
            <p className="flex flex-wrap justify-between gap-x-3 font-mono text-[13px]">
              <span>{size}</span>
              <span>{protocolLabel(protocol)}</span>
            </p>
          )}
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
