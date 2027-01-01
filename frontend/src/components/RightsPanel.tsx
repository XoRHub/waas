import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';

export const panelHeading = 'mb-2.5 text-sm font-bold text-ink';

/** A right, granted or refused: the mark, and its words for who cannot see
 * it. */
export function Right({ label, on, said }: { label: string; on: boolean; said?: string }) {
  const { t } = useTranslation();
  return (
    <span className={`inline-flex items-center gap-1.5 ${on ? 'text-ink' : 'text-muted'}`}>
      <Icon name={on ? 'check' : 'close'} className={`size-4.5 ${on ? 'text-primary-ink' : ''}`} />
      <span>
        <span className="sr-only">{said ?? t(on ? 'app.granted' : 'app.refused')} </span>
        {label}
      </span>
    </span>
  );
}

/** What the template and the policy let the user change. A right is a line
 * that holds, or one said granted or refused. */
export function RightsPanel({
  title,
  rights,
  isAdmin,
  note,
}: {
  title: string;
  rights: (string | { label: string; on: boolean; said?: string })[];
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
              {typeof right === 'string' ? (
                <>
                  <Icon name="check" className="size-4.5 text-primary-ink" />
                  {right}
                </>
              ) : (
                <Right {...right} />
              )}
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
