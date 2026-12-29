import { stringify as yamlStringify } from 'yaml';
import { parseYaml } from '@/components/YamlEditor';
import type { TemplateInput, TemplateProtocolInput } from '@/hooks/useApi';
import { defaultPort, protocolMetaOf } from '@/lib/viewers/registry';
import type { DeploymentRecommendation, ProtocolMeta, RecommendedEnvVar } from '@/types';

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
 * The protocol list a template with none yet gets from an image's
 * supported ones, cut down to the OS-bound rule (an image approved for
 * rdp still gets vnc only on a linux template); undefined when there is
 * nothing to add.
 */
export function protocolFill(
  imageProtocols: string[],
  osProtocols: string[],
  meta: ProtocolMeta[] | undefined,
): TemplateProtocolInput[] | undefined {
  // Only protocols the registry serves (like the "+" menu): without the
  // metadata, nothing is added rather than an entry with no port.
  const usable = imageProtocols.filter((p) => osProtocols.includes(p) && protocolMetaOf(meta, p));
  if (usable.length === 0) return undefined;
  // Exclusivity (webhook-enforced): a mixed supported list keeps the
  // shareable protocols; an exclusive-only one adds its first.
  const shared = usable.filter((p) => !protocolMetaOf(meta, p)?.exclusive);
  const names = [...new Set(shared.length > 0 ? shared : usable.slice(0, 1))];
  return names.map((name, i) => ({
    name,
    port: defaultPort(meta, name, { remote: false }),
    default: i === 0,
  }));
}

/**
 * The workload YAML as the mapping the prefills write into: {} for an
 * empty text, undefined for what they must never rewrite — YAML left
 * unparseable, or a list or scalar where the mapping belongs.
 */
export function workloadMapping(text: string): Record<string, unknown> | undefined {
  const { value, issues } = parseYaml(text);
  if (issues.length > 0) return undefined;
  if (value == null) return {};
  return typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The workload with the recommendation's pod settings written over it. */
export function mergeWorkload(
  base: Record<string, unknown>,
  recommended: DeploymentRecommendation,
): Record<string, unknown> {
  const next = { ...base };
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
  return next;
}

/**
 * The hints relevant to the target protocols: protocol-unscoped or
 * intersecting them (no target at all, unknown OS ⇒ everything applies),
 * closed over `requires` — a required sibling is pulled in regardless of
 * its own protocols.
 */
export function relevantHints(hints: RecommendedEnvVar[], targets: string[]): RecommendedEnvVar[] {
  const byName = new Map(hints.map((h) => [h.name, h]));
  const applied = new Map<string, RecommendedEnvVar>();
  const queue = hints.filter(
    (h) =>
      !h.protocols?.length || targets.length === 0 || h.protocols.some((p) => targets.includes(p)),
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
  return [...applied.values()];
}

/**
 * The identity fields a catalog entry fills: ONLY those still empty, each
 * decided independently.
 */
export function identityPatch(
  input: TemplateInput,
  displayName: string,
  description: string,
): Partial<TemplateInput> {
  const patch: Partial<TemplateInput> = {};
  if (displayName && input.displayName.trim() === '') patch.displayName = displayName;
  if (description && (input.description ?? '').trim() === '') patch.description = description;
  return patch;
}

/** The standard architecture scheduling label. */
const ARCH_LABEL = 'kubernetes.io/arch';

/**
 * The workload text after a catalog pick: exactly one published
 * architecture stamps ARCH_LABEL into the nodeSelector, a multi-arch (or
 * unknown) pick removes a stale one; other keys are never touched.
 * undefined when the text must stay as it is.
 */
export function archPatch(text: string, archs: string[]): string | undefined {
  const base = workloadMapping(text);
  if (!base) return undefined;
  const rawSel = base.nodeSelector;
  const sel = {
    ...((rawSel && typeof rawSel === 'object' && !Array.isArray(rawSel) ? rawSel : {}) as Record<
      string,
      unknown
    >),
  };
  if (archs.length === 1) {
    if (sel[ARCH_LABEL] === archs[0]) return undefined;
    sel[ARCH_LABEL] = archs[0];
  } else {
    if (!(ARCH_LABEL in sel)) return undefined;
    delete sel[ARCH_LABEL];
  }
  const next = { ...base };
  if (Object.keys(sel).length > 0) next.nodeSelector = sel;
  else delete next.nodeSelector;
  return Object.keys(next).length > 0 ? yamlStringify(next) : '';
}
