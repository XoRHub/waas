import { delegatedSettings } from '@/components/ProtocolTabs';
import type { useCreateWorkspace } from '@/hooks/useApi';
import { overrideValues, setOverrides, type OverrideDraft } from '@/lib/overrideDraft';
import { formatCpu, formatMemory } from '@/lib/quantity';
import { allowedParams } from '@/lib/userParams';
import type { ProtocolMeta, WorkspaceTemplate } from '@/types';

type CreateInput = Parameters<ReturnType<typeof useCreateWorkspace>['mutate']>[0];
type Protocol = NonNullable<WorkspaceTemplate['protocols']>[number];

/** The creation payload from the dialog's drafts: whatever the rights do
 *  not cover is left out, since presence counts as an override. */
export function buildCreateInput({
  templateRef,
  displayName,
  homeVolumeName,
  paused,
  protocols,
  meta,
  defaultProtocol,
  effectiveProtocol,
  protoParamsByProto,
  settingsDraft,
  draft,
  cpu,
  memory,
  keepTemplateSizing,
  canOverride,
  paramsAllowList,
  settingsAllowList,
}: {
  templateRef: string;
  displayName: string;
  homeVolumeName: string;
  paused: boolean;
  protocols: Protocol[];
  meta: ProtocolMeta[] | undefined;
  defaultProtocol: string;
  effectiveProtocol: string;
  protoParamsByProto: Record<string, Record<string, string>>;
  settingsDraft: Record<string, string>;
  /** The override sections, as entered. */
  draft: OverrideDraft;
  cpu: number;
  memory: number;
  keepTemplateSizing: boolean;
  canOverride: (field: string) => boolean;
  paramsAllowList: (protocol: Protocol | undefined) => string[] | undefined;
  settingsAllowList: (protocol: Protocol) => string[] | undefined;
}) {
  // Filed in the profile whatever the rights: a connect may pick any
  // protocol of the template. The workspace's own default takes the right.
  const chosenProtocol = effectiveProtocol !== defaultProtocol ? effectiveProtocol : undefined;
  const cleanedByProto: Record<string, Record<string, string>> = {};
  for (const [proto, draft] of Object.entries(protoParamsByProto)) {
    const cleaned = allowedParams(draft, paramsAllowList(protocols.find((p) => p.name === proto)));
    if (Object.keys(cleaned).length > 0) cleanedByProto[proto] = cleaned;
  }
  // Unset = not sent: the template's value applies.
  const settings = protocols
    .flatMap((p) => delegatedSettings(meta, p.name, settingsAllowList(p)))
    .flatMap((s) => (settingsDraft[s.name] ? [[s.name, settingsDraft[s.name]]] : []));
  const protocolSettings = settings.length > 0 ? Object.fromEntries(settings) : undefined;
  const overrides = {
    protocol: canOverride('protocol') ? chosenProtocol : undefined,
    ...setOverrides(overrideValues(draft, canOverride)),
    protocolSettings,
  };
  const input: CreateInput = {
    templateRef,
    displayName: displayName || undefined,
    // spec.resources present = override (webhook contract): omit it
    // entirely when the right is absent or the sizing was left to the
    // template, which then applies.
    resources:
      canOverride('resources') && !keepTemplateSizing
        ? { cpu: formatCpu(cpu), memory: formatMemory(memory) }
        : undefined,
    overrides: Object.values(overrides).some((v) => v !== undefined) ? overrides : undefined,
    homeVolumeName: homeVolumeName || undefined,
    paused: paused || undefined,
  };
  return { input, chosenProtocol, cleanedByProto };
}
