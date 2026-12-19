// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeSelkiesReloadMarker, endSelkiesOnPageHide } from './selkies';

const id = 'ad0b638e-2b9f-45dd-9395-5e9dd61562ea';

afterEach(() => {
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe('Selkies exit cleanup', () => {
  it('sends an authenticated keepalive only to the same-origin workspace/session endpoint', () => {
    const request = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('fetch', request);
    endSelkiesOnPageHide('own/workspace', id);
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      `/api/v1/workspaces/own%2Fworkspace/sessions/${id}/selkies/end`,
      { method: 'POST', keepalive: true, credentials: 'same-origin', mode: 'same-origin' },
    );
    expect(JSON.stringify(window.sessionStorage)).not.toContain(id);
    endSelkiesOnPageHide('other', 'invalid');
    expect(request).toHaveBeenCalledOnce();
  });

  it('consumes an exit marker only on a reload of the same workspace', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(undefined));
    const navigation = vi.fn().mockReturnValue([{ type: 'navigate' }]);
    vi.stubGlobal('performance', { getEntriesByType: navigation });
    endSelkiesOnPageHide('w1', id);
    expect(consumeSelkiesReloadMarker('w1')).toBe(false);
    navigation.mockReturnValue([{ type: 'reload' }]);
    expect(consumeSelkiesReloadMarker('another')).toBe(false);
    expect(consumeSelkiesReloadMarker('w1')).toBe(true);
    expect(consumeSelkiesReloadMarker('w1')).toBe(false);
  });

  it('does not retry after an old exit marker', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(undefined));
    vi.stubGlobal('performance', { getEntriesByType: () => [{ type: 'reload' }] });
    window.sessionStorage.setItem('waas.selkies.exit.w1', String(Date.now() - 60_000));
    expect(consumeSelkiesReloadMarker('w1')).toBe(false);
  });
});
