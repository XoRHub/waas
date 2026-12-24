import { describe, expect, it } from 'vitest';
import { protocolMeta } from '@/test/protocolMeta';
import type { ProtocolMeta } from '@/types';
import { capabilityNames, defaultPort, hasNativeConfig, viewerFor } from './registry';

describe('viewerFor', () => {
  it('serves kasmvnc with its own client and native menus', () => {
    expect(viewerFor('kasmvnc')).toEqual({
      kind: 'kasmvnc',
      nativeCapabilities: ['quality', 'config'],
      manualClipboard: true,
      nativeClient: 'KasmVNC',
    });
  });

  it('serves selkies with its own client, and no portal-side native menu', () => {
    expect(viewerFor('selkies')).toEqual({
      kind: 'selkies',
      nativeCapabilities: [],
      manualClipboard: false,
      nativeClient: 'Selkies',
    });
  });

  it.each(['vnc', 'rdp', 'ssh', 'unknown', 'constructor', '__proto__'])(
    'serves %s with the guacamole client',
    (p) => {
      expect(viewerFor(p)).toEqual({
        kind: 'guacamole',
        nativeCapabilities: [],
        manualClipboard: true,
      });
      expect(hasNativeConfig(p)).toBe(false);
    },
  );
});

it('knows every capability the server serves, in its order', () => {
  for (const p of protocolMeta) {
    expect(p.capabilities.map((c) => c.name)).toEqual(capabilityNames);
  }
});

describe('hasNativeConfig', () => {
  it('is on only for the viewer that shows its own config', () => {
    expect(['vnc', 'rdp', 'ssh', 'kasmvnc', 'selkies', 'unknown'].filter(hasNativeConfig)).toEqual([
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
      ['selkies', 3000],
    ]);
    expect(ports(true)).toEqual([
      ['vnc', 5900],
      ['rdp', 3389],
      ['ssh', 22],
      ['kasmvnc', 0],
      ['selkies', 0],
    ]);
  });

  it('is 0 while the metadata is unknown or from a pre-upgrade cached body', () => {
    expect(defaultPort(undefined, 'vnc', { remote: false })).toBe(0);
    // A browser-cached /meta/protocols from before lot 4 lacks the field.
    const stale = [{ name: 'vnc', class: 'guacd', params: [], capabilities: [] }];
    expect(defaultPort(stale as unknown as ProtocolMeta[], 'vnc', { remote: true })).toBe(0);
  });
});
