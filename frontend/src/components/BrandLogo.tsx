import { useBranding } from '@/hooks/useApi';
import { brandingLogoHeight, brandingLogos } from '@/lib/branding';

// An uploaded logo has any shape: it keeps its proportions, within a width.
export const UPLOADED = 'max-w-[200px] object-contain';

/** Theme-matched logo, the product's or the XoRHub + WaaS mark: the deep
 * green variant on light surfaces, the white one in dark mode
 * (public/logos/). The product's is the one an admin uploaded when there is
 * one, at the height they set; the mark never changes. Purely decorative —
 * wrap it in a button/link for behavior. */
export function BrandLogo({
  name = 'waas',
  className = 'h-8',
}: {
  name?: 'waas' | 'xorhub-waas';
  className?: string;
}) {
  const branding = useBranding();
  const own = name === 'waas';
  const uploaded = own ? brandingLogos(branding) : undefined;
  const height = own ? brandingLogoHeight(branding) : undefined;
  const style = height ? { height } : undefined;
  return (
    <>
      <img
        src={uploaded?.light ?? `/logos/${name}-light.svg`}
        alt=""
        style={style}
        className={`${className} ${uploaded?.light ? UPLOADED : ''} dark:hidden`}
      />
      <img
        src={uploaded?.dark ?? `/logos/${name}-dark.svg`}
        alt=""
        style={style}
        className={`hidden ${className} ${uploaded?.dark ? UPLOADED : ''} dark:block`}
      />
    </>
  );
}
