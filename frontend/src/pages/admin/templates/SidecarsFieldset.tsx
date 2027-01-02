import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import { DeleteButton } from '../shared';
import { EnvFieldset } from './EnvFieldset';
import { ResourcesFieldset } from './ResourcesFieldset';
import {
  HOME_VOLUME,
  KIND_LABEL,
  duplicateNames,
  limitsText,
  readRows,
  sidecarsFirst,
  textToTokens,
  tokensEditable,
  tokensToText,
  volumeNames,
  withKind,
  writeRows,
  type ContainerKind,
  type ContainerRow,
  type VolumeMount,
  type Workload,
} from './sidecars';
import { setIn } from './tree';

const box = 'min-w-0 rounded-control border border-line';
const head = 'flex items-center gap-3 px-3 py-2.5';
const mark =
  'flex size-7 shrink-0 items-center justify-center rounded-control bg-soft text-sm text-ink';
const label = 'text-label font-medium text-muted';
const caption = 'text-label text-muted';
const link = 'focus-ring text-sm text-primary-ink hover:underline';
const addButton = 'btn-outline px-3.5 py-2';

type Row = ContainerRow & { open: boolean };

/**
 * Form view over the workload's sidecars and initContainers, in the two
 * moments of the pod: what runs before the desktop (the init containers,
 * in their order), and what runs beside it (the sidecars and the
 * restartable init containers). Stateless
 * but for which containers are unfolded: the rows are read from
 * `workload` on every render and each edit hands back the whole workload
 * with those two lists rewritten (see ./sidecars). `workload` is null
 * when the YAML cannot be read: nothing is editable then. Nor on a
 * `windows` template, where the server refuses these containers.
 */
export function SidecarsFieldset({
  workload,
  windows = false,
  agent,
  footprint,
  onChange,
}: {
  workload: Workload | null;
  windows?: boolean;
  /** A protocol asks for the waas-agent: its row, which is not edited
   * here, with its limits when they are known. */
  agent?: { limits?: string };
  /** What runs beside the desktop, as the server counted it. */
  footprint?: string;
  onChange: (workload: Workload) => void;
}) {
  const { t } = useTranslation();
  // Unfolded flags, by row index. A YAML edit that reorders the lists
  // only misplaces a flag.
  const [open, setOpen] = useState<boolean[]>([]);
  // A change of kind may remount the container in the other group: its
  // select takes the focus back.
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRef<number>(undefined);
  useEffect(() => {
    if (refocus.current === undefined) return;
    root.current?.querySelector<HTMLElement>(`[data-kind="${refocus.current}"]`)?.focus();
    refocus.current = undefined;
  });

  if (!workload) {
    return (
      <p className="text-sm text-wait-fg">{t('admin.templatesPage.sidecarsWorkloadInvalid')}</p>
    );
  }

  const rows: Row[] = readRows(workload).map((row, i) => ({ ...row, open: open[i] ?? false }));
  const duplicates = duplicateNames(rows);
  const volumes = volumeNames(workload);
  // The flags travel with their row through a removal or a change of kind.
  const commit = (next: Row[]) => {
    const ordered = sidecarsFirst(next);
    setOpen(ordered.map((row) => row.open));
    onChange(writeRows(workload, ordered));
  };
  const setOpenAt = (index: number, value: boolean) =>
    setOpen((prev) => rows.map((_, i) => (i === index ? value : (prev[i] ?? false))));
  const add = (kind: ContainerKind) =>
    commit([...rows, { kind, container: { name: '', image: '' }, open: true }]);

  // An edit addresses a row by its position among them all.
  const fields = (beside: boolean) =>
    rows
      .map((row, i) => ({ row, i }))
      .filter(({ row }) => (row.kind !== 'init') === beside)
      .map(({ row, i }, order) => (
        <ContainerFields
          key={i}
          row={row}
          index={i}
          order={beside ? undefined : order + 1}
          duplicate={duplicates.has(row.container.name ?? '')}
          volumes={volumes}
          onRow={(next) => commit(rows.map((r, j) => (j === i ? next : r)))}
          onKind={(kind) => {
            const next = sidecarsFirst(withKind(rows, i, kind));
            refocus.current = next.findIndex((r) => !rows.includes(r));
            commit(next);
          }}
          onOpen={(value) => setOpenAt(i, value)}
          onRemove={() => commit(rows.filter((_, j) => j !== i))}
        />
      ));
  const group = (title: string, hint: string, children: ReactNode) => (
    <section className="space-y-2.5">
      <h2 className="block-title">{title}</h2>
      <p className="text-sm text-muted">{hint}</p>
      {children}
    </section>
  );

  return (
    <div ref={root} className="space-y-6">
      <p className="text-sm text-muted">{t('admin.templatesPage.sidecarsHint')}</p>
      {windows && (
        <p className="text-sm text-wait-fg">{t('admin.templatesPage.sidecarsWindows')}</p>
      )}
      {/* A disabled fieldset disables every control below and keeps
          them out of the form's validation. */}
      <fieldset disabled={windows} className="min-w-0 space-y-6 disabled:opacity-60">
        {group(
          t('admin.templatesPage.containersBefore'),
          t('admin.templatesPage.containersBeforeHint'),
          <>
            {fields(false)}
            <button type="button" onClick={() => add('init')} className={addButton}>
              + {t('admin.templatesPage.sidecarAddInit')}
            </button>
          </>,
        )}
        {group(
          t('admin.templatesPage.containersBeside'),
          t('admin.templatesPage.containersBesideHint'),
          <>
            {agent && (
              <div className={`${box} ${head}`}>
                <span className={mark}>
                  <Icon name="lock" className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-mono font-bold text-ink">waas-agent</span>
                  <span className="block text-xs text-muted">
                    {t('admin.templatesPage.containersAgent')}
                  </span>
                </span>
                {agent.limits && (
                  <span className="text-sm whitespace-nowrap text-muted">{agent.limits}</span>
                )}
              </div>
            )}
            {fields(true)}
            <button type="button" onClick={() => add('sidecar')} className={addButton}>
              + {t('admin.templatesPage.sidecarAdd')}
            </button>
          </>,
        )}
      </fieldset>
      {footprint && (
        <p className="border-t border-line pt-4 text-sm text-ink">
          {t('admin.templatesPage.containersFootprint', { value: footprint })}
        </p>
      )}
    </div>
  );
}

function ContainerFields({
  row,
  index,
  order,
  duplicate,
  volumes,
  onRow,
  onKind,
  onOpen,
  onRemove,
}: {
  row: Row;
  index: number;
  /** Its turn before the desktop; absent beside it. */
  order?: number;
  duplicate: boolean;
  volumes: string[];
  onRow: (row: Row) => void;
  onKind: (kind: ContainerKind) => void;
  onOpen: (open: boolean) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const c = row.container;
  const name = c.name || t('admin.templatesPage.sidecarUnnamed');
  // Two unnamed containers must not share a remove label.
  const removeName = c.name || t('admin.templatesPage.sidecarUnnamedN', { index: index + 1 });
  // One key of the container set, or dropped when undefined; every other
  // key is carried as received.
  const set = (path: string[], value: unknown) =>
    onRow({ ...row, container: setIn(c, path, value) ?? {} });
  const mounts = Array.isArray(c.volumeMounts) ? c.volumeMounts : [];
  const setMounts = (next: VolumeMount[]) =>
    set(['volumeMounts'], next.length > 0 ? next : undefined);

  return (
    <fieldset
      className={box}
      aria-labelledby={`${id}-name ${id}-kind`}
      // A collapsed container holding an invalid control: unfold it
      // before React re-renders, so the browser can focus the control
      // (same move as TabbedPanels on its hidden panels).
      onInvalidCapture={(event) => {
        const body = event.currentTarget.querySelector<HTMLElement>(':scope > [data-body]');
        if (body) body.hidden = false;
        onOpen(true);
      }}
    >
      <div className={head}>
        <span className={mark}>{order ?? <Icon name="box" className="size-4" />}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span id={`${id}-name`} title={name} className="truncate font-mono font-bold text-ink">
              {name}
            </span>{' '}
            <span id={`${id}-kind`} className="chip shrink-0 whitespace-nowrap bg-soft text-muted">
              {t(KIND_LABEL[row.kind])}
            </span>
          </span>
          <span title={c.image} className="block truncate font-mono text-xs text-muted">
            {c.image}
          </span>
        </span>
        <span className="text-sm whitespace-nowrap text-muted max-sm:hidden">
          {limitsText(c, t)}
        </span>
        <button
          type="button"
          aria-expanded={row.open}
          onClick={() => onOpen(!row.open)}
          className="btn px-2 text-ink hover:bg-soft"
        >
          <Icon name="chevron" className={`size-5 ${row.open ? 'rotate-180' : ''}`} />
          <span className="sr-only">
            {row.open ? t('admin.templatesPage.sidecarCollapse') : t('app.edit')} {name}
          </span>
        </button>
        <DeleteButton
          label={t('admin.templatesPage.sidecarRemove', { name: removeName })}
          disabled={false}
          onClick={onRemove}
        />
      </div>
      {duplicate && (
        <p className="px-3 pb-2 text-hint text-danger">
          {t('admin.templatesPage.sidecarDuplicateName')}
        </p>
      )}

      <div data-body hidden={!row.open} className="space-y-3 border-t border-line p-3">
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className={caption}>{t('admin.templatesPage.sidecarKind')}</span>
            <select
              className="field mt-0.5"
              data-kind={index}
              value={row.kind}
              onChange={(e) => onKind(e.target.value as ContainerKind)}
            >
              {(Object.keys(KIND_LABEL) as ContainerKind[]).map((kind) => (
                <option key={kind} value={kind}>
                  {t(KIND_LABEL[kind])}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={caption}>{t('admin.templatesPage.name')}</span>
            <input
              className="field mt-0.5 font-mono"
              value={c.name ?? ''}
              onChange={(e) => set(['name'], e.target.value)}
              pattern={K8S_NAME_PATTERN}
              maxLength={63}
              // A duplicate blocks the save like `required` does: the
              // browser reports it and the tab and container unfold.
              ref={(el) => {
                el?.setCustomValidity(
                  duplicate ? t('admin.templatesPage.sidecarDuplicateName') : '',
                );
              }}
              aria-invalid={duplicate || undefined}
              required
            />
          </label>
        </div>
        <label className="block">
          <span className={caption}>{t('admin.templatesPage.image')}</span>
          <input
            className="field mt-0.5 font-mono"
            value={c.image ?? ''}
            onChange={(e) => set(['image'], e.target.value)}
            required
          />
        </label>

        <div className="grid grid-cols-2 gap-3">
          {(['command', 'args'] as const).map((key) => {
            // A list the line form cannot hold exactly stays read-only.
            const editable = tokensEditable(c[key]);
            return (
              <div key={key}>
                <label className="block">
                  <span className={caption}>
                    {t(
                      `admin.templatesPage.${key === 'command' ? 'sidecarCommand' : 'sidecarArgs'}`,
                    )}
                  </span>
                  <textarea
                    className="field mt-0.5 font-mono"
                    rows={2}
                    readOnly={!editable}
                    aria-describedby={editable ? undefined : `${id}-${key}`}
                    value={editable ? tokensToText(c[key]) : JSON.stringify(c[key])}
                    onChange={(e) => set([key], textToTokens(e.target.value))}
                  />
                </label>
                {!editable && (
                  <p id={`${id}-${key}`} className="text-hint text-wait-fg">
                    {t('admin.templatesPage.sidecarTokensYamlOnly')}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        <p className="text-hint text-muted">{t('admin.templatesPage.sidecarTokensHint')}</p>

        <div className="space-y-1">
          <span className={label}>{t('admin.templatesPage.resources')}</span>
          <ResourcesFieldset
            compact
            requests={c.resources?.requests}
            limits={c.resources?.limits}
            onPatch={(patch) => {
              // One of requests / limits; an emptied map leaves with its key.
              for (const [kind, map] of Object.entries(patch)) {
                set(['resources', kind], Object.keys(map as object).length > 0 ? map : undefined);
              }
            }}
          />
          <p className="text-hint text-muted">{t('admin.templatesPage.sidecarResourcesHint')}</p>
        </div>

        <EnvFieldset
          bare
          env={c.env}
          onChange={(env) => set(['env'], env.length > 0 ? env : undefined)}
        />
        <p className="text-hint text-muted">{t('admin.templatesPage.sidecarEnvHint')}</p>

        <fieldset className="min-w-0 space-y-2">
          <legend className={label}>{t('admin.templatesPage.sidecarMounts')}</legend>
          {mounts.map((mount, j) => (
            <div key={j} className="flex items-end gap-2">
              <label className="block min-w-0 flex-1">
                <span className={caption}>{t('admin.templatesPage.sidecarMountVolume')}</span>
                <select
                  className="field-sm mt-0.5"
                  value={mount.name ?? ''}
                  onChange={(e) =>
                    setMounts(mounts.map((m, k) => (k === j ? { ...m, name: e.target.value } : m)))
                  }
                >
                  {volumes.map((volume) => (
                    <option key={volume} value={volume}>
                      {volume === HOME_VOLUME ? t('admin.templatesPage.sidecarHomeVolume') : volume}
                    </option>
                  ))}
                  {/* A mounted name the workload no longer declares stays
                      listed, marked: the select must show what is stored. */}
                  {!volumes.includes(mount.name ?? '') && (
                    <option value={mount.name ?? ''}>
                      {t('admin.templatesPage.sidecarMountMissing', { name: mount.name ?? '' })}
                    </option>
                  )}
                </select>
              </label>
              <label className="block min-w-0 flex-1">
                <span className={caption}>{t('admin.templatesPage.sidecarMountPath')}</span>
                <input
                  className="field-sm mt-0.5 font-mono"
                  value={mount.mountPath ?? ''}
                  onChange={(e) =>
                    setMounts(
                      mounts.map((m, k) => (k === j ? { ...m, mountPath: e.target.value } : m)),
                    )
                  }
                  required
                />
              </label>
              <button
                type="button"
                onClick={() => setMounts(mounts.filter((_, k) => k !== j))}
                aria-label={t('admin.templatesPage.sidecarRemoveMount', {
                  name: mount.mountPath || mount.name,
                })}
                className="focus-ring pb-2 text-sm text-danger hover:underline"
              >
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setMounts([...mounts, { name: volumes[0], mountPath: '' }])}
            className={link}
          >
            + {t('admin.templatesPage.sidecarAddMount')}
          </button>
        </fieldset>
      </div>
    </fieldset>
  );
}
