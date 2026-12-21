import type { ProtocolCapability, ProtocolMeta, SessionCapabilities } from '@/types';
import { ClipboardLockParams } from '@/types';
import { capabilityOf, viewerFor } from './registry';

/** ADR 0005 § 4.4: what the user is shown for a capability. */
export type CapabilityState = 'supported' | 'enforced-by-policy' | 'unavailable';

interface Availability {
  state: CapabilityState;
  /** Why the protocol does not offer it; set only when unavailable. */
  reason?: string;
  /** A denial nothing applies on this session (§ 4.2): never show it as protected. */
  unenforced?: true;
}

export interface ClipboardDirection {
  allowed: boolean;
  /** The gate of a denial: the user's own connection setting, or the policy. */
  deniedBy?: 'settings' | 'policy';
}

export type MenuSection =
  | { id: 'view' }
  | { id: 'quality' }
  | ({ id: 'keyRemap' } & Availability)
  | { id: 'protocolSwitch' }
  | ({
      id: 'clipboard';
      /** Toggleable mid-session (wwt filters it); else a read-only status. */
      live: boolean;
      copy: ClipboardDirection;
      paste: ClipboardDirection;
    } & Availability)
  | ({ id: 'files'; upload: boolean; download: boolean } & Availability)
  | ({ id: 'audio'; playback: boolean; microphone: boolean } & Availability)
  | { id: 'config' }
  | { id: 'params' };

/**
 * The session menu of a protocol, in display order: the generic sections,
 * the viewer's own (registry) and one per centralizable capability, whose
 * state comes from the server's matrix (/meta/protocols) and the session's
 * grants (/connect). Capability sections wait for the metadata: until it
 * is known nothing can say how a grant is enforced.
 */
export function menu(
  protocol: string,
  capabilities: SessionCapabilities | null,
  meta: ProtocolMeta[] | undefined,
  { remote }: { remote: boolean },
): MenuSection[] {
  const native = viewerFor(protocol).nativeCapabilities;
  const unenforced = (name: string) => !!capabilities?.unenforcedDenials?.includes(name);
  // One capability's section, or none while the metadata does not carry
  // its cell (or `build` declines it).
  const section = <T extends object>(name: string, build: (c: ProtocolCapability) => T | false) => {
    const c = capabilityOf(meta, protocol, name);
    const rest = c && build(c);
    if (!c || !rest) return undefined;
    const availability: Availability = {
      state: c.state as CapabilityState,
      ...(c.state === 'unavailable' && { reason: c.reason }),
      ...(unenforced(name) && { unenforced: true as const }),
    };
    return { ...rest, ...availability };
  };
  const direction = (allowed: boolean | undefined, lock: string | undefined): ClipboardDirection =>
    allowed
      ? { allowed: true }
      : { allowed: false, deniedBy: lock === ClipboardLockParams ? 'settings' : 'policy' };
  // A WaaS-handled transfer (the sidecar, in-cluster only) shows its granted
  // directions; an unenforced denial shows wherever it happens.
  const transfer = <I extends 'files' | 'audio', T extends Record<string, boolean>>(
    id: I,
    name: string,
    grants: T,
  ) =>
    section(name, (c) => {
      const granted = Object.values(grants).some(Boolean);
      const waas = !remote && c.handler === 'waas' && granted;
      return (unenforced(name) ? true : waas) && { id, ...grants };
    });

  const sections: (MenuSection | undefined | false)[] = [
    { id: 'view' },
    native.includes('quality') && { id: 'quality' },
    section('keyRemap', () => ({ id: 'keyRemap' as const })),
    { id: 'protocolSwitch' },
    section('clipboard', (c) => ({
      id: 'clipboard' as const,
      // wwt filters a gateway-enforced clipboard live; a config-enforced
      // one is baked into the desktop, so only its state can be shown.
      live: c.enforcement === 'gateway',
      copy: direction(capabilities?.clipboardCopy, capabilities?.clipboardCopyLock),
      paste: direction(capabilities?.clipboardPaste, capabilities?.clipboardPasteLock),
    })),
    transfer('files', 'fileTransfer', {
      upload: !!capabilities?.fileUpload,
      download: !!capabilities?.fileDownload,
    }),
    transfer('audio', 'audio', {
      playback: !!capabilities?.audioPlayback,
      microphone: !!capabilities?.microphone,
    }),
    !remote && native.includes('config') && { id: 'config' },
    { id: 'params' },
  ];
  return sections.filter((s): s is MenuSection => !!s);
}
