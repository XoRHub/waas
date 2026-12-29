import { delegatedSettings } from '@/components/ProtocolTabs';
import type { useCreateWorkspace } from '@/hooks/useApi';
import { fromEnvRows, type EnvRow } from '@/lib/envRows';
import { formatCpu, formatMemory } from '@/lib/quantity';
import { allowedParams } from '@/lib/userParams';
import type { ProtocolMeta, WorkspaceSchedule, WorkspaceTemplate } from '@/types';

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
  envRows,
  schedule,
  labels,
  annotations,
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
  envRows: EnvRow[];
  schedule: WorkspaceSchedule | undefined;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  cpu: number;
  memory: number;
  keepTemplateSizing: boolean;
  canOverride: (field: string) => boolean;
  paramsAllowList: (protocol: Protocol | undefined) => string[] | undefined;
  settingsAllowList: (protocol: Protocol) => string[] | undefined;
}) {
  // effectiveProtocol only differs from the default with the protocol right.
  const chosenProtocol = effectiveProtocol !== defaultProtocol ? effectiveProtocol : undefined;
  const cleanedByProto: Record<string, Record<string, string>> = {};
  for (const [proto, draft] of Object.entries(protoParamsByProto)) {
    const cleaned = allowedParams(draft, paramsAllowList(protocols.find((p) => p.name === proto)));
    if (Object.keys(cleaned).length > 0) cleanedByProto[proto] = cleaned;
  }
  const env = fromEnvRows(envRows);
  const scheduleOv = canOverride('schedule') ? schedule : undefined;
  const metadata = canOverride('metadata');
  const labelsOv = metadata && Object.keys(labels).length > 0 ? labels : undefined;
  const annotationsOv = metadata && Object.keys(annotations).length > 0 ? annotations : undefined;
  // Unset = not sent: the template's value applies.
  const settings = protocols
    .flatMap((p) => delegatedSettings(meta, p.name, settingsAllowList(p)))
    .flatMap((s) => (settingsDraft[s.name] ? [[s.name, settingsDraft[s.name]]] : []));
  const protocolSettings = settings.length > 0 ? Object.fromEntries(settings) : undefined;
  const overrides =
    chosenProtocol || env.length > 0 || scheduleOv || labelsOv || annotationsOv || protocolSettings
      ? {
          protocol: chosenProtocol,
          env: env.length > 0 ? env : undefined,
          schedule: scheduleOv,
          labels: labelsOv,
          annotations: annotationsOv,
          protocolSettings,
        }
      : undefined;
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
    overrides,
    homeVolumeName: homeVolumeName || undefined,
    paused: paused || undefined,
  };
  return { input, chosenProtocol, cleanedByProto };
}
