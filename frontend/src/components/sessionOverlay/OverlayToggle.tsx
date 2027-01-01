import { Icon } from '@/components/Icon';
import { LiveChip } from '@/components/ParamField';

export function OverlayToggle({
  label,
  live,
  checked,
  allowed,
  deniedReason,
  onChange,
}: {
  label: string;
  live?: boolean;
  checked: boolean;
  allowed: boolean;
  deniedReason: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex min-h-9 items-center justify-between gap-3">
      <span>
        <span className="flex items-center gap-1.5 text-base">
          {label}
          {live && allowed && <LiveChip />}
          {!allowed && <Icon name="lock" className="size-4" />}
        </span>
        {!allowed && <span className="block text-muted">{deniedReason}</span>}
      </span>
      <input
        type="checkbox"
        className="switch"
        checked={checked}
        disabled={!allowed}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}
