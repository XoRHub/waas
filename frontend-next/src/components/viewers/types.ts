import type { RefObject } from 'react';
import type { useClipboardBridge } from '@/hooks/useClipboardBridge';
import type { FilesTransport } from '@/lib/sessionFiles';
import type { ConnectResult } from '@/types';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'failed';

/** What DesktopPane's handle delegates to the mounted viewer. */
export interface ViewerHandle {
  disconnect: () => void;
  /** Live clipboard toggle, enforced by wwt (clamped to the policy grant);
   *  absent where wwt does not relay the session (kasmvnc). */
  setClipboard?: (direction: 'copy' | 'paste', enabled: boolean) => void;
  /** Push text to the desktop clipboard (overlay manual fallback). */
  sendClipboard: (text: string) => void;
  /** Viewers whose session has portal-side routes (the overlay's Files). */
  readSessionId?: () => string | null;
  /** The viewer's own file transport, where its protocol carries one
   *  (guacd's SFTP); the overlay's Files uses it on a remote machine. */
  files?: FilesTransport;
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
  /** The cause of a `failed`, when it is the desktop host not answering
   *  (what a Wake-on-LAN can fix). Unlike onStateChange, it may change
   *  identity freely: viewers read the latest one when the cause occurs. */
  onUpstreamUnreachable?: () => void;
  /** The session is over for good: DesktopPane unmounts the viewer and
   *  reports `state` (idle: it ended on the client's own idle timeout;
   *  detail: why it failed, shown under the generic message). */
  onEnd: (state: 'disconnected' | 'failed', idle?: boolean, detail?: string) => void;
  /** User input inside a viewer's own document (an iframe), which the
   *  pane cannot see and the document's wrapper page reports: feeds the
   *  pane's idle timer. Stable identity. */
  onActivity: () => void;
  autoFocus?: boolean;
  /** The user turned the session's sound on: a client's own sounds (the
   *  KasmVNC bell) follow it. */
  sound?: boolean;
}
