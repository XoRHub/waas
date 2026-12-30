import { useVersion } from '@/hooks/useApi';

/** The product version, right-aligned under the logo of a `relative` parent.
 * Out of the flow: its late arrival moves nothing. Never wider than the logo,
 * which a narrow header squeezes out. Signed-in pages only. */
export function ProductVersion() {
  const version = useVersion().data?.data.version;
  if (!version) return null;
  return (
    <span className="absolute top-full right-0 max-w-full overflow-hidden text-xs leading-none whitespace-nowrap text-muted">
      v{version}
    </span>
  );
}
