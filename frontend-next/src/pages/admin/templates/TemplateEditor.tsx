import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { stringify as yamlStringify } from 'yaml';
import {
  useAdminImages,
  useOverrideFields,
  usePlaceholders,
  useProtocolMeta,
  useSaveTemplate,
  type TemplateInput,
  type TemplateProtocolInput,
} from '@/hooks/useApi';
import { DialogActions } from '@/components/DialogActions';
import { FormPanel } from '@/components/FormPage';
import { GroupsPicker } from '@/components/GroupsPicker';
import { TabbedPanels } from '@/components/TabbedPanels';
import { parseYaml } from '@/components/YamlEditor';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { addProtocolEntry, makeDefaultProtocol, removeProtocolEntry } from '@/lib/protocolList';
import { showSizing } from '@/lib/quantity';
import { overheadSizing, templateSizing } from '@/lib/sizing';
import { templateIcon } from '@/lib/templates';
import { defaultPort, protocolMetaOf } from '@/lib/viewers/registry';
import { CardPreview } from '@/pages/newWorkspace/SidePanel';
import { useErrorToastStore } from '@/stores/errorToastStore';
import type {
  DeploymentRecommendation,
  PersistentVolumeClaimSpec,
  WorkspaceTemplate,
} from '@/types';
import { agentEnabled } from './AgentFieldset';
import { EnvFieldset } from './EnvFieldset';
import { setHomeVolumeKey } from './homeVolume';
import { HomeVolumeFieldset } from './HomeVolumeFieldset';
import { IdentityFields } from './IdentityFields';
import { ImageProfileFieldset } from './ImageProfileFieldset';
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
import { ProtocolsTab } from './ProtocolsTab';
import { ResourcesFieldset } from './ResourcesFieldset';
import { ScheduleFieldset } from './ScheduleFieldset';
import { SidecarsFieldset } from './SidecarsFieldset';
import { WorkloadSection } from './WorkloadSection';
import { limitsText, parseWorkload, readRows } from './sidecars';
import { validateClaimSpec, validateWorkload } from './validate';

// An env list or a sizing / placement object emptied again says what an
// absent one does.
const EMPTIABLE = ['env', 'requests', 'limits', 'placement'];
const comparable = (input: TemplateInput) =>
  JSON.stringify(input, (key, value: unknown) =>
    EMPTIABLE.includes(key) && value && Object.values(value).every((v) => v === undefined)
      ? undefined
      : value,
  );

/**
 * The template create/edit form, as the panel of its page. This component
 * owns the SINGLE source of truth (input/workloadText/activeProto and the
 * protocol-list invariants) plus the submit flow; each tab below renders
 * facets of it and reports edits through callbacks — no section keeps
 * state. It keeps the template it opened on: what `initial` becomes
 * afterwards (a list read again) never reaches what is being typed.
 */
export function TemplateEditor({
  isNew,
  overhead,
  onClose,
  ...props
}: {
  isNew: boolean;
  initial: TemplateInput;
  /** What runs beside the desktop of the stored template, as the server
   * counted it. */
  overhead?: WorkspaceTemplate['sidecarOverhead'];
  /** The way back to the list: on Cancel, and on a successful save with the
   * server's warnings (may be empty). */
  onClose: (warnings?: string[]) => void;
}) {
  const { t } = useTranslation();
  const [initial] = useState(props.initial);
  const save = useSaveTemplate();
  const images = useAdminImages();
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
  const [openedWorkload] = useState(workloadText);
  const [workloadError, setWorkloadError] = useState('');
  // The Sidecars tab reads and rewrites this same text: no second copy
  // of the containers to keep in step with the YAML.
  const parsedWorkload = useMemo(() => parseWorkload(workloadText), [workloadText]);
  // Controlled tab so the submit path can JUMP to the workload editor
  // when its YAML fails to parse — an error in a hidden panel would
  // otherwise block the save invisibly.
  const [section, setSection] = useState('general');
  // ● where a catalog prefill landed content out of sight (workload
  // YAML, env rows/suggestions): on the Advanced tab until it is opened,
  // then on its sections until it is left. The clearing lives in the
  // navigation handler (not an effect): every path to a tab goes through
  // selectSection.
  const [touched, setTouched] = useState({ workload: false, environment: false });
  const markTouched = (key: keyof typeof touched) =>
    setTouched((prev) => ({ ...prev, [key]: true }));
  const selectSection = (id: string) => {
    if (section === 'advanced' && id !== section) {
      setTouched({ workload: false, environment: false });
    }
    setSection(id);
  };
  // The Advanced tab is long: a failing section of it is brought in sight.
  const [jump, setJump] = useState<{ sub: string }>();
  useEffect(() => {
    if (jump) {
      document.querySelector(`[data-sub="${jump.sub}"]`)?.scrollIntoView?.({ block: 'center' });
    }
  }, [jump]);
  const jumpTo = (sub: string) => {
    selectSection('advanced');
    setJump({ sub });
  };
  const badge = (
    <>
      {/* A real space: the accessible name reads "Advanced ●". */}{' '}
      <span className="text-[10px] text-primary" title={t('admin.templatesPage.prefillBadge')}>
        ●
      </span>
    </>
  );
  /** A section of the Advanced tab, under the line that parts it from the one above. */
  const sub = (key: string, children: ReactNode, prefilled = false) => (
    <div data-sub={key} className="space-y-4 border-t border-line pt-6 first:border-0 first:pt-0">
      {prefilled && (
        <p className="text-xs text-primary">● {t('admin.templatesPage.prefillBadge')}</p>
      )}
      {children}
    </div>
  );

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
  // never persisted, gone when the page is opened again.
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

  // The agent is a sidecar of a linux pod, one whatever the protocols that
  // ask for it. Its limits are those of the first entry that asks: its own,
  // else the served defaults.
  const agents =
    input.os === 'windows'
      ? []
      : protocols.filter((p) => agentEnabled(p.agent, protocolMetaOf(metaData, p.name)));
  const agentLimits = {
    ...protocolMetaOf(metaData, agents[0]?.name ?? '')?.agentDefaults?.resources?.limits,
    ...agents[0]?.agent?.resources?.limits,
  };
  const agentRow = agents.length > 0 && {
    limits:
      agentLimits.cpu || agentLimits.memory
        ? limitsText({ resources: { limits: agentLimits } }, t)
        : undefined,
  };
  // The server counted what is stored: its figure says nothing of
  // containers or protocols edited since.
  const footprint =
    workloadText === openedWorkload &&
    input.os === initial.os &&
    JSON.stringify(protocols) === JSON.stringify(initial.protocols ?? [])
      ? showSizing(overheadSizing(overhead))
      : '';

  // Typing that parses to nothing new still is typing: the workload text
  // and an unreadable claim spec count on their own (a stored spec the
  // admin has not touched does not).
  const changed =
    comparable(input) !== comparable(initial) ||
    workloadText !== openedWorkload ||
    (specDraft !== undefined && specInvalid);
  const guard = useLeaveGuard({
    changed,
    lostOnReload: changed,
    title: t('admin.templatesPage.leaveTitle'),
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // The server refuses a template without a protocol: hold the save
    // and show the Connection tab, whose empty-state hint says so.
    if (protocols.length === 0) {
      selectSection('connection');
      return;
    }
    let workload: Record<string, unknown> | undefined;
    if (workloadText.trim() !== '') {
      const { value, issues } = parseYaml(workloadText, validateWorkload);
      if (issues.length > 0 || value === undefined) {
        setWorkloadError(t('admin.templatesPage.workloadInvalid'));
        // Jump to the failing editor: an error left in a hidden panel
        // would block the save invisibly.
        jumpTo('workload');
        return;
      }
      workload = value as Record<string, unknown>;
    }
    setWorkloadError('');
    if (specInvalid && input.homeVolume?.enabled !== false) {
      setSpecError(t('admin.templatesPage.homeClaimSpecInvalid'));
      jumpTo('homeVolume');
      return;
    }
    setSpecError('');
    save.mutate(
      {
        isNew,
        input: {
          ...input,
          workload,
          // A windows VM takes no waas-agent and the form shows no agent
          // block there: one left by a linux edit is not submitted hidden.
          ...(input.os === 'windows' && {
            protocols: protocols.map((p) => ({ ...p, agent: undefined })),
          }),
        },
      },
      {
        onSuccess: (res) => {
          guard.release();
          onClose(res.warnings ?? []);
        },
      },
    );
  };

  const containers = parsedWorkload ? readRows(parsedWorkload).length : 0;

  return (
    <>
      <FormPanel
        back={t('admin.templates')}
        onBack={() => onClose()}
        title={isNew ? t('admin.templatesPage.new') : input.displayName || input.name}
        onSubmit={onSubmit}
        footer={
          <DialogActions
            error={save.error?.message}
            onCancel={() => onClose()}
            label={t('app.save')}
            // A stored template with nothing changed has nothing to save.
            disabled={save.isPending || (!isNew && !changed)}
          />
        }
      >
        <div className="pb-8">
          <TabbedPanels
            asideFrom="xl"
            active={section}
            onSelect={selectSection}
            aside={
              // Its column width also under the form, and in view beside it.
              <div className="max-w-[236px] xl:sticky xl:top-5 xl:self-start">
                <CardPreview
                  title={t('admin.templatesPage.preview')}
                  label={input.displayName || t('admin.templatesPage.previewLabel')}
                  icon={templateIcon(input, images.data?.data)}
                  os={input.os}
                  name={t('admin.templatesPage.previewName')}
                  description={input.description}
                  size={showSizing(templateSizing(input))}
                  protocol={(protocols.find((p) => p.default) ?? protocols[0])?.name ?? ''}
                />
              </div>
            }
            tabs={[
              {
                id: 'general',
                label: t('admin.templatesPage.tabGeneral'),
                content: (
                  <IdentityFields
                    input={input}
                    isNew={isNew}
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
                id: 'connection',
                label: t('admin.templatesPage.tabConnection'),
                content: (
                  <ProtocolsTab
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
                    image={input.image}
                    env={input.env}
                    onEnv={(env) => set({ env })}
                  />
                ),
              },
              {
                id: 'resources',
                label: t('admin.templatesPage.resources'),
                content: (
                  <ResourcesFieldset
                    requests={input.requests}
                    limits={input.limits}
                    onPatch={set}
                  />
                ),
              },
              {
                id: 'containers',
                label: t('admin.templatesPage.containers'),
                count: containers,
                content: (
                  <SidecarsFieldset
                    workload={parsedWorkload}
                    windows={input.os === 'windows'}
                    agent={agentRow || undefined}
                    footprint={footprint}
                    onChange={(next) =>
                      setWorkloadText(Object.keys(next).length > 0 ? yamlStringify(next) : '')
                    }
                  />
                ),
              },
              {
                id: 'schedule',
                label: t('admin.templatesPage.tabSchedule'),
                content: (
                  <ScheduleFieldset
                    value={input.schedule}
                    onChange={(schedule) => set({ schedule })}
                  />
                ),
              },
              {
                id: 'rights',
                label: t('admin.templatesPage.tabRights'),
                content: (
                  <>
                    <section className="space-y-2">
                      <h2 className="text-[17px] font-bold text-ink">
                        {t('admin.templatesPage.access')}
                      </h2>
                      <GroupsPicker
                        value={input.allowedGroups ?? []}
                        // Empty list = no restriction: leave the key off the payload.
                        onChange={(groups) =>
                          set({ allowedGroups: groups.length > 0 ? groups : undefined })
                        }
                        hint={t('admin.templatesPage.allowedGroupsHint')}
                      />
                    </section>
                    <div className="border-t border-line pt-6">
                      <OverridesFieldset
                        overrides={input.overrides}
                        fields={overrideFields.data?.data ?? []}
                        onChange={(overrides) => set({ overrides })}
                      />
                    </div>
                  </>
                ),
              },
              {
                id: 'advanced',
                label: t('admin.templatesPage.tabAdvanced'),
                badge:
                  section !== 'advanced' && (touched.workload || touched.environment)
                    ? badge
                    : undefined,
                content: (
                  <div className="space-y-6">
                    {sub(
                      'environment',
                      <EnvFieldset
                        env={input.env}
                        onChange={(env) => set({ env })}
                        suggestions={envSuggestions.filter(
                          (s) => !s.adopted && !input.env?.some((e) => e.name === s.name),
                        )}
                        onAdopt={adoptSuggestion}
                        valuePlaceholders={Object.fromEntries(
                          envSuggestions
                            .filter((s) => s.description)
                            .map((s) => [s.name, s.description!]),
                        )}
                      />,
                      touched.environment,
                    )}
                    {sub(
                      'workload',
                      <WorkloadSection
                        text={workloadText}
                        onChange={setWorkloadText}
                        error={workloadError}
                      />,
                      touched.workload,
                    )}
                    {sub(
                      'placement',
                      <PlacementFieldset
                        placement={input.placement}
                        placeholders={placeholders.data?.data ?? []}
                        onChange={(placement) => set({ placement })}
                      />,
                    )}
                    {/* The claim template: nothing to shape without a persistent home. */}
                    {input.homeVolume?.enabled !== false &&
                      sub(
                        'homeVolume',
                        <HomeVolumeFieldset
                          homeVolume={input.homeVolume}
                          onChange={(homeVolume) => set({ homeVolume })}
                          specText={specText}
                          onSpecText={editSpecText}
                          specError={specInvalid ? specError : ''}
                        />,
                      )}
                    {sub(
                      'imageProfile',
                      <ImageProfileFieldset
                        imageProfile={input.imageProfile}
                        protocols={protocols.flatMap((p) => protocolMetaOf(metaData, p.name) ?? [])}
                        onChange={(imageProfile) => set({ imageProfile })}
                      />,
                    )}
                  </div>
                ),
              },
            ]}
          />
        </div>
      </FormPanel>
      {guard.dialog}
    </>
  );
}
