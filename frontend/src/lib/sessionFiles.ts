import { agentPath } from '@/lib/agentPath';
import { keepAnnexCookieFresh, refreshAgentCookie } from '@/lib/annexCookie';
import type { SessionCapabilities } from '@/types';

export interface FileEntry {
  name: string;
  dir: boolean;
  /** Absent where the transport's listing carries none (SFTP). */
  size?: number;
}

/**
 * How the session menu's Files section reaches a session's files. Paths
 * are relative to the transport's root, '' being the root itself. A
 * failure rejects with the HTTP status the user is told about (403 denied
 * by policy, 413 over the upload limit, 0 anything else).
 */
export interface FilesTransport {
  /** guacd's SFTP on a remote machine: the root is the machine's `/`, an
   *  upload lands in the folder shown and the upload limit is per file. */
  sftp?: true;
  /** Keeps the transport usable while the section shows; returns the stop. */
  keepFresh?: () => () => void;
  /** Re-validates the session before a request. Resolves to the fresh
   *  capabilities, undefined when it failed. */
  refresh?: () => Promise<SessionCapabilities | undefined>;
  list: (dir: string) => Promise<FileEntry[]>;
  /** A file's link, where the browser can fetch it by itself… */
  href?: (path: string) => string;
  /** …else the transfer, through the session. */
  download?: (path: string, name: string) => Promise<void>;
  /** Resolves to how many files were stored, and in which folder. */
  upload: (files: File[], dir: string) => Promise<{ stored: number; dir: string }>;
}

/** Where the user is in the files, and their last transfer. */
export interface FilesState {
  dir: string;
  busy: 'upload' | 'download' | null;
  /** How many files the last upload stored. */
  uploaded: number | null;
  /** Bumped after an upload so the listing shows the new files. */
  generation: number;
}
export const FILES_AT_ROOT: FilesState = { dir: '', busy: null, uploaded: null, generation: 0 };

/**
 * The routes wwt serves under the session's agent path (lib/agentPath)
 * and relays to the waas-agent
 * container, each gated on the connection token's file-transfer grant.
 * Plain fetch, not the api client: the body is the sidecar's own JSON (no
 * envelope), and a 401 here — a session cookie wwt no longer accepts —
 * must not sign the user out of the portal the way an api-server 401 does.
 */
export function agentFiles(workspaceId: string, sessionId: string): FilesTransport {
  const path = agentPath(encodeURIComponent(sessionId));
  const url = `/${path}/waas/files`;
  return {
    // The download links are plain navigations riding the cookie, which
    // no viewer keeps valid for a guacd session.
    keepFresh: () => keepAnnexCookieFresh(path, workspaceId, sessionId, ''),
    // Every request rides the session cookie, which wwt only accepts while
    // the connection token inside it is valid: re-set it first,
    // best-effort — a refresh that fails leaves the request to answer 401
    // on its own.
    refresh: () =>
      refreshAgentCookie(workspaceId, sessionId).then(
        (r) => r.capabilities ?? undefined,
        () => undefined,
      ),
    list: async (dir) => {
      const r = await fetch(`${url}?path=${encodeURIComponent(dir)}`, {
        credentials: 'same-origin',
      });
      if (!r.ok) throw r.status;
      return (await r.json()) as FileEntry[];
    },
    href: (file) => `${url}/download?path=${encodeURIComponent(file)}`,
    upload: async (files) => {
      const form = new FormData();
      for (const f of files) form.append('files', f, f.name);
      const r = await fetch(`${url}/upload`, {
        method: 'POST',
        body: form,
        credentials: 'same-origin',
      });
      if (!r.ok) throw r.status;
      const { stored } = (await r.json()) as { stored: string[] };
      // Uploads land in ~/Uploads (the sidecar's default).
      return { stored: stored.length, dir: 'Uploads' };
    },
  };
}
