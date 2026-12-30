import { useTranslation } from 'react-i18next';
import type { SliderBounds } from '@/lib/sizing';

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
  const { t } = useTranslation();
  // Browsers count the steps from min: a bound off the steps would shift them
  // all. The track is widened to whole steps, and its ends stand for the bounds.
  const min = Math.floor(bounds.min / step) * step;
  const max = Math.ceil(bounds.max / step) * step;
  return (
    <label className="block">
      <span className="flex items-baseline justify-between text-sm">
        <span className="text-muted">{label}</span>
        <span className="font-medium text-ink">{display(value)}</span>
      </span>
      <input
        type="range"
        className="mt-1 w-full"
        min={min}
        max={max}
        step={step}
        value={value <= bounds.min ? min : value >= bounds.max ? max : value}
        aria-valuetext={display(value)}
        onChange={(e) =>
          onChange(Math.min(Math.max(Number(e.target.value), bounds.min), bounds.max))
        }
      />
      <span className="flex justify-between text-xs text-muted">
        <span>{display(bounds.min)}</span>
        <span>{t('portal.max', { value: display(bounds.max) })}</span>
      </span>
    </label>
  );
}
