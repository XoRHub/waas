import { useTranslation } from 'react-i18next';
import { osFallbackIcon, resolveIcon } from '@/lib/icon';

/** The logo of a template or catalog entry: its icon reference
 * resolved by resolveIcon (https URL, file:<path>, or dashboard-icons
 * slug), else the OS fallback (empty/unknown os = linux) — also
 * swapped in when the resolved image fails to load. */
export function AppIcon({
  icon,
  os,
  size = 40,
  className = '',
}: {
  icon?: string;
  os?: string;
  size?: number;
  className?: string;
}) {
  const fallback = osFallbackIcon(os);
  return (
    <img
      src={resolveIcon(icon, os)}
      onError={(e) => {
        // Never re-assign the fallback to itself: if even the local
        // fallback fails to load, this handler must not loop.
        if (e.currentTarget.getAttribute('src') !== fallback) {
          e.currentTarget.src = fallback;
        }
      }}
      alt=""
      aria-hidden
      // A catalog can list hundreds.
      loading="lazy"
      width={size}
      height={size}
      // Its height settles as it loads: Firefox must not hold the scroll on it.
      className={`shrink-0 [overflow-anchor:none] ${className}`}
    />
  );
}

/** Catalog deployment-recommendation badge. */
export function ProfileBadge({ profile }: { profile?: string }) {
  const { t } = useTranslation();
  // Only the two known values ever render a badge: this is
  // synced-but-untrusted catalog data (see docs/image-catalog.md), and a
  // row synced before a given sync pass rewrites it can still hold an
  // arbitrary string — anything else silently shows nothing rather than a
  // confidently wrong label.
  if (profile !== 'hardened' && profile !== 'normal') return null;
  return (
    <span
      className={`chip shrink-0 px-1.5 ${
        profile === 'hardened' ? 'bg-wait-bg text-wait-fg' : 'bg-line text-ink'
      }`}
    >
      {profile === 'hardened'
        ? t('admin.templatesPage.profileHardened')
        : t('admin.templatesPage.profileNormal')}
    </span>
  );
}

export interface ImageOptionCardProps {
  /** Icon reference (https URL, file:<path>, or dashboard-icons
   * slug); absent = OS fallback, null = no logo at all. */
  icon?: string | null;
  os?: string;
  title: string;
  subtitle?: string;
  /** Full description (catalog entry or template): surfaces as a "?"
   * affordance on the title line whose native tooltip carries the
   * text — the two-line layout stays compact. */
  description?: string;
  /** Catalog deployment-recommendation badge ("hardened"/"normal");
   * absent shows no pill. Purely cosmetic — see docs/image-catalog.md. */
  profile?: string;
  selected?: boolean;
  /** For a combobox, whose input keeps the focus and points at this row by
   * its id: whether the arrow keys are on it. Absent = reached by Tab. */
  active?: boolean;
  id?: string;
  onSelect?: () => void;
}

/**
 * One selectable row of the image/template picker — compact two-line
 * layout (logo | title / os · protocols). Long
 * text truncates; the native title bubble carries the full text.
 * Rendered inside ImagePicker's listbox (role=option). Shared brick:
 * the template picker uses it today, the catalog picker of the
 * direct-deploy flow will only have to feed it data.
 */
export function ImageOptionCard({
  icon,
  os,
  title,
  subtitle,
  description,
  profile,
  selected,
  active,
  id,
  onSelect,
}: ImageOptionCardProps) {
  // Truncated text stays reachable: the full lines ride in the native
  // tooltip of the whole row.
  const tooltip = [title, subtitle, description].filter(Boolean).join('\n');
  return (
    <button
      type="button"
      role="option"
      id={id}
      tabIndex={active === undefined ? undefined : -1}
      aria-selected={!!selected}
      onClick={onSelect}
      title={tooltip}
      className={`focus-ring focus-visible:-outline-offset-2 flex w-full items-center gap-2.5 border-l-2 px-2.5 py-1.5 text-left transition-colors ${
        selected ? 'border-primary bg-soft' : 'border-transparent hover:bg-soft'
      } ${active ? 'bg-soft outline-2 -outline-offset-2 outline-focus' : ''}`}
    >
      {icon !== null && <AppIcon icon={icon} os={os} size={26} />}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium text-ink">{title}</span>
          {/* "?" description affordance: a plain span, never a nested
              interactive element (the whole row already is a button) —
              aria-hidden so the long text stays out of the option's
              accessible name; the row-level tooltip below keeps the
              description reachable on the rest of the card too. Its own
              title makes the bubble pop right where the eye is. */}
          {description && (
            <span
              aria-hidden="true"
              title={description}
              className="inline-flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-chip bg-line text-xs font-semibold text-ink"
            >
              ?
            </span>
          )}
          <ProfileBadge profile={profile} />
        </span>
        <span className="block truncate text-xs text-muted">{subtitle}</span>
      </span>
    </button>
  );
}
