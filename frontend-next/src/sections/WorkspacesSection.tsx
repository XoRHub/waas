import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { EventsDialog } from '@/components/EventsDialog';
import { Icon } from '@/components/Icon';
import { useNextTransitionLabel } from '@/components/ScheduleEditor';
import { FolderedGrid, SessionCard } from '@/components/SessionCard';
import { SkeletonGrid } from '@/components/SkeletonGrid';
import { ConnectionSettingsDialog } from '@/dialogs/ConnectionSettingsDialog';
import { DeleteWorkspaceDialog } from '@/dialogs/DeleteWorkspaceDialog';
import { OpenChoiceDialog } from '@/dialogs/OpenChoiceDialog';
import {
  useCatalog,
  useDeleteWorkspace,
  useTemplates,
  useUpdateProfile,
  useWorkspaceAction,
  useWorkspaces,
} from '@/hooks/useApi';
import { useListView } from '@/hooks/useListView';
import { effectivePhase } from '@/lib/lifecycle';
import { openWorkspace } from '@/lib/openWorkspace';
import { displayCpu, displayMemory, parseCpu, parseMemory, showQuantity } from '@/lib/quantity';
import { workspaceSizing } from '@/lib/sizing';
import { targetFromWorkspace } from '@/lib/target';
import { templateIcon } from '@/lib/templates';
import { useAuthStore } from '@/stores/authStore';
import type { Workspace, WorkspaceTemplate } from '@/types';

export function WorkspacesSection({ onCreate }: { onCreate: () => void }) {
  const { t } = useTranslation();
  const workspaces = useWorkspaces();
  const list = useListView();
  // Card logos: the same template/catalog join as the create picker
  // (templateIcon). Both queries are best-effort — while loading or on
  // failure the cards degrade to the OS fallback, never block the grid.
  const templates = useTemplates();
  const catalog = useCatalog();

  // Three distinct states: skeletons while fetching, an explicit error
  // with a retry, and a first-run empty state with a call to action.
  if (workspaces.isPending) {
    return <SkeletonGrid list={list} />;
  }
  if (workspaces.isError) {
    return (
      <div className="rounded-card border border-error bg-error-bg p-6 text-center">
        <p className="text-sm text-error-fg">{t('portal.loadError')}</p>
        <button onClick={() => void workspaces.refetch()} className="btn-danger mt-3 px-4">
          {t('app.retry')}
        </button>
      </div>
    );
  }
  if (workspaces.data.data.length === 0) {
    return (
      <div className="rounded-card border border-dashed border-line-strong bg-surface p-10 text-center">
        <p className="text-muted">{t('portal.empty')}</p>
        <button onClick={onCreate} className="btn-primary mt-4 px-4 py-2">
          {t('portal.newWorkspace')}
        </button>
      </div>
    );
  }

  return (
    <FolderedGrid
      items={workspaces.data.data}
      renderCard={(ws) => {
        const tpl = templates.data?.data.find((t) => t.name === ws.templateRef);
        return (
          <WorkspaceCard
            key={ws.id}
            workspace={ws}
            template={tpl}
            icon={templateIcon(tpl, catalog.data?.data)}
          />
        );
      }}
    />
  );
}

// WorkspaceCard: the in-cluster wrapper around the shared SessionCard —
// it only contributes what is specific to provisioned workspaces
// (lifecycle actions, connection settings, split view, next transition).
function WorkspaceCard({
  workspace,
  template,
  icon,
}: {
  workspace: Workspace;
  /** Absent while loading, or when the list no longer has it. */
  template?: WorkspaceTemplate;
  icon?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const action = useWorkspaceAction();
  const remove = useDeleteWorkspace();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const nextTransitionLabel = useNextTransitionLabel();
  const [asking, setAsking] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);

  const target = targetFromWorkspace(workspace, template, icon);
  // Badge and buttons follow the DERIVED phase: between a lifecycle
  // action and the operator's reconcile, intent and status disagree and
  // the card shows the transition (Pausing…/Resuming…) instead of a
  // stale steady state. The fast poll converges it to the CR status.
  const phase = effectivePhase(workspace);
  const settling = phase === 'Pausing' || phase === 'Resuming' || phase === 'Terminating';
  const [deleting, setDeleting] = useState(false);

  const cardRef = useRef<HTMLDivElement>(null);
  // Tag ONLY the clicked card, synchronously before the same-tab
  // navigation: view-transition-name must be unique per document, and
  // the tag dies with the card's unmount (a return to the portal
  // remounts it untagged).
  const open = (newTab: boolean) => {
    if (!newTab) cardRef.current?.style.setProperty('view-transition-name', 'workspace-open');
    openWorkspace(target.connectUrl, newTab, navigate);
  };

  const onOpen = () => {
    const pref = user?.preferences?.openWorkspaceInNewTab;
    if (pref == null) {
      // Never chosen: ask once, optionally remember.
      setAsking(true);
      return;
    }
    open(pref);
  };

  const onChoice = (newTab: boolean, remember: boolean) => {
    setAsking(false);
    if (remember) {
      updateProfile.mutate({
        preferences: { ...user?.preferences, openWorkspaceInNewTab: newTab },
      });
    }
    open(newTab);
  };

  const onToggle = () => {
    // Pausing is a boundary: it deletes a home awaiting deletion.
    if (
      !workspace.paused &&
      workspace.homeDeletionPending &&
      !window.confirm(t('portal.drift.homeDeletionPauseConfirm'))
    )
      return false;
    action.mutate({ id: workspace.id, action: workspace.paused ? 'resume' : 'pause' });
    return true;
  };
  const mainButton = useRef<HTMLButtonElement>(null);
  const toggleDisabled = action.isPending || settling;
  const down = phase === 'Paused' || phase === 'Stopped';
  const failed = phase === 'Failed';
  const openLabel = () => {
    if (failed) return t('portal.seeProblem');
    if (phase === 'Paused') return t('portal.resumeAndOpen');
    if (phase === 'Stopped') return t('portal.wakeAndOpen');
    if (phase === 'Running' || phase === 'Pausing' || phase === 'Terminating')
      return t('portal.open');
    return t('portal.starting');
  };

  const { cpu, memory } = workspaceSizing(workspace, template);

  return (
    <>
      <SessionCard
        ref={cardRef}
        target={target}
        phase={phase}
        stateNote={nextTransitionLabel(workspace.nextTransition)}
        specs={[
          cpu && showQuantity(cpu, parseCpu, (n) => `${displayCpu(n)} vCPU`),
          memory && showQuantity(memory, parseMemory, displayMemory),
        ]
          .filter(Boolean)
          .join(', ')}
        details={
          <>
            {workspace.message && <p className="break-words">{workspace.message}</p>}
            {/* Pause/resume denials (e.g. running workspace quota) would
                otherwise be silent — the webhook message lands here. */}
            {action.isError && (
              <p role="alert" className="break-words text-danger">
                {action.error.message}
              </p>
            )}
          </>
        }
        menuItems={[
          {
            label: workspace.paused ? t('portal.resume') : t('portal.pause'),
            onClick: onToggle,
            disabled: toggleDisabled,
          },
          {
            label: t('portal.openInSplitView'),
            onClick: () => navigate(`/view?ws=${workspace.id}`),
          },
          { label: t('portal.connectionSettings'), onClick: () => setSettingsOpen(true) },
          { label: t('portal.events.menu'), onClick: () => setEventsOpen(true) },
        ]}
        buttons={
          <>
            <button
              ref={mainButton}
              type="button"
              onClick={failed ? () => setEventsOpen(true) : onOpen}
              disabled={phase === 'Terminating'}
              className={`${down || failed ? 'btn-outline' : 'btn-primary'} flex-1 py-2`}
            >
              {openLabel()}
            </button>
            {/* Elsewhere the menu still has it, and Resume. */}
            {!workspace.paused && !down && !failed && phase !== 'Terminating' && (
              <button
                type="button"
                // Pausing unmounts this button: keep the focus on the card.
                onClick={() => {
                  if (onToggle()) mainButton.current?.focus();
                }}
                disabled={toggleDisabled}
                aria-label={t('portal.pause')}
                title={t('portal.pause')}
                className="btn-outline px-2.5 py-2"
              >
                <Icon name="pause" strokeWidth={2.6} />
              </button>
            )}
          </>
        }
        onDelete={() => setDeleting(true)}
        deletePending={remove.isPending}
      />
      {deleting && (
        <DeleteWorkspaceDialog
          workspace={workspace}
          pending={remove.isPending}
          onConfirm={(keepVolume) =>
            remove.mutate({ id: workspace.id, keepVolume }, { onSuccess: () => setDeleting(false) })
          }
          onClose={() => setDeleting(false)}
        />
      )}
      {asking && <OpenChoiceDialog onChoice={onChoice} onClose={() => setAsking(false)} />}
      {eventsOpen && (
        <EventsDialog
          workspaceId={workspace.id}
          title={workspace.displayName ?? workspace.name}
          onClose={() => setEventsOpen(false)}
        />
      )}
      {settingsOpen && (
        <ConnectionSettingsDialog workspace={workspace} onClose={() => setSettingsOpen(false)} />
      )}
    </>
  );
}
