// ClipboardStatus renders a read-only allowed/blocked line — for the
// kasmvnc path, where the container enforces the clipboard and there is no
// live toggle to flip. Same visual grammar as OverlayToggle (🔒 + dimming)
// minus the checkbox.
export function ClipboardStatus({
  label,
  allowed,
  allowedText,
  deniedText,
}: {
  label: string;
  allowed: boolean;
  allowedText: string;
  deniedText: string;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-2 rounded-md bg-slate-800/60 px-3 py-1.5 ${
        allowed ? '' : 'opacity-50'
      }`}
    >
      <span className="flex items-center gap-1.5">
        {label}
        {!allowed && <span className="text-xs">🔒</span>}
      </span>
      <span className={`text-[11px] ${allowed ? 'text-emerald-300' : 'text-slate-400'}`}>
        {allowed ? allowedText : deniedText}
      </span>
    </div>
  );
}
