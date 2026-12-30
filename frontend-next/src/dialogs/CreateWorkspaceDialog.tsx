import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { EnvRowsEditor } from '@/components/EnvRowsEditor';
import { ImagePicker } from '@/components/ImagePicker';
import { ResourceSlider } from '@/components/ResourceSlider';
import { MetadataEditor } from '@/components/MetadataEditor';
import { TabbedPanels, type PanelTab } from '@/components/TabbedPanels';
import { ProtocolParamsForm, ProtocolTabs, UserSettingsForm } from '@/components/ProtocolTabs';
import { ScheduleEditor } from '@/components/ScheduleEditor';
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
import { buildCreateInput } from '@/dialogs/buildCreateInput';
import { RunningLimitDialog } from '@/dialogs/RunningLimitDialog';
import { runtimeSections, type RuntimeSection } from '@/dialogs/runtimeSections';
import { useAuthStore } from '@/stores/authStore';
import type { EnvRow } from '@/lib/envRows';
import { canOverrideField } from '@/lib/overrides';
import { hasNativeConfig } from '@/lib/viewers/registry';
import { creatableTemplates, templateIcon } from '@/lib/templates';
import { displayCpu, displayMemory, parseCpu, parseMemory } from '@/lib/quantity';
import {
  CPU_STEP,
  MEM_STEP,
  keepStored,
  limitsFit,
  sizingBounds,
  templateSizing,
  type SliderBounds,
} from '@/lib/sizing';
import type { RetainedVolume, WorkspaceSchedule } from '@/types';

export function CreateWorkspaceDialog({
  onClose,
  reuse,
}: {
  onClose: () => void;
  /** Chosen on the volumes page: the home volume to start from. */
  reuse?: RetainedVolume;
}) {
  const { t } = useTranslation();
  const templates = useTemplates();
  const catalog = useCatalog();
  const quota = useQuota();
  const meta = useProtocolMeta();
  const create = useCreateWorkspace();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const [templateRef, setTemplateRef] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [cpu, setCpu] = useState<number | null>(null);
  const [memory, setMemory] = useState<number | null>(null);
  // Protocol section state: the visited tab, the chosen connection
  // protocol ('' = template default) and per-protocol param drafts —
  // switching tabs never loses edits (same model as connection settings).
  const [chosen, setChosen] = useState('');
  const [protoTab, setProtoTab] = useState('');
  const [protoParamsByProto, setProtoParamsByProto] = useState<
    Record<string, Record<string, string>>
  >({});
  const [settingsDraft, setSettingsDraft] = useState<Record<string, string>>({});
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [scheduleOverride, setScheduleOverride] = useState<WorkspaceSchedule | undefined>(
    undefined,
  );
  const [labelsOv, setLabelsOv] = useState<Record<string, string>>({});
  const [annotationsOv, setAnnotationsOv] = useState<Record<string, string>>({});
  const [chosenVolume, setChosenVolume] = useState(reuse);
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
  const remaining = (kind: 'cpu' | 'memory', parse: (s: string) => number) => {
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
    cpu === null &&
    memory === null &&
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
  const cpuValue = within(cpu, cpuBounds);
  const memValue = within(memory, memBounds);
  // Read-only text: what the template really sizes, never clamped.
  const tplSizing = templateSizing(template);

  const selectTemplate = (name: string) => {
    setTemplateRef(name);
    // Re-seed sliders, protocol choice and overrides on template change.
    setCpu(null);
    setMemory(null);
    setChosen('');
    setProtoTab('');
    setProtoParamsByProto({});
    setSettingsDraft({});
    setEnvRows([]);
    setScheduleOverride(undefined);
    setLabelsOv({});
    setAnnotationsOv({});
  };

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
  const effectiveProtocol = (protocolOverridable && chosen) || defaultProtocol;
  const tab = protoNames.includes(protoTab) ? protoTab : effectiveProtocol || protoNames[0] || '';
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

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // The card grid has no native `required`: an empty selection just
    // refuses to submit (cards are the only way to pick).
    if (!templateRef) return;
    if (runningLimitReached) {
      setSlotDialogOpen(true);
      return;
    }
    submitCreate(false);
  };

  const submitCreate = (paused: boolean) => {
    const { input, chosenProtocol, cleanedByProto } = buildCreateInput({
      templateRef,
      displayName,
      homeVolumeName: homeVolume,
      paused,
      protocols: tplProtocols,
      meta: meta.data?.data,
      defaultProtocol,
      effectiveProtocol,
      protoParamsByProto,
      settingsDraft,
      envRows,
      schedule: scheduleOverride,
      labels: labelsOv,
      annotations: annotationsOv,
      cpu: cpuValue,
      memory: memValue,
      keepTemplateSizing,
      canOverride,
      paramsAllowList,
      settingsAllowList,
    });
    create.mutate(input, {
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
        onClose();
      },
    });
  };

  // Sections of a selected template, mirroring the connection-settings
  // dialog: Connection | Workspace, the latter one tab per override
  // group. At creation nothing is stored yet, so the tabs are purely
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
            onSelect={setProtoTab}
            badge={(p) => (p === effectiveProtocol ? <span className="text-[10px]">●</span> : null)}
          />
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="radio"
              name="create-chosen-protocol"
              checked={effectiveProtocol === tab}
              disabled={!protocolOverridable}
              onChange={() => setChosen(tab)}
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
          values={settingsDraft}
          onChange={(name, value) => setSettingsDraft((prev) => ({ ...prev, [name]: value }))}
        />
      )}
      {tabProto && (
        <ProtocolParamsForm
          key={tabProto.name}
          meta={meta.data?.data}
          protocol={tabProto.name}
          values={protoParamsByProto[tabProto.name] ?? {}}
          onChange={(name, value) =>
            setProtoParamsByProto((prev) => ({
              ...prev,
              [tabProto.name]: { ...prev[tabProto.name], [name]: value },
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

  const workspaceTabs: RuntimeSection[] = [
    ...(canOverride('resources')
      ? [
          {
            id: 'resources' as const,
            label: t('portal.runtime.resources'),
            content: (
              <div className="space-y-4">
                <ResourceSlider
                  label={t('portal.cpu')}
                  value={cpuValue}
                  bounds={cpuBounds}
                  step={CPU_STEP}
                  display={(v) => `${displayCpu(v)} vCPU`}
                  onChange={setCpu}
                />
                <ResourceSlider
                  label={t('portal.memory')}
                  value={memValue}
                  bounds={memBounds}
                  step={MEM_STEP}
                  display={displayMemory}
                  onChange={setMemory}
                />
                {(cpuLeft !== undefined || memLeft !== undefined) && (
                  <p className="text-xs text-muted">
                    {t('portal.quotaRemaining', {
                      cpu:
                        cpuLeft === undefined
                          ? t('portal.quotaUnlimitedCpu')
                          : `${displayCpu(cpuLeft)} vCPU`,
                      memory:
                        memLeft === undefined
                          ? t('portal.quotaUnlimitedMemory')
                          : displayMemory(memLeft),
                    })}
                  </p>
                )}
              </div>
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
                <EnvRowsEditor rows={envRows} onChange={setEnvRows} />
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
              // Keyed on the template: switching templates re-seeds the
              // editors like the other override drafts.
              <MetadataEditor
                key={templateRef}
                labels={labelsOv}
                onLabelsChange={setLabelsOv}
                annotations={annotationsOv}
                onAnnotationsChange={setAnnotationsOv}
              />
            ),
          },
        ]
      : []),
    ...(canOverride('schedule')
      ? [
          {
            id: 'schedule' as const,
            label: t('portal.runtime.schedule'),
            content: (
              <ScheduleEditor
                value={scheduleOverride ?? template?.schedule}
                onChange={setScheduleOverride}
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
    ...runtimeSections(workspaceTabs, t('portal.advancedModeHint'), t),
  ];
  const sectioned = Boolean(template) && sections.length > 0;

  return (
    <>
      <Dialog
        title={t('portal.newWorkspace')}
        onClose={onClose}
        onSubmit={onSubmit}
        maxWidth="max-w-3xl"
        // Only once there is a navigation to fill it: a fixed-height
        // frame around three fields is mostly empty.
        tall={sectioned}
        footer={
          <DialogActions
            error={create.error?.message}
            onCancel={onClose}
            label={t('app.create')}
            disabled={create.isPending || volumeUnchecked}
          />
        }
      >
        {/* The picker below renders empty when these queries fail — say so
            instead of showing a template list that will never arrive. */}
        {(templates.isError || catalog.isError || quota.isError) && (
          <p className="text-sm text-danger">{t('app.error')}</p>
        )}
        {chosenVolume && !template && (
          <p className="text-sm text-muted">
            {t('volumes.reuseHint', { name: chosenVolume.name })}
          </p>
        )}
        <div>
          <span className="text-sm text-muted">{t('portal.template')}</span>
          <div className="mt-1">
            <ImagePicker
              label={t('portal.template')}
              placeholder={t('portal.templatePlaceholder')}
              value={templateRef}
              onChange={selectTemplate}
              options={creatable.map((tpl) => ({
                id: tpl.name,
                icon: templateIcon(tpl, catalog.data?.data),
                os: tpl.os,
                title: tpl.displayName,
                subtitle: `${tpl.os}${
                  tpl.protocols?.length ? ` · ${tpl.protocols.map((p) => p.name).join('/')}` : ''
                }`,
                description: tpl.description,
              }))}
            />
          </div>
          {templates.isSuccess && catalog.isSuccess && creatable.length === 0 && (
            <p className="mt-1 text-sm text-muted">{t('portal.noTemplates')}</p>
          )}
        </div>
        <label className="block">
          <span className="text-sm text-muted">{t('portal.displayName')}</span>
          <input
            className="field mt-1"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </label>
        {/* Resolved server-side: what the precedence chain (template >
            global > built-in) actually yields for THIS user — never
            computed by the UI. */}
        {template && nsPreview.data?.data.namespace && (
          <p className="text-xs text-muted">
            {t('portal.namespacePreview')}{' '}
            <span className="font-mono text-ink">{nsPreview.data.data.namespace}</span>
          </p>
        )}
        {/* Never a silent new home for someone who picked a volume to reuse. */}
        {chosenVolume && !homeVolume && (
          <p role="status" className="rounded-control bg-wait-bg px-3 py-2 text-sm text-wait-fg">
            {t('volumes.reuseRefused', { name: chosenVolume.name })}
          </p>
        )}
        {/* Reattach a retained volume as the home of this workspace. */}
        {template && persistentHome && attachableVolumes.length > 0 && (
          <label className="block">
            <span className="text-sm text-muted">{t('volumes.attachExisting')}</span>
            <select
              className="field mt-1"
              value={homeVolume}
              onChange={(e) =>
                setChosenVolume(attachableVolumes.find((v) => v.name === e.target.value))
              }
            >
              <option value="">{t('volumes.attachNone')}</option>
              {attachableVolumes.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} — {v.size}
                  {v.originWorkspace ? ` (${v.originWorkspace})` : ''}
                </option>
              ))}
            </select>
            <span className="text-xs text-muted">{t('volumes.attachHint')}</span>
          </label>
        )}

        {template && !canOverride('resources') && (
          // No "resources" right: the sizing is the template's and the
          // payload OMITS spec.resources entirely — sending it (even with
          // identical values) counts as an override and the webhook
          // rejects it. Display only.
          <p className="text-sm text-muted">
            {t('portal.fixedSizing', {
              cpu: displayCpu(tplSizing.cpu ? parseCpu(tplSizing.cpu) : cpuValue),
              memory: displayMemory(tplSizing.memory ? parseMemory(tplSizing.memory) : memValue),
            })}
          </p>
        )}
        {/* Grows with its content so the dialog body is the only scroll:
            below the template fields the panel got too short to use. */}
        {sectioned && (
          <div className="contents [&>[data-sidenav]]:flex-[1_0_auto]">
            <TabbedPanels tabs={sections} />
          </div>
        )}
      </Dialog>
      {/* Sibling, never a child: the base Dialog is a <form> and forms
          cannot nest. */}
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
              const sibling = runningWorkspaces.find((ws) => ws.id === choice.pauseId);
              if (
                sibling?.homeDeletionPending &&
                !window.confirm(t('portal.drift.homeDeletionPauseConfirm'))
              )
                return;
              // Chain: pause the chosen sibling, wait for its slot, then
              // create. A lost race (another tab grabbed the slot) surfaces
              // as the usual server denial in the create dialog footer.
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
    </>
  );
}
