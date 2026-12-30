import { useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { AppIcon } from '@/components/ImageOptionCard';
import { StatusBadge } from '@/components/StatusBadge';
import { useProtocolMeta, useReloadWorkspace, useUpdateProfile } from '@/hooks/useApi';
import { useEscape } from '@/hooks/useEscape';
import { useProtocolSwitch } from '@/hooks/useProtocolSwitch';
import { AMBER_PILL_CLASS } from '@/lib/badges';
import { protocolMetaOf } from '@/lib/viewers/registry';
import { useAuthStore } from '@/stores/authStore';
import type { EffectivePhase } from '@/lib/lifecycle';
import type { SessionTarget } from '@/lib/target';

/**
 * THE portal card, for in-cluster and remote targets alike. Everything a
 * card can do lives here once — title/subtitle, lifecycle badge (when the
 * target has a phase), protocol quick-switch chips, the ⋯ menu with the
 * folder section (folders apply to every kind), Escape handling, delete
 * with confirmation. Kind-specific actions (open/pause vs connect/wake/
 * edit) come in as slots, gated by the target's capabilities where they
 * are rendered.
 */
// The hover/focus bubble under a card badge. It spans the nearest relative row, so it
// never overflows the card; focus-visible only, so a mouse click leaves nothing open.
const badgeTooltip =
  'pointer-events-none absolute inset-x-0 z-30 mt-6 hidden rounded-md bg-ink px-3 py-2 text-xs text-surface shadow-lg group-has-[:focus-visible]:block group-hover:block';

/** An amber pill explaining itself in a bubble; a button so keyboard users reach it. */
function AmberPill({ label, tip }: { label: string; tip: string }) {
  const id = useId();
  return (
    <span className="group inline-flex">
      <button type="button" aria-describedby={id} className={`cursor-help ${AMBER_PILL_CLASS}`}>
        {label}
      </button>
      <span id={id} role="tooltip" className={badgeTooltip}>
        {tip}
      </span>
    </span>
  );
}

export function SessionCard({
  target,
  phase,
  message,
  footerNote,
  menuItems,
  buttons,
  onDelete,
  deletePending,
  deleteConfirm,
  ref,
}: {
  target: SessionTarget;
  /** Root-element ref — the open flow tags the clicked card with a
   * view-transition-name so it morphs into the connect screen. */
  ref?: Ref<HTMLDivElement>;
  /** Effective lifecycle phase; only shown when capabilities.hasPhase. */
  phase?: EffectivePhase;
  message?: string;
  footerNote?: ReactNode;
  /** Kind-specific menu entries, rendered above the folder section. */
  menuItems?: { label: string; onClick: () => void }[];
  /** Kind-specific action row; the shared delete button is appended. */
  buttons: ReactNode;
  onDelete: () => void;
  deletePending: boolean;
  /** Confirmation text (window.confirm). Omit when the caller opens its
   * own richer dialog in onDelete (e.g. the volume-retention choice). */
  deleteConfirm?: string;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const reload = useReloadWorkspace();
  const [menuOpen, setMenuOpen] = useState(false);
  useEscape(menuOpen, () => setMenuOpen(false));
  const menuButton = useRef<HTMLButtonElement>(null);
  const { active, switchTo, pending: switching } = useProtocolSwitch(target);
  const experimental = protocolMetaOf(useProtocolMeta().data?.data, active)?.experimental;
  // The drift badge triggers the manual reload only where it can work:
  // reload-capable targets (operator-managed compute) that are Running —
  // a down workspace converges at its next start anyway.
  const canReload = target.capabilities.reload && phase === 'Running';

  // Folders are a per-target preference keyed by id — they apply to
  // remote machines exactly like in-cluster workspaces.
  const folders = user?.preferences?.workspaceFolders ?? {};
  const currentFolder = folders[target.id];
  const existingFolders = [...new Set(Object.values(folders))].sort();

  const moveToFolder = (folder: string | null) => {
    setMenuOpen(false);
    const next = { ...folders };
    if (folder) {
      next[target.id] = folder;
    } else {
      delete next[target.id];
    }
    updateProfile.mutate({
      preferences: { ...user?.preferences, workspaceFolders: next },
    });
  };

  const onNewFolder = () => {
    const name = window.prompt(t('portal.newFolderPrompt'))?.trim();
    if (name) moveToFolder(name);
    else setMenuOpen(false);
  };

  return (
    <div ref={ref} className="flex flex-col gap-3 rounded-xl bg-surface p-5 shadow-sm">
      <div className="relative flex items-start justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <AppIcon icon={target.icon} os={target.os} size={32} />
          <div className="min-w-0">
            <h2 className="truncate font-medium text-ink">{target.displayName}</h2>
            {/* Flex row, not one truncating <p>: truncate is
                overflow-hidden and would clip the "?" tooltip bubble —
                only the subtitle span ellipsizes. */}
            <p className="flex items-center gap-1 text-xs text-muted">
              <span className="min-w-0 truncate">{target.subtitle}</span>
              {target.description && (
                <span className="group relative inline-flex shrink-0">
                  {/* Same "?" affordance as the picker cards, but with
                      the card's styled hover bubble (the drift-badge
                      tooltip pattern above) — instant, multi-line. */}
                  <span
                    aria-hidden="true"
                    className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center rounded-full bg-line text-[9px] font-semibold text-ink"
                  >
                    ?
                  </span>
                  <span
                    role="tooltip"
                    className="pointer-events-none absolute left-0 top-full z-30 mt-1 hidden w-64 rounded-md bg-ink px-3 py-2 text-xs text-surface shadow-lg group-hover:block"
                  >
                    {target.description}
                  </span>
                </span>
              )}
              {currentFolder && <span className="shrink-0">📁 {currentFolder}</span>}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {target.templateDrifted && (
            <span className="group inline-flex">
              <button
                type="button"
                aria-label={t('portal.drift.full')}
                disabled={reload.isPending}
                onClick={() => {
                  if (!canReload) return;
                  const message = target.homeDeletionPending
                    ? t('portal.drift.homeDeletionConfirm')
                    : t('portal.drift.reloadConfirm');
                  if (window.confirm(message)) reload.mutate(target.id);
                }}
                className={`rounded-full bg-wait-bg px-2 py-0.5 text-xs font-medium text-wait-fg disabled:opacity-40 ${
                  canReload ? 'cursor-pointer hover:bg-wait/30' : 'cursor-help'
                }`}
              >
                {t('portal.drift.badge')}
              </button>
              <span role="tooltip" className={badgeTooltip}>
                <ul className="list-disc space-y-1 pl-4 text-left">
                  {target.homeDeletionPending && (
                    <li className="font-semibold">{t('portal.drift.homeDeletion')}</li>
                  )}
                  <li>{t('portal.drift.why')}</li>
                  <li>{t('portal.drift.when')}</li>
                  {canReload && <li>{t('portal.drift.how')}</li>}
                </ul>
              </span>
            </span>
          )}
          {target.protocolSettingsIgnored && (
            <AmberPill
              label={t('portal.settingsIgnored.badge')}
              tip={t('portal.settingsIgnored.full')}
            />
          )}
          <div className="relative">
            <button
              ref={menuButton}
              onClick={() => setMenuOpen((v) => !v)}
              className="rounded px-1.5 text-muted hover:bg-soft"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              ⋯
            </button>
            {menuOpen && (
              <>
                {/* Mouse-only backdrop: keyboard users close with Escape (useEscape). */}
                <div
                  role="presentation"
                  className="fixed inset-0 z-10"
                  onClick={() => setMenuOpen(false)}
                />
                <div
                  role="menu"
                  className="absolute right-0 z-20 mt-1 w-52 overflow-hidden rounded-lg bg-surface py-1 text-sm shadow-lg ring-1 ring-line"
                >
                  {(menuItems ?? []).map((item) => (
                    <CardMenuItem
                      key={item.label}
                      onClick={() => {
                        setMenuOpen(false);
                        // The item unmounts: a dialog it opens returns the focus here.
                        menuButton.current?.focus();
                        item.onClick();
                      }}
                    >
                      {item.label}
                    </CardMenuItem>
                  ))}
                  {(menuItems?.length ?? 0) > 0 && <div className="my-1 border-t border-line" />}
                  <p className="px-4 py-1 text-xs text-muted">{t('portal.moveToFolder')}</p>
                  {existingFolders
                    .filter((f) => f !== currentFolder)
                    .map((f) => (
                      <CardMenuItem key={f} onClick={() => moveToFolder(f)}>
                        📁 {f}
                      </CardMenuItem>
                    ))}
                  <CardMenuItem onClick={onNewFolder}>{t('portal.newFolder')}</CardMenuItem>
                  {currentFolder && (
                    <CardMenuItem onClick={() => moveToFolder(null)}>
                      {t('portal.removeFromFolder')}
                    </CardMenuItem>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Targets without protocols shouldn't exist, but the phase badge must
          not vanish with them — hence the OR guard. */}
      {(target.protocols.length > 0 || (target.capabilities.hasPhase && phase)) && (
        <div className="relative flex flex-wrap items-center gap-1">
          {target.protocols.length > 0 && (
            <div className="flex items-center gap-1" title={t('portal.switchProtocolHint')}>
              {target.protocols.map((p) => (
                <button
                  key={p.name}
                  onClick={() => switchTo(p.name)}
                  disabled={switching}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium uppercase ${
                    p.name === active ? 'bg-tint text-on-tint' : 'bg-soft text-muted hover:bg-line'
                  }`}
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
          {target.protocols.length > 0 && experimental && (
            <AmberPill
              label={t('admin.templatesPage.experimental')}
              tip={t('portal.experimentalHint')}
            />
          )}
          {target.capabilities.hasPhase && phase && (
            <span className="ml-auto">
              <StatusBadge phase={phase} />
            </span>
          )}
        </div>
      )}

      {message && <p className="text-xs text-muted">{message}</p>}
      {footerNote}

      <div className="mt-auto flex gap-2">
        {buttons}
        <button
          onClick={() => {
            if (!deleteConfirm || window.confirm(deleteConfirm)) onDelete();
          }}
          disabled={deletePending}
          className="rounded-md border border-line-strong px-3 py-1.5 text-sm text-danger hover:bg-error-bg disabled:opacity-40"
        >
          {t('app.delete')}
        </button>
      </div>
    </div>
  );
}

function CardMenuItem({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className="block w-full px-4 py-1.5 text-left text-ink hover:bg-soft"
    >
      {children}
    </button>
  );
}

/**
 * FolderedGrid groups any card list by the user's folders — shared by the
 * workspaces and remote tabs so grouping behaves identically everywhere.
 */
export function FolderedGrid<T extends { id: string }>({
  items,
  renderCard,
}: {
  items: T[];
  renderCard: (item: T) => ReactNode;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const folderOf = user?.preferences?.workspaceFolders ?? {};
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const folder = folderOf[item.id] ?? '';
    groups.set(folder, [...(groups.get(folder) ?? []), item]);
  }
  const folderNames = [...groups.keys()].filter((f) => f !== '').sort();

  const grid = (list: T[]) => (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{list.map(renderCard)}</div>
  );

  return (
    <div className="space-y-6">
      {folderNames.map((folder) => (
        <section key={folder}>
          <button
            onClick={() => setCollapsed((c) => ({ ...c, [folder]: !c[folder] }))}
            className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink"
          >
            <span className="text-xs">{collapsed[folder] ? '▶' : '▼'}</span>
            <span>📁 {folder}</span>
            <span className="font-normal">({groups.get(folder)!.length})</span>
          </button>
          {!collapsed[folder] && grid(groups.get(folder)!)}
        </section>
      ))}
      {groups.has('') && (
        <section>
          {folderNames.length > 0 && (
            <h2 className="mb-3 text-sm font-semibold text-ink">{t('portal.unfiled')}</h2>
          )}
          {grid(groups.get('')!)}
        </section>
      )}
    </div>
  );
}
