import { useId, useRef, useState, type ComponentProps, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { AppIcon } from '@/components/ImageOptionCard';
import { Menu, MenuItem } from '@/components/Menu';
import { StatusBadge, phaseTone, type Tone } from '@/components/StatusBadge';
import { useProtocolMeta, useReloadWorkspace, useUpdateProfile } from '@/hooks/useApi';
import { useProtocolSwitch } from '@/hooks/useProtocolSwitch';
import { AMBER_PILL_CLASS } from '@/lib/badges';
import { protocolMetaOf, viewerFor } from '@/lib/viewers/registry';
import { useAuthStore } from '@/stores/authStore';
import type { EffectivePhase } from '@/lib/lifecycle';
import type { SessionTarget } from '@/lib/target';

const STAGES: Record<Tone | 'remote', string> = {
  ok: '[--stage:var(--waas-stage-ok)]',
  wait: '[--stage:var(--waas-wait-bg)]',
  pause: '[--stage:var(--waas-stage-pause)]',
  stop: '[--stage:var(--waas-stage-stop)]',
  error: '[--stage:var(--waas-error-bg)]',
  remote: '[--stage:var(--waas-stage-remote)]',
};

/**
 * A button explaining itself in a bubble, under the nearest relative box so
 * that it never overflows the card. focus-visible: a mouse click leaves
 * nothing open; touch has no hover, so there a tap opens it.
 */
function Hint({ tip, children, ...button }: { tip: ReactNode } & ComponentProps<'button'>) {
  const id = useId();
  return (
    <span className="group contents">
      <button type="button" aria-describedby={id} {...button}>
        {children}
      </button>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none absolute inset-x-2 top-full z-30 mt-1 hidden space-y-1 rounded-md bg-ink px-3 py-2 text-left text-sm font-normal text-surface shadow-lg group-hover:block group-has-[:focus-visible]:block pointer-coarse:group-focus-within:block"
      >
        {tip}
      </span>
    </span>
  );
}

/** The notice across the foot of the stage: why, when, what to do. The
 * deletion of the home volume outranks the update that causes it. */
function PendingUpdate({ target, running }: { target: SessionTarget; running: boolean }) {
  const { t } = useTranslation();
  const reload = useReloadWorkspace();
  // Only where a reload can work: a down workspace converges at its next
  // start anyway.
  const canReload = target.capabilities.reload && running;
  const files = target.homeDeletionPending;
  const why = files ? t('portal.drift.filesWhy') : t('portal.drift.why');
  const when = files ? t('portal.drift.filesWhen') : t('portal.drift.when');
  const what = [
    files && t('portal.drift.filesWhat'),
    canReload && t('portal.drift.how'),
    !files && !canReload && t('portal.drift.what'),
  ].filter(Boolean);

  return (
    <Hint
      disabled={reload.isPending}
      onClick={() => {
        if (!canReload) return;
        const message = files
          ? t('portal.drift.homeDeletionConfirm')
          : t('portal.drift.reloadConfirm');
        if (window.confirm(message)) reload.mutate(target.id);
      }}
      className={`focus-ring flex min-h-8 w-full items-center justify-center gap-2 px-2.5 py-1 text-sm font-bold focus-visible:-outline-offset-4 disabled:opacity-50 ${
        canReload ? 'cursor-pointer' : 'cursor-help'
      } ${
        files
          ? 'bg-alert text-glass focus-visible:outline-glass'
          : 'bg-notice text-frame focus-visible:outline-frame'
      }`}
      tip={[
        [t('portal.drift.whyLabel'), why],
        [t('portal.drift.whenLabel'), when],
        [t('portal.drift.whatLabel'), what.join(' ')],
      ].map(([label, text]) => (
        <span key={label} className="block">
          <strong>{label}</strong> {text}
        </span>
      ))}
    >
      <Icon name={files ? 'alert' : 'refresh'} className="size-4.5" />
      {files ? t('portal.drift.filesBadge') : t('portal.drift.badge')}
      <Icon name="info" className="size-4.5" />
    </Hint>
  );
}

/** The protocol in use as a solid badge, next to the others the target
 * serves: a click switches to one. */
function Protocols({ target }: { target: SessionTarget }) {
  const { t } = useTranslation();
  const meta = useProtocolMeta().data?.data;
  const { active, switchTo, pending } = useProtocolSwitch(target);
  if (target.protocols.length === 0) return null;
  const several = target.protocols.length > 1;
  const badge = 'chip inline-flex items-center gap-1 bg-ink text-[13px] text-surface';

  return (
    <div
      role="group"
      aria-label={t('portal.protocol')}
      title={several ? t('portal.switchProtocolHint') : undefined}
      className="ml-auto flex flex-wrap items-center justify-end gap-1"
    >
      {target.protocols.map(({ name }) => {
        const label = viewerFor(name).nativeClient ?? name.toUpperCase();
        if (name === active && protocolMetaOf(meta, name)?.experimental) {
          return (
            <Hint
              key={name}
              aria-pressed={several || undefined}
              className={`${badge} focus-ring cursor-help`}
              tip={t('portal.experimentalHint')}
            >
              {label}
              <Icon name="flask" className="size-3.5 text-flask" strokeWidth={2.2} />
              <span className="sr-only">{t('admin.templatesPage.experimental')}</span>
            </Hint>
          );
        }
        if (!several) {
          return (
            <span key={name} className={badge}>
              {label}
            </span>
          );
        }
        return (
          <button
            key={name}
            type="button"
            aria-pressed={name === active}
            onClick={() => switchTo(name)}
            disabled={pending}
            className={`focus-ring ${
              name === active
                ? badge
                : 'chip text-[13px] text-muted hover:bg-soft hover:text-ink disabled:opacity-50'
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * THE portal card, for in-cluster and remote targets alike. Everything a
 * card can do lives here once: stage, title, state, protocol switch, the
 * "..." menu with the folder section (folders apply to every kind) and
 * delete with confirmation. Kind-specific facts and actions (open/pause vs
 * connect/wake/edit) come in as slots, gated by the target's capabilities
 * where they are rendered.
 */
export function SessionCard({
  target,
  phase,
  stateNote,
  specs,
  details,
  menuItems = [],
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
  /** Next to the state: the next planned change. */
  stateNote?: string | null;
  /** Technical line facing the protocol (sizing, Wake-on-LAN address). */
  specs?: string;
  /** Lines under the state (server message, action error, credentials). */
  details?: ReactNode;
  /** Kind-specific menu entries, rendered above the folder section. */
  menuItems?: { label: string; onClick: () => void; disabled?: boolean }[];
  /** Kind-specific action row. */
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
  const { active } = useProtocolSwitch(target);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const shownPhase = target.capabilities.hasPhase ? phase : undefined;
  const tone = shownPhase ? phaseTone(shownPhase) : 'remote';
  // The desktop is down: a gray screen and a lighter shadow.
  const off = tone === 'pause' || tone === 'stop' || tone === 'error';
  const notice = target.templateDrifted || target.homeDeletionPending;

  // Folders are a per-target preference keyed by id — they apply to
  // remote machines exactly like in-cluster workspaces.
  const folders = user?.preferences?.workspaceFolders ?? {};
  const currentFolder = folders[target.id];
  const existingFolders = [...new Set(Object.values(folders))].sort();

  const closeMenu = () => {
    setMenuOpen(false);
    // The item unmounts: a dialog it opens returns the focus here.
    menuButton.current?.focus();
  };

  const moveToFolder = (folder: string | null) => {
    closeMenu();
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
    else closeMenu();
  };

  return (
    <div
      ref={ref}
      className={`panel flex min-w-0 flex-col transition-shadow hover:shadow-card-hover motion-reduce:transition-none ${
        off ? 'shadow-card-idle' : ''
      } ${STAGES[tone]}`}
    >
      <div className="card-stage relative flex h-[122px] flex-col rounded-t-card">
        <div className="card-screen relative flex min-h-0 flex-1 flex-col overflow-hidden px-4.5 pt-3.5">
          <p
            title={target.subtitle}
            className={`w-fit max-w-[92%] shrink-0 truncate rounded-t-chip px-2.5 py-0.5 text-[13px] ${
              off ? 'bg-frame-idle text-frame' : 'bg-frame text-glass'
            } ${target.capabilities.hasPhase ? 'font-semibold' : 'font-mono'}`}
          >
            {target.subtitle}
          </p>
          <div
            className={`flex min-h-0 flex-1 items-center justify-center rounded-tr-chip border-4 border-b-0 text-frame ${
              off ? 'border-frame-idle bg-glass-idle' : 'border-frame bg-glass'
            }`}
          >
            {/* Nothing says what runs on a registered machine: its protocol
                picks the drawing, not an OS logo. */}
            {target.capabilities.hasPhase ? (
              <AppIcon
                icon={target.icon}
                os={target.os}
                size={notice ? 32 : 48}
                className={off ? 'opacity-50 grayscale' : ''}
              />
            ) : (
              <Icon name={active === 'ssh' ? 'terminal' : 'screen'} className="size-12" />
            )}
          </div>
        </div>
        {notice && <PendingUpdate target={target} running={phase === 'Running'} />}
      </div>

      <div className="card-body flex flex-1 flex-col rounded-b-card pt-2 pr-3.5 pb-3.5 pl-4.5">
        <div className="flex min-h-9 items-center justify-between gap-2">
          <h2 title={target.displayName} className="truncate text-[19px] font-bold text-ink">
            {target.displayName}
          </h2>
          <div className="relative">
            <button
              ref={menuButton}
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="focus-ring flex size-9 items-center justify-center rounded-control text-ink hover:bg-soft"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={t('portal.cardMenu', { name: target.displayName })}
            >
              <Icon name="more" strokeWidth={3.4} />
            </button>
            {menuOpen && (
              <Menu onClose={closeMenu} className="mt-1 w-60">
                {menuItems.map((item) => (
                  <MenuItem
                    key={item.label}
                    disabled={item.disabled}
                    onClick={() => {
                      closeMenu();
                      item.onClick();
                    }}
                  >
                    {item.label}
                  </MenuItem>
                ))}
                {menuItems.length > 0 && <div className="my-1 border-t border-line" />}
                <p className="px-4 py-1 text-xs text-muted">{t('portal.moveToFolder')}</p>
                {existingFolders
                  .filter((f) => f !== currentFolder)
                  .map((f) => (
                    <MenuItem key={f} onClick={() => moveToFolder(f)}>
                      <span className="flex items-center gap-2">
                        <Icon name="folder" className="size-4.5" />
                        <span className="min-w-0 truncate">{f}</span>
                      </span>
                    </MenuItem>
                  ))}
                <MenuItem onClick={onNewFolder}>{t('portal.newFolder')}</MenuItem>
                {currentFolder && (
                  <MenuItem onClick={() => moveToFolder(null)}>
                    {t('portal.removeFromFolder')}
                  </MenuItem>
                )}
                <div className="my-1 border-t border-line" />
                <MenuItem
                  danger
                  disabled={deletePending}
                  onClick={() => {
                    closeMenu();
                    if (!deleteConfirm || window.confirm(deleteConfirm)) onDelete();
                  }}
                >
                  {t('app.delete')}
                </MenuItem>
              </Menu>
            )}
          </div>
        </div>

        {target.description && (
          <p title={target.description} className="truncate text-sm text-muted">
            {target.description}
          </p>
        )}

        <div className="mt-1.5 mb-4 space-y-1.5 text-sm text-muted">
          {(shownPhase || target.protocolSettingsIgnored) && (
            <div className="relative flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              {shownPhase && <StatusBadge phase={shownPhase} />}
              {stateNote && <span>{stateNote}</span>}
              {target.protocolSettingsIgnored && (
                <Hint
                  className={`focus-ring cursor-help ${AMBER_PILL_CLASS}`}
                  tip={t('portal.settingsIgnored.full')}
                >
                  {t('portal.settingsIgnored.badge')}
                </Hint>
              )}
            </div>
          )}
          {details}
          <div className="relative flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
            {specs && <span className="font-mono text-[13px]">{specs}</span>}
            <Protocols target={target} />
          </div>
        </div>

        <div className="mt-auto flex gap-2">{buttons}</div>
      </div>
    </div>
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
  // Without a folder in use, the cards need no heading.
  if (folderNames.length === 0) return <div className="card-grid">{items.map(renderCard)}</div>;

  return (
    <div className="space-y-6">
      {(groups.has('') ? [...folderNames, ''] : folderNames).map((folder) => {
        const list = groups.get(folder)!;
        const name = folder || t('portal.unfiled');
        const open = !collapsed[folder];
        return (
          <section key={folder} aria-label={name}>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setCollapsed((c) => ({ ...c, [folder]: open }))}
              className="focus-ring mb-2 flex min-h-11 items-center gap-2.5 rounded-control pr-2.5 text-ink"
            >
              <Icon
                name="chevron"
                className={`size-5 transition-transform motion-reduce:transition-none ${
                  open ? '' : '-rotate-90'
                }`}
              />
              {folder && <Icon name="folder" />}
              <span>{name}</span>
              <span>{list.length}</span>
            </button>
            {open && <div className="card-grid">{list.map(renderCard)}</div>}
          </section>
        );
      })}
    </div>
  );
}
