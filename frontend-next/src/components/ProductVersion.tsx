import { useVersion } from '@/hooks/useApi';

/** The product version, right-aligned under the logo of a `relative` parent.
 * Out of the flow: its late arrival moves nothing. Never wider than the logo.
 * Signed-in pages only. `named` when the logo above is not the product's
 * own: the number alone would read as the organization's. That logo may be
 * narrower than the text, which then starts at its left edge and widens the
 * parent (a column) without making it taller: what follows keeps clear. */
export function ProductVersion({ named = false }: { named?: boolean }) {
  const version = useVersion().data?.data.version;
  if (!version) return null;
  return (
    <span
      className={`text-xs leading-none whitespace-nowrap text-muted ${
        named ? 'h-0' : 'absolute top-full right-0 max-w-full overflow-hidden'
      }`}
    >
      {named && 'WaaS '}v{version}
    </span>
  );
}
