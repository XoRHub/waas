import { useTranslation } from 'react-i18next';
import { CardPreview } from '@/components/CardPreview';
import { AppIcon } from '@/components/ImageOptionCard';
import { RightsPanel } from '@/components/RightsPanel';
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
      <CardPreview
        title={t('portal.create.preview')}
        label={template.displayName}
        logo={<AppIcon icon={icon} os={template.os} size={36} />}
        name={name}
        description={template.description}
        specs={size}
        protocols={protocol ? [protocol] : []}
      />
      <RightsPanel title={t('portal.create.rights')} rights={rights} isAdmin={isAdmin} />
    </aside>
  );
}
