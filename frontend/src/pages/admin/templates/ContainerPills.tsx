import { useTranslation } from 'react-i18next';
import type { WorkspaceWorkload } from '@/types';
import {
  KIND_LABEL,
  asWorkload,
  limitsText,
  readRows,
  type ContainerKind,
  type ContainerRow,
} from './sidecars';

// One pill per container the template declares (sidecars, then init
// containers) in the templates list. The kind is in the text as well as
// the colour; the title and the sr-only text carry kind, image, limits.

const MAX_PILLS = 3;
const PILL = 'whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-xs';
const KIND_STYLE: Record<ContainerKind, string> = {
  sidecar: 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300',
  init: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
  initRestartable: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300',
};
const KIND_SUFFIX: Record<ContainerKind, string> = {
  sidecar: '',
  init: ' · init',
  initRestartable: ' · init ↻',
};

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function ContainerPills({ workload }: { workload?: WorkspaceWorkload }) {
  const { t } = useTranslation();
  // A malformed workloadSpec shows no pills (the server validates it, the
  // list must still never throw).
  const parsed = asWorkload(workload);
  const rows = parsed ? readRows(parsed) : [];
  if (rows.length === 0) return null;

  const name = (row: ContainerRow) =>
    text(row.container.name) || t('admin.templatesPage.sidecarUnnamed');
  const kind = (row: ContainerRow) => t(KIND_LABEL[row.kind]);
  const image = (row: ContainerRow) => text(row.container.image);
  const limits = (row: ContainerRow) => limitsText(row.container, t);

  const shown = rows.slice(0, MAX_PILLS);
  const rest = rows.slice(MAX_PILLS);
  // Tooltip lines: also rendered as sr-only text, so not tooltip-only.
  const detail = (row: ContainerRow) => [kind(row), image(row), limits(row)].filter(Boolean);
  // Screen readers get commas, not the visual " · " separator.
  const srDetail = (row: ContainerRow) => detail(row).map((d) => d.replaceAll(' · ', ', '));
  const restLines = rest.map((row) =>
    [name(row), kind(row), image(row)].filter(Boolean).join('\n'),
  );
  const header = t('admin.templatesPage.containersMore', { count: rest.length });

  return (
    // Explicit role: WebKit drops the list semantics once preflight sets
    // list-style: none.
    // eslint-disable-next-line jsx-a11y/no-redundant-roles
    <ul
      role="list"
      aria-label={t('admin.templatesPage.containersList')}
      className="flex flex-wrap gap-1 font-normal"
    >
      {shown.map((row, i) => (
        <li key={i} className={`${PILL} ${KIND_STYLE[row.kind]}`}>
          <span
            title={detail(row).join('\n')}
            className="inline-block max-w-[16rem] truncate align-bottom"
          >
            {name(row)}
          </span>
          <span aria-hidden="true">{KIND_SUFFIX[row.kind]}</span>
          <span className="sr-only">{`, ${srDetail(row).join(', ')}`}</span>
        </li>
      ))}
      {rest.length > 0 && (
        <li className={`${PILL} bg-slate-200 text-slate-700 dark:bg-slate-600 dark:text-slate-200`}>
          <span title={[header, ...restLines].join('\n\n')}>{`+${rest.length}`}</span>
          <span className="sr-only">{`, ${header}: ${restLines.map((l) => l.replaceAll('\n', ', ')).join('; ')}`}</span>
        </li>
      )}
    </ul>
  );
}
