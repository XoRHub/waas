import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bindKeyboardLock,
  detectServerLayout,
  charKeysym,
  keysymName,
  remapKeysym,
  syncKeyboardLock,
} from './keyboard';

function mockLanguages(langs: string[]) {
  vi.stubGlobal('navigator', { languages: langs, language: langs[0] });
}

afterEach(() => vi.unstubAllGlobals());

describe('detectServerLayout', () => {
  it('maps a region-specific locale', () => {
    mockLanguages(['fr-CA']);
    expect(detectServerLayout()).toBe('fr-ca-qwerty');
  });

  it('falls back to the language subtag', () => {
    mockLanguages(['fr-FR']);
    expect(detectServerLayout()).toBe('fr-fr-azerty');
  });

  it('uses the first known locale in the preference list', () => {
    mockLanguages(['xx-YY', 'de-DE']);
    expect(detectServerLayout()).toBe('de-de-qwertz');
  });

  it('defaults to us qwerty for unknown locales', () => {
    mockLanguages(['zz']);
    expect(detectServerLayout()).toBe('en-us-qwerty');
  });
});

describe('keyboard lock', () => {
  const setup = (fs: unknown, keyboard?: unknown) => {
    vi.stubGlobal('navigator', { keyboard });
    vi.stubGlobal('document', {
      fullscreenElement: fs,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  };

  it('locks when fullscreen and unlocks when not', () => {
    const kb = { lock: vi.fn().mockResolvedValue(undefined), unlock: vi.fn() };
    setup({}, kb);
    syncKeyboardLock();
    expect(kb.lock).toHaveBeenCalledOnce();
    setup(null, kb);
    syncKeyboardLock();
    expect(kb.unlock).toHaveBeenCalledOnce();
  });

  it('does not throw without the API', () => {
    setup({}, undefined);
    expect(() => syncKeyboardLock()).not.toThrow();
    expect(() => bindKeyboardLock()()).not.toThrow();
  });

  it('swallows a rejected lock()', async () => {
    const kb = { lock: vi.fn().mockRejectedValue(new Error('denied')), unlock: vi.fn() };
    setup({}, kb);
    expect(() => syncKeyboardLock()).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(kb.lock).toHaveBeenCalled();
  });

  it('syncs on bind (remount while fullscreen)', () => {
    const kb = { lock: vi.fn().mockResolvedValue(undefined), unlock: vi.fn() };
    setup({}, kb);
    bindKeyboardLock();
    expect(kb.lock).toHaveBeenCalledOnce();
  });

  it('binds to fullscreenchange and cleans up', () => {
    const kb = { lock: vi.fn().mockResolvedValue(undefined), unlock: vi.fn() };
    setup({}, kb);
    const off = bindKeyboardLock();
    expect(document.addEventListener).toHaveBeenCalledWith('fullscreenchange', syncKeyboardLock);
    off();
    expect(document.removeEventListener).toHaveBeenCalledWith('fullscreenchange', syncKeyboardLock);
    expect(kb.unlock).toHaveBeenCalled();
  });
});

describe('remapKeysym', () => {
  it('sends the mapped keysym and passes unmapped ones through', () => {
    const table = { '0xffeb': '0xffe9' };
    expect(remapKeysym(0xffeb, table)).toBe(0xffe9);
    expect(remapKeysym(0x61, table)).toBe(0x61);
    expect(remapKeysym(0xffeb, undefined)).toBe(0xffeb);
  });
});

describe('keysymName', () => {
  it('names presets, printable keys, then falls back to hex', () => {
    expect(keysymName('0xffeb')).toBe('Super_L');
    expect(keysymName('0x61')).toBe('a');
    expect(keysymName('0x10020ac')).toBe('€');
    expect(keysymName('0xffbe')).toBe('F1');
    expect(keysymName('0xffc9')).toBe('F12');
    expect(keysymName('0xff0b')).toBe('0xff0b');
  });
});

describe('charKeysym', () => {
  it('gives a typed character the keysym a session sends for it', () => {
    expect(charKeysym('a')).toBe(0x61);
    expect(charKeysym('é')).toBe(0xe9);
    expect(charKeysym('€')).toBe(0x10020ac);
  });
});
