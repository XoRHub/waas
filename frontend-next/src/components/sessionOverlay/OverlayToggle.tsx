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
    <label
      className={`flex items-center justify-between gap-2 rounded-md bg-surface/60 px-3 py-1.5 ${
        allowed ? '' : 'opacity-50'
      }`}
      title={allowed ? undefined : deniedReason}
    >
      <span className="flex items-center gap-1.5">
        {label}
        {live && allowed && (
          <span className="chip bg-ok-bg px-1 py-0 text-[10px] uppercase text-ok-fg">live</span>
        )}
        {!allowed && <span className="text-xs">🔒</span>}
      </span>
      <input
        type="checkbox"
        className="accent-ok"
        checked={checked}
        disabled={!allowed}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}
