import type { ProtocolCapability, ProtocolMeta, SessionCapabilities } from '@/types';
import { ClipboardLockParams } from '@/types';
import { capabilityOf, viewerFor, type CapabilityName } from './registry';

const serverStates = ['supported', 'enforced-by-policy', 'unavailable'] as const;

/** ADR 0005 § 4.4: what the user is shown for a capability; `unknown`
 * while the matrix cell is missing (metadata loading or failed) or carries
 * a state this portal does not know. */
export type CapabilityState = (typeof serverStates)[number] | 'unknown';

const stateOf = (c: ProtocolCapability | undefined): CapabilityState =>
  serverStates.find((s) => s === c?.state) ?? 'unknown';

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

/** A sidecar transfer's section: `controls` when WaaS handles it here (the
 * toggles/routes); without, the section only carries an unenforced-denial
 * warning and must render no control. */
interface Transfer extends Availability {
  controls: boolean;
}

export type MenuSection =
  | { id: 'view' }
  | ({ id: 'keyRemap' } & Availability)
  | { id: 'protocolSwitch' }
  | ({
      id: 'clipboard';
      /** Toggleable mid-session (wwt filters it); else a read-only status. */
      live: boolean;
      /** The portal's manual exchange box reaches the session's clipboard. */
      manual: boolean;
      /** The protocol's own client, when it syncs the clipboard itself. */
      nativeClient?: string;
      copy: ClipboardDirection;
      paste: ClipboardDirection;
    } & Availability)
  | ({ id: 'files'; upload: boolean; download: boolean } & Transfer)
  | ({ id: 'audio'; playback: boolean; microphone: boolean } & Transfer)
  | { id: 'config' }
  | { id: 'params' };

/** The protocol's own client, when it draws a menu of its own over the
 * desktop: from the left edge, which the session menu then leaves free. */
export function nativeMenu(
  protocol: string,
  capabilities: SessionCapabilities | null,
): string | undefined {
  const { kind, nativeClient } = viewerFor(protocol);
  const shown = kind === 'selkies' || capabilities?.extras?.showSidebar === 'true';
  return shown ? nativeClient : undefined;
}

/**
 * The session menu of a protocol, in display order: the generic sections,
 * the viewer's own (registry) and one per centralizable capability, whose
 * state comes from the server's matrix (/meta/protocols) and the session's
 * grants (/connect). Until the matrix is known, the grant-driven clipboard
 * and the guacd viewer's key remap still show (state unknown), as the
 * viewer alone decides them. protocolSwitch and params are always emitted:
 * the component gates them (several protocols, reconnect params), and
 * files/audio on the session id.
 */
export function menu(
  protocol: string,
  capabilities: SessionCapabilities | null,
  meta: ProtocolMeta[] | undefined,
  { remote }: { remote: boolean },
): MenuSection[] {
  const viewer = viewerFor(protocol);
  const guacd = viewer.kind === 'guacamole';
  const unenforced = (name: CapabilityName) => !!capabilities?.unenforcedDenials?.includes(name);
  // One capability's section, or none when `build` declines it.
  const section = <T extends object>(
    name: CapabilityName,
    build: (c: ProtocolCapability | undefined) => T | false,
  ) => {
    const c = capabilityOf(meta, protocol, name);
    const rest = build(c);
    if (!rest) return undefined;
    const state = stateOf(c);
    const availability: Availability = {
      state,
      ...(state === 'unavailable' && { reason: c?.reason }),
      ...(unenforced(name) && { unenforced: true as const }),
    };
    return { ...rest, ...availability };
  };
  const direction = (allowed: boolean | undefined, lock: string | undefined): ClipboardDirection =>
    allowed
      ? { allowed: true }
      : { allowed: false, deniedBy: lock === ClipboardLockParams ? 'settings' : 'policy' };
  // A WaaS-handled transfer (the sidecar, in-cluster only: kasmvnc, and
  // the files of a vnc desktop whose template declares the agent,
  // which the grants alone tell) shows its granted directions; so do the
  // files of a remote guacd endpoint that enabled SFTP, which the grants
  // alone tell too. An unenforced denial shows wherever it happens.
  const transfer = <I extends 'files' | 'audio', T extends Record<string, boolean>>(
    id: I,
    name: CapabilityName,
    grants: T,
  ) =>
    section(name, (c) => {
      // A missing matrix cell must not disable the controls: grants alone decide.
      const served = remote ? id === 'files' && guacd : c ? c.handler === 'waas' : true;
      const controls = served && Object.values(grants).some(Boolean);
      return (controls || unenforced(name)) && { id, controls, ...grants };
    });

  const sections: (MenuSection | undefined | false)[] = [
    { id: 'view' },
    transfer('files', 'fileTransfer', {
      upload: !!capabilities?.fileUpload,
      download: !!capabilities?.fileDownload,
    }),
    section('clipboard', (c) => ({
      id: 'clipboard' as const,
      // wwt filters a gateway-enforced clipboard live; a config-enforced
      // one is baked into the desktop, so only its state can be shown.
      // Without the cell, the guacd tunnel is the one wwt filters.
      live: c ? c.enforcement === 'gateway' : guacd,
      manual: viewer.manualClipboard,
      nativeClient: viewer.nativeClient,
      copy: direction(capabilities?.clipboardCopy, capabilities?.clipboardCopyLock),
      paste: direction(capabilities?.clipboardPaste, capabilities?.clipboardPasteLock),
    })),
    transfer('audio', 'audio', {
      playback: !!capabilities?.audioPlayback,
      microphone: !!capabilities?.microphone,
    }),
    { id: 'protocolSwitch' },
    // The guacd client remaps keys itself: shown before the matrix says so.
    section('keyRemap', (c) => (!!c || guacd) && { id: 'keyRemap' as const }),
    { id: 'params' },
    !remote && viewer.nativeCapabilities.includes('config') && { id: 'config' },
  ];
  return sections.filter((s): s is MenuSection => !!s);
}
