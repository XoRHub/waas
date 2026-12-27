// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { SessionFiles } from './SessionFiles';

// The token refresh goes through the api client; the files routes do not.
const apiMock = createApiMock();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const home = [
  { name: 'Documents', dir: true, size: 4096, mtime: '2026-10-23T00:00:00Z' },
  { name: 'notes.txt', dir: false, size: 1536, mtime: '2026-10-23T00:00:00Z' },
];
const documents = [
  { name: 'report.pdf', dir: false, size: 5 << 20, mtime: '2026-10-23T00:00:00Z' },
];

// The routes wwt serves under the session's agent path, by (method, path, query);
// the cookie refresh answers 204 for every session.
function stubFiles(routes: Record<string, () => Response>) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (/^\/p\/[a-z]+\/[^/]+\/waas\/session\?token=tok$/.test(url)) {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    const key = `${init?.method ?? 'GET'} ${url}`;
    const route = routes[key];
    return Promise.resolve(route ? route() : new Response('nope', { status: 500 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  apiMock.api.post.mockResolvedValue({
    data: { sessionId: 's1', connectionToken: 'tok', protocol: 'kasmvnc' },
  });
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  apiMock.api.post.mockClear();
});

describe('SessionFiles', () => {
  // A guacd session: the same routes under /p/agent, the cookie set there.
  it('addresses the path it is given', async () => {
    const fetchMock = stubFiles({ 'GET /p/agent/s1/waas/files?path=': () => json(home) });
    renderWithProviders(
      <SessionFiles
        path="p/agent/s1"
        workspaceId="w1"
        sessionId="s1"
        canUpload={false}
        canDownload
      />,
    );
    expect(await screen.findByText('notes.txt')).toHaveAttribute(
      'href',
      '/p/agent/s1/waas/files/download?path=notes.txt',
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/p/agent/s1/waas/session?token=tok',
      '/p/agent/s1/waas/files?path=',
    ]);
  });

  it('browses the home, follows folders and links downloads to the gated route', async () => {
    const fetchMock = stubFiles({
      'GET /p/kasmvnc/s1/waas/files?path=': () => json(home),
      'GET /p/kasmvnc/s1/waas/files?path=Documents': () => json(documents),
    });
    renderWithProviders(
      <SessionFiles
        path="p/kasmvnc/s1"
        workspaceId="w1"
        sessionId="s1"
        canUpload={false}
        canDownload
      />,
    );

    expect(await screen.findByText('notes.txt')).toHaveAttribute(
      'href',
      '/p/kasmvnc/s1/waas/files/download?path=notes.txt',
    );
    expect(screen.getByText('1.5 KiB')).toBeInTheDocument();
    // Download only: no upload control.
    expect(screen.queryByText('Upload files…')).toBeNull();
    expect(screen.getByText(/Uploading is denied/)).toBeInTheDocument();
    // The cookie is re-set from a fresh token BEFORE the listing rides it.
    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/sessions/s1/token');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      '/p/kasmvnc/s1/waas/session?token=tok',
      '/p/kasmvnc/s1/waas/files?path=',
    ]);

    await userEvent.click(screen.getByRole('button', { name: /Documents/ }));
    expect(await screen.findByText('report.pdf')).toHaveAttribute(
      'href',
      '/p/kasmvnc/s1/waas/files/download?path=Documents%2Freport.pdf',
    );
    expect(screen.getByText('5 MiB')).toBeInTheDocument();
    // The requests ride the session cookie, never the api client.
    expect(fetchMock).toHaveBeenCalledWith(
      '/p/kasmvnc/s1/waas/files?path=Documents',
      expect.objectContaining({ credentials: 'same-origin' }),
    );

    // Breadcrumb: back home.
    await userEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(await screen.findByText('notes.txt')).toBeInTheDocument();
  });

  it('uploads into Uploads and shows them; files are not download links without the grant', async () => {
    const uploads = [{ name: 'a.txt', dir: false, size: 3, mtime: '2026-10-23T00:00:00Z' }];
    const fetchMock = stubFiles({
      'GET /p/kasmvnc/s1/waas/files?path=': () => json(home),
      'GET /p/kasmvnc/s1/waas/files?path=Uploads': () => json(uploads),
      'POST /p/kasmvnc/s1/waas/files/upload': () => json({ stored: ['a.txt'] }),
    });
    const onActivity = vi.fn();
    renderWithProviders(
      <SessionFiles
        path="p/kasmvnc/s1"
        workspaceId="w1"
        sessionId="s1"
        canUpload
        canDownload={false}
        onActivity={onActivity}
      />,
    );

    // Upload only: the file is listed, locked, not a link.
    expect(await screen.findByText(/notes.txt/)).not.toHaveAttribute('href');
    expect(screen.getByTitle('Denied by your policy')).toBeInTheDocument();

    const input = screen.getByLabelText('Upload files…') as HTMLInputElement;
    await userEvent.upload(input, new File(['abc'], 'a.txt', { type: 'text/plain' }));

    expect(await screen.findByText('1 file uploaded to Uploads')).toBeInTheDocument();
    expect(await screen.findByText(/a.txt/)).toBeInTheDocument();
    // A transfer is activity for the session's idle timer.
    expect(onActivity).toHaveBeenCalled();
    const urls = fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`);
    const post = urls.indexOf('POST /p/kasmvnc/s1/waas/files/upload');
    expect(post).toBeGreaterThan(0);
    // A fresh cookie right before the upload too (a large one may outlive
    // the token otherwise).
    expect(urls[post - 1]).toBe('GET /p/kasmvnc/s1/waas/session?token=tok');
    const postCall = fetchMock.mock.calls[post];
    expect((postCall[1]?.body as FormData).getAll('files')).toHaveLength(1);
  });

  it('shows the upload cap and refuses a selection over it without sending it', async () => {
    let answer = () => json({ stored: ['a.bin', 'b.bin'] });
    const fetchMock = stubFiles({
      'GET /p/kasmvnc/s1/waas/files?path=': () => json(home),
      'GET /p/kasmvnc/s1/waas/files?path=Uploads': () => json([]),
      'POST /p/kasmvnc/s1/waas/files/upload': () => answer(),
    });
    // The policy changed since /connect: the refreshed token's cap wins.
    apiMock.api.post.mockResolvedValue({
      data: { connectionToken: 'tok', capabilities: { fileUploadMaxBytes: 2048 } },
    });
    renderWithProviders(
      <SessionFiles
        path="p/kasmvnc/s1"
        workspaceId="w1"
        sessionId="s1"
        canUpload
        canDownload
        maxUploadBytes={4096}
      />,
    );
    await screen.findByText('notes.txt');
    expect(await screen.findByText(/Upload limit: 2 KiB per upload/)).toBeInTheDocument();
    const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').length;
    const input = screen.getByLabelText('Upload files…');

    // The cap is on the whole selection: 1024 + 1025 bytes is one over.
    await userEvent.upload(input, [
      new File(['x'.repeat(1024)], 'a.bin'),
      new File(['x'.repeat(1025)], 'b.bin'),
    ]);
    expect(await screen.findByText(/Too large/)).toBeInTheDocument();
    expect(posts()).toBe(0);

    // File bytes at the cap pass the pre-check, but the server also counts
    // the multipart framing and answers 413.
    answer = () => new Response('too big', { status: 413 });
    await userEvent.upload(input, [
      new File(['x'.repeat(1024)], 'a.bin'),
      new File(['x'.repeat(1024)], 'b.bin'),
    ]);
    await waitFor(() => expect(posts()).toBe(1));
    expect(await screen.findByText(/Too large/)).toBeInTheDocument();

    // Under the cap, framing included: stored, and the refusal clears.
    answer = () => json({ stored: ['a.bin'] });
    await userEvent.upload(input, new File(['x'], 'a.bin'));
    expect(await screen.findByText('1 file uploaded to Uploads')).toBeInTheDocument();
    expect(screen.queryByText(/Too large/)).toBeNull();
  });

  it('names the gate on 403, the cap on 413, the sidecar on 503 and the cookie on 401', async () => {
    stubFiles({
      'GET /p/kasmvnc/s1/waas/files?path=': () => json(home),
      'POST /p/kasmvnc/s1/waas/files/upload': () => new Response('too big', { status: 413 }),
    });
    renderWithProviders(
      <SessionFiles path="p/kasmvnc/s1" workspaceId="w1" sessionId="s1" canUpload canDownload />,
    );
    await screen.findByText('notes.txt');
    await userEvent.upload(
      screen.getByLabelText('Upload files…'),
      new File(['x'.repeat(10)], 'big.bin'),
    );
    expect(await screen.findByText(/Too large/)).toBeInTheDocument();

    stubFiles({ 'GET /p/kasmvnc/s2/waas/files?path=': () => new Response('no', { status: 403 }) });
    renderWithProviders(
      <SessionFiles path="p/kasmvnc/s2" workspaceId="w1" sessionId="s2" canUpload canDownload />,
    );
    expect(await screen.findByText('Denied by your policy')).toBeInTheDocument();

    stubFiles({ 'GET /p/kasmvnc/s3/waas/files?path=': () => new Response('no', { status: 503 }) });
    renderWithProviders(
      <SessionFiles path="p/kasmvnc/s3" workspaceId="w1" sessionId="s3" canUpload canDownload />,
    );
    await waitFor(() =>
      expect(screen.getByText(/not available on this workspace/)).toBeInTheDocument(),
    );

    // The refresh failed (session ended underneath) and wwt refuses the
    // stale cookie: the listing says so instead of a generic error.
    stubFiles({ 'GET /p/kasmvnc/s4/waas/files?path=': () => new Response('no', { status: 401 }) });
    apiMock.api.post.mockRejectedValue(new Error('409 session already ended'));
    renderWithProviders(
      <SessionFiles path="p/kasmvnc/s4" workspaceId="w1" sessionId="s4" canUpload canDownload />,
    );
    expect(await screen.findByText(/Session expired/)).toBeInTheDocument();
  });
});
