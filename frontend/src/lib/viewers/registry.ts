import { kasmvncPath } from '@/lib/kasmvncPath';
import type { ProtocolCapability, ProtocolMeta } from '@/types';

/**
 * Viewer-driver registry (ADR 0005 § 3, Frontend): what the portal itself
 * knows of a protocol — which client renders it and which protocol-own
 * menus it brings (§ 4.3: not modeled by the contract). Everything the
 * server knows (class, capability matrix) is read from GET
 * /meta/protocols instead, never copied here.
 */
export type ViewerKind = 'guacamole' | 'kasmvnc' | 'selkies';

/** Protocol-own session-menu sections: the effective
 * (operator-materialized) config view. */
export type NativeCapability = 'config';

export interface Viewer {
  kind: ViewerKind;
  nativeCapabilities: readonly NativeCapability[];
  /** The portal can push text to and read text from the session's
   * clipboard (the overlay's manual exchange). */
  manualClipboard: boolean;
  /** The name of the protocol's own client, where it syncs the clipboard
   * itself under the baked-in policy. */
  nativeClient?: string;
}

const guacamole: Viewer = { kind: 'guacamole', nativeCapabilities: [], manualClipboard: true };

// A Map, not an object literal: 'constructor' must not resolve to a prototype member.
const viewers = new Map<string, Viewer>([
  [
    'kasmvnc',
    {
      kind: 'kasmvnc',
      nativeCapabilities: ['config'],
      manualClipboard: true,
      nativeClient: 'KasmVNC',
    },
  ],
  // Selkies keeps its menus in its own sidebar: the portal adds none. It
  // syncs the clipboard itself and has its own box in that sidebar; its
  // client offers the portal no hook to send or read text.
  [
    'selkies',
    { kind: 'selkies', nativeCapabilities: [], manualClipboard: false, nativeClient: 'Selkies' },
  ],
]);

/** The viewer of a protocol; every other protocol goes through guacd. */
export function viewerFor(protocol: string): Viewer {
  return viewers.get(protocol) ?? guacamole;
}

/**
 * wwt's route to the waas-agent of a session's desktop, with no leading
 * slash (as kasmvncPath): the kasmvnc session's own route, and /p/agent
 * for a guacd session, whose only route is the /ws WebSocket. Callers
 * encode `sessionId` themselves.
 */
export function agentPath(protocol: string, sessionId: string): string {
  return viewerFor(protocol).kind === 'kasmvnc' ? kasmvncPath(sessionId) : `p/agent/${sessionId}`;
}

/** The viewer shows the protocol's own (admin-managed) config read-only. */
export function hasNativeConfig(protocol: string): boolean {
  return viewerFor(protocol).nativeCapabilities.includes('config');
}

/** A protocol's served entry, undefined while the metadata is unknown. */
export function protocolMetaOf(
  meta: ProtocolMeta[] | undefined,
  protocol: string,
): ProtocolMeta | undefined {
  return meta?.find((p) => p.name === protocol);
}

/** The port a new template (or remote) entry starts with: 0 while the
 * metadata is unknown, where the protocol cannot be declared, or from a
 * pre-lot-4 body the browser still caches (no such field). */
export function defaultPort(
  meta: ProtocolMeta[] | undefined,
  protocol: string,
  { remote }: { remote: boolean },
): number {
  const p = protocolMetaOf(meta, protocol);
  return (remote ? p?.remoteDefaultPort : p?.templateDefaultPort) ?? 0;
}

/** The capability catalogue of shared/protocol (capability.go), in its order. */
export const capabilityNames = [
  'clipboard',
  'fileTransfer',
  'audio',
  'keyRemap',
  'resize',
  'watermark',
  'printing',
  'clipboardLimit',
  'uploadLimit',
  'idleDisconnect',
] as const;
export type CapabilityName = (typeof capabilityNames)[number];

/** One capability cell of a protocol, undefined while the metadata is unknown. */
export function capabilityOf(
  meta: ProtocolMeta[] | undefined,
  protocol: string,
  name: CapabilityName,
): ProtocolCapability | undefined {
  return protocolMetaOf(meta, protocol)?.capabilities.find((c) => c.name === name);
}
