import type { TFunction } from 'i18next';
import { durationSeconds, showDuration } from '@/lib/duration';
import { displayMemory, parseMemory, showQuantity } from '@/lib/quantity';
import type { PolicyInput } from './policyYaml';

// A policy in words, for the list and beside its form. Each line says what
// the policy does as the server resolves it, an absent key included.

/**
 * The order the server resolves policies in: the highest priority first,
 * then the smallest name. The first one that matches someone applies, whole.
 */
export const byResolution = (a: PolicyInput, b: PolicyInput) =>
  (b.priority ?? 0) - (a.priority ?? 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Without subjects, a policy matches every signed-in user. */
export const forEveryone = (policy: PolicyInput) => !policy.subjects?.length;

/** Whom the policy is for. */
export const whoLine = (t: TFunction, policy: PolicyInput) =>
  forEveryone(policy)
    ? t('governance.everyone')
    : policy
        .subjects!.map(({ kind, name }) =>
          kind === 'User' ? name : t('admin.policiesPage.group', { name }),
        )
        .join(', ');

/** A storage size as the lists show one. */
export const showStorage = (size: string) => showQuantity(size, parseMemory, displayMemory);

/** A lifetime that deletes: zero is "never", as the key left out. */
export const expires = (policy: PolicyInput) => {
  const lifetime = policy.lifecycle?.maxLifetime;
  return lifetime && durationSeconds(lifetime) !== 0 ? lifetime : undefined;
};

/** How many workspaces, how much storage, for how long. */
export function limitsLine(t: TFunction, policy: PolicyInput) {
  const { maxWorkspaces, maxRunningWorkspaces, aggregate } = policy.limits ?? {};
  const lifetime = expires(policy);
  return [
    maxWorkspaces == null
      ? t('admin.policiesPage.workspacesUnlimited')
      : t('admin.policiesPage.workspacesEach', { count: maxWorkspaces }),
    maxRunningWorkspaces != null &&
      t('admin.policiesPage.runningAtOnce', { count: maxRunningWorkspaces }),
    aggregate?.storage &&
      t('admin.policiesPage.storageTotal', { size: showStorage(aggregate.storage) }),
    lifetime && t('admin.policiesPage.deletedAfter', { duration: showDuration(t, lifetime) }),
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * What the policy grants, in the order shown. The clipboard is granted
 * unless the policy says no; files, sound and remote machines are refused
 * unless it says yes.
 */
export const rightsOf = (t: TFunction, policy: PolicyInput) =>
  (
    [
      ['copy', policy.clipboard?.copyFromWorkspace !== false],
      ['paste', policy.clipboard?.pasteToWorkspace !== false],
      ['upload', policy.fileTransfer?.upload === true],
      ['download', policy.fileTransfer?.download === true],
      ['sound', policy.audio?.playback === true],
      ['microphone', policy.audio?.microphone === true],
      ['remote', policy.remoteWorkspaces === true],
    ] as const
  ).map(([right, on]) => ({ label: t(`admin.policiesPage.rights.${right}`), on }));
