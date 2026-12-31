import type { TFunction } from 'i18next';
import en from '@/i18n/locales/en.json';
import type { AuditLog } from '@/types';

// The labels are the list of the codes the api-server records: a test fails
// when it records one that has none.
export const AUDIT_GROUPS = Object.entries(en.audit.action).map(([group, verbs]) => ({
  group,
  actions: Object.keys(verbs).map((verb) => `${group}.${verb}`),
}));

/** What was done, in words; a code without a label stands for itself. */
export const actionLabel = (t: TFunction, code: string) =>
  t(`audit.action.${code}`, { defaultValue: code });

// The names the api-server signs its own entries with, as i18n keys.
const SYSTEM_ACTORS = new Map([
  ['idle-sweeper', 'idleSweeper'],
  ['session-sweeper', 'sessionSweeper'],
  ['system', 'system'],
]);

/** The portal itself as the author. A refused sign-in carries whatever name
 * was typed: only an entry with neither account nor address is ours. */
export const systemActor = (entry: AuditLog) =>
  entry.actorId || entry.clientIp ? undefined : SYSTEM_ACTORS.get(entry.actorUsername ?? '');

/** The name the detail gives to what was acted on, if it gives one. Only a
 * remote machine's may hold spaces: its own stops at the next field. */
export function detailName({ resourceType, detail = '' }: AuditLog): string | undefined {
  const remote = resourceType === 'remote_workspace' || detail.startsWith('remoteWorkspace=');
  const pattern = remote
    ? /^(?:name|remoteWorkspace)=(.+?)(?= (?:target|mac)=|$)/
    : /^(?:name|workspace|username)=(\S+)/;
  return pattern.exec(detail)?.[1];
}
