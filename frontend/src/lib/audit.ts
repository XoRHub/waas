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

/** What it was done to, in words. */
export const resourceLabel = (t: TFunction, type: string) =>
  t(`audit.resource.${type}`, { defaultValue: type });

// The names the api-server signs its own entries with, and what it records
// under each.
const SYSTEM_ACTORS: Record<string, { key: string; actions: string[] }> = {
  'idle-sweeper': { key: 'idleSweeper', actions: ['workspace.auto_paused'] },
  'session-sweeper': {
    key: 'sessionSweeper',
    actions: ['session.stream_ended', 'session.orphan_ended'],
  },
  system: { key: 'system', actions: ['user.created'] },
};

/** The portal itself as the author, as an i18n key. A refused sign-in carries
 * whatever name was typed: ours has neither account nor address, and records
 * only its own actions. */
export function systemActor(entry: AuditLog): string | undefined {
  const own = SYSTEM_ACTORS[entry.actorUsername ?? ''];
  if (entry.actorId || entry.clientIp || !own?.actions.includes(entry.action)) return undefined;
  return own.key;
}

// Where each detail of the api-server puts the name. Machine and sign-in names
// may hold anything, so each is bounded by the fields appended after it.
const REMOTE_TARGET = String.raw` target=\S+:\d+ protocol=\S+`;
const STREAM = String.raw`^(?:workspace=([^]+) protocol=\S+|remoteWorkspace=([^]+)${REMOTE_TARGET})$`;
// Followed by free text: a second separator leaves no way to tell which is ours.
const once = (separator: string) => `((?:(?!${separator})[^])+)`;
const DETAIL_NAMES: Record<string, RegExp> = {
  'remote_workspace.created': new RegExp(`^name=([^]+)${REMOTE_TARGET}$`),
  'remote_workspace.updated': new RegExp(
    `^name=([^]+)${REMOTE_TARGET} credentialsRotated=(?:true|false)$`,
  ),
  'remote_workspace.woke': /^name=([^]+) mac=\S*$/,
  'remote_workspace.deleted': /^name=([^]+)$/,
  'session.started': new RegExp(STREAM),
  'session.stream_ended': new RegExp(STREAM),
  'session.orphan_ended': /^workspace=([^]+) kind=\S*$/,
  'user.created': new RegExp(`^username=${once(' groups=')}(?: groups=${once(' groups=')})?$`),
  'user.provisioned_oidc': new RegExp(
    `^username=${once(' link claim ')}(?: link claim ${once(' link claim ')} matched no account)?$`,
  ),
  'user.deleted': /^username=([^]+) sessions=\d+ remoteWorkspaces=\d+$/,
};

/** The name the detail gives to what was acted on, if it surely gives one. */
export function detailName({ action, resourceType, detail = '' }: AuditLog): string | undefined {
  // A workspace's name is a Kubernetes one: no spaces.
  const pattern = resourceType === 'workspace' ? /^name=(\S+)/ : DETAIL_NAMES[action];
  const found = pattern?.exec(detail);
  // STREAM has one capture per form; elsewhere the first is the name.
  const name = found?.[1] ?? found?.[2];
  const quoted = /^(?:session|remote_workspace)\./.test(action);
  return name !== undefined && quoted ? unquoted(name) : name;
}

/** The name as typed: the api-server writes these quoted, and wrote them
 * bare before. */
function unquoted(name: string): string {
  try {
    const read: unknown = JSON.parse(name);
    return typeof read === 'string' ? read : name;
  } catch {
    return name;
  }
}
