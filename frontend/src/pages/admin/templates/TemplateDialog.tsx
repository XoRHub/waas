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
import { DialogActions } from '@/components/DialogActions';
import { TabbedPanels } from '@/components/TabbedPanels';
import { parseYaml } from '@/components/YamlEditor';
import { addProtocolEntry, makeDefaultProtocol, removeProtocolEntry } from '@/lib/protocolList';
import { defaultPort, protocolMetaOf } from '@/lib/viewers/registry';
import { useErrorToastStore } from '@/stores/errorToastStore';
import type { DeploymentRecommendation, PersistentVolumeClaimSpec } from '@/types';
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
import {
  archPatch,
  identityPatch,
  mergeWorkload,
  OS_PROTOCOLS,
  protocolFill,
  relevantHints,
  workloadMapping,
} from './prefill';
import { ProtocolsFieldset } from './ProtocolsFieldset';
import { ResourcesFieldset } from './ResourcesFieldset';
import { ScheduleFieldset } from './ScheduleFieldset';
import { SidecarsFieldset } from './SidecarsFieldset';
import { WorkloadSection } from './WorkloadSection';
import { parseWorkload, readRows } from './sidecars';
import { validateClaimSpec, validateWorkload } from './validate';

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
  // image's supported ones; a list the admin already has is never
  // touched. Returns the protocols the template ends up with.
  const fillProtocols = (imageProtocols: string[]) => {
    const next = protocols.length === 0 && protocolFill(imageProtocols, osProtocols, metaData);
    if (!next) return protocols;
    setActiveProto(next[0].name);
    set({ protocols: next });
    return next;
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
    const base = workloadMapping(workloadText);
    // Say why nothing happens.
    if (!base) {
      useErrorToastStore.getState().show(t('admin.templatesPage.recommendationInvalidYaml'));
      return;
    }
    setWorkloadText(yamlStringify(mergeWorkload(base, recommended)));
    markTouched('workload');

    const nextProtocols = fillProtocols(imageProtocols);
    // Nothing added (metadata absent or failed): the protocols the editor
    // offers for the OS stand in, so an rdp hint never lands on linux.
    const applied = relevantHints(
      recommended.env ?? [],
      nextProtocols.length > 0 ? nextProtocols.map((p) => p.name) : osProtocols,
    );

    const existingNames = new Set((input.env ?? []).map((e) => e.name));
    const additions = applied
      .filter((h) => h.default != null && !existingNames.has(h.name))
      .map((h) => ({ name: h.name, value: h.default! }));
    const suggested = applied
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

  // Identity prefill on catalog selection: non-destructive, unlike the
  // explicit apply-recommendation button above; no ● badge either — the
  // target fields sit on the same screen as the picker.
  const prefillIdentity = (displayName: string, description: string) => {
    const patch = identityPatch(input, displayName, description);
    if (Object.keys(patch).length > 0) set(patch);
  };

  // Arch prefill on catalog selection. Narrow, deliberate exception to the
  // no-silent-autofill doctrine above: the picker click is itself the
  // explicit action, and only this single platform-derived key is ever
  // written. (The operator already constrains scheduling from the
  // ENTRY-level architectures via node affinity; this makes the per-image
  // constraint visible and editable on the template.)
  const applyArchitectures = (archs: string[]) => {
    const next = archPatch(workloadText, archs);
    if (next === undefined) return;
    setWorkloadText(next);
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
    const port = defaultPort(metaData, name, { remote: false });
    set({ protocols: addProtocolEntry<TemplateProtocolInput>(protocols, { name, port }) });
    setActiveProto(name);
  };
  const removeProtocol = (name: string) => {
    const next = removeProtocolEntry(protocols, name);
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
        <DialogActions
          error={save.error?.message}
          onCancel={onClose}
          label={t('app.save')}
          disabled={save.isPending}
        />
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
                    set({ protocols: makeDefaultProtocol(protocols, activeProto) })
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
