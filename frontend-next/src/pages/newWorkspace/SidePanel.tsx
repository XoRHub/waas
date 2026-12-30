import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { AppIcon } from '@/components/ImageOptionCard';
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
  const heading = 'mb-2.5 text-sm font-bold text-ink';
  return (
    <aside className="space-y-7 text-sm text-muted">
      {/* Narrow screens: it would push the form's own content away. */}
      <section className="hidden lg:block">
        <h3 className={heading}>{t('portal.create.preview')}</h3>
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
      <section>
        <h3 className={heading}>{t('portal.create.rights')}</h3>
        {rights.length > 0 && (
          <ul className="mb-3 space-y-1.5 rounded-control bg-soft px-4 py-3 text-ink">
            {rights.map((right) => (
              <li key={right} className="flex items-center gap-2">
                <Icon name="check" className="size-4.5 text-primary" />
                {right}
              </li>
            ))}
          </ul>
        )}
        <p>
          {isAdmin
            ? t('portal.create.rightsAdmin')
            : rights.length > 0
              ? t('portal.create.rightsUser')
              : t('portal.create.rightsNone')}
        </p>
      </section>
    </aside>
  );
}
