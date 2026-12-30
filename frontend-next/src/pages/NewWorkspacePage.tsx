import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { useNavigate, useSearchParams, type NavigateOptions } from 'react-router';
import { useTranslation } from 'react-i18next';
import { CancelButton } from '@/components/DialogActions';
import { EnvRowsEditor } from '@/components/EnvRowsEditor';
import { Icon } from '@/components/Icon';
import { MetadataEditor } from '@/components/MetadataEditor';
import { sectionedParams } from '@/components/ParamField';
import { PortalHeader } from '@/components/PortalHeader';
import {
  ProtocolParamsForm,
  ProtocolTabs,
  UserSettingsForm,
  delegatedSettings,
} from '@/components/ProtocolTabs';
import { ResourceSlider } from '@/components/ResourceSlider';
import { ScheduleEditor } from '@/components/ScheduleEditor';
import { Stepper } from '@/components/Stepper';
import { TabbedPanels, type PanelTab } from '@/components/TabbedPanels';
import {
  useCatalog,
  useCreateWorkspace,
  useNamespacePreview,
  usePauseAndWait,
  useProtocolMeta,
  useQuota,
  useTemplates,
  useUpdateProfile,
  useVolumes,
  useWorkspaces,
} from '@/hooks/useApi';
import { useEvents } from '@/hooks/useEvents';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { buildCreateInput } from '@/dialogs/buildCreateInput';
import { RunningLimitDialog } from '@/dialogs/RunningLimitDialog';
import { runtimeSections, type RuntimeSection } from '@/dialogs/runtimeSections';
import { SidePanel } from '@/pages/newWorkspace/SidePanel';
import { TemplatePicker } from '@/pages/newWorkspace/TemplatePicker';
import { QuotaWith } from '@/sections/QuotaGauges';
import { useAuthStore } from '@/stores/authStore';
import type { EnvRow } from '@/lib/envRows';
import { confirmPause } from '@/lib/lifecycle';
import { canMorph } from '@/lib/openWorkspace';
import { canOverrideField, sameOverride } from '@/lib/overrides';
import { hasNativeConfig, protocolLabel } from '@/lib/viewers/registry';
import { creatableTemplates, templateIcon } from '@/lib/templates';
import {
  displayCpu,
  displayMemory,
  parseCpu,
  parseMemory,
  showQuantity,
  volumeLabel,
} from '@/lib/quantity';
import {
  CPU_STEP,
  MEM_STEP,
  keepStored,
  limitsFit,
  overCaps,
  sizingBounds,
  templateSizing,
  type SliderBounds,
} from '@/lib/sizing';
import type { WorkspaceSchedule } from '@/types';

const STEPS = ['desktop', 'files', 'size', 'options', 'check'] as const;
type Step = (typeof STEPS)[number];

/** What the user entered for one template: another template starts afresh. */
interface Draft {
  template: string;
  cpu: number | null;
  memory: number | null;
  /** The chosen connection protocol, '' = the template's default. */
  chosen: string;
  /** The visited protocol tab. */
  protoTab: string;
  /** Per protocol: switching tabs never loses edits. */
  protoParams: Record<string, Record<string, string>>;
  settings: Record<string, string>;
  envRows: EnvRow[];
  schedule: WorkspaceSchedule | undefined;
  labels: Record<string, string>;
  annotations: Record<string, string>;
}
const emptyDraft = (template: string): Draft => ({
  template,
  cpu: null,
  memory: null,
  chosen: '',
  protoTab: '',
  protoParams: {},
  settings: {},
  envRows: [],
  schedule: undefined,
  labels: {},
  annotations: {},
});

// What the server gives a template that declares no size.
const DEFAULT_HOME_SIZE = '10Gi';

/**
 * New workspace, step by step. The step, the template and the volume to reuse
 * live in the address, so that a reload finds them again; everything else is
 * asked about before it is lost.
 */
export function NewWorkspacePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  useEvents(); // quota, templates and volumes move while the form is open
  const templates = useTemplates();
  const catalog = useCatalog();
  const quota = useQuota();
  const meta = useProtocolMeta();
  const create = useCreateWorkspace();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const [opened] = useState({
    template: params.get('template') ?? '',
    volume: params.get('volume') ?? '',
  });
  const [choice, setChoice] = useState(opened);
  // An older history entry holds the choice of its time: it only decides the
  // step, and gets the current choice.
  useEffect(() => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(choice))
      if (value) next.set(name, value);
      else next.delete(name);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [choice, params, setParams]);
  const templateRef = choice.template;
  const [volumeNamespace, volumeName] = choice.volume.split('/');
  const chosenVolume = volumeName ? { namespace: volumeNamespace, name: volumeName } : undefined;
  const goTo = (step: Step) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('step', step);
      return next;
    });
  const leave = (options?: NavigateOptions) =>
    navigate('/', { viewTransition: canMorph(), ...options });

  const [displayName, setDisplayName] = useState('');
  const [drafts, setDrafts] = useState(() => emptyDraft(templateRef));
  const draftOf = (d: Draft) => (d.template === templateRef ? d : emptyDraft(templateRef));
  const draft = draftOf(drafts);
  const patch = (change: Partial<Draft> | ((d: Draft) => Partial<Draft>)) =>
    setDrafts((prev) => {
      const base = draftOf(prev);
      return { ...base, ...(typeof change === 'function' ? change(base) : change) };
    });
  // Running-quota flow: when every running slot is taken, submission
  // detours through a choice dialog (create paused / pause one first).
  const [slotDialogOpen, setSlotDialogOpen] = useState(false);
  const workspaces = useWorkspaces();
  const pauseAction = usePauseAndWait();
  const nsPreview = useNamespacePreview(templateRef, displayName);
  const volumes = useVolumes();
  // "Start from an existing volume": only retained volumes living in the
  // RESOLVED destination namespace are attachable (PVCs are namespaced;
  // the webhook enforces the same rule server-side).
  const attachableVolumes = (volumes.data?.data ?? []).filter(
    (v) => v.namespace === nsPreview.data?.data.namespace,
  );

  const creatable = creatableTemplates(
    templates.isSuccess ? templates.data.data : [],
    catalog.isSuccess ? catalog.data.data : undefined,
  );
  const template = creatable.find((tpl) => tpl.name === templateRef);
  // A template without a persistent home accepts no retained volume.
  const persistentHome = template?.homeVolume?.enabled !== false;
  // The choice only counts while the selector offers it: another template
  // may resolve to another namespace, where it is neither shown nor valid.
  // Only a known namespace can tell: with the preview failed the choice is
  // sent as made, and the server decides.
  const homeVolume =
    persistentHome &&
    chosenVolume &&
    (!nsPreview.isSuccess ||
      attachableVolumes.some(
        (v) => v.name === chosenVolume.name && v.namespace === chosenVolume.namespace,
      ))
      ? chosenVolume.name
      : '';
  // A preview still loading, or still the previous template's, cannot tell
  // yet whether the choice may be sent.
  const volumeUnchecked =
    !!chosenVolume && !!template && (nsPreview.isPending || nsPreview.isPlaceholderData);
  const image = catalog.isSuccess
    ? catalog.data.data.find((img) => img.templates?.includes(templateRef))
    : undefined;
  const q = quota.isSuccess ? quota.data.data : undefined;

  // Remaining aggregate = policy aggregate cap minus current usage.
  const remaining = (kind: 'cpu' | 'memory' | 'storage', parse: (s: string) => number) => {
    const limit = q?.limits?.[kind];
    if (!limit) return undefined;
    return parse(limit) - parse(q?.used?.[kind] ?? '0');
  };
  // undefined = the policy sets no aggregate cap on that resource.
  const cpuLeft = remaining('cpu', parseCpu);
  const memLeft = remaining('memory', parseMemory);
  // Room for the slider: the template's pod also runs containers beside
  // the desktop (waas-agent, template sidecars), which the aggregate
  // counts but the slider does not size.
  // shortcut: an init container run to completion that outweighs
  // desktop + sidecars is not subtracted (it depends on the slider value);
  // admission stays authoritative — upgrade if such templates appear.
  const room = (kind: 'cpu' | 'memory', parse: (s: string) => number) => {
    const left = remaining(kind, parse);
    const sidecar = template?.sidecarOverhead?.[kind];
    return left === undefined || !sidecar ? left : left - parse(sidecar);
  };

  const left = { cpu: room('cpu', parseCpu), memory: room('memory', parseMemory) };
  const sized = sizingBounds({ image, quota: q, requests: template?.requests, left });
  // Limits that fit apply as is while no slider moved: resending them would
  // lower the template's limits to its requests (an override sets both to the
  // same value). Once one moved, both sliders size the workspace as usual.
  const keepTemplateSizing =
    draft.cpu === null &&
    draft.memory === null &&
    limitsFit({ image, quota: q, limits: template?.limits, left });
  const cpuBounds = keepTemplateSizing
    ? keepStored(sized.cpu, template?.limits?.cpu, parseCpu)
    : sized.cpu;
  const memBounds = keepTemplateSizing
    ? keepStored(sized.memory, template?.limits?.memory, parseMemory)
    : sized.memory;

  // A move made on the wider template bounds is brought back within the usual ones.
  const within = (v: number | null, b: SliderBounds) =>
    v === null ? b.initial : Math.min(Math.max(v, b.min), b.max);
  const cpuValue = within(draft.cpu, cpuBounds);
  const memValue = within(draft.memory, memBounds);
  // Read-only text: what the template really sizes, never clamped.
  const tplSizing = templateSizing(template);

  // Protocol section: what the template declares, gated by its override
  // flags. The webhook re-validates server-side — this only mirrors it.
  const tplProtocols = template?.protocols ?? [];
  const protoNames = tplProtocols.map((p) => p.name);
  const defaultProtocol = tplProtocols.find((p) => p.default)?.name ?? tplProtocols[0]?.name ?? '';
  const isAdmin = user?.role === 'admin';
  // Template ∩ policy gate, shared with the runtime settings tab
  // (lib/overrides mirrors the webhook; enforcement stays server-side).
  const canOverride = (field: string) =>
    canOverrideField(field, {
      isAdmin,
      templateAllows: template?.allowedOverrides,
      policyAllows: q?.allowedOverrides,
    });
  const protocolOverridable = canOverride('protocol');
  const effectiveProtocol = (protocolOverridable && draft.chosen) || defaultProtocol;
  const tab = protoNames.includes(draft.protoTab)
    ? draft.protoTab
    : effectiveProtocol || protoNames[0] || '';
  const tabProto = tplProtocols.find((p) => p.name === tab);
  // Mirrors the webhook: the template's owner skips the template's lists
  // (allowedOverrides, userParams), not the policy's; an admin skips both.
  const ownsTemplate = !!template?.overridesOwner && template.overridesOwner === user?.username;
  const mayOverrideParams = canOverrideField('protocolParams', {
    isAdmin,
    templateAllows: ownsTemplate ? ['protocolParams'] : template?.allowedOverrides,
    policyAllows: q?.allowedOverrides,
  });
  const settingsAllowList = (p: (typeof tplProtocols)[number]) =>
    !mayOverrideParams ? [] : isAdmin || ownsTemplate ? undefined : (p.resolvedUserParams ?? []);
  // Connection params: the template's owner stays bound by userParams.
  const paramsAllowList = (p: (typeof tplProtocols)[number] | undefined) =>
    isAdmin ? undefined : mayOverrideParams ? (p?.resolvedUserParams ?? []) : [];

  const runningLimitReached =
    q?.maxRunningWorkspaces != null && (q.runningWorkspaces ?? 0) >= q.maxRunningWorkspaces;
  const runningWorkspaces = (workspaces.data?.data ?? []).filter((ws) => !ws.paused);

  // The desktop's own sizing, as the server counts it.
  const resizable = canOverride('resources');
  const cpuAmount = !resizable && tplSizing.cpu ? parseCpu(tplSizing.cpu) : cpuValue;
  const memAmount = !resizable && tplSizing.memory ? parseMemory(tplSizing.memory) : memValue;
  const sizeText = `${displayCpu(cpuAmount)} vCPU, ${displayMemory(memAmount)}`;
  const overhead = {
    cpu: parseCpu(template?.sidecarOverhead?.cpu ?? '0'),
    memory: parseMemory(template?.sidecarOverhead?.memory ?? '0'),
  };
  const homeSize =
    template?.homeVolume?.volumeClaimTemplate?.spec?.resources?.requests?.storage ??
    DEFAULT_HOME_SIZE;
  const attached = homeVolume ? attachableVolumes.find((v) => v.name === homeVolume) : undefined;
  // A retained volume already counts in the storage used.
  const addedStorage = persistentHome && !homeVolume ? parseMemory(homeSize) : 0;

  // Until all of this is known, the steps to skip are not.
  const loading =
    [templates, catalog, quota, volumes, meta].some((query) => query.isPending) ||
    (!!template && nsPreview.isPending);

  // What the admission would refuse, said early. It stays the judge.
  const perWorkspace = (key: string, parse: (s: string) => number) => {
    const cap = q?.perWorkspace?.[key];
    return cap ? parse(cap) : undefined;
  };
  const over =
    template && !loading
      ? overCaps(
          {
            cpu: cpuAmount,
            memory: memAmount,
            storage: homeVolume ? parseMemory(attached?.size ?? '') : addedStorage,
          },
          {
            // Without a running slot left it can still be created paused, which
            // uses no compute.
            cpu: [
              perWorkspace('cpu', parseCpu),
              image?.max?.cpu ? parseCpu(image.max.cpu) : undefined,
              runningLimitReached ? undefined : left.cpu,
            ],
            memory: [
              perWorkspace('memory', parseMemory),
              image?.max?.memory ? parseMemory(image.max.memory) : undefined,
              runningLimitReached ? undefined : left.memory,
            ],
            storage: [
              perWorkspace('home', parseMemory),
              addedStorage > 0 ? remaining('storage', parseMemory) : undefined,
            ],
          },
        )
      : [];
  const noPolicy = q !== undefined && !q.policy;
  const noWorkspaceLeft = q?.maxWorkspaces != null && q.usedWorkspaces >= q.maxWorkspaces;
  const refusals = [
    ...(noPolicy ? [t('portal.quotaNoPolicy')] : []),
    ...(noWorkspaceLeft ? [t('portal.quotaFullWorkspaces')] : []),
    ...over.map(({ kind, need, max }) => {
      const show = (n: number) => (kind === 'cpu' ? `${displayCpu(n)} vCPU` : displayMemory(n));
      const free = kind === 'storage' ? remaining(kind, parseMemory) : left[kind];
      // Room can be made in the quota, not in what one workspace may use.
      const advice =
        free === undefined || Math.max(free, 0) > max
          ? 'other'
          : kind === 'storage'
            ? 'storageFull'
            : 'computeFull';
      return `${t(`portal.create.over.${kind}`, { need: show(need), max: show(max) })} ${t(`portal.create.over.${advice}`)}`;
    }),
  ];

  const { input, chosenProtocol, cleanedByProto } = buildCreateInput({
    templateRef,
    displayName,
    homeVolumeName: homeVolume,
    paused: false,
    protocols: tplProtocols,
    meta: meta.data?.data,
    defaultProtocol,
    effectiveProtocol,
    protoParamsByProto: draft.protoParams,
    settingsDraft: draft.settings,
    envRows: draft.envRows,
    schedule: draft.schedule,
    labels: draft.labels,
    annotations: draft.annotations,
    cpu: cpuValue,
    memory: memValue,
    keepTemplateSizing,
    canOverride,
    paramsAllowList,
    settingsAllowList,
  });

  // The address holds the template and the volume, a reload keeps them.
  const entered =
    displayName !== '' || !sameOverride({ ...draft, protoTab: '' }, emptyDraft(templateRef));
  const guard = useLeaveGuard({
    changed: entered || choice.template !== opened.template || choice.volume !== opened.volume,
    lostOnReload: entered,
    title: t('portal.create.leaveTitle'),
  });

  const submitCreate = (paused: boolean) =>
    create.mutate(
      { ...input, paused: paused || undefined },
      {
        onSuccess: ({ data: workspace }) => {
          // Connection tuning lives in the profile (as the post-creation
          // "Connection settings" dialog writes it); server re-validates
          // at connect time.
          if (Object.keys(cleanedByProto).length > 0 || chosenProtocol) {
            const settings = { ...user?.preferences?.workspaceSettings };
            settings[workspace.id] = {
              protocol: chosenProtocol,
              params: cleanedByProto[effectiveProtocol],
              paramsByProtocol: Object.keys(cleanedByProto).length > 0 ? cleanedByProto : undefined,
            };
            updateProfile.mutate({
              preferences: { ...user?.preferences, workspaceSettings: settings },
            });
          }
          guard.release();
          // Back must not reopen a form ready to create it again.
          leave({ replace: true });
        },
      },
    );

  // Sections of a selected template, as in the connection-settings
  // dialog. At creation nothing is stored yet, so the tabs are purely
  // right-filtered — never locked. Plain JSX constants, NOT a nested
  // component: a component recreated each render would remount and lose
  // the editors' internal drafts on every keystroke.
  const connectionContent = (
    <>
      {tplProtocols.length > 1 ? (
        <>
          <ProtocolTabs
            protocols={protoNames}
            active={tab}
            onSelect={(protoTab) => patch({ protoTab })}
            badge={(p) => (p === effectiveProtocol ? <span className="text-[10px]">●</span> : null)}
          />
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="radio"
              name="create-chosen-protocol"
              checked={effectiveProtocol === tab}
              disabled={!protocolOverridable}
              onChange={() => patch({ chosen: tab })}
            />
            {t('portal.useThisProtocol')}
            {tab === defaultProtocol && (
              <span className="text-xs text-muted">({t('portal.protocolDefault')})</span>
            )}
            {!protocolOverridable && (
              <span className="text-xs text-muted" title={t('portal.protocolLockedHint')}>
                🔒 {t('portal.protocolLocked')}
              </span>
            )}
          </label>
        </>
      ) : tplProtocols.length === 1 ? (
        // Single protocol: show it instead of an empty box — the
        // connection is never a mystery.
        <p className="text-sm text-muted">
          {t('portal.protocol')}:{' '}
          <span className="font-medium">{tplProtocols[0].name.toUpperCase()}</span>
          {tplProtocols[0].port ? (
            <span className="text-muted">
              {' '}
              · {t('portal.port')} {tplProtocols[0].port}
            </span>
          ) : null}{' '}
          <span className="text-xs text-muted">({t('portal.protocolDefault')})</span>
        </p>
      ) : null}
      {/* The SAME shared per-protocol form as connection settings
            and the admin template editor: template-locked values as
            placeholders, the server-resolved userParams allow-list
            (cat: expanded; admins bypass). */}
      {tabProto && (
        <UserSettingsForm
          meta={meta.data?.data}
          protocol={tabProto.name}
          allowList={settingsAllowList(tabProto)}
          templateConfig={tabProto.config ?? ''}
          values={draft.settings}
          onChange={(name, value) => patch((d) => ({ settings: { ...d.settings, [name]: value } }))}
        />
      )}
      {tabProto && (
        <ProtocolParamsForm
          key={tabProto.name}
          meta={meta.data?.data}
          protocol={tabProto.name}
          values={draft.protoParams[tabProto.name] ?? {}}
          onChange={(name, value) =>
            patch((d) => ({
              protoParams: {
                ...d.protoParams,
                [tabProto.name]: { ...d.protoParams[tabProto.name], [name]: value },
              },
            }))
          }
          allowList={paramsAllowList(tabProto)}
          placeholders={tabProto.params}
          audioPortExposed={tabProto.exposeAudioPort ?? false}
          // kasmvnc: nothing is set at connect time, but the admin's config
          // exists and will apply — surface it read-only (the raw
          // template text: the workspace is not born yet, the
          // policy-merged effective content does not exist).
          kasmvncConfig={
            hasNativeConfig(tabProto.name)
              ? { content: tabProto.config ?? '', variant: 'template' }
              : undefined
          }
        />
      )}
    </>
  );

  const showLeft = (cpu: number | undefined, memory: number | undefined) => ({
    cpu: cpu === undefined ? t('portal.quotaUnlimitedCpu') : `${displayCpu(cpu)} vCPU`,
    memory: memory === undefined ? t('portal.quotaUnlimitedMemory') : displayMemory(memory),
  });
  const after = (room: number | undefined, amount: number) =>
    room === undefined ? undefined : Math.max(room - amount, 0);
  const sizeContent = (
    <div className="max-w-xl space-y-5">
      <p className="text-xs text-muted">{t('portal.advancedModeHint')}</p>
      <ResourceSlider
        label={t('portal.cpu')}
        value={cpuValue}
        bounds={cpuBounds}
        step={CPU_STEP}
        display={(v) => `${displayCpu(v)} vCPU`}
        onChange={(cpu) => patch({ cpu })}
      />
      <ResourceSlider
        label={t('portal.memory')}
        value={memValue}
        bounds={memBounds}
        step={MEM_STEP}
        display={displayMemory}
        onChange={(memory) => patch({ memory })}
      />
      {(cpuLeft !== undefined || memLeft !== undefined) && (
        <div className="space-y-1 text-sm text-muted">
          <p>{t('portal.quotaRemaining', showLeft(cpuLeft, memLeft))}</p>
          <p className="font-semibold text-ink">
            {t(
              'portal.create.quotaAfter',
              showLeft(after(left.cpu, cpuValue), after(left.memory, memValue)),
            )}
          </p>
          {(overhead.cpu > 0 || overhead.memory > 0) && (
            <p>
              {t('portal.create.sidecars', {
                size: `${displayCpu(overhead.cpu)} vCPU, ${displayMemory(overhead.memory)}`,
              })}
            </p>
          )}
        </div>
      )}
      <QuotaWith adds={{ cpu: cpuValue + overhead.cpu, memory: memValue + overhead.memory }} />
    </div>
  );

  const optionTabs: RuntimeSection[] = [
    ...(canOverride('schedule')
      ? [
          {
            id: 'schedule' as const,
            label: t('portal.runtime.schedule'),
            content: (
              <ScheduleEditor
                value={draft.schedule ?? template?.schedule}
                onChange={(schedule) => patch({ schedule })}
              />
            ),
          },
        ]
      : []),
    ...(canOverride('env')
      ? [
          {
            id: 'env' as const,
            label: t('portal.runtime.environment'),
            content: (
              <div className="space-y-2">
                <EnvRowsEditor
                  rows={draft.envRows}
                  onChange={(next: SetStateAction<EnvRow[]>) =>
                    patch((d) => ({ envRows: typeof next === 'function' ? next(d.envRows) : next }))
                  }
                />
              </div>
            ),
          },
        ]
      : []),
    ...(canOverride('metadata')
      ? [
          {
            id: 'metadata' as const,
            label: t('portal.runtime.metadata'),
            content: (
              <MetadataEditor
                labels={draft.labels}
                onLabelsChange={(labels) => patch({ labels })}
                annotations={draft.annotations}
                onAnnotationsChange={(annotations) => patch({ annotations })}
              />
            ),
          },
        ]
      : []),
  ];

  const sections: PanelTab[] = [
    ...(tplProtocols.length > 0
      ? [
          {
            id: 'connection',
            label: t('portal.settingsTabConnection'),
            group: t('tabs.groups.general'),
            content: connectionContent,
          },
        ]
      : []),
    ...runtimeSections(optionTabs, t('portal.advancedModeHint'), t),
  ];

  // Something to choose about the connection, not only to read.
  const connectionChoice = tplProtocols.some(
    (p) =>
      (protocolOverridable && tplProtocols.length > 1) ||
      delegatedSettings(meta.data?.data, p.name, settingsAllowList(p)).length > 0 ||
      sectionedParams(meta.data?.data, p.name, paramsAllowList(p)).length > 0,
  );

  const offered: Record<Step, boolean> = {
    desktop: true,
    files: persistentHome && attachableVolumes.length > 0,
    size: resizable && (cpuBounds.max > cpuBounds.min || memBounds.max > memBounds.min),
    options: connectionChoice || optionTabs.length > 0,
    check: true,
  };
  const steps = STEPS.filter((s) => !template || offered[s]);
  const requested = STEPS.find((s) => s === params.get('step')) ?? 'desktop';
  const waiting = loading && requested !== 'desktop';
  const step: Step = !template
    ? 'desktop'
    : STEPS.slice(STEPS.indexOf(requested)).find((s) => offered[s])!;
  const position = steps.indexOf(step);

  // Each step starts at its title, at the top of the page. Not when the focus
  // was sent to a field of the step (an invalid one).
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (waiting) return;
    const at = document.activeElement?.closest<HTMLElement>('[data-step]')?.dataset.step;
    if (at === step) return;
    document.documentElement.scrollTop = 0;
    title.current?.focus({ preventScroll: true });
  }, [step, waiting]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (blocked) return;
    if (step !== 'check') goTo(steps[position + 1]);
    else if (runningLimitReached) setSlotDialogOpen(true);
    else submitCreate(false);
  };
  const blocked =
    loading ||
    !template ||
    noPolicy ||
    noWorkspaceLeft ||
    // Still the previous namespace: its volumes decide whether Files comes next.
    (step === 'desktop' && nsPreview.isPlaceholderData) ||
    (step === 'check' && (create.isPending || volumeUnchecked || over.length > 0));

  // The steps stay mounted, to keep what the editors hold. A field left
  // invalid in a hidden one blocks the form: show it.
  const onInvalidCapture = (event: FormEvent) => {
    const owner = (event.target as HTMLElement).closest<HTMLElement>('[data-step]');
    if (!owner?.hidden) return;
    owner.hidden = false;
    goTo(owner.dataset.step as Step);
  };
  const section = (id: Step, content: ReactNode) =>
    steps.includes(id) && (
      <div data-step={id} hidden={waiting || id !== step}>
        {content}
      </div>
    );

  const desktopContent = (
    <div className="space-y-5">
      {/* The list below renders empty when these queries fail: say so
          instead of showing templates that will never arrive. */}
      {(templates.isError || catalog.isError || quota.isError) && (
        <p className="text-sm text-danger">{t('app.error')}</p>
      )}
      {chosenVolume && !template && (
        <p className="text-sm text-muted">{t('volumes.reuseHint', { name: chosenVolume.name })}</p>
      )}
      {templates.isPending ? (
        <p className="text-sm text-muted">{t('app.loading')}</p>
      ) : templates.isSuccess && catalog.isSuccess && creatable.length === 0 ? (
        <p className="text-sm text-muted">{t('portal.noTemplates')}</p>
      ) : (
        <TemplatePicker
          templates={creatable}
          catalog={catalog.data?.data}
          value={template}
          onChange={(template) => setChoice((prev) => ({ ...prev, template }))}
        />
      )}
      <label className="block max-w-md">
        <span className="text-sm font-semibold text-ink">{t('portal.displayName')}</span>
        <input
          className="field mt-1"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
        />
        <span className="mt-1 block text-sm text-muted">{t('portal.create.nameHint')}</span>
      </label>
      {/* Resolved server-side: what the precedence chain (template >
          global > built-in) actually yields for THIS user — never
          computed by the UI. */}
      {template && nsPreview.data?.data.namespace && (
        <p className="text-sm text-muted">
          {t('portal.namespacePreview')}{' '}
          <span className="font-mono text-ink">{nsPreview.data.data.namespace}</span>
        </p>
      )}
    </div>
  );

  const volumeChoice = (name: string, label: string, hint: string) => (
    <label
      key={name}
      className={`flex items-start gap-3 rounded-control border p-3 text-sm ${
        homeVolume === name ? 'border-ink' : 'border-line-strong'
      }`}
    >
      <input
        type="radio"
        name="home-volume"
        checked={homeVolume === name}
        onChange={() =>
          setChoice((prev) => ({
            ...prev,
            volume: name && `${nsPreview.data?.data.namespace}/${name}`,
          }))
        }
        className="focus-ring mt-0.5 size-4.5 shrink-0"
      />
      <span className="min-w-0 break-words">
        <span className="block font-bold text-ink">{label}</span>
        <span className="text-muted">{hint}</span>
      </span>
    </label>
  );
  const showHomeSize = showQuantity(homeSize, parseMemory, displayMemory);
  // Reattach a retained volume as the home of this workspace.
  const filesContent = (
    <div className="max-w-xl space-y-5">
      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm text-muted">
          {t('volumes.attachExisting')}. {t('volumes.attachHint')}
        </legend>
        {volumeChoice('', t('volumes.attachNone'), showHomeSize)}
        {attachableVolumes.map((v) =>
          volumeChoice(v.name, v.originWorkspace || t('volumes.unknownOrigin'), volumeLabel(v)),
        )}
      </fieldset>
      <QuotaWith adds={{ storage: addedStorage }} />
    </div>
  );

  const changedSettings = [
    ...Object.keys(input.overrides?.protocolSettings ?? {}).map((name) =>
      t(`settingLabels.${name}`, { defaultValue: name }),
    ),
    ...Object.keys(cleanedByProto[effectiveProtocol] ?? {}),
  ];
  const review: [string, ReactNode][] = template
    ? [
        [t('portal.template'), template.displayName],
        [t('portal.create.name'), displayName || t('portal.create.nameAuto')],
        [
          t('portal.create.steps.files'),
          !persistentHome
            ? t('portal.create.noHome')
            : homeVolume
              ? volumeLabel(attached ?? { name: homeVolume })
              : t('portal.create.emptyHome', { size: showHomeSize }),
        ],
        [
          t('portal.create.steps.size'),
          // No "resources" right: the sizing is the template's and the
          // payload OMITS it, sending it would count as an override.
          resizable
            ? sizeText
            : t('portal.fixedSizing', {
                cpu: displayCpu(cpuAmount),
                memory: displayMemory(memAmount),
              }),
        ],
        ...(effectiveProtocol
          ? ([
              [
                t('portal.protocol'),
                <>
                  {protocolLabel(effectiveProtocol)}
                  {changedSettings.length > 0 && (
                    <span className="block text-muted">
                      {t('portal.create.settingsChanged', { names: changedSettings.join(', ') })}
                    </span>
                  )}
                </>,
              ],
            ] as [string, ReactNode][])
          : []),
        ...(input.overrides?.schedule || template.schedule
          ? ([
              [
                t('portal.runtime.schedule'),
                input.overrides?.schedule
                  ? t('portal.create.scheduleCustom')
                  : t('portal.create.scheduleTemplate'),
              ],
            ] as [string, ReactNode][])
          : []),
        ...(
          [
            [t('portal.runtime.environment'), input.overrides?.env?.map((e) => e.name)],
            [t('portal.runtime.labels'), Object.keys(input.overrides?.labels ?? {})],
            [t('portal.runtime.annotations'), Object.keys(input.overrides?.annotations ?? {})],
          ] as [string, string[] | undefined][]
        ).flatMap(([label, names]): [string, ReactNode][] =>
          names?.length ? [[label, names.join(', ')]] : [],
        ),
      ]
    : [];
  const checkContent = (
    <div className="space-y-5">
      <dl className="divide-y divide-line text-sm">
        {review.map(([label, value]) => (
          <div key={label} className="gap-4 py-2.5 sm:flex">
            <dt className="shrink-0 font-semibold text-ink sm:w-44">{label}</dt>
            <dd className="min-w-0 break-words text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      {/* Nothing to choose about it: the options step has been skipped, or
          would have shown it. */}
      {tplProtocols.length > 0 && !offered.options && (
        <details className="text-sm">
          <summary className="focus-ring w-fit cursor-pointer font-semibold text-ink">
            {t('portal.create.connectionDetails')}
          </summary>
          <div className="mt-3 space-y-4">{connectionContent}</div>
        </details>
      )}
    </div>
  );

  const rights = [
    [t('portal.runtime.resources'), resizable],
    [t('portal.runtime.schedule'), canOverride('schedule')],
    [t('portal.settingsTabConnection'), connectionChoice],
    [t('portal.runtime.environment'), canOverride('env')],
    [t('portal.runtime.metadata'), canOverride('metadata')],
    [t('portal.runtime.placement'), canOverride('nodeSelector') || canOverride('tolerations')],
  ].flatMap(([label, allowed]) => (allowed ? [label as string] : []));

  return (
    <div className="flex-1">
      <PortalHeader
        active="workspaces"
        remoteEnabled={q?.features?.remoteWorkspaces ?? false}
        onSelect={(tab) => navigate('/', { state: { tab } })}
      />
      <main className="mx-auto max-w-[1120px] px-3 py-6 sm:px-5 md:py-9">
        <form onSubmit={onSubmit} onInvalidCapture={onInvalidCapture} className="panel">
          <div className="px-4 pt-6 sm:px-9 sm:pt-9">
            <button
              type="button"
              onClick={() => leave()}
              className="focus-ring flex items-center gap-1.5 rounded-control text-sm text-ink underline underline-offset-4"
            >
              <Icon name="chevron" className="size-5 rotate-90" />
              {t('portal.tabWorkspaces')}
            </button>
            <h1 className="mt-2 mb-4 text-[26px] font-bold text-ink">{t('portal.newWorkspace')}</h1>
            <div className="border-b border-line pb-5">
              <Stepper
                steps={steps.map((id) => ({ id, label: t(`portal.create.steps.${id}`) }))}
                current={step}
                label={t('portal.create.progress', { step: position + 1, total: steps.length })}
                onSelect={goTo}
              />
            </div>

            {waiting && (
              <p role="status" className="py-8 text-sm text-muted">
                {t('app.loading')}
              </p>
            )}
            <div
              hidden={waiting}
              className="grid gap-x-9 gap-y-8 py-5 lg:grid-cols-[minmax(0,1fr)_236px]"
            >
              <div className="min-w-0">
                <h2 ref={title} tabIndex={-1} className="text-lg font-bold text-ink outline-none">
                  {t(`portal.create.title.${step}`)}
                </h2>
                <p className="mb-5 text-[15px] text-muted">{t(`portal.create.intro.${step}`)}</p>
                <div role="status" className="space-y-2 not-empty:mb-5">
                  {/* Never a silent new home for someone who picked a volume to reuse. */}
                  {[
                    ...refusals,
                    ...(chosenVolume && template && !loading && !homeVolume
                      ? [t('volumes.reuseRefused', { name: chosenVolume.name })]
                      : []),
                  ].map((text) => (
                    <p
                      key={text}
                      className="rounded-control bg-wait-bg px-3 py-2 text-sm text-wait-fg"
                    >
                      {text}
                    </p>
                  ))}
                </div>
                {section('desktop', desktopContent)}
                {template && (
                  <>
                    {section('files', filesContent)}
                    {section('size', sizeContent)}
                    {section(
                      'options',
                      // Keyed: the editors hold drafts of their own.
                      <TabbedPanels key={templateRef} tabs={sections} variant="inline" />,
                    )}
                    {section('check', checkContent)}
                  </>
                )}
              </div>
              {template && (
                <SidePanel
                  template={template}
                  icon={templateIcon(template, catalog.data?.data)}
                  name={displayName || template.displayName}
                  size={sizeText}
                  protocol={effectiveProtocol}
                  rights={rights}
                  isAdmin={isAdmin}
                />
              )}
            </div>
          </div>
          <div className="sticky bottom-0 z-10 rounded-b-card bg-surface px-4 sm:px-9">
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line py-3">
              <p className="mr-auto text-sm text-muted max-sm:sr-only">
                {t('portal.create.progress', { step: position + 1, total: steps.length })}
              </p>
              {step === 'check' && create.error && (
                <p role="alert" className="order-first w-full text-sm text-danger">
                  {create.error.message}
                </p>
              )}
              {/* Opened with a volume to reuse: from the volumes. */}
              <CancelButton
                onClick={() => leave(opened.volume ? { state: { tab: 'volumes' } } : undefined)}
              />
              {position > 0 && (
                <button
                  type="button"
                  onClick={() => goTo(steps[position - 1])}
                  className="btn-outline px-4 py-2"
                >
                  {t('portal.create.back')}
                </button>
              )}
              <button
                type="submit"
                disabled={blocked}
                // Create takes the place of Continue: a double click must not reach it.
                onClick={(event) => event.detail > 1 && event.preventDefault()}
                className="btn-primary px-4 py-2"
              >
                {step === 'check' ? t('app.create') : t('portal.create.continue')}
              </button>
            </div>
          </div>
        </form>
      </main>
      {guard.dialog}
      {/* Outside the form: it has one of its own, and forms cannot nest. */}
      {slotDialogOpen && q?.maxRunningWorkspaces != null && (
        <RunningLimitDialog
          running={q.runningWorkspaces ?? 0}
          max={q.maxRunningWorkspaces}
          workspaces={runningWorkspaces}
          pending={pauseAction.isPending}
          error={pauseAction.error?.message}
          onConfirm={(choice) => {
            if (choice.paused) {
              setSlotDialogOpen(false);
              submitCreate(true);
            } else {
              if (!confirmPause(runningWorkspaces.find((ws) => ws.id === choice.pauseId))) return;
              // Chain: pause the chosen sibling, wait for its slot, then
              // create. A lost race (another tab grabbed the slot) surfaces
              // as the usual server denial above the buttons.
              pauseAction.mutate(choice.pauseId, {
                onSuccess: () => {
                  setSlotDialogOpen(false);
                  submitCreate(false);
                },
              });
            }
          }}
          onClose={() => {
            // Detaches the pending wait: closing must not create later.
            pauseAction.reset();
            setSlotDialogOpen(false);
          }}
        />
      )}
    </div>
  );
}
