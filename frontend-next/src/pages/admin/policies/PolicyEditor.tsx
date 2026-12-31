import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ReviewList } from '@/components/ReviewList';
import { RightsPanel } from '@/components/RightsPanel';
import { StepPanels } from '@/components/StepPanels';
import { TabbedPanels } from '@/components/TabbedPanels';
import { WarningList } from '@/components/WarningList';
import { useAdminImages, useOverrideFields, useUpsertPolicy } from '@/hooks/useApi';
import { showDuration } from '@/lib/duration';
import { showSizing } from '@/lib/quantity';
import type { PolicyModel } from '@/types';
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
  expires,
  forEveryone,
  limitsLine,
  rightsOf,
  showStorage,
  whoLine,
} from './summary';

// A new policy is asked for in this order; a stored one shows the same
// blocks as tabs.
const STEPS = ['who', 'limits', 'duration', 'exchanges', 'rights', 'check'] as const;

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
  others,
  onClose,
  ...props
}: {
  isNew: boolean;
  initial: PolicyInput;
  /** The other policies stored: their names are taken, and the server
   * resolves this one among them. */
  others: PolicyModel[];
  /** The way back to the list: on Cancel, and on a successful save. */
  onClose: () => void;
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
    leaveTitle: tp('leaveTitle'),
    onClose,
  });
  const { shown } = editor;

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
  const never = tp('never');
  const limits = sent.limits ?? {};
  const after = (duration?: string) => (duration ? showDuration(t, duration) : never);
  const granted = rightsOf(t, sent)
    .filter((right) => right.on)
    .map((right) => right.label);
  const review: [string, ReactNode][] = [
    [t('governance.name'), <span className="font-mono">{sent.name}</span>],
    [tp('priority'), sent.priority ?? 0],
    [tp('subjects'), whoLine(t, sent)],
    [tp('maxWorkspaces'), limits.maxWorkspaces ?? unlimited],
    [tp('maxRunning'), limits.maxRunningWorkspaces ?? unlimited],
    [
      tp('perWorkspace'),
      [
        showSizing(limits.perWorkspace ?? {}),
        limits.perWorkspace?.home && tp('homeOf', { size: showStorage(limits.perWorkspace.home) }),
      ]
        .filter(Boolean)
        .join(', ') || unlimited,
    ],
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
    [tp('idleDisconnectAfter'), after(sent.lifecycle?.idleDisconnectAfter)],
    [tp('idleSuspendAfter'), after(sent.lifecycle?.idleSuspendAfter)],
    [tp('maxLifetime'), after(expires(sent))],
    [tp('granted'), granted.join(', ') || tp('nothing')],
    [tp('watermark'), sent.watermark ?? none],
    [tp('images'), sent.images?.join(', ') ?? tp('imagesAll')],
    [
      tp('overrides'),
      !sent.overrides
        ? tp('overridesTemplate')
        : sent.overrides.allowedFields.join(', ') || tp('nothing'),
    ],
  ];

  // What the admin may not have meant, never a gate.
  const lifetime = expires(sent);
  const hidden = forEveryone(sent)
    ? others.filter((other) => byResolution(sent, other) < 0).map((other) => other.name)
    : [];
  const hiddenBy = others.find((other) => forEveryone(other) && byResolution(other, sent) < 0);
  const tied = others.find((other) => other.priority === (sent.priority ?? 0));
  const warnings = [
    hidden.length > 0 && tp('warn.hides', { names: hidden.join(', ') }),
    hiddenBy && tp('warn.hiddenBy', { name: hiddenBy.name }),
    tied && tp('warn.tied', { name: tied.name }),
    limits.maxWorkspaces == null && tp('warn.workspacesUnlimited'),
    !limits.aggregate?.storage && tp('warn.storageUnlimited'),
    lifetime && tp('warn.lifetime', { duration: showDuration(t, lifetime) }),
  ].filter((warning): warning is string => Boolean(warning));

  // In words, as the list will show it: of the YAML too, as far as it reads.
  const aside = (
    <div className="max-w-[236px] xl:sticky xl:top-5 xl:self-start">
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
                  <ReviewList rows={review} />
                  {warnings.length > 0 && (
                    <WarningList title={tp('warn.title')} warnings={warnings} />
                  )}
                </div>
              ) : (
                content[id]
              ),
          }))}
          current={editor.step}
          onSelect={editor.goTo}
          aside={aside}
        />
      ) : (
        <TabbedPanels
          asideFrom="xl"
          aside={aside}
          tabs={STEPS.flatMap((id) =>
            id === 'check' ? [] : [{ id, label: tp(`steps.${id}`), content: content[id] }],
          )}
        />
      )}
    </ItemEditorPanel>
  );
}
