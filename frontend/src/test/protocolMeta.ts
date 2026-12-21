import type { ProtocolCapability, ProtocolMeta } from '@/types';

// GET /meta/protocols as shared/protocol (capability.go) serves it, with
// the reasons shortened and no guacd params.
const cap = (
  name: string,
  state: string,
  handler: string,
  enforcement: string,
  reason = '',
): ProtocolCapability => ({ name, state, handler, reason, enforcement });

const guacd = (audio: ProtocolCapability, resize: ProtocolCapability): ProtocolCapability[] => [
  cap('clipboard', 'enforced-by-policy', 'waas', 'gateway'),
  cap('fileTransfer', 'unavailable', '', 'param', 'platform-blocked'),
  audio,
  cap('keyRemap', 'supported', 'waas', 'not-applicable'),
  resize,
  cap('watermark', 'unavailable', '', 'none', 'guacd draws no watermark'),
  cap('printing', 'unavailable', '', 'not-applicable', 'no printing'),
];

const entry = (name: string, cls: string, capabilities: ProtocolCapability[]): ProtocolMeta => ({
  name,
  class: cls,
  params: [],
  capabilities,
  managedConfigKeys: [],
});

export const protocolMeta: ProtocolMeta[] = [
  entry(
    'vnc',
    'guacd',
    guacd(
      cap('audio', 'supported', 'native', 'none'),
      cap('resize', 'supported', 'waas', 'not-applicable'),
    ),
  ),
  entry(
    'rdp',
    'guacd',
    guacd(
      cap('audio', 'supported', 'native', 'none'),
      cap('resize', 'unavailable', '', 'not-applicable', 'no pod'),
    ),
  ),
  entry(
    'ssh',
    'guacd',
    guacd(
      cap('audio', 'unavailable', '', 'not-applicable', 'no audio'),
      cap('resize', 'unavailable', '', 'not-applicable', 'size sent once'),
    ),
  ),
  entry('kasmvnc', 'annex', [
    cap('clipboard', 'enforced-by-policy', 'native', 'config'),
    cap('fileTransfer', 'enforced-by-policy', 'waas', 'gateway'),
    cap('audio', 'enforced-by-policy', 'waas', 'gateway'),
    cap('keyRemap', 'unavailable', '', 'not-applicable', 'no remap hook in the KasmVNC viewer'),
    cap('resize', 'supported', 'native', 'not-applicable'),
    cap('watermark', 'enforced-by-policy', 'native', 'config'),
    cap('printing', 'enforced-by-policy', 'native', 'config'),
  ]),
];
