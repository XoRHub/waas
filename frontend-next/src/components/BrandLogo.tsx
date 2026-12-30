/** Theme-matched brand logo (public/logos/): the deep green variant on
 * light surfaces, the white one in dark mode. Purely decorative —
 * wrap it in a button/link for behavior. */
export function BrandLogo({ className = 'h-8' }: { className?: string }) {
  return (
    <>
      <img src="/logos/waas-light.svg" alt="" className={`${className} dark:hidden`} />
      <img src="/logos/waas-dark.svg" alt="" className={`hidden ${className} dark:block`} />
    </>
  );
}
