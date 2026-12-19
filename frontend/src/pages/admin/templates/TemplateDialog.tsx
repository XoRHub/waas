import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { stringify as yamlStringify } from 'yaml';
import {
  useOverrideFields,
  usePlaceholders,
  useProtocolMeta,
  useAdminImages,
  useSaveTemplate,
  useSelkiesSettings,
  type TemplateInput,
  type TemplateProtocolInput,
} from '@/hooks/useApi';
import { Dialog } from '@/components/Dialog';
import { TabbedPanels } from '@/components/TabbedPanels';
import { parseYaml } from '@/components/YamlEditor';
import type { DeploymentRecommendation, RecommendedEnvVar } from '@/types';
import { EnvFieldset } from './EnvFieldset';
import { HomeVolumeFieldset } from './HomeVolumeFieldset';
import { IdentityFields, IdentityHeader } from './IdentityFields';
import { KasmVNCConfigFieldset } from './KasmVNCConfigFieldset';
import { SelkiesConfigFieldset, validateSelkiesConfig } from './SelkiesConfigFieldset';
import { OverridesFieldset } from './OverridesFieldset';
import { PlacementFieldset } from './PlacementFieldset';
import { ProtocolsFieldset } from './ProtocolsFieldset';
import { ResourcesFieldset } from './ResourcesFieldset';
import { ScheduleFieldset } from './ScheduleFieldset';
import { WorkloadSection } from './WorkloadSection';
import { validateWorkload } from './validate';

export const DEFAULT_PORTS: Record<string, number> = {
  vnc: 5901,
  rdp: 3389,
  kasmvnc: 6901,
};

/** kasmweb images expect their home here, not at the platform default. */
const KASM_HOME = '/home/kasm-user';

/**
 * The OS-bound protocol rule of in-cluster templates, as the admission
 * webhook enforces it: a linux template serves vnc or kasmvnc, a
 * windows (KubeVirt VM) template rdp. ssh is not an in-cluster protocol
 * at all — the registry (/meta/protocols) still lists ssh and rdp for
 * REMOTE workspaces, which is why the editor cannot offer the registry
 * as-is. The editor only MIRRORS the rule so the admin is not offered
 * an entry admission would reject; the webhook stays the gate.
 */
const OS_PROTOCOLS: Record<string, string[]> = {
  linux: ['vnc', 'kasmvnc'],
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
}: {
  isNew: boolean;
  initial: TemplateInput;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const save = useSaveTemplate();
  const meta = useProtocolMeta();
  const catalog = useAdminImages();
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
  // Controlled sections so the submit path can JUMP to the workload
  // editor when its YAML fails to parse — an error in a hidden tab
  // would otherwise block the save invisibly.
  const [section, setSection] = useState('general');
  const [workspaceTab, setWorkspaceTab] = useState('resources');
  // ● on the tabs where a catalog prefill landed content out of sight
  // (workload YAML, env rows/suggestions) — cleared once the tab is
  // visited. The clearing lives in the navigation handlers (not an
  // effect): every path to a tab goes through selectSection or
  // selectWorkspaceTab.
  const [touched, setTouched] = useState({ workload: false, environment: false });
  const markTouched = (key: keyof typeof touched) =>
    setTouched((prev) => ({ ...prev, [key]: true }));
  const clearTouched = (id: string) =>
    setTouched((prev) =>
      id in prev && prev[id as keyof typeof prev] ? { ...prev, [id]: false } : prev,
    );
  const selectSection = (id: string) => {
    setSection(id);
    if (id === 'workspace') clearTouched(workspaceTab);
  };
  const selectWorkspaceTab = (id: string) => {
    setWorkspaceTab(id);
    clearTouched(id);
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

  const set = (patch: Partial<TemplateInput>) => setInput((prev) => ({ ...prev, ...patch }));
  // Adding kasmvnc pre-fills the kasmweb home, only while still empty.
  const kasmHomeDefault = (names: string[]): Partial<TemplateInput> =>
    names.includes('kasmvnc') && !input.homeMountPath ? { homeMountPath: KASM_HOME } : {};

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

  // Explicit "apply catalog recommendation" action (CatalogImageField's
  // button) — never triggered by selecting an image. Unlike a silent
  // auto-fill, an explicit click overwriting existing YAML is not a
  // surprise, so podSecurityContext/securityContext/volumes are set
  // unconditionally; env is merged by name so an already-configured
  // var is never clobbered (see EnvFieldset/mergeEnv doctrine).
  // Protocol-aware: on a template with no protocols yet, the image's
  // supported protocols are added first (cut down to the OS-bound rule,
  // like the "+" menu — an image approved for rdp still gets vnc only
  // on a linux template); env hints are then filtered to the protocols
  // the template actually uses.
  const applyRecommendation = (recommended: DeploymentRecommendation, imageProtocols: string[]) => {
    const { value } = parseYaml(workloadText);
    const base = (
      value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    ) as Record<string, unknown>;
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

    let nextProtocols = protocols;
    const usable = imageProtocols.filter((p) => p !== 'selkies' && osProtocols.includes(p));
    if (protocols.length === 0 && usable.length > 0) {
      // kasmvnc exclusivity (webhook-enforced): a mixed supported list
      // keeps only the guacd protocols; kasmvnc-only adds kasmvnc.
      const guacd = usable.filter((p) => p !== 'kasmvnc');
      const names = [...new Set(guacd.length > 0 ? guacd : usable)];
      nextProtocols = names.map((name, i) => ({
        name,
        port: DEFAULT_PORTS[name] ?? 0,
        default: i === 0,
      }));
      setActiveProto(names[0]);
    }
    const targetSet = new Set(nextProtocols.map((p) => p.name));

    // A hint is relevant when protocol-unscoped or intersecting the
    // target protocols (none at all ⇒ everything applies). Relevance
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
    set({
      ...(nextProtocols !== protocols
        ? { protocols: nextProtocols, ...kasmHomeDefault(nextProtocols.map((p) => p.name)) }
        : {}),
      ...(additions.length > 0 ? { env: [...(input.env ?? []), ...additions] } : {}),
    });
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
    const { value, issues } = parseYaml(workloadText);
    // Never rewrite YAML the admin has left unparseable.
    if (issues.length > 0) return;
    const base = (
      value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    ) as Record<string, unknown>;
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
  const selkies = useSelkiesSettings(protocols.some((p) => p.name === 'selkies'));
  const [selkiesError, setSelkiesError] = useState('');
  const [activeProto, setActiveProto] = useState(protocols[0]?.name ?? '');
  const patchActive = (patch: Partial<TemplateProtocolInput>) => {
    set({ protocols: protocols.map((p) => (p.name === activeProto ? { ...p, ...patch } : p)) });
  };
  // OS-bound protocol rule (OS_PROTOCOLS): an unknown OS offers nothing,
  // fail-closed like the webhook.
  const selkiesMeta = meta.data?.data.find((p) => p.name === 'selkies' && p.managedOnly);
  const allowSelkies = input.os === 'linux' && !!selkiesMeta;
  const osProtocols = [...(OS_PROTOCOLS[input.os] ?? []), ...(allowSelkies ? ['selkies'] : [])];
  const { value: editedWorkload } = parseYaml(workloadText);
  const usesBarePod =
    !!editedWorkload &&
    typeof editedWorkload === 'object' &&
    'kind' in editedWorkload &&
    editedWorkload.kind === 'Pod';
  const imageWithSelkies = catalog.data?.data.some(
    (image) =>
      image.enabled &&
      !image.registry &&
      image.image === input.image &&
      image.protocols?.includes('selkies') &&
      image.protocols?.includes('vnc'),
  );
  // Configured protocols the OS rule rejects — reached by flipping the
  // OS of a template with protocols in place, or by editing a template
  // saved before the rule existed. Kept in place and NAMED in the
  // fieldset: a silent drop would lose the admin's params/userParams,
  // a silent keep would only surface as a save error.
  const osRejected = protocols.filter((p) => !osProtocols.includes(p.name)).map((p) => p.name);

  const availableProtocols = (meta.data?.data ?? []).map((m) => m.name);
  // A template declares each protocol at most once (webhook-enforced):
  // the shared "+" menu offers only the registry protocols not
  // configured yet — the admin picks explicitly which one to add. The
  // registry serves remote workspaces too, so the menu is further cut
  // down to the OS-bound protocol rule (osProtocols above).
  // kasmvnc is exclusive (it bypasses guacd; the webhook rejects any
  // combination with vnc): once present nothing else is addable, and
  // it is only offered while the protocol list is empty.
  const unusedProtocols = availableProtocols.filter((p) => {
    if (!osProtocols.includes(p)) return false;
    if (protocols.some((x) => x.name === p)) return false;
    if (protocols.some((x) => x.name === 'kasmvnc')) return false;
    if (p === 'kasmvnc' && protocols.length > 0) return false;
    if (
      p === 'selkies' &&
      (!imageWithSelkies || !usesBarePod || protocols.length !== 1 || protocols[0].name !== 'vnc')
    )
      return false;
    return true;
  });
  const addProtocol = (name: string) => {
    set({
      protocols: [
        ...protocols,
        {
          name,
          port:
            meta.data?.data.find((item) => item.name === name)?.defaultPort ??
            DEFAULT_PORTS[name] ??
            0,
          default: protocols.length === 0,
        },
      ],
      ...kasmHomeDefault([name]),
    });
    setActiveProto(name);
  };
  const removeProtocol = (name: string) => {
    const next = protocols.filter((p) => p.name !== name);
    // Keep exactly one default among the survivors.
    if (next.length > 0 && !next.some((p) => p.default)) next[0] = { ...next[0], default: true };
    // kasmvncConfig only means something to a kasmvnc endpoint (the
    // server rejects the leftover) and its editor is hidden without
    // one: a stale value would block the save invisibly.
    set({
      protocols: next,
      ...(name === 'kasmvnc' ? { kasmvncConfig: '' } : {}),
      ...(name === 'selkies' ? { selkiesConfig: '' } : {}),
    });
    setActiveProto(next[0]?.name ?? '');
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (input.selkiesConfig?.trim()) {
      const parsed = parseYaml(input.selkiesConfig, (value) =>
        validateSelkiesConfig(value, selkies.data?.data ?? []),
      );
      if (parsed.issues.length || !selkies.data?.data) {
        setSelkiesError(
          parsed.issues[0]?.message ?? t('admin.templatesPage.selkiesConfigUnavailable'),
        );
        setSection('protocols');
        return;
      }
    }
    setSelkiesError('');
    let workload: Record<string, unknown> | undefined;
    if (workloadText.trim() !== '') {
      const { value, issues } = parseYaml(workloadText, validateWorkload);
      if (issues.length > 0 || value === undefined) {
        setWorkloadError(t('admin.templatesPage.workloadInvalid'));
        // Jump to the failing editor: an error left in a hidden panel
        // would block the save invisibly.
        setSection('workspace');
        selectWorkspaceTab('workload');
        return;
      }
      workload = value as Record<string, unknown>;
    }
    setWorkloadError('');
    save.mutate({ isNew, input: { ...input, workload } }, { onSuccess: onClose });
  };

  return (
    <Dialog
      title={
        isNew ? t('admin.templatesPage.new') : t('admin.templatesPage.edit', { name: input.name })
      }
      onClose={onClose}
      onSubmit={onSubmit}
      maxWidth="max-w-2xl"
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
            content: (
              <IdentityFields
                input={input}
                onPatch={set}
                onApplyRecommendation={applyRecommendation}
                onArchitectures={applyArchitectures}
                onIdentity={prefillIdentity}
              />
            ),
          },
          {
            id: 'protocols',
            label: t('admin.templatesPage.protocols'),
            content: (
              <>
                <ProtocolsFieldset
                  protocols={protocols}
                  meta={meta.data?.data}
                  active={activeProto}
                  onSelect={setActiveProto}
                  os={input.os}
                  osRejected={osRejected}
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
                {/* Gated on the whole protocol list, not the active tab
                    — same guard the webhook enforces ("kasmvncConfig
                    requires a kasmvnc protocol entry"). */}
                {protocols.some((p) => p.name === 'selkies') && (
                  <SelkiesConfigFieldset
                    value={input.selkiesConfig ?? ''}
                    onChange={(text) => {
                      set({ selkiesConfig: text });
                      setSelkiesError('');
                    }}
                    options={selkies.data?.data ?? []}
                    supported={protocols.length === 1}
                    error={selkiesError}
                  />
                )}
                {protocols.some((p) => p.name === 'kasmvnc') && (
                  <KasmVNCConfigFieldset
                    value={input.kasmvncConfig ?? ''}
                    onChange={(text) => set({ kasmvncConfig: text })}
                    image={input.image}
                  />
                )}
              </>
            ),
          },
          {
            id: 'workspace',
            label: t('admin.templatesPage.tabWorkspace'),
            badge: touched.workload || touched.environment ? badge : undefined,
            content: (
              <TabbedPanels
                active={workspaceTab}
                onSelect={selectWorkspaceTab}
                tabs={[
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
                    id: 'environment',
                    label: t('admin.templatesPage.env'),
                    badge: prefillBadge('environment'),
                    content: (
                      <EnvFieldset
                        env={input.env}
                        onChange={(env) => set({ env })}
                        suggestions={envSuggestions.filter((s) => !s.adopted)}
                        onAdopt={adoptSuggestion}
                        valuePlaceholders={Object.fromEntries(
                          envSuggestions
                            .filter((s) => s.description)
                            .map((s) => [s.name, s.description!]),
                        )}
                      />
                    ),
                  },
                  {
                    id: 'overrides',
                    label: t('admin.templatesPage.overrides'),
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
                    content: (
                      <PlacementFieldset
                        placement={input.placement}
                        placeholders={placeholders.data?.data ?? []}
                        onChange={(placement) => set({ placement })}
                      />
                    ),
                  },
                  {
                    id: 'homeVolume',
                    label: t('admin.templatesPage.homeVolume'),
                    content: (
                      <HomeVolumeFieldset
                        homeVolume={input.homeVolume}
                        onChange={(homeVolume) => set({ homeVolume })}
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
                    id: 'workload',
                    label: t('admin.templatesPage.workload'),
                    badge: prefillBadge('workload'),
                    content: (
                      <WorkloadSection
                        text={workloadText}
                        onChange={setWorkloadText}
                        error={workloadError}
                      />
                    ),
                  },
                ]}
              />
            ),
          },
        ]}
      />
    </Dialog>
  );
}
