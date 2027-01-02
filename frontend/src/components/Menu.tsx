import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useEscape } from '@/hooks/useEscape';

/** The dropdown under a button, mounted while open; its parent is `relative`. */
export function Menu({
  onClose,
  className,
  children,
}: {
  onClose: () => void;
  className: string;
  children: ReactNode;
}) {
  useEscape(true, onClose);
  return (
    <>
      {/* Mouse-only backdrop: keyboard users close with Escape (useEscape). */}
      <div role="presentation" className="fixed inset-0 z-15" onClick={onClose} />
      <div role="menu" className={`menu absolute right-0 z-20 overflow-hidden ${className}`}>
        {children}
      </div>
    </>
  );
}

// The focus ring sits inside the item: the menu clips what sticks out.
const ITEM_CLASS =
  'focus-ring w-full px-4 py-2 text-left text-menu font-medium hover:bg-soft focus-visible:-outline-offset-2 pointer-coarse:min-h-11';

export function MenuItem({
  onClick,
  disabled,
  danger,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className={`block disabled:opacity-50 ${danger ? 'text-danger' : 'text-ink'} ${ITEM_CLASS}`}
    >
      {children}
    </button>
  );
}

/** A menu entry to another site, in a new tab. */
export function MenuLink({
  href,
  onClick,
  children,
}: {
  href: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <a
      role="menuitem"
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={onClick}
      className={`flex items-center justify-between gap-2 text-ink ${ITEM_CLASS}`}
    >
      {children} <span className="sr-only">{t('app.newTab')}</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}
