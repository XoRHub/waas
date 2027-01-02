import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { addButton, removeButton, rowInput } from '@/components/KeyValueEditor';
import { useKnownGroups, type OverrideFieldMeta } from '@/hooks/useApi';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import type { CatalogImage } from '@/types';
import { Checks, Field, FieldGroup, Quantities, withStored } from '../templates/fields';
import type { PolicyInput } from './policyYaml';
import { expires } from './summary';

// The blocks of the policy form: its steps and its tabs lay the same ones
// out. None keeps state: each shows facets of `input` and reports edits
// through `onPatch`. A field emptied keeps its key, empty: what is sent
// leaves those out (cleanPolicy). A key the policy leaves out stays out
// until its control is used: left out and written do not always say the same.

type Props = { input: PolicyInput; onPatch: (patch: Partial<PolicyInput>) => void };

const KINDS = ['Group', 'User'];

/** A whole number, or none: the key left out. */
function Count({
  label,
  hint,
  value,
  onChange,
  min = 0,
  max,
}: {
  label: string;
  hint?: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  min?: number;
  max?: number;
}) {
  return (
    <Field label={label} hint={hint}>
      <input
        type="number"
        className="field max-w-44"
        min={min}
        max={max}
        step={1}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.valueAsNumber)}
      />
    </Field>
  );
}

/** A right granted or not, with what it covers. */
function Check({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const hintId = useId();
  return (
    <div>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          checked={checked}
          aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
      {hint && (
        <p id={hintId} className="mt-0.5 ml-6 text-hint text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Its name, its rank among the others, and whom it is for. */
export function WhoFields({ input, onPatch, isNew }: Props & { isNew: boolean }) {
  const { t } = useTranslation();
  const tp = (key: string, params?: Record<string, string>) =>
    t(`admin.policiesPage.${key}`, params ?? {});
  const groups = useKnownGroups().data?.data ?? [];
  const groupsId = useId();
  const subjects = input.subjects ?? [];
  const setSubjects = (next: typeof subjects) => onPatch({ subjects: next });
  const patch = (index: number, change: Partial<(typeof subjects)[number]>) =>
    setSubjects(subjects.map((s, i) => (i === index ? { ...s, ...change } : s)));

  return (
    <>
      <Field label={t('governance.name')} hint={tp(isNew ? 'nameHintNew' : 'nameHint')}>
        <input
          className="field max-w-sm font-mono"
          value={input.name}
          onChange={(e) => onPatch({ name: e.target.value })}
          disabled={!isNew}
          pattern={K8S_NAME_PATTERN}
          required
        />
      </Field>
      <Count
        label={tp('priority')}
        hint={tp('priorityHint')}
        value={input.priority}
        onChange={(priority) => onPatch({ priority })}
      />
      <FieldGroup
        label={tp('subjects')}
        hint={tp(subjects.length > 0 ? 'subjectsHint' : 'subjectsNone')}
      >
        <div className="flex max-w-xl flex-col items-start gap-2">
          {subjects.map((subject, i) => (
            <div key={i} className="flex w-full gap-2">
              <select
                className="field-sm w-36 shrink-0"
                aria-label={tp('subjectKind')}
                value={subject.kind}
                onChange={(e) => patch(i, { kind: e.target.value })}
              >
                {withStored(KINDS, [subject.kind]).map((kind) => (
                  <option key={kind} value={kind}>
                    {KINDS.includes(kind) ? tp(`kind.${kind}`) : kind}
                  </option>
                ))}
              </select>
              <input
                className={`min-w-0 flex-1 ${rowInput}`}
                aria-label={tp('subjectName')}
                placeholder={tp('subjectName')}
                value={subject.name}
                list={subject.kind === 'Group' ? groupsId : undefined}
                onChange={(e) => patch(i, { name: e.target.value })}
                required
              />
              <button
                type="button"
                onClick={() => setSubjects(subjects.filter((_, j) => j !== i))}
                className={removeButton}
                aria-label={tp('removeSubject', { name: subject.name })}
              >
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setSubjects([...subjects, { kind: 'Group', name: '' }])}
            className={addButton}
          >
            + {tp('addSubject')}
          </button>
          <datalist id={groupsId}>
            {groups.map((group) => (
              <option key={group} value={group} />
            ))}
          </datalist>
        </div>
      </FieldGroup>
    </>
  );
}

/** How many workspaces, and of which size. */
export function LimitFields({ input, onPatch }: Props) {
  const { t } = useTranslation();
  const tp = (key: string) => t(`admin.policiesPage.${key}`);
  const limits = input.limits ?? {};
  const setLimits = (patch: Partial<typeof limits>) => onPatch({ limits: { ...limits, ...patch } });
  const cpu = ['cpu', t('portal.cpu'), '2'] as const;
  const memory = ['memory', t('portal.memory'), '4Gi'] as const;

  return (
    <>
      <Count
        label={tp('maxWorkspaces')}
        hint={tp('maxWorkspacesHint')}
        value={limits.maxWorkspaces}
        onChange={(maxWorkspaces) => setLimits({ maxWorkspaces })}
      />
      <Count
        label={tp('maxRunning')}
        hint={tp('maxRunningHint')}
        value={limits.maxRunningWorkspaces}
        onChange={(maxRunningWorkspaces) => setLimits({ maxRunningWorkspaces })}
      />
      <FieldGroup label={tp('perWorkspace')} hint={tp('perWorkspaceHint')}>
        <Quantities
          fields={[cpu, memory, ['home', tp('home'), '20Gi']]}
          value={limits.perWorkspace}
          onChange={(caps) => setLimits({ perWorkspace: { ...limits.perWorkspace, ...caps } })}
        />
      </FieldGroup>
      <FieldGroup label={tp('aggregate')} hint={tp('aggregateHint')}>
        <Quantities
          fields={[cpu, memory, ['storage', t('governance.storage'), '100Gi']]}
          value={limits.aggregate}
          onChange={(aggregate) => setLimits({ aggregate: aggregate as Record<string, string> })}
        />
      </FieldGroup>
      <FieldGroup label={tp('defaults')} hint={tp('defaultsHint')}>
        <Quantities
          fields={[cpu, memory]}
          value={limits.defaults}
          onChange={(defaults) => setLimits({ defaults: defaults as Record<string, string> })}
        />
      </FieldGroup>
      <FieldGroup label={t('governance.sidecarsCap')} hint={tp('sidecarsHint')}>
        <Quantities
          fields={[
            ['cpu', t('portal.cpu'), '500m'],
            ['memory', t('portal.memory'), '256Mi'],
          ]}
          value={limits.perWorkspace?.sidecars}
          onChange={(sidecars) =>
            setLimits({
              perWorkspace: {
                ...limits.perWorkspace,
                sidecars: sidecars as Record<string, string>,
              },
            })
          }
        />
      </FieldGroup>
      <p className="text-hint text-muted">{t('admin.imagesPage.sizeHint')}</p>
    </>
  );
}

const DURATIONS = [
  ['idleDisconnectAfter', '15m'],
  ['idleSuspendAfter', '2h'],
  ['maxLifetime', '720h'],
] as const;

/** How long a session, a running workspace and a workspace last. */
export function DurationFields({ input, onPatch }: Props) {
  const { t } = useTranslation();
  const tp = (key: string) => t(`admin.policiesPage.${key}`);
  return (
    <>
      {DURATIONS.map(([key, placeholder]) => (
        <Field key={key} label={tp(key)} hint={tp(`${key}Hint`)}>
          <input
            className="field max-w-44 font-mono"
            value={input.lifecycle?.[key] ?? ''}
            placeholder={placeholder}
            onChange={(e) => onPatch({ lifecycle: { ...input.lifecycle, [key]: e.target.value } })}
          />
        </Field>
      ))}
      <p className="text-hint text-muted">{tp('durationHint')}</p>
      {expires(input) && (
        <p role="status" className="rounded-control bg-wait-bg px-3 py-2 text-sm text-wait-fg">
          {tp('lifetimeWarning')}
        </p>
      )}
    </>
  );
}

/** What may go in and out of a session: clipboard, files, sound. */
export function ExchangeFields({ input, onPatch }: Props) {
  const { t } = useTranslation();
  const tp = (key: string) => t(`admin.policiesPage.${key}`);
  const { clipboard, fileTransfer, audio } = input;
  const clip = (patch: Partial<NonNullable<typeof clipboard>>) =>
    onPatch({ clipboard: { ...clipboard, ...patch } });
  // Refused unless written: a block gets both its directions.
  const transfer = (patch: Partial<NonNullable<typeof fileTransfer>>) =>
    onPatch({ fileTransfer: { upload: false, download: false, ...fileTransfer, ...patch } });
  const sound = (patch: Partial<NonNullable<typeof audio>>) =>
    onPatch({ audio: { playback: false, microphone: false, ...audio, ...patch } });

  return (
    <>
      <p className="text-hint text-muted">{tp('exchangesNote')}</p>
      <FieldGroup label={tp('clipboard')}>
        <div className="flex flex-col gap-2">
          {/* Granted unless the policy says no. */}
          <Check
            label={tp('copy')}
            checked={clipboard?.copyFromWorkspace !== false}
            onChange={(copyFromWorkspace) => clip({ copyFromWorkspace })}
          />
          <Check
            label={tp('paste')}
            checked={clipboard?.pasteToWorkspace !== false}
            onChange={(pasteToWorkspace) => clip({ pasteToWorkspace })}
          />
        </div>
      </FieldGroup>
      <Count
        label={tp('maxCopyBytes')}
        hint={tp('clipboardBytesHint')}
        value={clipboard?.maxCopyBytes}
        onChange={(maxCopyBytes) => clip({ maxCopyBytes })}
        min={1}
        max={2147483647}
      />
      <Count
        label={tp('maxPasteBytes')}
        hint={tp('clipboardBytesHint')}
        value={clipboard?.maxPasteBytes}
        onChange={(maxPasteBytes) => clip({ maxPasteBytes })}
        min={1}
        max={2147483647}
      />
      <FieldGroup label={tp('files')}>
        <div className="flex flex-col gap-2">
          <Check
            label={tp('upload')}
            checked={fileTransfer?.upload === true}
            onChange={(upload) => transfer({ upload })}
          />
          <Check
            label={tp('download')}
            hint={tp('downloadHint')}
            checked={fileTransfer?.download === true}
            onChange={(download) => transfer({ download })}
          />
        </div>
      </FieldGroup>
      <Count
        label={tp('maxUploadBytes')}
        hint={tp('maxUploadBytesHint')}
        value={fileTransfer?.maxUploadBytes}
        onChange={(maxUploadBytes) => transfer({ maxUploadBytes })}
        min={1024}
      />
      <FieldGroup label={tp('audio')}>
        <div className="flex flex-col gap-2">
          <Check
            label={tp('playback')}
            checked={audio?.playback === true}
            onChange={(playback) => sound({ playback })}
          />
          <Check
            label={tp('microphone')}
            checked={audio?.microphone === true}
            onChange={(microphone) => sound({ microphone })}
          />
        </div>
      </FieldGroup>
      <Field label={tp('watermark')} hint={tp('watermarkHint')}>
        <input
          className="field max-w-xl"
          value={input.watermark ?? ''}
          placeholder="{user} %H:%M"
          maxLength={200}
          // Mirrors the CRD: KasmVNC hands the text to a shell.
          pattern="[^'$]*"
          title={t('governance.validation.watermarkCharacters')}
          onChange={(e) => onPatch({ watermark: e.target.value })}
        />
      </Field>
    </>
  );
}

/** What can be picked and changed: remote machines, images, overrides. */
export function RightsFields({
  input,
  onPatch,
  images,
  fields,
}: Props & {
  /** The catalog, to pick from. */
  images: Pick<CatalogImage, 'name' | 'displayName'>[];
  /** The override fields the server knows: its registry, no copy of it. */
  fields: OverrideFieldMeta[];
}) {
  const { t } = useTranslation();
  const tp = (key: string) => t(`admin.policiesPage.${key}`);
  const allowed = input.overrides?.allowedFields;
  const displayName = (name: string) => images.find((image) => image.name === name)?.displayName;

  return (
    <>
      <FieldGroup label={tp('remote')}>
        <Check
          label={tp('remoteAllowed')}
          hint={tp('remoteHint')}
          checked={input.remoteWorkspaces === true}
          onChange={(remoteWorkspaces) => onPatch({ remoteWorkspaces })}
        />
      </FieldGroup>
      <FieldGroup
        label={tp('images')}
        hint={tp(input.images?.length ? 'imagesHint' : 'imagesNone')}
      >
        <Checks
          options={withStored(
            images.map((image) => image.name),
            input.images ?? [],
          )}
          value={input.images ?? []}
          onChange={(next) => onPatch({ images: next })}
          label={(name) => displayName(name) ?? name}
          title={(name) => name}
        />
      </FieldGroup>
      <FieldGroup label={tp('overrides')}>
        <div className="flex flex-col gap-3">
          <Check
            label={tp('restrictOverrides')}
            hint={tp(allowed ? 'restrictOnHint' : 'restrictOffHint')}
            checked={allowed !== undefined}
            // The empty list forbids every override; no list, none.
            onChange={(on) => onPatch({ overrides: on ? { allowedFields: [] } : undefined })}
          />
          {allowed && (
            <div role="group" aria-label={tp('allowedFields')} className="ml-6 font-mono">
              <Checks
                options={withStored(
                  fields.map((field) => field.name),
                  allowed,
                )}
                value={allowed}
                onChange={(allowedFields) => onPatch({ overrides: { allowedFields } })}
                title={(name) => fields.find((field) => field.name === name)?.description}
              />
            </div>
          )}
        </div>
      </FieldGroup>
    </>
  );
}
