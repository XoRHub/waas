import { describe, expect, it } from 'vitest';
import type { SessionCapabilities } from '@/types';
import { ClipboardLockParams, ClipboardLockPolicy } from '@/types';
import { protocolMeta } from '@/test/protocolMeta';
import { menu, nativeMenu, type MenuSection } from './menu';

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

// Section order only: protocolSwitch and params are always emitted, the
// component gates them (several protocols, reconnect params), and the
// kasmvnc session id gate of files and audio.
describe('menu', () => {
  it.each(['vnc', 'rdp', 'ssh'])('orders the guacd sections of %s', (protocol) => {
    expect(ids(menu(protocol, caps(), protocolMeta, inCluster))).toEqual([
      'view',
      'clipboard',
      'protocolSwitch',
      'keyRemap',
      'params',
    ]);
  });

  it('orders the kasmvnc sections, remap included', () => {
    const all = caps({ fileUpload: true, audioPlayback: true });
    expect(ids(menu('kasmvnc', all, protocolMeta, inCluster))).toEqual([
      'view',
      'files',
      'clipboard',
      'audio',
      'protocolSwitch',
      'keyRemap',
      'params',
      'config',
    ]);
  });

  // Selkies brings its own sidebar (files, audio, quality): the portal
  // only shows what it knows, the policy-enforced clipboard state and why
  // there is no key remap, whatever the grants.
  it('orders the selkies sections: no portal-side files, audio or config', () => {
    const all = caps({ fileUpload: true, fileDownload: true, audioPlayback: true });
    const m = menu('selkies', all, protocolMeta, inCluster);
    expect(ids(m)).toEqual(['view', 'clipboard', 'protocolSwitch', 'keyRemap', 'params']);
    expect(section(m, 'keyRemap')).toMatchObject({ state: 'unavailable' });
    expect(section(m, 'clipboard')).toMatchObject({
      live: false,
      manual: false,
      state: 'enforced-by-policy',
    });
  });

  it.each(['vnc', 'kasmvnc'])('offers the manual clipboard exchange on %s', (protocol) => {
    expect(section(menu(protocol, caps(), protocolMeta, inCluster), 'clipboard')).toMatchObject({
      manual: true,
    });
  });

  describe('key remap', () => {
    it.each(['vnc', 'rdp', 'ssh', 'kasmvnc'])('is supported on %s', (protocol) => {
      expect(section(menu(protocol, caps(), protocolMeta, inCluster), 'keyRemap')).toEqual({
        id: 'keyRemap',
        state: 'supported',
      });
    });

    it('is unavailable on selkies with the server reason, not silently absent', () => {
      expect(section(menu('selkies', caps(), protocolMeta, inCluster), 'keyRemap')).toEqual({
        id: 'keyRemap',
        state: 'unavailable',
        reason: expect.stringContaining('the Selkies client has no remap hook'),
      });
    });
  });

  describe('clipboard', () => {
    it.each(['vnc', 'rdp', 'ssh'])('offers live toggles on %s (gateway-enforced)', (protocol) => {
      expect(section(menu(protocol, caps(), protocolMeta, inCluster), 'clipboard')).toEqual({
        id: 'clipboard',
        state: 'enforced-by-policy',
        live: true,
        manual: true,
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
        controls: true,
        upload: false,
        download: true,
      });
      expect(section(m, 'audio')).toEqual({
        id: 'audio',
        state: 'enforced-by-policy',
        controls: true,
        playback: false,
        microphone: true,
      });
    });

    it('are hidden on kasmvnc without any grant', () => {
      const m = ids(menu('kasmvnc', caps(), protocolMeta, inCluster));
      expect(m).not.toContain('files');
      expect(m).not.toContain('audio');
    });

    it('are hidden on a remote machine (no sidecar), grant or not', () => {
      const all = caps({ fileUpload: true, audioPlayback: true });
      const m = ids(menu('kasmvnc', all, protocolMeta, { remote: true }));
      expect(m).not.toContain('files');
      expect(m).not.toContain('audio');
    });

    // The waas-agent serves the files of a vnc desktop whose template
    // declares it: the session then carries the grant. The audio is
    // guacd's own, never an agent control. Without a grant nothing shows.
    it.each(['vnc'])('show the files alone on %s, with the grant', (protocol) => {
      const all = caps({
        fileUpload: true,
        fileDownload: true,
        audioPlayback: true,
        microphone: true,
      });
      const granted = menu(protocol, all, protocolMeta, inCluster);
      expect(section(granted, 'files')).toEqual({
        id: 'files',
        state: 'enforced-by-policy',
        controls: true,
        upload: true,
        download: true,
      });
      expect(section(granted, 'audio')).toBeUndefined();
      for (const s of [
        menu(protocol, caps(), protocolMeta, inCluster),
        menu(protocol, caps(), protocolMeta, { remote: true }),
      ]) {
        expect(section(s, 'files')).toBeUndefined();
        expect(section(s, 'audio')).toBeUndefined();
      }
    });

    // A remote guacd session only carries the file grant when its
    // endpoint enabled SFTP: the grants alone tell, as above.
    it('show the files alone on a remote ssh machine, with the grant', () => {
      const all = caps({
        fileUpload: true,
        fileDownload: true,
        audioPlayback: true,
        microphone: true,
      });
      const granted = menu('ssh', all, protocolMeta, { remote: true });
      expect(section(granted, 'files')).toEqual({
        id: 'files',
        state: 'enforced-by-policy',
        controls: true,
        upload: true,
        download: true,
      });
      expect(section(granted, 'audio')).toBeUndefined();
      const denied = menu('ssh', caps(), protocolMeta, { remote: true });
      expect(section(denied, 'files')).toBeUndefined();
      expect(section(denied, 'audio')).toBeUndefined();
    });

    // No cell leaves audio unenforced today: fake one to keep the warning covered.
    const unapplied = protocolMeta.map((p) => ({
      ...p,
      capabilities: p.capabilities.map((c) =>
        c.name === 'audio' ? { ...c, state: 'supported', enforcement: 'none' } : c,
      ),
    }));

    it.each([false, true])(
      'surface an unenforced audio denial on vnc, never as protected (remote: %s)',
      (remote) => {
        const denied = caps({ unenforcedDenials: ['audio'] });
        expect(section(menu('vnc', denied, unapplied, { remote }), 'audio')).toEqual({
          id: 'audio',
          state: 'supported',
          unenforced: true,
          controls: false,
          playback: false,
          microphone: false,
        });
      },
    );

    it('surface an unenforced rdp audio denial as a warning only, never as sidecar toggles', () => {
      const denied = caps({ microphone: true, unenforcedDenials: ['audio'] });
      expect(section(menu('rdp', denied, unapplied, inCluster), 'audio')).toEqual({
        id: 'audio',
        state: 'supported',
        unenforced: true,
        controls: false,
        playback: false,
        microphone: true,
      });
    });
  });

  describe('protocol-native sections', () => {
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

  describe('while the protocol metadata is unknown (loading, failed, cell missing)', () => {
    it('keeps the guacd remap and live clipboard toggles from the grants', () => {
      const m = menu('vnc', caps({ clipboardPaste: false }), undefined, inCluster);
      expect(ids(m)).toEqual(['view', 'clipboard', 'protocolSwitch', 'keyRemap', 'params']);
      expect(section(m, 'keyRemap')).toEqual({ id: 'keyRemap', state: 'unknown' });
      expect(section(m, 'clipboard')).toEqual({
        id: 'clipboard',
        state: 'unknown',
        live: true,
        manual: true,
        copy: { allowed: true },
        paste: { allowed: false, deniedBy: 'policy' },
      });
    });

    it('keeps the kasmvnc clipboard read-only and the granted sidecar sections, without remap', () => {
      const m = menu('kasmvnc', caps({ fileUpload: true }), [], inCluster);
      expect(ids(m)).toEqual(['view', 'files', 'clipboard', 'protocolSwitch', 'params', 'config']);
      expect(section(m, 'clipboard')).toMatchObject({ state: 'unknown', live: false });
    });

    it('still surfaces an unenforced denial, it comes from /connect', () => {
      const denied = caps({ unenforcedDenials: ['audio'] });
      expect(section(menu('vnc', denied, undefined, inCluster), 'audio')).toMatchObject({
        state: 'unknown',
        unenforced: true,
        controls: false,
      });
    });
  });

  it.each([
    ['selkies', undefined, 'Selkies'],
    ['kasmvnc', { showSidebar: 'true' }, 'KasmVNC'],
    ['kasmvnc', undefined, undefined],
    ['vnc', undefined, undefined],
  ])('knows the client drawing its own menu: %s %o', (protocol, extras, client) => {
    expect(nativeMenu(protocol, caps({ extras }))).toBe(client);
  });

  it('falls back to unknown on a capability state it does not know', () => {
    const odd = protocolMeta.map((p) => ({
      ...p,
      capabilities: p.capabilities.map((c) => ({ ...c, state: 'experimental' })),
    }));
    expect(section(menu('vnc', caps(), odd, inCluster), 'clipboard')).toMatchObject({
      state: 'unknown',
      live: true,
    });
  });
});
