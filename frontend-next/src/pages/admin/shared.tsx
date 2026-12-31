import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { Icon } from '@/components/Icon';

// The pieces the redesigned admin pages have in common.

export function AdminPanel({
  title,
  intro,
  action,
  children,
}: {
  title: string;
  intro: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="panel px-4 py-6 sm:px-9 sm:py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-ink">{title}</h1>
          <p className="mt-2 max-w-2xl text-muted">{intro}</p>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

export function SearchField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      type="search"
      className="field-sm max-w-95"
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      // Inside a form, Enter would save it.
      onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
    />
  );
}

/** One line per object; the last column, unnamed on screen, holds the actions
 * (`actions={false}`: a table that has none). */
export function DenseTable({
  columns,
  actions = true,
  children,
}: {
  columns: string[];
  actions?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    // relative: the sr-only heading would otherwise stretch the page.
    <div className="relative mt-3 overflow-x-auto">
      <table className="w-full text-left text-sm text-ink [&_td]:py-2 [&_td]:pr-4 [&_th]:py-2 [&_th]:pr-4">
        <thead className="text-muted">
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
            {actions && (
              <th scope="col">
                <span className="sr-only">{t('app.actions')}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function DeleteButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="btn px-2 text-danger hover:bg-error-bg"
    >
      <Icon name="trash" />
    </button>
  );
}

/** The confirmation of a delete, saying what it takes with it. */
export function DeleteDialog({
  title,
  warning,
  pending,
  onClose,
  onDelete,
}: {
  title: string;
  warning: string;
  pending: boolean;
  onClose: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogActions
          onCancel={onClose}
          label={t('app.delete')}
          onAction={onDelete}
          disabled={pending}
          danger
        />
      }
    >
      <p className="text-sm break-words text-ink">{warning}</p>
    </Dialog>
  );
}
