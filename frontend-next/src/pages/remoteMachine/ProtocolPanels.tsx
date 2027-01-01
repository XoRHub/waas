import type { ComponentProps, ReactNode, SyntheticEvent } from 'react';
import { ProtocolTabs } from '@/components/ProtocolTabs';
import type { RemoteProtocol } from '@/types';

const FIELDS = 'input:invalid, select:invalid, textarea:invalid';

/** The protocols of a machine, a tab and a panel each. All stay mounted, the
 * others hidden: the browser checks them too, and the first field it refuses
 * is brought in sight. */
export function ProtocolPanels({
  protocols,
  children,
  ...tabs
}: {
  protocols: RemoteProtocol[];
  children: (protocol: RemoteProtocol) => ReactNode;
} & Pick<
  ComponentProps<typeof ProtocolTabs>,
  'active' | 'onSelect' | 'addable' | 'onAdd' | 'onRemove' | 'badge'
>) {
  const showInvalid = (event: SyntheticEvent) => {
    const field = event.target as HTMLElement;
    const panel = field.closest<HTMLElement>('[data-protocol]');
    const first = field.closest('[data-step], form')?.querySelector(FIELDS);
    if (!panel?.hidden || first !== field) return;
    // At once: the browser only reports on a field it can focus.
    panel.hidden = false;
    tabs.onSelect(panel.dataset.protocol!);
  };
  return (
    <div className="space-y-4" onInvalidCapture={showInvalid}>
      {/* A single one to choose from is no choice. */}
      {(protocols.length > 1 || tabs.onAdd) && (
        <ProtocolTabs {...tabs} protocols={protocols.map((p) => p.name)} />
      )}
      {protocols.map((p) => (
        <div
          key={p.name}
          data-protocol={p.name}
          hidden={p.name !== tabs.active}
          className="space-y-4"
        >
          {children(p)}
        </div>
      ))}
    </div>
  );
}
