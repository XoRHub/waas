import type { ProtocolCapability, ProtocolMeta } from '@/types';

/**
 * Viewer-driver registry (ADR 0005 § 3, Frontend): what the portal itself
 * knows of a protocol — which client renders it and which protocol-own
 * menus it brings (§ 4.3: not modeled by the contract). Everything the
 * server knows (class, capability matrix) is read from GET
 * /meta/protocols instead, never copied here.
 */
export type ViewerKind = 'guacamole' | 'kasmvnc';

/** Protocol-own session-menu sections: the client's image quality preset,
 * the effective (operator-materialized) config view. */
export type NativeCapability = 'quality' | 'config';

export interface Viewer {
  kind: ViewerKind;
  nativeCapabilities: readonly NativeCapability[];
}

const guacamole: Viewer = { kind: 'guacamole', nativeCapabilities: [] };

const viewers: Record<string, Viewer> = {
  kasmvnc: { kind: 'kasmvnc', nativeCapabilities: ['quality', 'config'] },
};

/** The viewer of a protocol; every other protocol goes through guacd. */
export function viewerFor(protocol: string): Viewer {
  return viewers[protocol] ?? guacamole;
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

/** WaaS resizes the session server-side (pod-exec waas-resize) where the
 * matrix names WaaS the resize handler, on in-cluster workspaces only: a
 * remote machine has no pod to run it in. */
export function serverResize(
  meta: ProtocolMeta[] | undefined,
  protocol: string,
  { remote }: { remote: boolean },
): boolean {
  return !remote && capabilityOf(meta, protocol, 'resize')?.handler === 'waas';
}
