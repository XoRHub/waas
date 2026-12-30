import type { TFunction } from 'i18next';
import { parseYaml } from '@/components/YamlEditor';
import type { TemplateEnvVar } from '@/types';

// The Sidecars tab is a view over the workload YAML: these helpers read
// workload.sidecars / workload.initContainers as rows and write back
// those two keys only. A container object is carried as received, so the
// keys the form has no control for (ports, probes, securityContext, ...)
// survive every edit.

export type Workload = Record<string, unknown>;
export type ContainerKind = 'sidecar' | 'init' | 'initRestartable';

export interface VolumeMount {
  name: string;
  mountPath: string;
  [key: string]: unknown;
}

export interface WorkloadContainer {
  name?: string;
  image?: string;
  command?: string[];
  args?: string[];
  env?: TemplateEnvVar[];
  resources?: { limits?: Record<string, string>; requests?: Record<string, string> };
  volumeMounts?: VolumeMount[];
  restartPolicy?: string;
  [key: string]: unknown;
}

export interface ContainerRow {
  kind: ContainerKind;
  container: WorkloadContainer;
}

/** i18n key of each container kind's label. */
export const KIND_LABEL: Record<ContainerKind, string> = {
  sidecar: 'admin.templatesPage.sidecarKindSidecar',
  init: 'admin.templatesPage.sidecarKindInit',
  initRestartable: 'admin.templatesPage.sidecarKindInitRestartable',
};

/** "cpu 50m · memory 32Mi", or "no limits"; an absent limit stays absent. */
export function limitsText(container: WorkloadContainer, t: TFunction): string {
  const l = container.resources?.limits;
  const str = (v: unknown) => (v != null ? String(v) : '');
  const parts = [
    str(l?.cpu) && t('admin.templatesPage.containerCpu', { value: str(l?.cpu) }),
    str(l?.memory) && t('admin.templatesPage.containerMemory', { value: str(l?.memory) }),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : t('admin.templatesPage.containerNoLimits');
}

/** The pod volume of the workspace's home PVC (operator HomePodVolumeName). */
export const HOME_VOLUME = 'home';

const LISTS = ['sidecars', 'initContainers'];

const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The value as a workload whose container lists can be read as rows: a
 * mapping whose sidecars / initContainers, when present, are lists of
 * mappings; null otherwise.
 */
export function asWorkload(value: unknown): Workload | null {
  if (!isMapping(value)) return null;
  for (const key of LISTS) {
    const list = value[key];
    if (list != null && !(Array.isArray(list) && list.every(isMapping))) return null;
  }
  return value;
}

/**
 * The workload mapping behind the YAML text ({} for an empty text), or
 * null when the form must not touch it: invalid YAML, not a mapping, or
 * a container list that is not a list of mappings.
 */
export function parseWorkload(text: string): Workload | null {
  const { value, issues } = parseYaml(text);
  if (issues.length > 0) return null;
  if (value == null) return {};
  return asWorkload(value);
}

/** Sidecars first, then init containers, each list in its own order. */
export function readRows(workload: Workload): ContainerRow[] {
  const list = (key: string) => (workload[key] ?? []) as WorkloadContainer[];
  return [
    ...list('sidecars').map((container) => ({ kind: 'sidecar' as const, container })),
    ...list('initContainers').map((container) => ({
      kind: container.restartPolicy === 'Always' ? ('initRestartable' as const) : ('init' as const),
      container,
    })),
  ];
}

/** Rows in the order readRows gives them back once written. */
export function sidecarsFirst<T extends ContainerRow>(rows: T[]): T[] {
  return [
    ...rows.filter((row) => row.kind === 'sidecar'),
    ...rows.filter((row) => row.kind !== 'sidecar'),
  ];
}

/**
 * The rows with one under another kind: restartPolicy is the only key of
 * the container that follows. Init containers run in list order, so a
 * row changing list is placed on purpose: a sidecar made a plain init
 * container goes last (never ahead of the existing steps), one made
 * restartable goes first (a native sidecar starts early), an init
 * container made a sidecar goes last. Within the init list it stays put.
 */
export function withKind<T extends ContainerRow>(
  rows: T[],
  index: number,
  kind: ContainerKind,
): T[] {
  const container = { ...rows[index].container };
  if (kind === 'initRestartable') container.restartPolicy = 'Always';
  else delete container.restartPolicy;
  const row = { ...rows[index], kind, container };
  if (kind === 'init' && rows[index].kind === 'sidecar') {
    return [...rows.filter((_, i) => i !== index), row];
  }
  return sidecarsFirst(rows.map((r, i) => (i === index ? row : r)));
}

/**
 * The workload with the rows written back. Only `sidecars` and
 * `initContainers` change; an emptied list drops its key, and a key that
 * was already empty (absent, null or []) stays as it was.
 */
export function writeRows(workload: Workload, rows: ContainerRow[]): Workload {
  const next = { ...workload };
  for (const key of LISTS) {
    const list = rows
      .filter((row) => (row.kind === 'sidecar') === (key === 'sidecars'))
      .map((row) => row.container);
    const stored = workload[key];
    if (list.length > 0) next[key] = list;
    else if (Array.isArray(stored) && stored.length > 0) delete next[key];
  }
  return next;
}

/** What a container may mount: the workload's volumes, then the home. */
export function volumeNames(workload: Workload): string[] {
  const volumes: unknown[] = Array.isArray(workload.volumes) ? workload.volumes : [];
  const names = volumes
    .map((volume) => (isMapping(volume) ? volume.name : undefined))
    .filter((name): name is string => typeof name === 'string' && name !== '');
  return [...new Set([...names, HOME_VOLUME])];
}

// command / args are edited one token per line: nothing is split on
// spaces or unquoted, so a token is stored exactly as typed. A blank
// line is an empty token.
export const tokensToText = (tokens: string[] | undefined) => (tokens ?? []).join('\n');
export const textToTokens = (text: string) => (text === '' ? undefined : text.split('\n'));

/** False for a list the line form cannot hold exactly (a token with a
 * line break, a non-text token, a lone empty token): it stays read-only
 * there and is edited in the YAML. */
export function tokensEditable(tokens: unknown): boolean {
  if (tokens == null) return true;
  if (!Array.isArray(tokens)) return false;
  if (tokens.length === 0) return true;
  const back = textToTokens(tokensToText(tokens as string[]));
  return back?.length === tokens.length && back.every((token, i) => token === tokens[i]);
}

/** Names carried by more than one container (empty names aside). */
export function duplicateNames(rows: ContainerRow[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { container } of rows) {
    if (!container.name) continue;
    if (seen.has(container.name)) duplicates.add(container.name);
    seen.add(container.name);
  }
  return duplicates;
}
