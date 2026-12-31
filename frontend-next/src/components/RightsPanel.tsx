import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';

export const panelHeading = 'mb-2.5 text-sm font-bold text-ink';

/** What the template and the policy let the user change. */
export function RightsPanel({
  title,
  rights,
  isAdmin,
  note,
}: {
  title: string;
  rights: string[];
  isAdmin?: boolean;
  /** In place of the sentence about the reader's own rights. */
  note?: string;
}) {
  const { t } = useTranslation();
  return (
    <section className="text-sm text-muted">
      <h2 className={panelHeading}>{title}</h2>
      {rights.length > 0 && (
        <ul className="mb-3 space-y-1.5 rounded-control bg-soft px-4 py-3 text-ink">
          {rights.map((right, i) => (
            // Two templates may share a display name.
            <li key={i} className="flex items-center gap-2">
              <Icon name="check" className="size-4.5 text-primary" />
              {right}
            </li>
          ))}
        </ul>
      )}
      <p>
        {note
          ? note
          : isAdmin
            ? t('portal.create.rightsAdmin')
            : rights.length > 0
              ? t('portal.create.rightsUser')
              : t('portal.create.rightsNone')}
      </p>
    </section>
  );
}
