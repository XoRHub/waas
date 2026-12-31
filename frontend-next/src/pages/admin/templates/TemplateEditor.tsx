import {
  Component,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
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
import { ButtonSwitch } from '@/components/ButtonSwitch';
import { DialogActions } from '@/components/DialogActions';
import { FormPanel } from '@/components/FormPage';
import { GroupsPicker } from '@/components/GroupsPicker';
import { ReviewList } from '@/components/ReviewList';
import { RightsPanel } from '@/components/RightsPanel';
import { StepActions } from '@/components/StepActions';
import { Stepper } from '@/components/Stepper';
import { TabbedPanels } from '@/components/TabbedPanels';
import { YamlEditor, parseYaml } from '@/components/YamlEditor';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { useStepParam, useStepTitle } from '@/hooks/useSteps';
import { RIGHT_GROUPS } from '@/lib/overrides';
import { addProtocolEntry, makeDefaultProtocol, removeProtocolEntry } from '@/lib/protocolList';
import { showSizing } from '@/lib/quantity';
import { overheadSizing, templateSizing } from '@/lib/sizing';
import { templateIcon } from '@/lib/templates';
import { defaultPort, protocolLabel, protocolMetaOf } from '@/lib/viewers/registry';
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
import { ExperimentalNotice } from './ProtocolsFieldset';
import { ProtocolsTab } from './ProtocolsTab';
import { ResourcesFieldset } from './ResourcesFieldset';
import { ScheduleFieldset } from './ScheduleFieldset';
import { SidecarsFieldset } from './SidecarsFieldset';
import { WorkloadSection } from './WorkloadSection';
import { limitsText, parseWorkload, readRows } from './sidecars';
import { readTemplate, templateValidator } from './templateYaml';
import { validateClaimSpec, validateWorkload } from './validate';

// An env list or a sizing / placement object emptied again says what an
// absent one does. The workload is compared as its text.
const EMPTIABLE = ['env', 'requests', 'limits', 'placement'];
const comparable = (input: TemplateInput) =>
  JSON.stringify({ ...input, workload: undefined }, (key, value: unknown) =>
    EMPTIABLE.includes(key) && value && Object.values(value).every((v) => v === undefined)
      ? undefined
      : value,
  );

/** Shows `fallback` in place of a form that cannot be drawn (a passthrough
 * block of a shape no field expects): the editor above keeps what it holds,
 * and its YAML mode can fix it. */
class FormGuard extends Component<{ fallback: ReactNode; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

// A new template is asked for in this order; a stored one shows the same
// sections as tabs.
const STEPS = [
  'desktop',
  'connection',
  'size',
  'containers',
  'access',
  'options',
  'check',
] as const;
type Step = (typeof STEPS)[number];
/** What holds a save back: no protocol, or a text that does not read. */
type Problem = 'connection' | 'workload' | 'homeVolume';

/**
 * The template create/edit form, as the panel of its page. This component
 * owns the SINGLE source of truth (input/workloadText/activeProto and the
 * protocol-list invariants) plus the submit flow; each tab below renders
 * facets of it and reports edits through callbacks — no section keeps
 * state. It keeps the template it opened on: what `initial` becomes
 * afterwards (a list read again) never reaches what is being typed.
 * A new template goes through the sections as steps; either can be
 * edited whole as YAML, the same payload converted in the browser.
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
  const [failed, setFailed] = useState<Problem>();
  // The Sidecars tab reads and rewrites this same text: no second copy
  // of the containers to keep in step with the YAML.
  const parsedWorkload = useMemo(() => parseWorkload(workloadText), [workloadText]);
  // Controlled tab so the submit path can JUMP to the workload editor
  // when its YAML fails to parse — an error in a hidden panel would
  // otherwise block the save invisibly.
  const [section, setSection] = useState('general');
  const stepped = isNew;
  const [step, goTo] = useStepParam(STEPS);
  // Where the admin stands, and where the sections of the Advanced tab do.
  const place = stepped ? step : section;
  const advancedAt = stepped ? 'options' : 'advanced';
  // ● where a catalog prefill landed content out of sight (workload
  // YAML, env rows/suggestions): on the Advanced tab until it is opened,
  // then on its sections until it is left. The clearing lives in the
  // navigation handler (not an effect): every path to a tab or a step
  // goes through open, but the browser's own back.
  const [touched, setTouched] = useState({ workload: false, environment: false });
  const markTouched = (key: keyof typeof touched) =>
    setTouched((prev) => ({ ...prev, [key]: true }));
  const open = (id: string) => {
    if (place === advancedAt && id !== place) {
      setTouched({ workload: false, environment: false });
    }
    if (stepped) goTo(id as Step);
    else setSection(id);
  };
  // The Advanced tab is long: a failing section of it is brought in sight.
  const [jump, setJump] = useState<{ sub: string }>();
  useEffect(() => {
    if (jump) {
      document.querySelector(`[data-sub="${jump.sub}"]`)?.scrollIntoView?.({ block: 'center' });
    }
  }, [jump]);
  /** Shows what holds the save back, where it can be fixed. */
  const hold = (problem: Problem) => {
    setFailed(problem);
    open(problem === 'connection' ? problem : advancedAt);
    if (problem !== 'connection') setJump({ sub: problem });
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

  // The whole template as YAML, while it is edited so: the text, and the one
  // it opened on.
  const [yaml, setYaml] = useState<{ text: string; opened: string }>();
  const [yamlError, setYamlError] = useState('');
  const validateYaml = useMemo(
    () => templateValidator(isNew ? undefined : initial.name),
    [isNew, initial.name],
  );
  const typed = useMemo(
    () => (yaml ? readTemplate(yaml.text, validateYaml) : undefined),
    [yaml, validateYaml],
  );
  // The sections hold drafts of their own: a template read back from YAML
  // mounts them anew.
  const [formKey, setFormKey] = useState(0);
  // The stored template keeps a persistent home: dropping it deletes data.
  const confirmEphemeral = !isNew && initial.homeVolume?.enabled !== false;

  /** The form as one template, or the text of it that does not read. */
  const formTemplate = (): TemplateInput | 'workload' | 'homeVolume' => {
    let workload: Record<string, unknown> | undefined;
    if (workloadText.trim() !== '') {
      const { value, issues } = parseYaml(workloadText, validateWorkload);
      if (issues.length > 0 || value === undefined) return 'workload';
      workload = value as Record<string, unknown>;
    }
    if (specInvalid && input.homeVolume?.enabled !== false) return 'homeVolume';
    return { ...input, workload };
  };

  const toYaml = () => {
    // A text that does not read has no YAML to become: it would be lost.
    const full = formTemplate();
    if (typeof full === 'string') {
      hold(full);
      return;
    }
    setFailed(undefined);
    const text = yamlStringify(full);
    setYaml({ text, opened: text });
  };
  /** The template the YAML says, once it reads and what it deletes is agreed to. */
  const yamlTemplate = () => {
    if (!typed?.template) {
      const issue = typed?.issues[0];
      setYamlError(
        t('admin.templatesPage.yaml.fix', {
          issue: issue ? `${issue.line > 0 ? `L${issue.line}: ` : ''}${issue.message}` : '',
        }),
      );
      return undefined;
    }
    const next = typed.template;
    if (
      confirmEphemeral &&
      input.homeVolume?.enabled !== false &&
      next.homeVolume?.enabled === false &&
      !window.confirm(t('admin.templatesPage.homeDisableConfirm'))
    ) {
      return undefined;
    }
    return next;
  };
  const toForm = () => {
    // Nothing typed: the form is as it was left, the text of its own
    // editors included.
    if (yaml?.text !== yaml?.opened) {
      const next = yamlTemplate();
      if (!next) return;
      const { workload, ...rest } = next;
      setInput(rest);
      setWorkloadText(workload && Object.keys(workload).length > 0 ? yamlStringify(workload) : '');
      setSpecDraft(undefined);
      setActiveProto((prev) =>
        rest.protocols?.some((p) => p.name === prev) ? prev : (rest.protocols?.[0]?.name ?? ''),
      );
      setFormKey((key) => key + 1);
    }
    setYaml(undefined);
    setYamlError('');
  };

  // Typing that parses to nothing new still is typing: the workload text,
  // an unreadable claim spec (a stored spec the admin has not touched does
  // not) and the YAML of the whole count on their own.
  const changed =
    comparable(input) !== comparable(initial) ||
    workloadText !== openedWorkload ||
    (specDraft !== undefined && specInvalid) ||
    (yaml !== undefined && yaml.text !== yaml.opened);
  const guard = useLeaveGuard({
    changed,
    lostOnReload: changed,
    title: t('admin.templatesPage.leaveTitle'),
  });

  /** Saves a whole template. False: it has no protocol, which the server
   * refuses. */
  const send = (full: TemplateInput) => {
    if (!full.protocols?.length) return false;
    save.mutate(
      {
        isNew,
        input: {
          ...full,
          // A windows VM takes no waas-agent and the form shows no agent
          // block there: one left by a linux edit is not submitted hidden.
          ...(full.os === 'windows' && {
            protocols: full.protocols.map((p) => ({ ...p, agent: undefined })),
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
    return true;
  };

  const position = STEPS.indexOf(step);
  const title = useStepTitle(step);
  const formRoot = useRef<HTMLDivElement>(null);
  /** What a step owns beyond its fields. */
  const stepProblem = (id: Step): Problem | undefined => {
    if (id === 'connection' && protocols.length === 0) return 'connection';
    const full = id === 'options' ? formTemplate() : undefined;
    return typeof full === 'string' ? full : undefined;
  };
  /** Whether one of these steps cannot be left: the first is shown, with
   * what holds it. The steps stay mounted, so the browser's own check
   * would stop on a field of a step not reached yet. */
  const heldAt = (ids: readonly Step[]) => {
    for (const id of ids) {
      const owner = formRoot.current?.querySelector<HTMLElement>(`[data-step="${id}"]`);
      const field = [
        ...(owner?.querySelectorAll<HTMLInputElement>('input, select, textarea') ?? []),
      ].find((el) => el.willValidate && !el.validity.valid);
      if (owner && field) {
        // Shown at once: the browser only reports on a field it can focus.
        owner.hidden = false;
        open(id);
        field.reportValidity();
        return true;
      }
      const problem = stepProblem(id);
      if (problem) {
        hold(problem);
        return true;
      }
    }
    setFailed(undefined);
    return false;
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (yaml) {
      const full = yamlTemplate();
      if (full && !send(full)) setYamlError(t('admin.templatesPage.protocolRequired'));
      return;
    }
    if (stepped) {
      if (heldAt(step === 'check' ? STEPS : [step])) return;
      if (step !== 'check') {
        open(STEPS[position + 1]);
        return;
      }
    }
    // The server refuses a template without a protocol: hold the save
    // and show the Connection tab, whose empty-state hint says so.
    if (protocols.length === 0) {
      hold('connection');
      return;
    }
    // Jump to the failing editor: an error left in a hidden panel would
    // block the save invisibly.
    const full = formTemplate();
    if (typeof full === 'string') {
      hold(full);
      return;
    }
    setFailed(undefined);
    send(full);
  };

  const rows = parsedWorkload ? readRows(parsedWorkload) : [];
  // What the preview shows: the YAML being typed, as far as it reads.
  const shown = typed?.template ?? input;
  const shownProtocols = shown.protocols ?? [];

  const allowed = input.overrides?.allowedFields ?? [];
  const rightsShown = [
    ...RIGHT_GROUPS.flatMap(([label, fields]) =>
      fields.some((field) => allowed.includes(field)) ? [t(label)] : [],
    ),
    // A field the groups do not name yet keeps its own name.
    ...allowed.filter((field) => !RIGHT_GROUPS.some(([, fields]) => fields.includes(field))),
  ];

  // The sections, as plain JSX constants: the tabs of a stored template
  // and the steps of a new one lay the same ones out.
  const identity = (part?: 'identity' | 'home') => (
    <IdentityFields
      input={input}
      isNew={isNew}
      part={part}
      claimLocked={specInvalid}
      confirmEphemeral={confirmEphemeral}
      // The operator's default (EffectiveHomeMountPath): the home
      // of the images of a served protocol that has one.
      defaultHome={
        metaData?.find((m) => m.homeDir && protocols.some((p) => p.name === m.name))?.homeDir ??
        '/home/waas_user'
      }
      onPatch={set}
      onProtocols={isNew ? fillProtocols : undefined}
      onApplyRecommendation={applyRecommendation}
      onArchitectures={applyArchitectures}
      onIdentity={prefillIdentity}
    />
  );
  const connection = (
    <>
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
        onMakeDefault={() => set({ protocols: makeDefaultProtocol(protocols, activeProto) })}
        image={input.image}
        env={input.env}
        onEnv={(env) => set({ env })}
      />
      {failed === 'connection' && protocols.length === 0 && (
        <p role="alert" className="text-sm text-danger">
          {t('admin.templatesPage.protocolRequired')}
        </p>
      )}
    </>
  );
  const resources = (
    <ResourcesFieldset requests={input.requests} limits={input.limits} onPatch={set} />
  );
  const containers = (
    <SidecarsFieldset
      workload={parsedWorkload}
      windows={input.os === 'windows'}
      agent={agentRow || undefined}
      footprint={footprint}
      onChange={(next) => setWorkloadText(Object.keys(next).length > 0 ? yamlStringify(next) : '')}
    />
  );
  const schedule = (
    <ScheduleFieldset value={input.schedule} onChange={(schedule) => set({ schedule })} />
  );
  const rights = (
    <>
      <section className="space-y-2">
        <h2 className="text-[17px] font-bold text-ink">{t('admin.templatesPage.access')}</h2>
        <GroupsPicker
          value={input.allowedGroups ?? []}
          // Empty list = no restriction: leave the key off the payload.
          onChange={(groups) => set({ allowedGroups: groups.length > 0 ? groups : undefined })}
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
  );
  const advanced = (
    <>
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
            envSuggestions.filter((s) => s.description).map((s) => [s.name, s.description!]),
          )}
        />,
        touched.environment,
      )}
      {sub(
        'workload',
        <WorkloadSection
          text={workloadText}
          onChange={setWorkloadText}
          error={failed === 'workload' ? t('admin.templatesPage.workloadInvalid') : ''}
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
            specError={
              specInvalid && failed === 'homeVolume'
                ? t('admin.templatesPage.homeClaimSpecInvalid')
                : ''
            }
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
    </>
  );

  const none = t('admin.templatesPage.check.none');
  const persistentHome = input.os === 'windows' || input.homeVolume?.enabled !== false;
  const crons = [...(input.schedule?.uptime ?? []), ...(input.schedule?.downtime ?? [])];
  const review: [string, ReactNode][] = [
    [t('admin.templatesPage.image'), <span className="font-mono">{input.image || none}</span>],
    [t('admin.templatesPage.os'), input.os],
    [
      t('admin.templatesPage.displayName'),
      <>
        {input.displayName} <span className="font-mono text-muted">{input.name}</span>
      </>,
    ],
    [
      t('admin.templatesPage.protocols'),
      protocols.map((p) => `${protocolLabel(p.name)} (${p.port})`).join(', ') || none,
    ],
    [t('admin.templatesPage.steps.size'), showSizing(templateSizing(input)) || none],
    [
      t('admin.templatesPage.homeVolumeGroup'),
      persistentHome
        ? (claimSpec?.resources?.requests?.storage ?? t('admin.templatesPage.check.homeDefault'))
        : t('admin.templatesPage.check.homeEphemeral'),
    ],
    [t('admin.templatesPage.containers'), rows.map((row) => row.container.name).join(', ') || none],
    [
      t('admin.templatesPage.access'),
      input.allowedGroups?.join(', ') || t('admin.templatesPage.check.everyone'),
    ],
    [t('admin.templatesPage.overrides'), rightsShown.join(', ') || none],
    ...(crons.length > 0
      ? ([
          [
            t('admin.templatesPage.tabSchedule'),
            `${input.schedule?.timezone ?? ''} ${crons.join(', ')}`,
          ],
        ] as [string, ReactNode][])
      : []),
    ...(input.env?.length
      ? ([[t('admin.templatesPage.env'), input.env.map((e) => e.name).join(', ')]] as [
          string,
          ReactNode,
        ][])
      : []),
  ];

  const stepContent: Record<Step, ReactNode> = {
    desktop: identity('identity'),
    connection,
    size: (
      <>
        {resources}
        {identity('home')}
      </>
    ),
    containers,
    access: rights,
    // What the other steps do not cover: nothing the tabs hold is out of reach.
    options: (
      <div className="space-y-6">
        {sub(
          'schedule',
          <>
            <h2 className="text-[17px] font-bold text-ink">
              {t('admin.templatesPage.tabSchedule')}
            </h2>
            {schedule}
          </>,
        )}
        {advanced}
      </div>
    ),
    check: (
      <div className="space-y-5">
        <ReviewList rows={review} />
        {/* A reminder, never a gate: the flag is the registry's. */}
        {protocols
          .filter((p) => protocolMetaOf(metaData, p.name)?.experimental)
          .map((p) => (
            <ExperimentalNotice key={p.name} protocol={p.name} />
          ))}
      </div>
    ),
  };

  const aside = (
    // Its column width also under the form, and in view beside it.
    <div className="max-w-[236px] space-y-7 xl:sticky xl:top-5 xl:self-start">
      <CardPreview
        title={t('admin.templatesPage.preview')}
        label={shown.displayName || t('admin.templatesPage.previewLabel')}
        icon={templateIcon(shown, images.data?.data)}
        os={shown.os}
        name={t('admin.templatesPage.previewName')}
        description={shown.description}
        size={showSizing(templateSizing(shown))}
        protocol={(shownProtocols.find((p) => p.default) ?? shownProtocols[0])?.name ?? ''}
      />
      {!yaml && place === (stepped ? 'access' : 'rights') && (
        <RightsPanel
          title={t('admin.templatesPage.rightsPreview')}
          rights={rightsShown}
          note={t(
            `admin.templatesPage.${rightsShown.length > 0 ? 'rightsPreviewNote' : 'rightsPreviewNone'}`,
          )}
        />
      )}
    </div>
  );
  /** The preview beside what is edited, under it when narrow: as the tabs
   * lay it out. */
  const beside = (content: ReactNode) => (
    <div className="grid gap-x-9 gap-y-8 xl:grid-cols-[minmax(0,1fr)_236px]">
      <div className="min-w-0">{content}</div>
      {aside}
    </div>
  );

  return (
    <>
      <FormPanel
        back={t('admin.templates')}
        onBack={() => onClose()}
        title={isNew ? t('admin.templatesPage.new') : shown.displayName || shown.name}
        beside={
          <div className="ml-auto">
            <ButtonSwitch
              label={t('admin.templatesPage.mode')}
              options={[
                {
                  value: 'form',
                  label: t(`admin.templatesPage.${stepped ? 'modeSteps' : 'modeForm'}`),
                },
                { value: 'yaml', label: 'YAML' },
              ]}
              value={yaml ? 'yaml' : 'form'}
              onChange={(mode) => (mode === 'yaml' ? toYaml() : toForm())}
            />
          </div>
        }
        onSubmit={onSubmit}
        // The steps check their own fields, and the YAML stands for the
        // whole form: the fields hidden behind it have no say.
        noValidate={stepped || !!yaml}
        footer={
          stepped && !yaml ? (
            <StepActions
              position={position}
              total={STEPS.length}
              error={step === 'check' ? save.error?.message : undefined}
              onCancel={() => onClose()}
              onBack={position > 0 ? () => open(STEPS[position - 1]) : undefined}
              label={step === 'check' ? t('app.create') : t('portal.create.continue')}
              disabled={save.isPending}
            />
          ) : (
            <DialogActions
              error={save.error?.message}
              onCancel={() => onClose()}
              label={isNew ? t('app.create') : t('app.save')}
              // A stored template with nothing changed has nothing to save.
              disabled={save.isPending || (!isNew && !changed)}
            />
          )
        }
      >
        <div ref={formRoot} className="pb-8">
          {yaml &&
            beside(
              // Tall as the window allows, never under the editor's own rows.
              <div className="flex min-h-[calc(100dvh-22rem)] flex-col gap-2">
                <p className="text-sm text-muted">{t('admin.templatesPage.yaml.hint')}</p>
                <YamlEditor
                  fill
                  label={t('admin.templatesPage.yaml.label')}
                  value={yaml.text}
                  onChange={(text) => {
                    setYaml({ ...yaml, text });
                    setYamlError('');
                  }}
                  rows={24}
                  validate={validateYaml}
                  // A new template is not wrong before it is typed in, or submitted.
                  quiet={isNew && yaml.text === yaml.opened && !yamlError}
                />
                {yamlError && (
                  <p role="alert" className="text-sm break-words text-danger">
                    {yamlError}
                  </p>
                )}
              </div>,
            )}
          {/* Mounted behind the YAML: what its editors hold is found again. */}
          <div key={formKey} hidden={!!yaml}>
            <FormGuard
              fallback={
                <p role="alert" className="text-sm text-danger">
                  {t('admin.templatesPage.yaml.formBroken')}
                </p>
              }
            >
              {stepped ? (
                <>
                  <div className="border-b border-line pb-5">
                    <Stepper
                      steps={STEPS.map((id) => ({
                        id,
                        label: t(`admin.templatesPage.steps.${id}`),
                      }))}
                      current={step}
                      // Seven steps, beside the admin nav.
                      dense
                      label={t('portal.create.progress', {
                        step: position + 1,
                        total: STEPS.length,
                      })}
                      onSelect={open}
                    />
                  </div>
                  <div className="pt-5">
                    {beside(
                      <>
                        <h2
                          ref={title}
                          tabIndex={-1}
                          className="text-lg font-bold text-ink outline-none"
                        >
                          {t(`admin.templatesPage.stepTitle.${step}`)}
                        </h2>
                        <p className="mb-5 text-[15px] text-muted">
                          {t(`admin.templatesPage.stepIntro.${step}`)}
                        </p>
                        {STEPS.map((id) => (
                          <div
                            key={id}
                            data-step={id}
                            hidden={id !== step}
                            // As a panel of the tabs lays its sections out.
                            className="flex flex-col gap-4"
                          >
                            {stepContent[id]}
                          </div>
                        ))}
                      </>,
                    )}
                  </div>
                </>
              ) : (
                <TabbedPanels
                  asideFrom="xl"
                  active={section}
                  onSelect={open}
                  aside={aside}
                  tabs={[
                    {
                      id: 'general',
                      label: t('admin.templatesPage.tabGeneral'),
                      content: identity(),
                    },
                    {
                      id: 'connection',
                      label: t('admin.templatesPage.tabConnection'),
                      content: connection,
                    },
                    {
                      id: 'resources',
                      label: t('admin.templatesPage.resources'),
                      content: resources,
                    },
                    {
                      id: 'containers',
                      label: t('admin.templatesPage.containers'),
                      count: rows.length,
                      content: containers,
                    },
                    {
                      id: 'schedule',
                      label: t('admin.templatesPage.tabSchedule'),
                      content: schedule,
                    },
                    {
                      id: 'rights',
                      label: t('admin.templatesPage.tabRights'),
                      content: rights,
                    },
                    {
                      id: 'advanced',
                      label: t('admin.templatesPage.tabAdvanced'),
                      badge:
                        section !== 'advanced' && (touched.workload || touched.environment)
                          ? badge
                          : undefined,
                      content: <div className="space-y-6">{advanced}</div>,
                    },
                  ]}
                />
              )}
            </FormGuard>
          </div>
        </div>
      </FormPanel>
      {guard.dialog}
    </>
  );
}
