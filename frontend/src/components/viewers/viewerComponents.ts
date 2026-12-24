import type { ForwardRefExoticComponent, RefAttributes } from 'react';
import { GuacViewer } from './GuacViewer';
import { KasmVNCViewer } from './KasmVNCViewer';
import { SelkiesViewer } from './SelkiesViewer';
import type { ViewerHandle, ViewerProps } from './types';
import { viewerFor, type ViewerKind } from '@/lib/viewers/registry';

export type ViewerComponent = ForwardRefExoticComponent<ViewerProps & RefAttributes<ViewerHandle>>;

// Apart from registry.ts so its many consumers (dialogs, admin pages, the
// session menu) do not load the viewer clients. A kind without a component
// fails to compile here.
const components = {
  guacamole: GuacViewer,
  kasmvnc: KasmVNCViewer,
  selkies: SelkiesViewer,
} satisfies Record<ViewerKind, ViewerComponent>;

/** The component that renders a protocol's session (registry's viewerFor). */
export function viewerComponentFor(protocol: string): ViewerComponent {
  return components[viewerFor(protocol).kind];
}
