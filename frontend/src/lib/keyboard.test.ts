import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindKeyboardLock, detectServerLayout, syncKeyboardLock } from './keyboard';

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
