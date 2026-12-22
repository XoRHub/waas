import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import { EnvFieldset } from './EnvFieldset';
import { ResourcesFieldset } from './ResourcesFieldset';
import { fieldSm } from './fields';
import {
  HOME_VOLUME,
  duplicateNames,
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

const box = 'min-w-0 space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700';
const legend =
  'flex items-center gap-2 px-1 text-sm font-medium text-slate-700 dark:text-slate-200';
const label = 'text-xs font-medium text-slate-600 dark:text-slate-300';
const caption = 'text-xs text-slate-500 dark:text-slate-400';
const hint = 'text-xs text-slate-400 dark:text-slate-500';
const link = 'text-sm text-blue-600 hover:underline dark:text-blue-400';

const KINDS: Record<ContainerKind, string> = {
  sidecar: 'sidecarKindSidecar',
  init: 'sidecarKindInit',
  initRestartable: 'sidecarKindInitRestartable',
};

type Row = ContainerRow & { open: boolean };

/**
 * Form view over the workload's sidecars and initContainers. Stateless
 * but for which containers are unfolded: the rows are read from
 * `workload` on every render and each edit hands back the whole workload
 * with those two lists rewritten (see ./sidecars). `workload` is null
 * when the YAML cannot be read: nothing is editable then. Nor on a
 * `windows` template, where the server refuses these containers.
 */
export function SidecarsFieldset({
  workload,
  windows = false,
  onChange,
}: {
  workload: Workload | null;
  windows?: boolean;
  onChange: (workload: Workload) => void;
}) {
  const { t } = useTranslation();
  // Unfolded flags, by row index. A YAML edit that reorders the lists
  // only misplaces a flag.
  const [open, setOpen] = useState<boolean[]>([]);

  if (!workload) {
    return (
      <p className="text-sm text-amber-700 dark:text-amber-300">
        {t('admin.templatesPage.sidecarsWorkloadInvalid')}
      </p>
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

  return (
    <div className="space-y-3">
      <p className={hint}>{t('admin.templatesPage.sidecarsHint')}</p>
      {windows && (
        <p className="text-sm text-amber-700 dark:text-amber-300">
          {t('admin.templatesPage.sidecarsWindows')}
        </p>
      )}
      {/* A disabled fieldset disables every control below and keeps
          them out of the form's validation. */}
      <fieldset disabled={windows} className="min-w-0 space-y-3 disabled:opacity-60">
        {rows.map((row, i) => (
          <ContainerFields
            key={i}
            row={row}
            index={i}
            duplicate={duplicates.has(row.container.name ?? '')}
            volumes={volumes}
            onRow={(next) => commit(rows.map((r, j) => (j === i ? next : r)))}
            onKind={(kind) => commit(withKind(rows, i, kind))}
            onOpen={(value) => setOpenAt(i, value)}
            onRemove={() => commit(rows.filter((_, j) => j !== i))}
          />
        ))}
        <div className="flex gap-4">
          <button type="button" onClick={() => add('sidecar')} className={link}>
            + {t('admin.templatesPage.sidecarAdd')}
          </button>
          <button type="button" onClick={() => add('init')} className={link}>
            + {t('admin.templatesPage.sidecarAddInit')}
          </button>
        </div>
      </fieldset>
    </div>
  );
}

function ContainerFields({
  row,
  index,
  duplicate,
  volumes,
  onRow,
  onKind,
  onOpen,
  onRemove,
}: {
  row: Row;
  index: number;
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
  const summary = `${c.image ?? ''} · limits ${c.resources?.limits?.cpu ?? '–'} / ${c.resources?.limits?.memory ?? '–'}`;
  const name = c.name || t('admin.templatesPage.sidecarUnnamed');
  // Two unnamed containers must not share a remove label.
  const removeName = c.name || t('admin.templatesPage.sidecarUnnamedN', { index: index + 1 });
  // One key of the container set, or dropped when undefined; every other
  // key is carried as received.
  const set = (path: string[], value: unknown) =>
    onRow({ ...row, container: setIn(c, path, value) ?? {} });
  const mounts = c.volumeMounts ?? [];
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
      <legend className={legend}>
        <span id={`${id}-name`} title={name} className="min-w-0 truncate font-mono">
          {name}
        </span>{' '}
        <span
          id={`${id}-kind`}
          className="shrink-0 whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-xs font-normal text-slate-600 dark:bg-slate-700 dark:text-slate-300"
        >
          {t(`admin.templatesPage.${KINDS[row.kind]}`)}
        </span>{' '}
        <button
          type="button"
          aria-expanded={row.open}
          onClick={() => onOpen(!row.open)}
          className="shrink-0 whitespace-nowrap text-xs font-normal text-blue-600 hover:underline dark:text-blue-400"
        >
          {row.open ? t('admin.templatesPage.sidecarCollapse') : t('app.edit')}{' '}
          <span className="sr-only">{name}</span>
        </button>{' '}
        <button
          type="button"
          onClick={onRemove}
          aria-label={t('admin.templatesPage.sidecarRemove', { name: removeName })}
          className="shrink-0 whitespace-nowrap text-xs font-normal text-red-600 hover:underline"
        >
          {t('admin.templatesPage.sidecarRemoveShort')}
        </button>
      </legend>
      {!row.open && (
        <p className={`min-w-0 truncate ${caption}`} title={summary}>
          {summary}
        </p>
      )}
      {duplicate && (
        <p className="text-xs text-red-600">{t('admin.templatesPage.sidecarDuplicateName')}</p>
      )}

      <div data-body hidden={!row.open} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className={caption}>{t('admin.templatesPage.sidecarKind')}</span>
            <select
              className={fieldSm}
              value={row.kind}
              onChange={(e) => onKind(e.target.value as ContainerKind)}
            >
              {(Object.keys(KINDS) as ContainerKind[]).map((kind) => (
                <option key={kind} value={kind}>
                  {t(`admin.templatesPage.${KINDS[kind]}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={caption}>{t('admin.templatesPage.name')}</span>
            <input
              className={`${fieldSm} font-mono`}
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
            className={`${fieldSm} font-mono`}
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
                    className={`${fieldSm} font-mono`}
                    rows={2}
                    readOnly={!editable}
                    aria-describedby={editable ? undefined : `${id}-${key}`}
                    value={editable ? tokensToText(c[key]) : JSON.stringify(c[key])}
                    onChange={(e) => set([key], textToTokens(e.target.value))}
                  />
                </label>
                {!editable && (
                  <p id={`${id}-${key}`} className="text-xs text-amber-700 dark:text-amber-300">
                    {t('admin.templatesPage.sidecarTokensYamlOnly')}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        <p className={hint}>{t('admin.templatesPage.sidecarTokensHint')}</p>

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
          <p className={hint}>{t('admin.templatesPage.sidecarResourcesHint')}</p>
        </div>

        <EnvFieldset
          bare
          env={c.env}
          onChange={(env) => set(['env'], env.length > 0 ? env : undefined)}
        />
        <p className={hint}>{t('admin.templatesPage.sidecarEnvHint')}</p>

        <fieldset className="min-w-0 space-y-2">
          <legend className={label}>{t('admin.templatesPage.sidecarMounts')}</legend>
          {mounts.map((mount, j) => (
            <div key={j} className="flex items-end gap-2">
              <label className="block flex-1">
                <span className={caption}>{t('admin.templatesPage.sidecarMountVolume')}</span>
                <select
                  className={fieldSm}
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
              <label className="block flex-1">
                <span className={caption}>{t('admin.templatesPage.sidecarMountPath')}</span>
                <input
                  className={`${fieldSm} font-mono`}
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
                className="pb-2 text-sm text-red-600 hover:underline"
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
