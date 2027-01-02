import type { ReactNode } from 'react';
import { ProtocolBadges } from '@/components/ProtocolBadge';
import { panelHeading } from '@/components/RightsPanel';
import { CardScreen } from '@/components/SessionCard';
import { StatusBadge } from '@/components/StatusBadge';
import { protocolLabel } from '@/lib/viewers/registry';
import type { ProtocolMeta } from '@/types';

/** The card its owner will see, of a workspace or of a remote machine. Not on
 * narrow screens: it would push the form's own content away. */
export function CardPreview({
  title,
  label,
  logo,
  name,
  description,
  specs,
  protocols,
  remote,
  ready,
  meta,
}: {
  title: string;
  /** On the tab of the drawn screen. */
  label: string;
  /** On the drawn screen. */
  logo: ReactNode;
  name: string;
  description?: string;
  /** The technical line, facing the protocols. */
  specs?: string;
  /** The default one first. */
  protocols: string[];
  /** A machine outside the cluster: its stage, its address on the tab. */
  remote?: boolean;
  /** As the portal shows it once it runs: its state, its protocol's badge. */
  ready?: boolean;
  /** What the badge marks as experimental, with `ready`. */
  meta?: ProtocolMeta[];
}) {
  return (
    <section className="hidden text-sm text-muted lg:block">
      <h2 className={panelHeading}>{title}</h2>
      <div
        className={`panel ${remote ? '[--stage:var(--waas-stage-remote)]' : '[--stage:var(--waas-stage-ok)]'}`}
      >
        <div className="card-stage flex h-[122px] flex-col rounded-t-card">
          <CardScreen label={label} mono={remote}>
            {logo}
          </CardScreen>
        </div>
        {/* With the badge, narrower sides: it holds on the line of the size. */}
        <div
          className={`card-body space-y-1.5 rounded-b-card pt-4 pb-4.5 ${ready ? 'px-2.5' : 'px-4.5'}`}
        >
          <p className="text-[17px] font-bold break-words text-ink">{name}</p>
          {description && (
            <p
              title={ready ? description : undefined}
              className={ready ? 'truncate' : 'break-words'}
            >
              {description}
            </p>
          )}
          {ready ? (
            <>
              <StatusBadge phase="Running" large />
              {/* A long size wraps in its own column, not the badge under it. */}
              <div className="flex min-h-6 items-center justify-between gap-x-1">
                <span className="min-w-0 font-mono text-[13px]">{specs}</span>
                {protocols.length > 0 && (
                  <ProtocolBadges
                    protocols={protocols.map((name, i) => ({ name, default: i === 0 }))}
                    meta={meta}
                  />
                )}
              </div>
            </>
          ) : (
            <p className="flex flex-wrap justify-between gap-x-3 font-mono text-[13px]">
              <span>{specs}</span>
              <span>{protocols.map(protocolLabel).join(', ')}</span>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
