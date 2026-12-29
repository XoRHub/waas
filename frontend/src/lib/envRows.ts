import type { EnvVar } from '@/types';

export interface EnvRow {
  name: string;
  value: string;
  /** Reference entries (secret/configmap) round-trip untouched: the
   *  editor never sees, edits or drops the referenced value. */
  valueFrom?: EnvVar['valueFrom'];
}

export const toEnvRows = (env: EnvVar[]): EnvRow[] =>
  env.map((e) => ({ name: e.name, value: e.value ?? '', valueFrom: e.valueFrom }));

export const fromEnvRows = (rows: EnvRow[]): EnvVar[] =>
  rows
    .filter((r) => r.name.trim() !== '')
    .map((r) =>
      r.valueFrom
        ? { name: r.name.trim(), valueFrom: r.valueFrom }
        : { name: r.name.trim(), value: r.value },
    );
