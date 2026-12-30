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
      className={`flex items-center justify-between gap-2 rounded-md bg-slate-800/60 px-3 py-1.5 ${
        allowed ? '' : 'opacity-50'
      }`}
      title={allowed ? undefined : deniedReason}
    >
      <span className="flex items-center gap-1.5">
        {label}
        {live && allowed && (
          <span className="rounded bg-emerald-900/60 px-1 text-[10px] uppercase text-emerald-300">
            live
          </span>
        )}
        {!allowed && <span className="text-xs">🔒</span>}
      </span>
      <input
        type="checkbox"
        className="accent-blue-500"
        checked={checked}
        disabled={!allowed}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}
