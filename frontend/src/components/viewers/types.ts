import type { RefObject } from 'react';
import type { useClipboardBridge } from '@/hooks/useClipboardBridge';
import type { ConnectResult } from '@/types';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'failed';

/** What DesktopPane's handle delegates to the mounted viewer. */
export interface ViewerHandle {
  disconnect: () => void;
  /** Live clipboard toggle, enforced by wwt (clamped to the policy grant). */
  setClipboard: (direction: 'copy' | 'paste', enabled: boolean) => void;
  /** Push text to the desktop clipboard (overlay manual fallback). */
  sendClipboard: (text: string) => void;
}

/** One viewer mount = one /connect answer; a reconnect mounts a new one. */
export interface ViewerProps {
  result: ConnectResult;
  workspaceId: string;
  kind: 'workspace' | 'remote';
  /** The pane surface: focus, keyboard, size. */
  containerRef: RefObject<HTMLDivElement | null>;
  /** Where the viewer puts its display; DesktopPane hides it until connected. */
  displayRef: RefObject<HTMLDivElement | null>;
  /** Owned by DesktopPane: its echo-guard state survives reconnects. */
  clipboard: ReturnType<typeof useClipboardBridge>;
  onStateChange: (state: ConnectionState) => void;
  autoFocus?: boolean;
}
