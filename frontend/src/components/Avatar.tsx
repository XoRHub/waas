import type { User } from '@/types';

// Initials on the brand tint. No image storage.
const SIZES = {
  sm: 'h-8 w-8 text-xs',
  md: 'h-10 w-10 text-sm',
  lg: 'h-16 w-16 text-xl',
} as const;

function initialsOf(user: Pick<User, 'username' | 'displayName'>): string {
  const source = (user.displayName || user.username).trim();
  const parts = source.split(/\s+/);
  const initials =
    parts.length >= 2 ? parts[0][0] + parts[parts.length - 1][0] : source.slice(0, 2);
  return initials.toUpperCase();
}

export function Avatar({
  user,
  size = 'md',
}: {
  user: Pick<User, 'username' | 'displayName'>;
  size?: keyof typeof SIZES;
}) {
  return (
    <span
      className={`inline-flex select-none items-center justify-center rounded-full border border-line-strong bg-tint font-semibold text-on-tint ${SIZES[size]}`}
    >
      {initialsOf(user)}
    </span>
  );
}
