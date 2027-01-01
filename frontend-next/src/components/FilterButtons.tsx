import { TONES, type Tone } from '@/components/StatusBadge';

/** One filter among a few; `solid` fills the chosen one with the ink color. */
export function FilterButtons<T extends string>({
  label,
  options,
  value,
  onChange,
  solid,
}: {
  label: string;
  options: { value: T; label: string; tone?: Tone; count?: number }[];
  value: T;
  onChange: (value: T) => void;
  solid?: boolean;
}) {
  const [idle, chosen] = solid
    ? ['text-muted hover:bg-soft', 'bg-ink font-bold text-surface']
    : ['text-ink hover:bg-soft', 'bg-soft font-bold text-ink'];
  return (
    <div role="group" aria-label={label} className="flex flex-wrap">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`btn flex items-center gap-1.5 ${option.value === value ? chosen : idle}`}
        >
          {option.tone && (
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-[2px] ${TONES[option.tone][1]}`}
            />
          )}
          {option.label}
          {option.count !== undefined && <span> {option.count}</span>}
        </button>
      ))}
    </div>
  );
}
