import type { TFunction } from 'i18next';
import { neverDue, showDuration } from '@/lib/duration';
import { rightLabels } from '@/lib/overrides';
import { displayMemory, parseMemory, showQuantity, showSizing } from '@/lib/quantity';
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

/** A lifetime that deletes: zero or less is "never", as the key left out. */
export const expires = (policy: PolicyInput) => {
  const lifetime = policy.lifecycle?.maxLifetime;
  return lifetime && !neverDue(lifetime) ? lifetime : undefined;
};

type Row = [label: string, value: string];
const tp = (t: TFunction, key: string, params?: Record<string, string>) =>
  t(`admin.policiesPage.${key}`, params ?? {});

/** The most one workspace may be given. */
export function perWorkspaceRow(t: TFunction, policy: PolicyInput): Row {
  const caps = policy.limits?.perWorkspace;
  return [
    tp(t, 'perWorkspace'),
    [showSizing(caps ?? {}), caps?.home && tp(t, 'homeOf', { size: showStorage(caps.home) })]
      .filter(Boolean)
      .join(', ') || tp(t, 'unlimited'),
  ];
}

/** After how long a session is closed, a workspace paused, then deleted. */
export function durationRows(t: TFunction, policy: PolicyInput): Row[] {
  const after = (duration?: string) => (duration ? showDuration(t, duration) : tp(t, 'never'));
  const suspend = policy.lifecycle?.idleSuspendAfter;
  return [
    [tp(t, 'idleDisconnectAfter'), after(policy.lifecycle?.idleDisconnectAfter)],
    [tp(t, 'idleSuspendAfter'), after(suspend && !neverDue(suspend) ? suspend : undefined)],
    [tp(t, 'maxLifetime'), after(expires(policy))],
  ];
}

/** What may be changed on a workspace: the block left out leaves it to each
 * template, its empty list forbids everything. */
export const overridesRow = (t: TFunction, policy: PolicyInput): Row => [
  tp(t, 'overrides'),
  !policy.overrides
    ? tp(t, 'overridesTemplate')
    : rightLabels(t, policy.overrides.allowedFields).join(', ') || tp(t, 'nothing'),
];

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
