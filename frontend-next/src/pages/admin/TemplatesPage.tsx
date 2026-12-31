import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { Icon } from '@/components/Icon';
import { AppIcon } from '@/components/ImageOptionCard';
import { ExperimentalMark, PROTOCOL_BADGE } from '@/components/ProtocolBadge';
import { ViewSwitch } from '@/components/ViewSwitch';
import { WarningList } from '@/components/WarningList';
import {
  useAdminImages,
  useDeleteTemplate,
  useProtocolMeta,
  useTemplates,
  type TemplateInput,
} from '@/hooks/useApi';
import { useListView } from '@/hooks/useListView';
import { displayMemory, parseMemory, showQuantity, showSizing } from '@/lib/quantity';
import { describeSchedule } from '@/lib/schedule';
import { templateSizing } from '@/lib/sizing';
import { templateIcon } from '@/lib/templates';
import { protocolLabel, protocolMetaOf } from '@/lib/viewers/registry';
import { AdminPanel, DeleteButton, DenseTable, SearchField, fold } from './shared';
import { TemplateDialog } from './templates/TemplateDialog';
import { ContainerPills } from './templates/ContainerPills';
import { asWorkload, readRows } from './templates/sidecars';
import type { ProtocolMeta, WorkspaceTemplate } from '@/types';

// Re-exported for focused dialog tests (the kasmvnc config field's
// conditional rendering and round-trip). The form itself lives in
// ./templates/ — one file per section, TemplateDialog composing them.
export { TemplateDialog };

const EMPTY: TemplateInput = {
  name: '',
  displayName: '',
  description: '',
  os: 'linux',
  image: '',
  homeVolume: { volumeClaimTemplate: { spec: { resources: { requests: { storage: '10Gi' } } } } },
  // No protocol: none is derived from the OS, and what a new template
  // serves follows the image the admin picks.
};

export function TemplatesPage() {
  const { t } = useTranslation();
  const templates = useTemplates();
  const images = useAdminImages();
  const meta = useProtocolMeta().data?.data;
  const list = useListView('adminTemplatesView');
  const remove = useDeleteTemplate();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ isNew: boolean; input: TemplateInput } | null>(null);
  const [deleting, setDeleting] = useState<WorkspaceTemplate | null>(null);
  // Warnings, not failures, so not for the error toast: what the server
  // says about the last save stays above the list until dismissed or the
  // next save.
  const [warnings, setWarnings] = useState<string[]>([]);

  const items = templates.data?.data;
  const q = fold(search.trim());
  const shown = (items ?? []).filter((tpl) =>
    [tpl.name, tpl.displayName].some((text) => fold(text).includes(q)),
  );
  const experimental = shown.some((tpl) =>
    tpl.protocols?.some((p) => protocolMetaOf(meta, p.name)?.experimental),
  );
  const itemProps = (tpl: WorkspaceTemplate): ItemProps => ({
    tpl,
    icon: templateIcon(tpl, images.data?.data),
    meta,
    onEdit: () => setEditing({ isNew: false, input: toInput(tpl) }),
    onDelete: () => setDeleting(tpl),
    deletePending: remove.isPending,
  });

  return (
    <AdminPanel
      title={t('admin.templates')}
      intro={t('admin.templatesPage.intro')}
      action={
        <button
          type="button"
          onClick={() => setEditing({ isNew: true, input: EMPTY })}
          className="btn-outline py-2"
        >
          <span aria-hidden="true">+ </span>
          {t('admin.templatesPage.new')}
        </button>
      }
    >
      <div className="mt-6 space-y-3">
        {warnings.length > 0 && (
          <WarningList
            title={t('admin.templatesPage.savedWithWarnings')}
            warnings={warnings}
            onClose={() => setWarnings([])}
          />
        )}

        {templates.isPending && <p className="text-muted">{t('app.loading')}</p>}
        {templates.isError && <p className="text-danger">{t('app.error')}</p>}
        {items?.length === 0 && <p className="text-muted">{t('admin.templatesPage.empty')}</p>}

        {items && items.length > 0 && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <SearchField
                label={t('admin.templatesPage.search')}
                value={search}
                onChange={setSearch}
              />
              <ViewSwitch preference="adminTemplatesView" />
            </div>
            {experimental && (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Icon name="flask" className="size-4 text-wait-fg" />
                {t('admin.templatesPage.experimentalLegend')}
              </p>
            )}
            {shown.length === 0 ? (
              <p role="status" className="text-muted">
                {t('admin.templatesPage.noMatch')}
              </p>
            ) : list ? (
              <DenseTable
                columns={[
                  t('admin.templatesPage.template'),
                  t('admin.templatesPage.system'),
                  t('admin.templatesPage.protocol'),
                  t('admin.templatesPage.size'),
                  t('admin.templatesPage.containers'),
                  t('admin.templatesPage.schedules'),
                  t('admin.templatesPage.access'),
                ]}
              >
                {shown.map((tpl) => (
                  <TemplateRow key={tpl.name} {...itemProps(tpl)} />
                ))}
              </DenseTable>
            ) : (
              <ul className="card-grid">
                {shown.map((tpl) => (
                  <TemplateCard key={tpl.name} {...itemProps(tpl)} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {deleting && (
        <Dialog
          title={t('admin.templatesPage.deleteTitle', { name: deleting.displayName })}
          onClose={() => setDeleting(null)}
          footer={
            <DialogActions
              onCancel={() => setDeleting(null)}
              label={t('app.delete')}
              onAction={() =>
                remove.mutate(deleting.name, {
                  // Another template's dialog may be open by then.
                  onSuccess: () =>
                    setDeleting((open) => (open?.name === deleting.name ? null : open)),
                })
              }
              disabled={remove.isPending}
              danger
            />
          }
        >
          <p className="text-sm break-words text-ink">{t('admin.templatesPage.deleteWarning')}</p>
        </Dialog>
      )}

      {editing && (
        <TemplateDialog
          isNew={editing.isNew}
          initial={editing.input}
          onClose={() => setEditing(null)}
          onSaved={setWarnings}
        />
      )}
    </AdminPanel>
  );
}

interface ItemProps {
  tpl: WorkspaceTemplate;
  icon?: string;
  meta?: ProtocolMeta[];
  onEdit: () => void;
  onDelete: () => void;
  deletePending: boolean;
}

function Protocols({ tpl, meta }: Pick<ItemProps, 'tpl' | 'meta'>) {
  return (
    <span className="flex flex-wrap gap-1">
      {(tpl.protocols ?? []).map((p) => (
        <span
          key={p.name}
          className={`${PROTOCOL_BADGE} ${p.default ? 'bg-ink text-surface' : 'bg-soft text-muted'}`}
        >
          {protocolLabel(p.name)}
          {protocolMetaOf(meta, p.name)?.experimental && (
            <ExperimentalMark className={p.default ? 'text-flask' : 'text-wait-fg'} />
          )}
        </span>
      ))}
    </span>
  );
}

/** Who may use it, as the template says it (the image's groups apply too). */
function useAccess(tpl: WorkspaceTemplate) {
  const { t } = useTranslation();
  return tpl.allowedGroups?.join(', ') || t('governance.everyone');
}

/**
 * The schedule in words, with its timezone when it is not the browser's. The
 * crons are on hover, and read out when the words do not say them.
 */
function Schedule({ schedule }: { schedule: WorkspaceTemplate['schedule'] }) {
  const { t, i18n } = useTranslation();
  const crons = [...(schedule?.uptime ?? []), ...(schedule?.downtime ?? [])];
  const words = describeSchedule(schedule, t, i18n.language);
  const zone = crons.length > 0 ? schedule?.timezone : undefined;
  const foreign = zone !== Intl.DateTimeFormat().resolvedOptions().timeZone;
  const unsaid = [
    ...(words === t('admin.templatesPage.scheduleCustom') ? crons : []),
    ...(zone && !foreign ? [zone] : []),
  ];
  return (
    <span title={zone ? [...crons, zone].join('\n') : undefined}>
      {words}
      {zone && foreign && ` (${zone})`}
      {unsaid.length > 0 && <span className="sr-only">{`, ${unsaid.join(', ')}`}</span>}
    </span>
  );
}

function TemplateCard({ tpl, icon, meta, onEdit, onDelete, deletePending }: ItemProps) {
  const { t } = useTranslation();
  const access = useAccess(tpl);
  const scheduled = Boolean(tpl.schedule?.uptime?.length || tpl.schedule?.downtime?.length);
  return (
    <li className="panel card-body relative flex min-w-0 flex-col border border-line transition-shadow [--stage:var(--waas-stage-ok)] hover:shadow-card-hover motion-reduce:transition-none">
      <div className="flex flex-1 flex-col gap-2 p-3.5">
        <div className="flex items-center gap-2.5">
          <AppIcon icon={icon} os={tpl.os} size={32} />
          <h2 className="min-w-0 flex-1 font-bold text-ink">
            {/* Stretched over the card: a click edits, but for what is raised above it. */}
            <button
              type="button"
              onClick={onEdit}
              aria-label={t('admin.templatesPage.edit', { name: tpl.displayName })}
              title={tpl.image}
              className="focus-ring block w-full cursor-pointer truncate rounded-control text-left after:absolute after:inset-0"
            >
              {tpl.displayName}
            </button>
          </h2>
          <span className="relative">
            <DeleteButton
              label={t('admin.templatesPage.delete', { name: tpl.displayName })}
              disabled={deletePending}
              onClick={onDelete}
            />
          </span>
        </div>
        <p title={tpl.description} className="relative truncate text-sm text-muted">
          {tpl.description || t('admin.templatesPage.noDescription')}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink">
          <Protocols tpl={tpl} meta={meta} />
          <span>{showSizing(templateSizing(tpl))}</span>
        </div>
        {/* Above the stretched button, for their tooltips. */}
        <div className="relative flex flex-wrap items-center gap-1 empty:hidden">
          <ContainerPills workload={tpl.workloadSpec} />
          <SidecarsBadge overhead={tpl.sidecarOverhead} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3.5 py-2 text-xs text-ink">
        <span className="flex items-center gap-1.5">
          <AppIcon os={tpl.os} size={16} />
          <span className="capitalize">{tpl.os}</span>
        </span>
        {scheduled && (
          <span className="relative flex items-center gap-1">
            <Icon name="clock" className="size-3.5" />
            <span className="sr-only">{t('admin.templatesPage.schedules')}</span>
            <Schedule schedule={tpl.schedule} />
          </span>
        )}
        <span className="flex min-w-0 items-center gap-1">
          <Icon name="lock" className="size-3.5" />
          <span className="sr-only">{t('admin.templatesPage.access')}</span>
          <span title={access} className="relative truncate">
            {access}
          </span>
        </span>
      </div>
    </li>
  );
}

function TemplateRow({ tpl, icon, meta, onEdit, onDelete, deletePending }: ItemProps) {
  const { t } = useTranslation();
  const access = useAccess(tpl);
  const storage = tpl.homeVolume?.volumeClaimTemplate?.spec?.resources?.requests?.storage;
  const workload = asWorkload(tpl.workloadSpec);
  const containers = workload ? readRows(workload).length : 0;
  return (
    <tr className="border-t border-line">
      <td>
        <div className="flex items-center gap-2.5" title={tpl.image}>
          <AppIcon icon={icon} os={tpl.os} size={28} />
          <span>
            <span className="block font-bold">{tpl.displayName}</span>
            <span className="block font-mono text-xs text-muted">{tpl.name}</span>
          </span>
        </div>
      </td>
      <td className="capitalize">{tpl.os}</td>
      <td>
        <Protocols tpl={tpl} meta={meta} />
      </td>
      <td className="whitespace-nowrap">
        <span className="block">{showSizing(templateSizing(tpl))}</span>
        <span className="block text-xs text-muted">
          {tpl.homeVolume?.enabled === false
            ? t('admin.templatesPage.homeWiped')
            : t('admin.templatesPage.files', {
                // Unset is the server's 10Gi.
                size: showQuantity(storage ?? '10Gi', parseMemory, displayMemory),
              })}
        </span>
      </td>
      <td>
        <div className="flex flex-col items-start gap-1">
          <ContainerPills workload={tpl.workloadSpec} />
          {containers === 0 && (
            <span className="text-muted">{t('admin.templatesPage.noContainers')}</span>
          )}
          <SidecarsBadge overhead={tpl.sidecarOverhead} />
        </div>
      </td>
      <td>
        <Schedule schedule={tpl.schedule} />
      </td>
      <td>{access}</td>
      <td>
        <div className="flex items-center justify-end gap-1">
          <button
            type="button"
            onClick={onEdit}
            aria-label={t('admin.templatesPage.edit', { name: tpl.displayName })}
            className="btn text-ink hover:bg-soft"
          >
            {t('app.edit')}
          </button>
          <DeleteButton
            label={t('admin.templatesPage.delete', { name: tpl.displayName })}
            disabled={deletePending}
            onClick={onDelete}
          />
        </div>
      </td>
    </tr>
  );
}

// The weight of what runs next to the template's desktop, as the server
// computed it (never recomputed here, nor compared to a policy cap). It
// sends both resources, "0" for one nothing declares: a zero is left out.
function SidecarsBadge({ overhead }: { overhead: WorkspaceTemplate['sidecarOverhead'] }) {
  const { t } = useTranslation();
  const parts = [overhead?.cpu, overhead?.memory].filter((q) => parseFloat(q ?? '') > 0);
  if (parts.length === 0) return null;
  return (
    <span
      title={t('admin.templatesPage.sidecarsFootprint')}
      className="chip whitespace-nowrap border border-line-strong font-mono font-normal text-muted"
    >
      {t('admin.templatesPage.sidecarsFootprintBadge', { value: parts.join(' · ') })}
    </span>
  );
}

// toInput rebuilds the full edit payload from the API projection, so
// editing round-trips every CR facet the form exposes.
function toInput(tpl: WorkspaceTemplate): TemplateInput {
  return {
    name: tpl.name,
    displayName: tpl.displayName,
    description: tpl.description ?? '',
    logo: tpl.logo ?? '',
    allowedGroups: tpl.allowedGroups,
    os: tpl.os,
    image: tpl.image,
    requests: tpl.requests,
    limits: tpl.limits,
    env: tpl.env,
    workload: tpl.workloadSpec,
    protocols: (tpl.protocols ?? []).map((p) => ({
      name: p.name,
      // Required on the CR (minimum 1): no default to fill in.
      port: p.port ?? 0,
      default: p.default,
      params: p.params,
      // The RAW list (cat: selectors intact) — the editor edits the
      // configuration itself, not the resolved expansion.
      userParams: p.userParams,
      credentialsSecretRef: p.credentialsSecretRef,
      exposeAudioPort: p.exposeAudioPort,
      config: p.config,
      options: p.options,
      agent: p.agent,
    })),
    overrides:
      tpl.allowedOverrides || tpl.overridesOwner
        ? { allowedFields: tpl.allowedOverrides, owner: tpl.overridesOwner }
        : undefined,
    schedule: tpl.schedule,
    placement: tpl.placement,
    homeVolume: tpl.homeVolume,
    imageProfile: tpl.imageProfile,
  };
}
