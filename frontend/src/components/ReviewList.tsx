import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** What one step of a stepped form holds, one line per choice. */
export interface ReviewGroup {
  /** The name of the step. */
  title: string;
  /** Back to the step, where what was entered is found again. Absent: the
   * step is not offered, there is nothing to change. */
  onEdit?: () => void;
  rows: [label: string, value: ReactNode][];
}

/** Labels and what they hold, a line each. */
export function ReviewRows({ rows }: Pick<ReviewGroup, 'rows'>) {
  return (
    <dl>
      {rows.map(([label, value]) => (
        <div key={label} className="grid grid-cols-[120px_minmax(0,1fr)] gap-2.5 py-1">
          <dt className="break-words text-muted">{label}</dt>
          <dd className="min-w-0 break-words text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What a stepped form is about to create, step by step, each with the way
 * back to it. A step that says nothing is left out. */
export function ReviewList({ groups }: { groups: ReviewGroup[] }) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-x-8 gap-y-5 text-sm">
      {groups
        .filter((group) => group.rows.length > 0)
        .map(({ title, onEdit, rows }) => (
          <section key={title} aria-label={title} className="min-w-0">
            <div className="mb-1.5 flex items-center justify-between gap-3 border-b border-line pb-1">
              <h3 className="min-w-0 text-[15.5px] font-bold break-words text-ink">{title}</h3>
              {onEdit && (
                <button
                  type="button"
                  onClick={onEdit}
                  aria-label={t('review.editSection', { section: title })}
                  className="focus-ring shrink-0 rounded-control text-ink underline underline-offset-4"
                >
                  {t('review.edit')}
                </button>
              )}
            </div>
            <ReviewRows rows={rows} />
          </section>
        ))}
    </div>
  );
}
