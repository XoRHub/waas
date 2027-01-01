import { Icon, type IconName } from '@/components/Icon';

/** One choice among a few, as joined buttons. */
export function ButtonSwitch<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string; icon?: IconName }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => {
            if (option.value !== value) onChange(option.value);
          }}
          className={`flex items-center gap-2 py-2 font-semibold first:rounded-r-none last:rounded-l-none ${
            option.value === value ? 'btn border-ink bg-ink text-surface' : 'btn-outline'
          }`}
        >
          {option.icon && <Icon name={option.icon} className="size-4" strokeWidth={2.2} />}
          {option.label}
        </button>
      ))}
    </div>
  );
}
