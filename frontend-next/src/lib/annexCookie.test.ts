// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { createApiMock } from '@/test/apiMock';
import {
  keepAnnexCookieFresh,
  refreshAgentCookie,
  refreshAnnexCookie,
  setAnnexCookie,
  tokenTTL,
} from './annexCookie';

const apiMock = createApiMock();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

/** An unsigned JWT whose payload carries exp (seconds). */
const jwt = (exp: number) => `h.${btoa(JSON.stringify({ exp })).replace(/=+$/, '')}.s`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  apiMock.api.post.mockReset();
});

describe('tokenTTL', () => {
  it('reads the remaining life from exp, 0 when unreadable', () => {
    const in5min = Math.floor(Date.now() / 1000) + 300;
    expect(tokenTTL(jwt(in5min))).toBeGreaterThan(290_000);
    expect(tokenTTL(jwt(in5min))).toBeLessThanOrEqual(300_000);
    expect(tokenTTL(jwt(Math.floor(Date.now() / 1000) - 10))).toBe(0);
    expect(tokenTTL('garbage')).toBe(0);
  });
});

describe('refreshAgentCookie', () => {
  it('mints a token for the open session and hands it to wwt', async () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 300);
    apiMock.api.post.mockResolvedValue({
      data: { sessionId: 's1', connectionToken: token, protocol: 'kasmvnc' },
    });
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);

    const minted = await refreshAgentCookie('w1', 's1');

    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/sessions/s1/token');
    expect(fetchMock).toHaveBeenCalledWith(
      `/p/agent/s1/waas/session?token=${encodeURIComponent(token)}`,
      expect.objectContaining({ credentials: 'same-origin' }),
    );
    expect(minted.connectionToken).toBe(token);
  });

  it('fails when wwt refuses the token', async () => {
    apiMock.api.post.mockResolvedValue({
      data: { sessionId: 's1', connectionToken: 'tok', protocol: 'kasmvnc' },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('no', { status: 401 }))),
    );

    await expect(refreshAgentCookie('w1', 's1')).rejects.toBe(401);
  });
});

describe('refreshAnnexCookie', () => {
  // A kasmvnc session: the desktop client's route and the agent's each
  // have their own cookie, set from the one token minted.
  it('re-sets every route of the session, each whatever the others answer', async () => {
    apiMock.api.post.mockResolvedValue({
      data: { sessionId: 's1', connectionToken: 'tok', protocol: 'kasmvnc' },
    });
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(new Response(null, { status: url.startsWith('/p/kasmvnc/') ? 409 : 204 })),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(refreshAnnexCookie(['p/kasmvnc/s1', 'p/agent/s1'], 'w1', 's1')).rejects.toBe(409);

    expect(apiMock.api.post).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/p/kasmvnc/s1/waas/session?token=tok',
      '/p/agent/s1/waas/session?token=tok',
    ]);
  });
});

describe('setAnnexCookie', () => {
  it('hands the token to the session route of wwt, encoded', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);

    await setAnnexCookie('p/selkies/s%201', 'tok+1');

    expect(fetchMock).toHaveBeenCalledWith(
      '/p/selkies/s%201/waas/session?token=tok%2B1',
      expect.objectContaining({ credentials: 'same-origin' }),
    );
  });

  it('rejects with the status when wwt refuses the token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('no', { status: 403 }))),
    );
    await expect(setAnnexCookie('p/selkies/s1', 'tok')).rejects.toBe(403);
  });
});

describe('keepAnnexCookieFresh', () => {
  const mint = (lifeSeconds: number) =>
    apiMock.api.post.mockImplementation(() =>
      Promise.resolve({
        data: {
          sessionId: 's1',
          connectionToken: jwt(Math.floor(Date.now() / 1000) + lifeSeconds),
          protocol: 'selkies',
        },
      }),
    );
  const stubFetch = () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('re-sets the cookie at half the token life, again and again, until stopped', async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch();
    mint(200);
    const stop = keepAnnexCookieFresh(
      'p/selkies/s1',
      'w1',
      's1',
      jwt(Math.floor(Date.now() / 1000) + 300),
    );

    await vi.advanceTimersByTimeAsync(149_000);
    expect(apiMock.api.post).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/sessions/s1/token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/^\/p\/selkies\/s1\/waas\/session\?token=/),
      expect.anything(),
    );

    // The next tick follows the NEW token's life (200 s).
    await vi.advanceTimersByTimeAsync(101_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    stop();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a failed refresh at the next tick, never faster than the floor', async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch();
    apiMock.api.post.mockRejectedValue(new Error('down'));
    // An unreadable token: no life to halve, the 30 s floor applies.
    const stop = keepAnnexCookieFresh('p/selkies/s1', 'w1', 's1', 'garbage');

    await vi.advanceTimersByTimeAsync(29_000);
    expect(apiMock.api.post).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(apiMock.api.post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(apiMock.api.post).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalled();
    stop();
  });

  // A kasmvnc session whose desktop has no agent: wwt answers 409 on the
  // agent route (a status, not the api-server's verdict on the session),
  // and the client's own cookie must still be kept alive.
  it('keeps re-setting every route while the agent one is refused', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(new Response(null, { status: url.startsWith('/p/agent/') ? 409 : 204 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    mint(300);
    const stop = keepAnnexCookieFresh(['p/kasmvnc/s1', 'p/agent/s1'], 'w1', 's1', 'garbage');

    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(apiMock.api.post).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url.split('/waas/')[0])).toEqual([
      '/p/kasmvnc/s1',
      '/p/agent/s1',
      '/p/kasmvnc/s1',
      '/p/agent/s1',
    ]);
    stop();
  });

  it('stops for good once the server says the session ended', async () => {
    vi.useFakeTimers();
    stubFetch();
    apiMock.api.post.mockRejectedValue(
      new ApiError({ type: 'about:blank', title: 'Conflict', status: 409 }),
    );
    keepAnnexCookieFresh('p/agent/s1', 'w1', 's1', '');

    await vi.advanceTimersByTimeAsync(31_000);
    expect(apiMock.api.post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(apiMock.api.post).toHaveBeenCalledTimes(1);
  });
});
