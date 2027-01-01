import type { ReactNode } from 'react';
import { Icon, type IconName } from '@/components/Icon';

/** One foldable part of the session menu. */
export function Section({
  icon,
  title,
  value,
  open = true,
  wide,
  children,
}: {
  icon: IconName;
  title: string;
  /** Its state in a word, readable while folded. */
  value?: string;
  /** Unfolded when the menu opens. */
  open?: boolean;
  /** Takes the whole width of the menu at the top once unfolded. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      className={`group min-w-0 border-t border-line ${wide ? 'open:col-span-full' : ''}`}
    >
      <summary className="focus-ring flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-control focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
        <Icon name={icon} />
        <h3 className="min-w-0 text-[17px] font-bold">{title}</h3>
        {value && <span className="ml-auto shrink-0 text-muted">{value}</span>}
        <Icon
          name="chevron"
          className={`size-4.5 transition-transform group-not-open:-rotate-90 motion-reduce:transition-none ${
            value ? '' : 'ml-auto'
          }`}
        />
      </summary>
      <div className="relative space-y-2.5 pb-4">{children}</div>
    </details>
  );
}
