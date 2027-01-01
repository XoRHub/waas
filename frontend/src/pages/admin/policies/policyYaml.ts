import i18n from '@/i18n';
import { parseYaml, type YamlIssue } from '@/components/YamlEditor';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import { parseCpu, parseMemory } from '@/lib/quantity';
import { blank, clean, isMapping, requiredIssue, shapeIssues, type Keys } from '@/lib/yamlShape';
import type { PolicyModel } from '@/types';

/**
 * What the form of a policy holds: the PUT payload, and the name the address
 * of the PUT takes. A listed policy is one as it stands. Every key may be
 * left out, and most say something by being so: see `cleanPolicy`.
 */
export type PolicyInput = Partial<PolicyModel> & { name: string };

/**
 * A policy as it is sent. A key left empty is the key left out, but
 * `overrides.allowedFields`: there the empty list forbids every override,
 * and the block left out forbids none. Its version is no part of what is edited.
 */
export function cleanPolicy(policy: PolicyInput): PolicyInput {
  const sent = clean({ ...policy, uid: undefined, generation: undefined });
  return policy.overrides
    ? { ...sent, overrides: { allowedFields: policy.overrides.allowedFields } }
    : sent;
}

/** The keys the YAML of a policy shows empty. No number or boolean of the
 * scaffold: an absent one says something else. And `overrides` whole: its
 * empty list is not the block left out. */
export const policyKeys = (scaffold: unknown) => ({
  ...(blank(scaffold, true) as object),
  overrides: null,
});

const size = { cpu: 'string', memory: 'string' } as const;

// Mirrors UpsertPolicyInput (api-server), whose decoder drops a key it does
// not know, as do its maps (aggregate, lifecycle): a typo there would lift
// a limit without a word.
const POLICY: Keys = {
  name: 'string!',
  priority: 'number',
  subjects: [{ kind: 'string!', name: 'string!' }],
  images: ['string!'],
  limits: {
    maxWorkspaces: 'number',
    maxRunningWorkspaces: 'number',
    perWorkspace: { ...size, home: 'string', sidecars: size },
    aggregate: { ...size, storage: 'string' },
    defaults: size,
  },
  lifecycle: {
    idleSuspendAfter: 'string',
    idleDisconnectAfter: 'string',
    maxLifetime: 'string',
  },
  clipboard: {
    copyFromWorkspace: 'boolean',
    pasteToWorkspace: 'boolean',
    maxCopyBytes: 'number',
    maxPasteBytes: 'number',
  },
  fileTransfer: { upload: 'boolean', download: 'boolean', maxUploadBytes: 'number' },
  audio: { playback: 'boolean', microphone: 'boolean' },
  watermark: 'string',
  overrides: { allowedFields: ['string!'] },
  remoteWorkspaces: 'boolean',
};

const say = (key: string, params: Record<string, string> = {}): YamlIssue => ({
  line: 0,
  message: i18n.t(key, params),
});
const msg = (key: string, params: Record<string, string> = {}) =>
  say(`governance.validation.${key}`, params);

const NAME = new RegExp(`^${K8S_NAME_PATTERN}$`);

// What the API would refuse anyway, said before the save in readable
// words, on a policy of the right shape. The known override fields are the
// server's registry (GET /meta/override-fields): no copy of the list here.
// While it loads, the check is skipped: the server remains the barrier.
function semanticIssues(policy: PolicyInput, knownFields?: string[]): YamlIssue[] {
  const issues: YamlIssue[] = [];
  for (const subject of policy.subjects ?? []) {
    if (subject.kind !== 'User' && subject.kind !== 'Group') {
      issues.push(msg('subjectKind', { kind: subject.kind }));
    }
  }
  if (knownFields !== undefined) {
    for (const name of policy.overrides?.allowedFields ?? []) {
      if (!knownFields.includes(name)) {
        issues.push(msg('unknownField', { name, known: knownFields.join(', ') }));
      }
    }
  }
  // As the form's number fields: whole, from 0.
  for (const [field, count] of [
    ['priority', policy.priority],
    ['limits.maxWorkspaces', policy.limits?.maxWorkspaces],
    ['limits.maxRunningWorkspaces', policy.limits?.maxRunningWorkspaces],
  ] as const) {
    if (count != null && !(Number.isInteger(count) && count >= 0)) {
      issues.push(msg('wholeNumber', { field }));
    }
  }
  for (const [key, quantity] of Object.entries(policy.limits?.aggregate ?? {})) {
    if (quantity?.trim().startsWith('-')) {
      issues.push(msg('mustNotBeNegative', { field: `limits.aggregate.${key}` }));
    }
  }
  // Mirrors the CRD Minimum and Maximum (Xvnc reads the size into an int).
  for (const field of ['maxCopyBytes', 'maxPasteBytes'] as const) {
    const max = policy.clipboard?.[field];
    if (max != null && !(Number.isInteger(max) && max >= 1 && max <= 2147483647)) {
      issues.push(msg('clipboardBytes', { field: `clipboard.${field}` }));
    }
  }
  // Mirrors the CRD Minimum.
  const maxUpload = policy.fileTransfer?.maxUploadBytes;
  if (maxUpload != null && !(Number.isInteger(maxUpload) && maxUpload >= 1024)) {
    issues.push(msg('maxUploadBytes'));
  }
  for (const [key, quantity] of Object.entries(policy.limits?.perWorkspace?.sidecars ?? {})) {
    const field = `limits.perWorkspace.sidecars.${key}`;
    // The scaffold's empty key: no cap.
    if (quantity == null) continue;
    if (quantity.trim().startsWith('-')) {
      // A negative bound would deny every template; 0 is the way to forbid sidecars.
      issues.push(msg('mustNotBeNegative', { field }));
    } else if (
      quantity.trim() === '' ||
      Number.isNaN(key === 'cpu' ? parseCpu(quantity) : parseMemory(quantity))
    ) {
      issues.push(msg('mustBeQuantity', { field, example: key === 'cpu' ? '"500m"' : '256Mi' }));
    }
  }
  if (policy.watermark != null) {
    // Mirrors the CRD markers (kasmcfg.ValidateWatermark): KasmVNC's
    // vncserver expands ${NAME} and single-quotes the text unescaped.
    if ([...policy.watermark].length > 200) issues.push(msg('watermarkTooLong'));
    if (/['$\x00-\x1f\x7f]/.test(policy.watermark)) issues.push(msg('watermarkCharacters'));
  }
  return issues;
}

/**
 * The check of a whole policy typed as YAML: no key the form would not
 * know, no value of another type, then what the server would refuse.
 * `fixedName`: a stored policy keeps its name.
 */
export const policyValidator =
  (fixedName?: string, knownFields?: string[]) =>
  (value: unknown): YamlIssue[] => {
    if (!isMapping(value)) return [msg('policyMustBeMapping')];
    const issues = shapeIssues(value, POLICY);
    if (issues.length > 0) return issues;
    const policy = value as PolicyInput;
    return [
      ...(fixedName !== undefined && policy.name !== fixedName
        ? [say('admin.policiesPage.yaml.nameFixed', { name: fixedName })]
        : []),
      // It ends up in the address of the save.
      ...(fixedName === undefined && !NAME.test(policy.name)
        ? [say('admin.policiesPage.yaml.nameInvalid')]
        : []),
      // `overrides: {}` would forbid every override without saying so.
      ...(isMapping(value.overrides) && value.overrides.allowedFields == null
        ? [requiredIssue('overrides.allowedFields')]
        : []),
      ...semanticIssues(policy, knownFields),
    ];
  };

/** The policy a YAML text says, or why it says none. */
export function readPolicy(
  text: string,
  validate: (value: unknown) => YamlIssue[],
): { value?: PolicyInput; issues: YamlIssue[] } {
  const { value, issues } = parseYaml(text, validate);
  if (issues.length > 0) return { issues };
  return { value: cleanPolicy(value as PolicyInput), issues };
}
