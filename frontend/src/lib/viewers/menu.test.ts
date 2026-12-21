import { describe, expect, it } from 'vitest';
import type { SessionCapabilities } from '@/types';
import { ClipboardLockParams, ClipboardLockPolicy } from '@/types';
import { protocolMeta } from '@/test/protocolMeta';
import { menu, type MenuSection } from './menu';

const caps = (over: Partial<SessionCapabilities> = {}): SessionCapabilities => ({
  clipboardCopy: true,
  clipboardPaste: true,
  fileUpload: false,
  fileDownload: false,
  audioPlayback: false,
  microphone: false,
  ...over,
});

const ids = (sections: MenuSection[]) => sections.map((s) => s.id);
const section = <I extends MenuSection['id']>(sections: MenuSection[], id: I) =>
  sections.find((s): s is Extract<MenuSection, { id: I }> => s.id === id);

const inCluster = { remote: false };

describe('menu', () => {
  it.each(['vnc', 'rdp', 'ssh'])('orders the guacd menu of %s like the overlay', (protocol) => {
    expect(ids(menu(protocol, caps(), protocolMeta, inCluster))).toEqual([
      'view',
      'keyRemap',
      'protocolSwitch',
      'clipboard',
      'params',
    ]);
  });

  it('orders the kasmvnc menu like the overlay, remap included', () => {
    const all = caps({ fileUpload: true, audioPlayback: true });
    expect(ids(menu('kasmvnc', all, protocolMeta, inCluster))).toEqual([
      'view',
      'quality',
      'keyRemap',
      'protocolSwitch',
      'clipboard',
      'files',
      'audio',
      'config',
      'params',
    ]);
  });

  describe('key remap', () => {
    it.each(['vnc', 'rdp', 'ssh'])('is supported on %s', (protocol) => {
      expect(section(menu(protocol, caps(), protocolMeta, inCluster), 'keyRemap')).toEqual({
        id: 'keyRemap',
        state: 'supported',
      });
    });

    it('is unavailable on kasmvnc with the server reason, not silently absent', () => {
      expect(section(menu('kasmvnc', caps(), protocolMeta, inCluster), 'keyRemap')).toEqual({
        id: 'keyRemap',
        state: 'unavailable',
        reason: expect.stringContaining('the KasmVNC viewer has no remap hook'),
      });
    });
  });

  describe('clipboard', () => {
    it.each(['vnc', 'rdp', 'ssh'])('offers live toggles on %s (gateway-enforced)', (protocol) => {
      expect(section(menu(protocol, caps(), protocolMeta, inCluster), 'clipboard')).toEqual({
        id: 'clipboard',
        state: 'enforced-by-policy',
        live: true,
        copy: { allowed: true },
        paste: { allowed: true },
      });
    });

    it('shows the enforced state read-only on kasmvnc (config-enforced)', () => {
      expect(section(menu('kasmvnc', caps(), protocolMeta, inCluster), 'clipboard')).toMatchObject({
        live: false,
        state: 'enforced-by-policy',
      });
    });

    it('names the denying gate per direction: own setting vs policy', () => {
      const denied = caps({
        clipboardCopy: false,
        clipboardCopyLock: ClipboardLockParams,
        clipboardPaste: false,
        clipboardPasteLock: ClipboardLockPolicy,
      });
      expect(section(menu('vnc', denied, protocolMeta, inCluster), 'clipboard')).toMatchObject({
        copy: { allowed: false, deniedBy: 'settings' },
        paste: { allowed: false, deniedBy: 'policy' },
      });
    });

    it('fails closed to a policy denial before the capabilities arrive', () => {
      expect(section(menu('vnc', null, protocolMeta, inCluster), 'clipboard')).toMatchObject({
        copy: { allowed: false, deniedBy: 'policy' },
        paste: { allowed: false, deniedBy: 'policy' },
      });
    });
  });

  describe('files and audio', () => {
    it('show on kasmvnc with the granted directions', () => {
      const m = menu(
        'kasmvnc',
        caps({ fileDownload: true, microphone: true }),
        protocolMeta,
        inCluster,
      );
      expect(section(m, 'files')).toEqual({
        id: 'files',
        state: 'enforced-by-policy',
        upload: false,
        download: true,
      });
      expect(section(m, 'audio')).toEqual({
        id: 'audio',
        state: 'enforced-by-policy',
        playback: false,
        microphone: true,
      });
    });

    it('are hidden on kasmvnc without any grant', () => {
      expect(ids(menu('kasmvnc', caps(), protocolMeta, inCluster))).not.toEqual(
        expect.arrayContaining(['files']),
      );
      expect(ids(menu('kasmvnc', caps(), protocolMeta, inCluster))).not.toEqual(
        expect.arrayContaining(['audio']),
      );
    });

    it('are hidden on a remote machine (no sidecar), grant or not', () => {
      const all = caps({ fileUpload: true, audioPlayback: true });
      expect(ids(menu('kasmvnc', all, protocolMeta, { remote: true }))).toEqual(
        expect.not.arrayContaining(['files', 'audio']),
      );
    });

    it.each(['vnc', 'rdp', 'ssh'])('never show on %s, grant or not', (protocol) => {
      const all = caps({
        fileUpload: true,
        fileDownload: true,
        audioPlayback: true,
        microphone: true,
      });
      for (const s of [
        menu(protocol, all, protocolMeta, inCluster),
        menu(protocol, caps(), protocolMeta, inCluster),
      ]) {
        expect(section(s, 'files')).toBeUndefined();
        expect(section(s, 'audio')).toBeUndefined();
      }
    });

    it.each([false, true])(
      'surface an unenforced audio denial on vnc, never as protected (remote: %s)',
      (remote) => {
        const denied = caps({ unenforcedDenials: ['audio'] });
        expect(section(menu('vnc', denied, protocolMeta, { remote }), 'audio')).toEqual({
          id: 'audio',
          state: 'supported',
          unenforced: true,
          playback: false,
          microphone: false,
        });
      },
    );
  });

  describe('protocol-native sections', () => {
    it('quality: kasmvnc only, remote or not', () => {
      expect(section(menu('kasmvnc', caps(), protocolMeta, { remote: true }), 'quality')).toEqual({
        id: 'quality',
      });
      for (const p of ['vnc', 'rdp', 'ssh']) {
        expect(section(menu(p, caps(), protocolMeta, inCluster), 'quality')).toBeUndefined();
      }
    });

    it('effective config: in-cluster kasmvnc only', () => {
      expect(section(menu('kasmvnc', caps(), protocolMeta, inCluster), 'config')).toEqual({
        id: 'config',
      });
      expect(
        section(menu('kasmvnc', caps(), protocolMeta, { remote: true }), 'config'),
      ).toBeUndefined();
      expect(section(menu('vnc', caps(), protocolMeta, inCluster), 'config')).toBeUndefined();
    });
  });

  it('shows no capability section until the protocol metadata is known', () => {
    expect(ids(menu('vnc', caps(), undefined, inCluster))).toEqual([
      'view',
      'protocolSwitch',
      'params',
    ]);
    expect(ids(menu('kasmvnc', caps({ fileUpload: true }), [], inCluster))).toEqual([
      'view',
      'quality',
      'protocolSwitch',
      'config',
      'params',
    ]);
  });
});
