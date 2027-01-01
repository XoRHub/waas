import type { SliderBounds } from '@/lib/sizing';
import { Field } from '@/pages/admin/templates/fields';

export function ResourceSlider({
  label,
  value,
  bounds,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  bounds: SliderBounds;
  step: number;
  display: (v: number) => string;
  onChange: (v: number) => void;
}) {
  // Browsers count the steps from min: a bound off the steps would shift them
  // all. The track is widened to whole steps, and its ends stand for the bounds.
  const min = Math.floor(bounds.min / step) * step;
  const max = Math.ceil(bounds.max / step) * step;
  return (
    <Field label={label}>
      <div className="flex items-center gap-2.5">
        <input
          type="range"
          className="min-w-0 flex-1 sm:max-w-45"
          min={min}
          max={max}
          step={step}
          value={value <= bounds.min ? min : value >= bounds.max ? max : value}
          aria-valuetext={display(value)}
          onChange={(e) =>
            onChange(Math.min(Math.max(Number(e.target.value), bounds.min), bounds.max))
          }
        />
        <span aria-hidden="true" className="min-w-18 text-sm font-semibold text-ink">
          {display(value)}
        </span>
      </div>
    </Field>
  );
}
