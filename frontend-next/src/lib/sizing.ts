import { parseCpu, parseMemory } from '@/lib/quantity';
import type { CatalogImage, QuotaStatus, Workspace, WorkspaceTemplate } from '@/types';

// Slider steps: 0.25 vCPU and 256Mi, shared by creation and runtime settings.
export const CPU_STEP = 250;
export const MEM_STEP = 256 * 1024 * 1024;
// Floors when neither the image nor the policy declares a minimum.
const CPU_FLOOR = 250;
const MEM_FLOOR = 512 * 1024 * 1024;

export interface SliderBounds {
  min: number;
  max: number;
  initial: number;
}

// clampRange derives one slider's bounds: min from the image, max from
// min(image.max, policy.perWorkspace, remaining aggregate), initial from the
// current value, else the first defined default (then clamped). The floor and
// the uncapped range are a UI choice, not a bound: a current value widens them.
// Never snapped to the slider step: that would resize a 350m workspace to 250m.
export function clampRange(
  candidates: {
    min?: number;
    maxes: (number | undefined)[];
    current?: number;
    defaults: (number | undefined)[];
  },
  floor: number,
): SliderBounds {
  const current = Number.isNaN(candidates.current) ? undefined : candidates.current;
  const min = candidates.min ?? Math.min(floor, current ?? floor);
  const maxes = candidates.maxes.filter((v): v is number => v !== undefined && !Number.isNaN(v));
  const max =
    maxes.length > 0
      ? Math.max(min, Math.min(...maxes))
      : Math.max((candidates.min ?? floor) * 16, current ?? 0);
  const preferred =
    current ?? candidates.defaults.find((v) => v !== undefined && !Number.isNaN(v)) ?? min;
  const initial = Math.min(Math.max(preferred, min), max);
  return { min, max, initial };
}

type Amounts = { cpu?: string; memory?: string };

// What the server counts for a template's desktop: limits, else requests.
export const templateSizing = (tpl?: {
  requests?: Record<string, string>;
  limits?: Record<string, string>;
}): Amounts => ({ ...tpl?.requests, ...tpl?.limits });

// What runs beside a template's desktop, as the server computed it. It sends
// both resources, "0" for one nothing declares: a zero is left out.
export const overheadSizing = (overhead?: Record<string, string>): Amounts => ({
  ...(parseFloat(overhead?.cpu ?? '') > 0 && { cpu: overhead?.cpu }),
  ...(parseFloat(overhead?.memory ?? '') > 0 && { memory: overhead?.memory }),
});

// A workspace's own sizing replaces its template's whole block, as on the server.
export const workspaceSizing = (ws: Workspace, tpl?: WorkspaceTemplate): Amounts =>
  ws.runtime?.resources ?? templateSizing(tpl);

// What the user did not touch is never resized: that value stays on the
// slider even outside today's bounds (the server enforces the caps).
export const keepStored = (
  bounds: SliderBounds,
  stored: string | undefined,
  parse: (q: string) => number,
): SliderBounds => {
  const value = stored ? parse(stored) : NaN;
  return Number.isNaN(value)
    ? bounds
    : { min: Math.min(bounds.min, value), max: Math.max(bounds.max, value), initial: value };
};

// Whether a template's limits sit within every cap unchanged. The slider
// floors are a UI default, not a bound: only the image declares a minimum.
export function limitsFit({
  image,
  quota,
  limits,
  left,
}: {
  image?: CatalogImage;
  quota?: QuotaStatus;
  limits?: Record<string, string>;
  left: { cpu?: number; memory?: number };
}): boolean {
  const fits = (kind: 'cpu' | 'memory', parse: (q: string) => number) => {
    const read = (q: string | undefined) => (q ? parse(q) : NaN);
    const value = read(limits?.[kind]);
    const maxes = [read(image?.max?.[kind]), read(quota?.perWorkspace?.[kind]), left[kind] ?? NaN];
    // An absent bound is NaN: it compares false.
    return (
      !Number.isNaN(value) &&
      !(value < read(image?.min?.[kind])) &&
      !maxes.some((max) => value > max)
    );
  };
  return fits('cpu', parseCpu) && fits('memory', parseMemory);
}

// The amounts over their tightest cap: what the admission would refuse. An
// unknown amount or cap compares false, and is left to the server.
export function overCaps<K extends string>(
  needs: Record<K, number>,
  caps: Record<K, (number | undefined)[]>,
): { kind: K; need: number; max: number }[] {
  return (Object.keys(needs) as K[]).flatMap((kind) => {
    const known = caps[kind].filter((v): v is number => v !== undefined && !Number.isNaN(v));
    const max = Math.min(...known);
    return needs[kind] > max ? [{ kind, need: needs[kind], max: Math.max(max, 0) }] : [];
  });
}

// Both sliders' bounds. The initial value is the first defined of current
// sizing, image default, policy default, template requests. `left` is the
// room under the aggregate cap, already corrected by the caller.
export function sizingBounds({
  image,
  quota,
  current,
  requests,
  left,
}: {
  image?: CatalogImage;
  quota?: QuotaStatus;
  current?: Amounts;
  requests?: Record<string, string>;
  left: { cpu?: number; memory?: number };
}): { cpu: SliderBounds; memory: SliderBounds } {
  const bounds = (kind: 'cpu' | 'memory', parse: (q: string) => number, floor: number) => {
    const read = (q: string | undefined) => (q ? parse(q) : undefined);
    return clampRange(
      {
        min: read(image?.min?.[kind]),
        maxes: [read(image?.max?.[kind]), read(quota?.perWorkspace?.[kind]), left[kind]],
        current: read(current?.[kind]),
        defaults: [
          read(image?.defaults?.[kind]),
          read(quota?.defaults?.[kind]),
          read(requests?.[kind]),
        ],
      },
      floor,
    );
  };
  return {
    cpu: bounds('cpu', parseCpu, CPU_FLOOR),
    memory: bounds('memory', parseMemory, MEM_FLOOR),
  };
}
