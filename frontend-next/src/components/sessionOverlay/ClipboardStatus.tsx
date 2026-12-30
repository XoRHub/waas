import { Icon } from '@/components/Icon';

// ClipboardStatus renders a read-only allowed/blocked line — for the
// clients whose container enforces the clipboard: there is no live toggle
// to flip.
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
    <div className="flex min-h-9 items-center justify-between gap-3">
      <span className="flex items-center gap-1.5 text-base">
        {label}
        {!allowed && <Icon name="lock" className="size-4" />}
      </span>
      <span className={`text-right ${allowed ? 'font-semibold text-ok-fg' : 'text-muted'}`}>
        {allowed ? allowedText : deniedText}
      </span>
    </div>
  );
}
