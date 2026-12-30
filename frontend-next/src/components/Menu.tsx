import type { ReactNode } from 'react';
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
      <div role="presentation" className="fixed inset-0 z-10" onClick={onClose} />
      <div role="menu" className={`menu absolute right-0 z-20 overflow-hidden ${className}`}>
        {children}
      </div>
    </>
  );
}

export function MenuItem({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className="block w-full px-4 py-2 text-left text-sm font-medium text-ink hover:bg-soft"
    >
      {children}
    </button>
  );
}
