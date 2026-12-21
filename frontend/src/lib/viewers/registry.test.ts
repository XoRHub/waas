import { describe, expect, it } from 'vitest';
import { protocolMeta } from '@/test/protocolMeta';
import { capabilityNames, serverResize, viewerFor } from './registry';

describe('viewerFor', () => {
  it('serves kasmvnc with its own client and native menus', () => {
    expect(viewerFor('kasmvnc')).toEqual({
      kind: 'kasmvnc',
      nativeCapabilities: ['quality', 'config'],
    });
  });

  it.each(['vnc', 'rdp', 'ssh', 'unknown'])('serves %s with the guacamole client', (p) => {
    expect(viewerFor(p)).toEqual({ kind: 'guacamole', nativeCapabilities: [] });
  });
});

it('knows every capability the server serves, in its order', () => {
  for (const p of protocolMeta) {
    expect(p.capabilities.map((c) => c.name)).toEqual(capabilityNames);
  }
});

describe('serverResize', () => {
  const inCluster = { remote: false };

  it('is on only where the server matrix says WaaS resizes (vnc)', () => {
    expect(
      ['vnc', 'rdp', 'ssh', 'kasmvnc'].filter((p) => serverResize(protocolMeta, p, inCluster)),
    ).toEqual(['vnc']);
  });

  it('is off on a remote machine (no pod to run waas-resize in)', () => {
    expect(serverResize(protocolMeta, 'vnc', { remote: true })).toBe(false);
  });

  it('is off while the metadata is unknown', () => {
    expect(serverResize(undefined, 'vnc', inCluster)).toBe(false);
  });
});
