import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ReviewList, type ReviewGroup } from '@/components/ReviewList';
import { RightsPanel } from '@/components/RightsPanel';
import { StepPanels } from '@/components/StepPanels';
import { TabbedPanels } from '@/components/TabbedPanels';
import { WarningList } from '@/components/WarningList';
import { useAdminImages, useOverrideFields, useUpsertPolicy } from '@/hooks/useApi';
import { showSizing } from '@/lib/quantity';
import { said } from '@/lib/yamlShape';
import { showDuration } from '@/lib/duration';
import type { PolicyModel, ObjectVersion } from '@/types';
import { ItemEditorPanel, useItemEditor } from '../itemEditor';
import {
  DurationFields,
  ExchangeFields,
  LimitFields,
  RightsFields,
  WhoFields,
} from './PolicyFields';
import {
  cleanPolicy,
  policyKeys,
  policyValidator,
  readPolicy,
  type PolicyInput,
} from './policyYaml';
import {
  byResolution,
  durationRows,
  expires,
  forEveryone,
  limitsLine,
  overridesRow,
  perWorkspaceRow,
  rightsOf,
  showStorage,
  whoLine,
} from './summary';

// A new policy is asked for in this order; a stored one shows the same
// blocks as tabs.
const STEPS = ['who', 'limits', 'duration', 'exchanges', 'rights', 'check'] as const;
// The keys of a policy each block shows: where a change of one is.
const KEYS = {
  who: ['name', 'priority', 'subjects'],
  limits: ['limits'],
  duration: ['lifecycle'],
  exchanges: ['clipboard', 'fileTransfer', 'audio', 'watermark'],
  rights: ['overrides', 'remoteWorkspaces', 'images'],
} as const satisfies Record<string, readonly (keyof PolicyInput)[]>;

/**
 * The policy create/edit form, as the panel of its page. It owns the policy
 * being edited; the blocks of PolicyFields show facets of it. It keeps the
 * policy it opened on: what `initial` becomes afterwards (a list read again)
 * never reaches what is being typed. A new policy goes through the blocks as
 * steps; either can be edited whole as YAML, the same payload converted in
 * the browser.
 */
export function PolicyEditor({
  isNew,
  version,
  others,
  onClose,
  changedMeanwhile,
  ...props
}: {
  isNew: boolean;
  initial: PolicyInput;
  /** The version of the stored item the form opened on. */
  version: ObjectVersion;
  /** The other policies stored: their names are taken, and the server
   * resolves this one among them. */
  others: PolicyModel[];
  /** The way back to the list: on Cancel, and on a successful save. */
  onClose: () => void;
  /** The stored policy is no longer the one the form opened on. */
  changedMeanwhile: boolean;
}) {
  const { t } = useTranslation();
  const tp = (key: string, params?: Record<string, string | number>) =>
    t(`admin.policiesPage.${key}`, params ?? {});
  const [initial] = useState(props.initial);
  const [input, setInput] = useState(initial);
  const set = (patch: Partial<PolicyInput>) => setInput((prev) => ({ ...prev, ...patch }));
  const fields = useOverrideFields().data?.data;
  const images = useAdminImages().data?.data ?? [];

  const validateYaml = useMemo(
    () =>
      policyValidator(
        isNew ? undefined : initial.name,
        fields?.map((field) => field.name),
      ),
    [isNew, initial.name, fields],
  );
  const editor = useItemEditor({
    isNew,
    initial,
    version,
    input,
    onRead: setInput,
    clean: cleanPolicy,
    read: useCallback((text: string) => readPolicy(text, validateYaml), [validateYaml]),
    scaffold: 'workspacepolicy',
    keysOf: policyKeys,
    steps: STEPS,
    save: useUpsertPolicy(),
    taken: others.map((policy) => policy.name),
    nameTaken: (name) => tp('nameTaken', { name }),
    created: t('toast.policyCreated'),
    leaveTitle: tp('leaveTitle'),
    onClose,
  });
  const { nav, shown } = editor;

  const blocks = { input, onPatch: set };
  const content = {
    who: <WhoFields {...blocks} isNew={isNew} />,
    limits: <LimitFields {...blocks} />,
    duration: <DurationFields {...blocks} />,
    exchanges: <ExchangeFields {...blocks} />,
    rights: <RightsFields {...blocks} images={images} fields={fields ?? []} />,
  };

  const sent = cleanPolicy(input);
  const none = tp('none');
  const unlimited = tp('unlimited');
  const limits = sent.limits ?? {};
  const granted = rightsOf(t, sent)
    .filter((right) => right.on)
    .map((right) => right.label);
  const rows: Record<keyof typeof KEYS, ReviewGroup['rows']> = {
    who: [
      [t('governance.name'), <span className="font-mono">{sent.name}</span>],
      [tp('priority'), sent.priority ?? 0],
      [tp('subjects'), whoLine(t, sent)],
    ],
    limits: [
      [tp('maxWorkspaces'), limits.maxWorkspaces ?? unlimited],
      [tp('maxRunning'), limits.maxRunningWorkspaces ?? unlimited],
      perWorkspaceRow(t, sent),
      [
        tp('aggregate'),
        [
          showSizing(limits.aggregate ?? {}),
          limits.aggregate?.storage &&
            tp('storageTotal', { size: showStorage(limits.aggregate.storage) }),
        ]
          .filter(Boolean)
          .join(', ') || unlimited,
      ],
      [tp('defaults'), showSizing(limits.defaults ?? {}) || tp('noDefaults')],
      [t('governance.sidecarsCap'), showSizing(limits.perWorkspace?.sidecars ?? {}) || unlimited],
    ],
    duration: durationRows(t, sent),
    exchanges: [
      [tp('granted'), granted.join(', ') || tp('nothing')],
      [tp('watermark'), sent.watermark ?? none],
    ],
    rights: [[tp('images'), sent.images?.join(', ') ?? tp('imagesAll')], overridesRow(t, sent)],
  };
  const review = STEPS.flatMap((id): ReviewGroup[] =>
    id === 'check'
      ? []
      : [{ title: tp(`steps.${id}`), onEdit: () => nav.open(id), rows: rows[id] }],
  );

  // What the admin may not have meant, never a gate. Of the YAML too.
  const next = cleanPolicy(shown);
  const lifetime = expires(next);
  const hidden = forEveryone(next)
    ? others.filter((other) => byResolution(next, other) < 0).map((other) => other.name)
    : [];
  const hiddenBy = others.find((other) => forEveryone(other) && byResolution(other, next) < 0);
  const tied = others.find((other) => other.priority === (next.priority ?? 0));
  const before = cleanPolicy(initial);
  // Whom it is for or its rank changed: people may move to a policy that
  // was ranked after it.
  const moved =
    !isNew &&
    (said(next.subjects ?? []) !== said(before.subjects ?? []) ||
      (next.priority ?? 0) !== (before.priority ?? 0))
      ? others.filter((other) => byResolution(before, other) < 0 && expires(other))
      : [];
  const warnings = [
    changedMeanwhile && !editor.pending && tp('warn.changedMeanwhile'),
    before.subjects && !next.subjects && tp('warn.nowEveryone'),
    before.images && !next.images && tp('warn.nowWholeCatalog'),
    hidden.length > 0 && tp('warn.hides', { names: hidden.join(', ') }),
    hiddenBy && tp('warn.hiddenBy', { name: hiddenBy.name }),
    tied && tp('warn.tied', { name: tied.name }),
    next.limits?.maxWorkspaces == null && tp('warn.workspacesUnlimited'),
    !next.limits?.aggregate?.storage && tp('warn.storageUnlimited'),
    lifetime && tp('warn.lifetime', { duration: showDuration(t, lifetime) }),
    moved.length > 0 && tp('warn.moved', { names: moved.map((other) => other.name).join(', ') }),
  ].filter((warning): warning is string => Boolean(warning));
  const warningList = warnings.length > 0 && (
    <WarningList title={tp('warn.title')} warnings={warnings} />
  );

  // In words, as the list will show it: of the YAML too, as far as it reads.
  const aside = (
    <div className="max-w-[236px] space-y-4 xl:sticky xl:top-header-5 xl:self-start">
      {/* A creation has its check step, but not as YAML. */}
      {(!isNew || editor.yaml.on) && warningList}
      <RightsPanel
        title={tp('inWords')}
        rights={[whoLine(t, shown), limitsLine(t, shown), ...rightsOf(t, shown)]}
        note={tp('inWordsNote')}
      />
    </div>
  );

  return (
    <ItemEditorPanel
      editor={editor}
      back={t('admin.policies')}
      title={isNew ? t('governance.newPolicy') : shown.name}
      yamlLabel={tp('yaml.label')}
      yamlHint={tp('yaml.hint')}
      validate={validateYaml}
      aside={aside}
    >
      {isNew ? (
        <StepPanels
          steps={STEPS.map((id) => ({
            id,
            label: tp(`steps.${id}`),
            title: tp(`stepTitle.${id}`),
            intro: tp(`stepIntro.${id}`),
            content:
              id === 'check' ? (
                <div className="space-y-5">
                  <ReviewList groups={review} />
                  {warningList}
                </div>
              ) : (
                content[id]
              ),
          }))}
          nav={nav}
          aside={aside}
        />
      ) : (
        <TabbedPanels
          asideFrom="xl"
          aside={aside}
          tabs={STEPS.flatMap((id) =>
            id === 'check'
              ? []
              : [
                  {
                    id,
                    label: tp(`steps.${id}`),
                    changed: editor.changedIn(KEYS[id]),
                    content: content[id],
                  },
                ],
          )}
        />
      )}
    </ItemEditorPanel>
  );
}
