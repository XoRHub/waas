// Slider steps: 0.25 vCPU and 256Mi, shared by creation and runtime settings.
export const CPU_STEP = 250;
export const MEM_STEP = 256 * 1024 * 1024;
// Floors when neither the image nor the policy declares a minimum.
export const CPU_FLOOR = 250;
export const MEM_FLOOR = 512 * 1024 * 1024;

export interface SliderBounds {
  min: number;
  max: number;
  initial: number;
}

// clampRange derives one slider's bounds: min from the image, max from
// min(image.max, policy.perWorkspace, remaining aggregate), initial from the
// first defined default (then clamped).
// Never snapped to the slider step: that would resize a 350m workspace to 250m.
export function clampRange(
  candidates: { min?: number; maxes: (number | undefined)[]; defaults: (number | undefined)[] },
  floor: number,
): SliderBounds {
  const min = candidates.min ?? floor;
  const maxes = candidates.maxes.filter((v): v is number => v !== undefined && !Number.isNaN(v));
  const max = maxes.length > 0 ? Math.max(min, Math.min(...maxes)) : min * 16;
  const preferred = candidates.defaults.find((v) => v !== undefined && !Number.isNaN(v)) ?? min;
  const initial = Math.min(Math.max(preferred, min), max);
  return { min, max, initial };
}
