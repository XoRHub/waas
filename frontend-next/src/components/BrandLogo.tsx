/** Theme-matched logo (public/logos/), the product's or the XoRHub + WaaS
 * mark: the deep green variant on light surfaces, the white one in dark
 * mode. Purely decorative — wrap it in a button/link for behavior. */
export function BrandLogo({
  name = 'waas',
  className = 'h-8',
}: {
  name?: 'waas' | 'xorhub-waas';
  className?: string;
}) {
  return (
    <>
      <img src={`/logos/${name}-light.svg`} alt="" className={`${className} dark:hidden`} />
      <img src={`/logos/${name}-dark.svg`} alt="" className={`hidden ${className} dark:block`} />
    </>
  );
}
