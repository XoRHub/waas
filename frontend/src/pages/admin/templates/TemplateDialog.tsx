import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { stringify as yamlStringify } from 'yaml';
import {
  useOverrideFields,
  usePlaceholders,
  useProtocolMeta,
  useSaveTemplate,
  type TemplateInput,
  type TemplateProtocolInput,
} from '@/hooks/useApi';
import { Dialog } from '@/components/Dialog';
import { TabbedPanels } from '@/components/TabbedPanels';
import { parseYaml } from '@/components/YamlEditor';
import { defaultPort, protocolMetaOf } from '@/lib/viewers/registry';
import { useErrorToastStore } from '@/stores/errorToastStore';
import type {
  DeploymentRecommendation,
  PersistentVolumeClaimSpec,
  RecommendedEnvVar,
} from '@/types';
import { AgentFieldset } from './AgentFieldset';
import { EnvFieldset } from './EnvFieldset';
import { setHomeVolumeKey } from './homeVolume';
import { HomeVolumeFieldset } from './HomeVolumeFieldset';
import { IdentityFields, IdentityHeader } from './IdentityFields';
import { ImageProfileFieldset } from './ImageProfileFieldset';
import { KasmVNCConfigFieldset } from './KasmVNCConfigFieldset';
import { SelkiesSettingsFieldset } from './SelkiesSettingsFieldset';
import { OverridesFieldset } from './OverridesFieldset';
import { PlacementFieldset } from './PlacementFieldset';
import { ProtocolsFieldset } from './ProtocolsFieldset';
import { ResourcesFieldset } from './ResourcesFieldset';
import { ScheduleFieldset } from './ScheduleFieldset';
import { SidecarsFieldset } from './SidecarsFieldset';
import { WorkloadSection } from './WorkloadSection';
import { parseWorkload, readRows } from './sidecars';
import { validateClaimSpec, validateWorkload } from './validate';

/**
 * What the editor offers per template OS: an explicit editor choice,
 * narrower than the served `inClusterOs` the admission webhook enforces.
 * The webhook also admits vnc on windows (KubeVirt VM), but that path is
 * unproven, so the editor does not offer it. It may offer less than the
 * registry, never more (pinned by a test); the webhook stays the gate.
 */
export const OS_PROTOCOLS: Record<string, string[]> = {
  linux: ['vnc', 'kasmvnc', 'selkies'],
  windows: ['rdp'],
};

/**
 * The template create/edit form. This component owns the SINGLE source
 * of truth (input/workloadText/activeProto and the protocol-list
 * invariants) plus the submit flow; each section below renders one
 * facet and reports edits through callbacks — no section keeps state.
 */
export function TemplateDialog({
  isNew,
  initial,
  onClose,
  onSaved,
}: {
  isNew: boolean;
  initial: TemplateInput;
  onClose: () => void;
  /** Called on a successful save with the server's warnings (may be empty). */
  onSaved?: (warnings: string[]) => void;
}) {
  const { t } = useTranslation();
  const save = useSaveTemplate();
  const meta = useProtocolMeta();
  const metaData = meta.data?.data;
  // A pre-lot-4 body the browser still caches has no `exclusive`.
  const exclusive = (name: string) => protocolMetaOf(metaData, name)?.exclusive ?? false;
  const placeholders = usePlaceholders();
  // The overridable fields come from the server registry (single source
  // shared with the policy editor and the enforcement) — this page holds
  // no local copy of the list.
  const overrideFields = useOverrideFields();
  const [input, setInput] = useState(initial);
  // Workload edited as YAML (converted transparently: the API/CR still
  // stores the structured value).
  const [workloadText, setWorkloadText] = useState(
    initial.workload ? yamlStringify(initial.workload) : '',
  );
  const [workloadError, setWorkloadError] = useState('');
  // The Sidecars tab reads and rewrites this same text: no second copy
  // of the containers to keep in step with the YAML.
  const parsedWorkload = useMemo(() => parseWorkload(workloadText), [workloadText]);
  // Controlled section so the submit path can JUMP to the workload
  // editor when its YAML fails to parse — an error in a hidden panel
  // would otherwise block the save invisibly.
  const [section, setSection] = useState('general');
  // ● on the entries where a catalog prefill landed content out of
  // sight (workload YAML, env rows/suggestions) — cleared once the
  // entry is visited. The clearing lives in the navigation handler (not
  // an effect): every path to a section goes through selectSection.
  const [touched, setTouched] = useState({ workload: false, environment: false });
  const markTouched = (key: keyof typeof touched) =>
    setTouched((prev) => ({ ...prev, [key]: true }));
  const selectSection = (id: string) => {
    setSection(id);
    setTouched((prev) =>
      id in prev && prev[id as keyof typeof prev] ? { ...prev, [id]: false } : prev,
    );
  };
  const badge = (
    <span
      className="text-[10px] text-blue-600 dark:text-blue-400"
      title={t('admin.templatesPage.prefillBadge')}
    >
      ●
    </span>
  );
  const prefillBadge = (key: keyof typeof touched) => (touched[key] ? badge : undefined);

  // Home PVC spec as YAML. Unlike the workload, `input` holds the value
  // (the General tab edits its size and class): the typed text only stands
  // while the spec is still the one it was parsed into, so typing is never
  // reformatted and an edit made elsewhere re-renders the text.
  const claimSpec = input.homeVolume?.volumeClaimTemplate?.spec;
  const [specDraft, setSpecDraft] = useState<{ text: string; spec?: PersistentVolumeClaimSpec }>();
  const [specError, setSpecError] = useState('');
  const specText =
    specDraft && specDraft.spec === claimSpec
      ? specDraft.text
      : claimSpec
        ? yamlStringify(claimSpec)
        : '';
  const specInvalid = parseYaml(specText, validateClaimSpec).issues.length > 0;

  const set = (patch: Partial<TemplateInput>) => {
    // Dropping persistence drops the typed text with its tab.
    if (patch.homeVolume?.enabled === false) setSpecDraft(undefined);
    setInput((prev) => ({ ...prev, ...patch }));
  };

  const editSpecText = (text: string) => {
    const { value, issues } = parseYaml(text, validateClaimSpec);
    // Unparseable text leaves the spec as it was.
    if (issues.length > 0) {
      setSpecDraft({ text, spec: claimSpec });
      return;
    }
    const spec = (value ?? undefined) as PersistentVolumeClaimSpec | undefined;
    setSpecDraft({ text, spec });
    set({
      homeVolume: setHomeVolumeKey(input.homeVolume, ['volumeClaimTemplate', 'spec'], spec),
    });
  };

  // Env hints the catalog recommends WITHOUT a default: offered as
  // greyed suggestions in EnvFieldset instead of real env rows, so an
  // empty var never supersedes the operator's own injection — the
  // admin adopts one explicitly (adoptSuggestion). Transient UI state:
  // never persisted, gone on dialog reopen.
  const [envSuggestions, setEnvSuggestions] = useState<
    { name: string; description?: string; adopted: boolean }[]
  >([]);
  const adoptSuggestion = (name: string) => {
    setEnvSuggestions((prev) => prev.map((s) => (s.name === name ? { ...s, adopted: true } : s)));
    set({ env: [...(input.env ?? []), { name, value: '' }] });
  };

  // Protocol prefill, on picking a catalog image (new templates only: a
  // pick never writes the protocols of a saved one) and on applying its
  // recommendation: ONLY a template with no protocol yet gets the
  // image's supported ones (cut down to the OS-bound rule, like the "+"
  // menu — an image approved for rdp still gets vnc only on a linux
  // template); a list the admin already has is never touched. Returns
  // the protocols the template ends up with.
  const fillProtocols = (imageProtocols: string[]) => {
    // Only protocols the registry serves (like the "+" menu): without the
    // metadata, nothing is added rather than an entry with no port.
    const usable = imageProtocols.filter(
      (p) => osProtocols.includes(p) && protocolMetaOf(metaData, p),
    );
    if (protocols.length > 0 || usable.length === 0) return protocols;
    // Exclusivity (webhook-enforced): a mixed supported list keeps the
    // shareable protocols; an exclusive-only one adds its first.
    const shared = usable.filter((p) => !exclusive(p));
    const names = [...new Set(shared.length > 0 ? shared : usable.slice(0, 1))];
    const next = names.map((name, i) => ({
      name,
      port: defaultPort(metaData, name, { remote: false }),
      default: i === 0,
    }));
    setActiveProto(names[0]);
    set({ protocols: next });
    return next;
  };

  // The workload YAML as the mapping the prefills below write into: {} for
  // an empty text, undefined for what they must never rewrite — YAML left
  // unparseable, or a list or scalar where the mapping belongs.
  const workloadMapping = (): Record<string, unknown> | undefined => {
    const { value, issues } = parseYaml(workloadText);
    if (issues.length > 0) return undefined;
    if (value == null) return {};
    return typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  };

  // Explicit "apply catalog recommendation" action (CatalogImageField's
  // button) — never triggered by selecting an image. Unlike a silent
  // auto-fill, an explicit click overwriting existing YAML is not a
  // surprise, so podSecurityContext/securityContext/volumes are set
  // unconditionally; env is merged by name so an already-configured
  // var is never clobbered (see EnvFieldset/mergeEnv doctrine).
  // Protocol-aware: a template still without protocols gets the image's
  // first (fillProtocols); env hints are then filtered to the protocols
  // the template actually uses.
  const applyRecommendation = (recommended: DeploymentRecommendation, imageProtocols: string[]) => {
    const base = workloadMapping();
    // Say why nothing happens.
    if (!base) {
      useErrorToastStore.getState().show(t('admin.templatesPage.recommendationInvalidYaml'));
      return;
    }
    const next: Record<string, unknown> = { ...base };
    if (recommended.podSecurityContext) next.podSecurityContext = recommended.podSecurityContext;
    if (recommended.securityContext) next.securityContext = recommended.securityContext;
    if (recommended.volumes?.length) {
      // RecommendedVolume (name/mountPath/readOnly) expands to the
      // corev1.Volume/VolumeMount pair the workload actually needs —
      // always a plain emptyDir (see shared/catalog.RecommendedVolume).
      next.volumes = recommended.volumes.map((v) => ({ name: v.name, emptyDir: {} }));
      next.volumeMounts = recommended.volumes.map((v) => ({
        name: v.name,
        mountPath: v.mountPath,
        readOnly: v.readOnly,
      }));
    }
    setWorkloadText(yamlStringify(next));
    markTouched('workload');

    const nextProtocols = fillProtocols(imageProtocols);
    // Nothing added (metadata absent or failed): the protocols the editor
    // offers for the OS stand in, so an rdp hint never lands on linux.
    const targetSet = new Set(
      nextProtocols.length > 0 ? nextProtocols.map((p) => p.name) : osProtocols,
    );

    // A hint is relevant when protocol-unscoped or intersecting the
    // target protocols (none at all, unknown OS ⇒ everything applies). Relevance
    // then closes over `requires`: a required sibling is pulled in
    // regardless of its own protocols.
    const hints = recommended.env ?? [];
    const byName = new Map(hints.map((h) => [h.name, h]));
    const applied = new Map<string, RecommendedEnvVar>();
    const queue = hints.filter(
      (h) =>
        !h.protocols?.length || targetSet.size === 0 || h.protocols.some((p) => targetSet.has(p)),
    );
    while (queue.length > 0) {
      const hint = queue.shift()!;
      if (applied.has(hint.name)) continue;
      applied.set(hint.name, hint);
      for (const req of hint.requires ?? []) {
        const sibling = byName.get(req);
        if (sibling) queue.push(sibling);
      }
    }

    const existingNames = new Set((input.env ?? []).map((e) => e.name));
    const additions = [...applied.values()]
      .filter((h) => h.default != null && !existingNames.has(h.name))
      .map((h) => ({ name: h.name, value: h.default! }));
    const suggested = [...applied.values()]
      .filter((h) => h.default == null && !existingNames.has(h.name))
      .map((h) => ({ name: h.name, description: h.description, adopted: false }));
    if (additions.length > 0) set({ env: [...(input.env ?? []), ...additions] });
    // Re-deriving drops stale non-adopted suggestions; adopted ones
    // stay recorded so their description keeps feeding the value
    // placeholder of the row they became.
    setEnvSuggestions((prev) => [
      ...prev.filter((s) => s.adopted),
      ...suggested.filter((s) => !prev.some((p) => p.adopted && p.name === s.name)),
    ]);
    if (additions.length > 0 || suggested.length > 0) markTouched('environment');
  };

  // Identity prefill on catalog selection: the discovered entry's
  // displayName/description land in the template's matching fields,
  // but ONLY where those are still empty — a value the admin already
  // typed is never overwritten (each field decided independently).
  // Non-destructive by design, unlike the explicit apply-recommendation
  // button above; no ● badge either — the target fields sit on the
  // same screen as the picker.
  const prefillIdentity = (displayName: string, description: string) => {
    const patch: Partial<TemplateInput> = {};
    if (displayName && input.displayName.trim() === '') patch.displayName = displayName;
    if (description && (input.description ?? '').trim() === '') patch.description = description;
    if (Object.keys(patch).length > 0) set(patch);
  };

  /** The standard architecture scheduling label (kubernetes.io/arch). */
  const ARCH_LABEL = 'kubernetes.io/arch';
  // Arch prefill on catalog selection: exactly one published
  // architecture stamps the standard label into the workload's
  // nodeSelector; a multi-arch (or unknown) pick removes a stale
  // ARCH_LABEL instead — other nodeSelector keys are never touched.
  // Narrow, deliberate exception to the no-silent-autofill doctrine
  // above: the picker click is itself the explicit action, and only
  // this single platform-derived key is ever written. (The operator
  // already constrains scheduling from the ENTRY-level architectures
  // via node affinity; this makes the per-image constraint visible and
  // editable on the template.)
  const applyArchitectures = (archs: string[]) => {
    const base = workloadMapping();
    if (!base) return;
    const rawSel = base.nodeSelector;
    const sel = {
      ...((rawSel && typeof rawSel === 'object' && !Array.isArray(rawSel) ? rawSel : {}) as Record<
        string,
        unknown
      >),
    };
    if (archs.length === 1) {
      if (sel[ARCH_LABEL] === archs[0]) return;
      sel[ARCH_LABEL] = archs[0];
    } else {
      if (!(ARCH_LABEL in sel)) return;
      delete sel[ARCH_LABEL];
    }
    const next = { ...base };
    if (Object.keys(sel).length > 0) next.nodeSelector = sel;
    else delete next.nodeSelector;
    setWorkloadText(Object.keys(next).length > 0 ? yamlStringify(next) : '');
    markTouched('workload');
  };
  const protocols = input.protocols ?? [];
  const [activeProto, setActiveProto] = useState(protocols[0]?.name ?? '');
  const activeEntry = protocols.find((p) => p.name === activeProto);
  const patchActive = (patch: Partial<TemplateProtocolInput>) => {
    set({ protocols: protocols.map((p) => (p.name === activeProto ? { ...p, ...patch } : p)) });
  };
  // OS-bound protocol rule (OS_PROTOCOLS): an unknown OS offers nothing,
  // fail-closed like the webhook.
  const osProtocols = OS_PROTOCOLS[input.os] ?? [];
  // Configured protocols the OS rule rejects — reached by flipping the
  // OS of a template with protocols in place, or by editing a template
  // saved before the rule existed. Kept in place and NAMED in the
  // fieldset: a silent drop would lose the admin's params/userParams,
  // a silent keep would only surface as a save error.
  const osRejected = protocols.filter((p) => !osProtocols.includes(p.name)).map((p) => p.name);

  const availableProtocols = (metaData ?? []).map((m) => m.name);
  // A template declares each protocol at most once (webhook-enforced):
  // the shared "+" menu offers only the registry protocols not
  // configured yet — the admin picks explicitly which one to add. The
  // registry serves remote workspaces too, so the menu is further cut
  // down to the OS-bound protocol rule (osProtocols above).
  // An exclusive protocol (served `exclusive`; the webhook rejects any
  // combination): once present nothing else is addable, and it is only
  // offered while the protocol list is empty.
  const unusedProtocols = availableProtocols.filter((p) => {
    if (!osProtocols.includes(p)) return false;
    if (protocols.some((x) => x.name === p)) return false;
    if (protocols.some((x) => exclusive(x.name))) return false;
    if (exclusive(p) && protocols.length > 0) return false;
    return true;
  });
  const addProtocol = (name: string) => {
    set({
      protocols: [
        ...protocols,
        {
          name,
          port: defaultPort(metaData, name, { remote: false }),
          default: protocols.length === 0,
        },
      ],
    });
    setActiveProto(name);
  };
  const removeProtocol = (name: string) => {
    const next = protocols.filter((p) => p.name !== name);
    // Keep exactly one default among the survivors.
    if (next.length > 0 && !next.some((p) => p.default)) next[0] = { ...next[0], default: true };
    set({ protocols: next });
    setActiveProto(next[0]?.name ?? '');
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // The server refuses a template without a protocol: hold the save
    // and show the Protocols tab, whose empty-state hint says so.
    if (protocols.length === 0) {
      selectSection('protocols');
      return;
    }
    let workload: Record<string, unknown> | undefined;
    if (workloadText.trim() !== '') {
      const { value, issues } = parseYaml(workloadText, validateWorkload);
      if (issues.length > 0 || value === undefined) {
        setWorkloadError(t('admin.templatesPage.workloadInvalid'));
        // Jump to the failing editor: an error left in a hidden panel
        // would block the save invisibly.
        selectSection('workload');
        return;
      }
      workload = value as Record<string, unknown>;
    }
    setWorkloadError('');
    if (specInvalid && input.homeVolume?.enabled !== false) {
      setSpecError(t('admin.templatesPage.homeClaimSpecInvalid'));
      selectSection('homeVolume');
      return;
    }
    setSpecError('');
    save.mutate(
      {
        isNew,
        input: {
          ...input,
          workload,
          // A windows VM takes no waas-agent and the dialog shows no agent
          // block there: one left by a linux edit is not submitted hidden.
          ...(input.os === 'windows' && {
            protocols: protocols.map((p) => ({ ...p, agent: undefined })),
          }),
        },
      },
      {
        onSuccess: (res) => {
          onSaved?.(res.warnings ?? []);
          onClose();
        },
      },
    );
  };

  return (
    <Dialog
      title={
        isNew ? t('admin.templatesPage.new') : t('admin.templatesPage.edit', { name: input.name })
      }
      onClose={onClose}
      onSubmit={onSubmit}
      maxWidth="max-w-4xl"
      tall
      footer={
        <>
          {save.isError && <p className="mr-auto text-sm text-red-600">{save.error.message}</p>}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
          >
            {t('app.cancel')}
          </button>
          <button
            type="submit"
            disabled={save.isPending}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {t('app.save')}
          </button>
        </>
      }
    >
      <IdentityHeader input={input} isNew={isNew} onPatch={set} />

      <TabbedPanels
        active={section}
        onSelect={selectSection}
        tabs={[
          {
            id: 'general',
            label: t('admin.templatesPage.tabGeneral'),
            group: t('tabs.groups.general'),
            content: (
              <IdentityFields
                input={input}
                claimLocked={specInvalid}
                // The operator's default (EffectiveHomeMountPath): the home
                // of the images of a served protocol that has one.
                confirmEphemeral={!isNew && initial.homeVolume?.enabled !== false}
                defaultHome={
                  metaData?.find((m) => m.homeDir && protocols.some((p) => p.name === m.name))
                    ?.homeDir ?? '/home/waas_user'
                }
                onPatch={set}
                onProtocols={isNew ? fillProtocols : undefined}
                onApplyRecommendation={applyRecommendation}
                onArchitectures={applyArchitectures}
                onIdentity={prefillIdentity}
              />
            ),
          },
          {
            id: 'protocols',
            label: t('admin.templatesPage.protocols'),
            group: t('tabs.groups.general'),
            content: (
              <>
                <ProtocolsFieldset
                  protocols={protocols}
                  meta={metaData}
                  active={activeProto}
                  onSelect={setActiveProto}
                  os={input.os}
                  osRejected={osRejected}
                  allowedFields={input.overrides?.allowedFields}
                  addable={unusedProtocols}
                  onAdd={addProtocol}
                  onRemove={removeProtocol}
                  onPatchActive={patchActive}
                  onMakeDefault={() =>
                    set({
                      protocols: protocols.map((p) => ({ ...p, default: p.name === activeProto })),
                    })
                  }
                />
                {/* The active entry's viewer options and config file, as
                    far as its protocol declares them (served optionKeys /
                    configAllowed; the webhook refuses anything else). A
                    cached pre-lot-5 body lacks both: nothing is shown. */}
                {activeEntry &&
                  (protocolMetaOf(metaData, activeEntry.name)?.optionKeys ?? []).map((key) => (
                    <label key={key} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={activeEntry.options?.[key] === 'true'}
                        onChange={(event) =>
                          patchActive({
                            options: {
                              ...activeEntry.options,
                              [key]: event.target.checked ? 'true' : 'false',
                            },
                          })
                        }
                      />
                      {t(`admin.templatesPage.protocolOptions.${activeEntry.name}.${key}`, key)}
                    </label>
                  ))}
                {/* The agent is a sidecar of a linux pod: a windows VM has none. */}
                {activeEntry && input.os !== 'windows' && (
                  <AgentFieldset
                    agent={activeEntry.agent}
                    meta={protocolMetaOf(metaData, activeEntry.name)}
                    onChange={(agent) => patchActive({ agent })}
                  />
                )}
                {activeEntry &&
                  (protocolMetaOf(metaData, activeEntry.name)?.configAllowed ?? false) && (
                    <KasmVNCConfigFieldset
                      value={activeEntry.config ?? ''}
                      onChange={(text) => patchActive({ config: text })}
                      image={input.image}
                      protocol={activeEntry.name}
                    />
                  )}
                {activeEntry?.name === 'selkies' && (
                  <SelkiesSettingsFieldset env={input.env} onChange={(env) => set({ env })} />
                )}
              </>
            ),
          },
          {
            id: 'resources',
            label: t('admin.templatesPage.resources'),
            group: t('tabs.groups.compute'),
            content: (
              <ResourcesFieldset requests={input.requests} limits={input.limits} onPatch={set} />
            ),
          },
          {
            id: 'schedule',
            label: t('admin.templatesPage.tabSchedule'),
            group: t('tabs.groups.compute'),
            content: (
              <ScheduleFieldset value={input.schedule} onChange={(schedule) => set({ schedule })} />
            ),
          },
          {
            id: 'environment',
            label: t('admin.templatesPage.env'),
            group: t('tabs.groups.containers'),
            count: input.env?.length,
            badge: prefillBadge('environment'),
            content: (
              <EnvFieldset
                env={input.env}
                onChange={(env) => set({ env })}
                suggestions={envSuggestions.filter(
                  (s) => !s.adopted && !input.env?.some((e) => e.name === s.name),
                )}
                onAdopt={adoptSuggestion}
                valuePlaceholders={Object.fromEntries(
                  envSuggestions.filter((s) => s.description).map((s) => [s.name, s.description!]),
                )}
              />
            ),
          },
          {
            id: 'sidecars',
            label: t('admin.templatesPage.sidecars'),
            group: t('tabs.groups.containers'),
            count: parsedWorkload ? readRows(parsedWorkload).length : 0,
            content: (
              <SidecarsFieldset
                workload={parsedWorkload}
                windows={input.os === 'windows'}
                onChange={(next) =>
                  setWorkloadText(Object.keys(next).length > 0 ? yamlStringify(next) : '')
                }
              />
            ),
          },
          {
            id: 'workload',
            label: t('admin.templatesPage.workload'),
            group: t('tabs.groups.containers'),
            badge: prefillBadge('workload'),
            content: (
              <WorkloadSection
                text={workloadText}
                onChange={setWorkloadText}
                error={workloadError}
              />
            ),
          },
          {
            id: 'overrides',
            label: t('admin.templatesPage.overrides'),
            group: t('tabs.groups.access'),
            content: (
              <OverridesFieldset
                overrides={input.overrides}
                fields={overrideFields.data?.data ?? []}
                onChange={(overrides) => set({ overrides })}
              />
            ),
          },
          {
            id: 'placement',
            label: t('admin.templatesPage.placement'),
            group: t('tabs.groups.placement'),
            content: (
              <PlacementFieldset
                placement={input.placement}
                placeholders={placeholders.data?.data ?? []}
                onChange={(placement) => set({ placement })}
              />
            ),
          },
          // The claim template: nothing to shape without a persistent home.
          ...(input.homeVolume?.enabled === false
            ? []
            : [
                {
                  id: 'homeVolume',
                  label: t('admin.templatesPage.homeVolumeGroup'),
                  group: t('tabs.groups.placement'),
                  content: (
                    <HomeVolumeFieldset
                      homeVolume={input.homeVolume}
                      onChange={(homeVolume) => set({ homeVolume })}
                      specText={specText}
                      onSpecText={editSpecText}
                      specError={specInvalid ? specError : ''}
                    />
                  ),
                },
              ]),
          {
            id: 'imageProfile',
            label: t('admin.templatesPage.imageProfile'),
            group: t('tabs.groups.placement'),
            content: (
              <ImageProfileFieldset
                imageProfile={input.imageProfile}
                protocols={protocols.flatMap((p) => protocolMetaOf(metaData, p.name) ?? [])}
                onChange={(imageProfile) => set({ imageProfile })}
              />
            ),
          },
        ]}
      />
    </Dialog>
  );
}
