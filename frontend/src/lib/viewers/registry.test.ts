import { describe, expect, it } from 'vitest';
import { protocolMeta } from '@/test/protocolMeta';
import type { ProtocolMeta } from '@/types';
import { capabilityNames, defaultPort, hasNativeConfig, serverResize, viewerFor } from './registry';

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

describe('hasNativeConfig', () => {
  it('is on only for the viewer that shows its own config', () => {
    expect(['vnc', 'rdp', 'ssh', 'kasmvnc', 'unknown'].filter(hasNativeConfig)).toEqual([
      'kasmvnc',
    ]);
  });
});

describe('defaultPort', () => {
  it('serves the template and the remote default of each protocol', () => {
    const ports = (remote: boolean) =>
      protocolMeta.map((p) => [p.name, defaultPort(protocolMeta, p.name, { remote })]);
    expect(ports(false)).toEqual([
      ['vnc', 5901],
      ['rdp', 3389],
      ['ssh', 0],
      ['kasmvnc', 6901],
    ]);
    expect(ports(true)).toEqual([
      ['vnc', 5900],
      ['rdp', 3389],
      ['ssh', 22],
      ['kasmvnc', 0],
    ]);
  });

  it('is 0 while the metadata is unknown or from a pre-upgrade cached body', () => {
    expect(defaultPort(undefined, 'vnc', { remote: false })).toBe(0);
    // A browser-cached /meta/protocols from before lot 4 lacks the field.
    const stale = [{ name: 'vnc', class: 'guacd', params: [], capabilities: [] }];
    expect(defaultPort(stale as unknown as ProtocolMeta[], 'vnc', { remote: true })).toBe(0);
  });
});
