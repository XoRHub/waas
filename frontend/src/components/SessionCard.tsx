import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { AppIcon } from '@/components/ImageOptionCard';
import { ExperimentalMark, PROTOCOL_BADGE } from '@/components/ProtocolBadge';
import { Hint } from '@/components/InfoTip';
import { Menu, MenuItem } from '@/components/Menu';
import { StatusBadge, phaseTone, type Tone } from '@/components/StatusBadge';
import { useProtocolMeta, useReloadWorkspace, useUpdateProfile } from '@/hooks/useApi';
import { useListView } from '@/hooks/useListView';
import { useMorph, useTitleMorph } from '@/hooks/useMorph';
import { useProtocolSwitch } from '@/hooks/useProtocolSwitch';
import { AMBER_PILL_CLASS } from '@/lib/badges';
import { keep, kept } from '@/lib/kept';
import { protocolLabel, protocolMetaOf } from '@/lib/viewers/registry';
import { useAuthStore } from '@/stores/authStore';
import type { EffectivePhase } from '@/lib/lifecycle';
import type { SessionTarget } from '@/lib/target';

const STAGES: Record<Tone | 'remote', string> = {
  ok: '[--stage:var(--waas-stage-ok)]',
  wait: '[--stage:var(--waas-wait-bg)]',
  pause: '[--stage:var(--waas-stage-pause)]',
  stop: '[--stage:var(--waas-stage-stop)]',
  error: '[--stage:var(--waas-error-bg)]',
  neutral: '[--stage:var(--waas-stage-stop)]',
  remote: '[--stage:var(--waas-stage-remote)]',
};

// A cell of a row is too narrow for a bubble: it may stick out of it.
const ROW_BUBBLE = 'inset-x-0 top-full mt-1 lg:right-auto lg:w-80';

/** The notice across the foot of the stage, or a chip in a row: why, when,
 * what to do. The deletion of the home volume outranks the update that
 * causes it. */
function PendingUpdate({
  target,
  running,
  reload,
}: {
  target: SessionTarget;
  running: boolean;
  reload: ReturnType<typeof useReloadWorkspace>;
}) {
  const { t } = useTranslation();
  const list = useListView();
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
      bubbleClassName={list ? ROW_BUBBLE : undefined}
      className={`focus-ring flex items-center gap-2 px-2.5 disabled:opacity-50 ${
        list
          ? 'min-h-7 rounded-chip text-left text-[13px] font-semibold'
          : `min-h-8 w-full justify-center py-1 text-sm font-bold focus-visible:-outline-offset-4 ${
              files ? 'focus-visible:outline-glass' : 'focus-visible:outline-frame'
            }`
      } ${canReload ? 'cursor-pointer' : 'cursor-help'} ${
        files ? 'bg-alert text-glass' : 'bg-notice text-frame'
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
function Protocols({
  target,
  protocolSwitch: { active, switchTo, pending },
}: {
  target: SessionTarget;
  protocolSwitch: ReturnType<typeof useProtocolSwitch>;
}) {
  const { t } = useTranslation();
  const list = useListView();
  const meta = useProtocolMeta().data?.data;
  if (target.protocols.length === 0) return null;
  const several = target.protocols.length > 1;
  const badge = `${PROTOCOL_BADGE} bg-ink text-surface`;

  return (
    <div
      role="group"
      aria-label={t('portal.protocol')}
      className={`ml-auto flex flex-wrap items-center justify-end gap-1 ${
        list ? 'lg:ml-0 lg:justify-start' : ''
      }`}
    >
      {target.protocols.map(({ name }) => {
        const label = protocolLabel(name);
        if (name === active && protocolMetaOf(meta, name)?.experimental) {
          return (
            <Hint
              key={name}
              aria-pressed={several || undefined}
              bubbleClassName={list ? ROW_BUBBLE : undefined}
              className={`${badge} focus-ring cursor-help pointer-coarse:min-h-11`}
              tip={t('portal.experimentalHint')}
            >
              {label}
              <ExperimentalMark />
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
            title={name === active ? undefined : t('portal.switchProtocolHint')}
            disabled={pending}
            className={`focus-ring pointer-coarse:min-h-11 ${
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

/** What a target shows on its drawn screen. Nothing says what runs on a
 * registered machine: its protocol picks the drawing, not an OS logo. */
export function TargetLogo({
  target,
  protocol,
  size = 48,
  className,
}: {
  target: SessionTarget;
  protocol: string;
  size?: number;
  className?: string;
}) {
  return target.capabilities.hasPhase ? (
    <AppIcon icon={target.icon} os={target.os} size={size} className={className} />
  ) : (
    <Icon
      name={protocol === 'ssh' ? 'terminal' : 'screen'}
      className={size < 48 ? 'size-6' : 'size-12'}
    />
  );
}

/** The logo of a target, by the protocol it would open with. */
export function OpenedLogo({ target, size }: { target: SessionTarget; size?: number }) {
  return <TargetLogo target={target} protocol={useProtocolSwitch(target).active} size={size} />;
}

/** The drawn screen of a card, on its stage: a tab with a name, and a logo. */
export function CardScreen({
  label,
  mono,
  off,
  children,
}: {
  label: string;
  mono?: boolean;
  /** The desktop is down. */
  off?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="card-screen relative flex min-h-0 flex-1 flex-col overflow-hidden px-4.5 pt-3.5">
      <p
        title={label}
        className={`w-fit max-w-[92%] shrink-0 truncate rounded-t-[5px] px-2.5 py-0.5 text-[13px] ${
          off ? 'bg-frame-idle text-frame' : 'bg-frame text-glass'
        } ${mono ? 'font-mono' : 'font-semibold'}`}
      >
        {label}
      </p>
      <div
        className={`flex min-h-0 flex-1 items-center justify-center rounded-tr-[5px] border-4 border-b-0 text-frame ${
          off ? 'border-frame-idle bg-glass-idle' : 'border-frame bg-glass'
        }`}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * THE portal card, for in-cluster and remote targets alike; a row when the
 * user picked the list. Both lay out the same pieces, so neither can do
 * more than the other. Everything a card can do lives here once: title,
 * state, protocol switch, the "..." menu with the folder section (folders
 * apply to every kind) and delete with confirmation. Kind-specific facts
 * and actions (open/pause vs connect/wake/edit) come in as slots, gated by
 * the target's capabilities where they are rendered.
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
}: {
  target: SessionTarget;
  /** Effective lifecycle phase; only shown when capabilities.hasPhase. */
  phase?: EffectivePhase;
  /** Next to the state: the next planned change, or why it failed. */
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
  const list = useListView();
  const updateProfile = useUpdateProfile();
  // Held here: the pieces below remount when the view changes, and would
  // forget what is under way.
  const reload = useReloadWorkspace();
  const protocolSwitch = useProtocolSwitch(target);
  // While a transition opens or leaves THIS target (the name must be unique
  // per document): its drawn screen morphs into the connect screen, or into the
  // icon of its settings, events or edit page, and back.
  // Never the whole card or row: its text and buttons would be stretched.
  const desktop = useMorph(target.connectUrl, 'card');
  const title = useTitleMorph(`/:kind/${target.id}/:page`);
  const morph = { viewTransitionName: desktop ?? title };
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const shownPhase = target.capabilities.hasPhase ? phase : undefined;
  const tone = shownPhase ? phaseTone(shownPhase) : 'remote';
  // The desktop is down: a gray screen and a lighter shadow.
  const off = tone === 'pause' || tone === 'stop' || tone === 'error';
  const notice = (target.templateDrifted || target.homeDeletionPending) && (
    <PendingUpdate target={target} running={phase === 'Running'} reload={reload} />
  );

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
    updateProfile.mutate(
      { preferences: { ...user?.preferences, workspaceFolders: next } },
      // Said by the hook: the save moves this card to another group.
      { said: folder ? t('toast.filed', { folder }) : t('toast.unfiled') },
    );
  };

  const onNewFolder = () => {
    const name = window.prompt(t('portal.newFolderPrompt'))?.trim();
    if (name) moveToFolder(name);
    else closeMenu();
  };

  const logo = (
    <TargetLogo
      target={target}
      protocol={protocolSwitch.active}
      size={list ? 28 : notice ? 32 : 48}
      className={off ? 'opacity-50 grayscale' : ''}
    />
  );

  const menu = (
    <div className="relative">
      <button
        ref={menuButton}
        type="button"
        onClick={() => setMenuOpen((v) => !v)}
        className="focus-ring flex size-9 items-center justify-center rounded-control pointer-coarse:size-11 text-ink hover:bg-soft"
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
            <MenuItem onClick={() => moveToFolder(null)}>{t('portal.removeFromFolder')}</MenuItem>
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
  );

  const state = (shownPhase || target.protocolSettingsIgnored) && (
    <div className="relative flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      {shownPhase && <StatusBadge phase={shownPhase} large={!list} />}
      {stateNote && <span>{stateNote}</span>}
      {target.protocolSettingsIgnored && (
        <Hint
          className={`focus-ring cursor-help ${AMBER_PILL_CLASS}`}
          bubbleClassName={list ? ROW_BUBBLE : undefined}
          tip={t('portal.settingsIgnored.full')}
        >
          {t('portal.settingsIgnored.badge')}
        </Hint>
      )}
    </div>
  );

  const technical = (
    <div
      className={`relative flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 ${
        list ? 'lg:flex-col lg:items-start' : ''
      }`}
    >
      {specs && <span className="font-mono text-[13px]">{specs}</span>}
      <Protocols target={target} protocolSwitch={protocolSwitch} />
    </div>
  );

  if (list) {
    return (
      <div className="session-row px-3.5 py-3 text-sm text-muted">
        <div
          style={morph}
          className={`flex size-10 items-center justify-center rounded-control border border-line text-frame ${
            off ? 'bg-glass-idle' : 'bg-glass'
          }`}
        >
          {logo}
        </div>
        <div className="min-w-0">
          <h2 title={target.displayName} className="truncate text-[17px] font-bold text-ink">
            {target.displayName}
          </h2>
          <p className="truncate">
            <span
              title={target.subtitle}
              className={target.capabilities.hasPhase ? 'font-semibold' : 'font-mono'}
            >
              {target.subtitle}
            </span>
            {target.description && (
              <span title={target.description} className="ml-2.5">
                {target.description}
              </span>
            )}
          </p>
        </div>
        <div className="relative min-w-0 space-y-1.5 max-lg:col-span-full">
          {state}
          {/* Boxed: a Hint has no box of its own for the spacing to apply to. */}
          {notice && <div>{notice}</div>}
          {details}
        </div>
        <div className="min-w-0 max-lg:col-span-full">{technical}</div>
        <div className="flex gap-2 max-lg:col-span-full">{buttons}</div>
        {/* Last to reach from the keyboard, but next to the title when stacked. */}
        <div className="max-lg:col-start-3 max-lg:row-start-1">{menu}</div>
      </div>
    );
  }

  return (
    <div
      className={`panel flex min-w-0 flex-col transition-shadow hover:shadow-card-hover motion-reduce:transition-none ${
        off ? 'shadow-card-idle' : ''
      } ${STAGES[tone]}`}
    >
      <div style={morph} className="card-stage relative flex h-[122px] flex-col rounded-t-card">
        <CardScreen label={target.subtitle} mono={!target.capabilities.hasPhase} off={off}>
          {logo}
        </CardScreen>
        {notice}
      </div>

      <div className="card-body flex flex-1 flex-col rounded-b-card pt-2 pr-3.5 pb-3.5 pl-4.5">
        <div className="flex min-h-9 items-center justify-between gap-2">
          <h2 title={target.displayName} className="truncate text-[19px] font-bold text-ink">
            {target.displayName}
          </h2>
          {menu}
        </div>

        {target.description && (
          <p title={target.description} className="truncate text-sm text-muted">
            {target.description}
          </p>
        )}

        <div className="mt-1.5 mb-4 space-y-1.5 text-sm text-muted">
          {state}
          {details}
          {technical}
        </div>

        <div className="mt-auto flex gap-2 *:text-action">{buttons}</div>
      </div>
    </div>
  );
}

/**
 * FolderedGrid groups cards, or the rows of the list, by the user's folders
 * — shared by the workspaces and remote tabs so grouping behaves
 * identically everywhere.
 */
export function FolderedGrid<T extends { id: string }>({
  name,
  items,
  renderCard,
}: {
  /** What is listed: coming back to it finds its folders folded as they were. */
  name: string;
  items: T[];
  renderCard: (item: T) => ReactNode;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const layout = useListView() ? 'panel divide-y divide-line' : 'card-grid';
  const queryClient = useQueryClient();
  const folded = `folded ${name}`;
  const [collapsed, setCollapsed] = useState(
    () => kept<Record<string, boolean>>(queryClient, folded) ?? {},
  );

  const folderOf = user?.preferences?.workspaceFolders ?? {};
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const folder = folderOf[item.id] ?? '';
    groups.set(folder, [...(groups.get(folder) ?? []), item]);
  }
  const folderNames = [...groups.keys()].filter((f) => f !== '').sort();
  // Without a folder in use, the cards need no heading.
  if (folderNames.length === 0) return <div className={layout}>{items.map(renderCard)}</div>;

  return (
    <div className="space-y-6">
      {(groups.has('') ? [...folderNames, ''] : folderNames).map((folder) => {
        const group = groups.get(folder)!;
        const name = folder || t('portal.unfiled');
        const open = !collapsed[folder];
        return (
          <section key={folder} aria-label={name}>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => {
                const next = { ...collapsed, [folder]: open };
                setCollapsed(next);
                keep(queryClient, folded, next);
              }}
              className="focus-ring wallpaper-text mb-2 flex min-h-11 items-center gap-2.5 pr-2.5 text-ink"
            >
              <Icon
                name="chevron"
                className={`size-5 transition-transform motion-reduce:transition-none ${
                  open ? '' : '-rotate-90'
                }`}
              />
              {folder && <Icon name="folder" />}
              <span>{name}</span>
              <span>{group.length}</span>
            </button>
            {open && <div className={layout}>{group.map(renderCard)}</div>}
          </section>
        );
      })}
    </div>
  );
}
