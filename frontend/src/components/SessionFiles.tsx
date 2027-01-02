import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import type { FileEntry, FilesState, FilesTransport } from '@/lib/sessionFiles';
import { useToastStore } from '@/stores/toastStore';

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

// The HTTP status a request failed with, as the user reads it. 401 is the
// cookie: refreshed before every request here, so it only remains when
// the refresh itself could not run (the session ended underneath).
function errorText(t: TFunction, status: number): string {
  switch (status) {
    case 401:
      return t('overlay.filesExpired');
    case 403:
      return t('overlay.deniedByPolicy');
    case 413:
      return t('overlay.filesTooLarge');
    case 503:
      return t('overlay.filesUnavailable');
    default:
      return t('overlay.filesError');
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? Number(v.toFixed(1)) : Math.round(v)} ${units[i]}`;
}

/**
 * Files section of the session menu: browse, download and upload over the
 * session's transport — the waas-agent next to an in-cluster desktop
 * (kasmvnc; vnc once the template declares the agent: the workspace home,
 * uploads into Uploads), or guacd's SFTP on a remote machine (its whole
 * filesystem, uploads into the folder shown). Exactly what the user's
 * policy grants (the overlay only mounts it with at least one direction;
 * wwt enforces each transfer regardless of what is rendered).
 */
export function SessionFiles({
  transport,
  canUpload,
  canDownload,
  maxUploadBytes,
  onActivity,
  state: [{ dir, busy, uploaded, generation }, setState],
}: {
  /** Stable for the session: a new one restarts the listing. */
  transport: FilesTransport;
  canUpload: boolean;
  canDownload: boolean;
  /** The cap on one upload at /connect; each token refresh updates it. */
  maxUploadBytes?: number;
  /** Feeds the session's idle timer while a transfer runs. */
  onActivity?: () => void;
  /** The caller's: a transfer outlives this section, which the session menu
   *  unmounts when it closes. */
  state: [FilesState, Dispatch<SetStateAction<FilesState>>];
}) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(maxUploadBytes);
  const patch = (change: Partial<FilesState>) => setState((s) => ({ ...s, ...change }));
  const setDir = (dir: string) => patch({ dir });
  // The last listing received, with the request it answers.
  const [listing, setListing] = useState<{
    transport: FilesTransport;
    dir: string;
    generation: number;
    entries: FileEntry[];
  } | null>(null);
  // Failures are kept as the status they came with and worded at render.
  const [error, setError] = useState<number | null>(null);

  // null while the folder shown is loading or could not be listed: the
  // listing of another folder says nothing of it.
  const shown = listing?.transport === transport && listing.dir === dir ? listing : null;
  const entries = shown?.entries ?? null;
  // What the folder holds now: a listing from before an upload stays on
  // screen while the next one loads, but no longer says what is in there.
  const current = shown?.generation === generation ? shown.entries : null;

  useEffect(() => transport.keepFresh?.(), [transport]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(transport.refresh?.())
      .then((caps) => {
        if (caps) setLimit(caps.fileUploadMaxBytes);
        return transport.list(dir);
      })
      .then((list) => {
        if (cancelled) return;
        setListing({ transport, dir, generation, entries: list });
        setError(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setListing(null);
        setError(typeof e === 'number' ? e : 0);
      });
    return () => {
      cancelled = true;
    };
  }, [transport, dir, generation]);

  // Runs one transfer. Its failure goes to the toast: the menu may be
  // closed by then.
  const transfer = async (kind: 'upload' | 'download', run: () => Promise<void>) => {
    patch({ busy: kind });
    useToastStore.getState().dismiss();
    // A transfer in progress is not an idle session, however long it
    // runs and whether or not the menu stays open.
    const keepActive = setInterval(() => onActivity?.(), 10_000);
    try {
      await run();
    } catch (e: unknown) {
      const reason = errorText(t, typeof e === 'number' ? e : 0);
      useToastStore.getState().show(t('overlay.filesTransferFailed', { reason }));
    } finally {
      clearInterval(keepActive);
      onActivity?.();
      patch({ busy: null });
    }
  };

  const upload = (picked: FileList | null) => {
    if (!picked || picked.length === 0) return;
    // Read before any await: the input is reset as soon as this returns.
    const files = Array.from(picked);
    // SFTP writes over a file of the same name, emptying it first. The
    // current listing is all the portal knows of the folder: without one,
    // any of the files may be a replacement.
    if (transport.sftp) {
      const replaced = files.filter((f) => current?.some((e) => e.name === f.name));
      const question = !current
        ? t('overlay.filesReplaceUnknownConfirm')
        : replaced.length > 0
          ? t('overlay.filesReplaceConfirm', { names: replaced.map((f) => f.name).join(', ') })
          : null;
      if (question && !window.confirm(question)) return;
    }
    patch({ uploaded: null });
    // What the cap bounds: the whole request, or each file over SFTP.
    const sizes = files.map((f) => f.size);
    const size = transport.sftp ? Math.max(...sizes) : sizes.reduce((n, s) => n + s, 0);
    void transfer('upload', async () => {
      const caps = await transport.refresh?.();
      if (caps) setLimit(caps.fileUploadMaxBytes);
      // Spares a doomed transfer. A lower bound only: the agent's route
      // counts the multipart framing too, and wwt enforces the cap
      // whatever happens here. A transport that refreshes checks the fresh
      // cap alone: none (refresh failed) = no client-side refusal.
      const cap = transport.refresh ? caps?.fileUploadMaxBytes : limit;
      if (cap && size > cap) throw 413;
      const done = await transport.upload(files, dir);
      // Show where they landed.
      setState((s) => ({
        ...s,
        uploaded: done.stored,
        dir: done.dir,
        generation: s.generation + 1,
      }));
    });
  };

  const segments = dir ? dir.split('/') : [];

  return (
    <div className="space-y-2">
      {/* Breadcrumb: Home / a / b, each a jump. */}
      <div className="flex flex-wrap items-center gap-1">
        <button
          onClick={() => setDir('')}
          className={
            segments.length ? 'focus-ring hover:underline' : 'focus-ring font-medium text-ink'
          }
        >
          {transport.sftp ? '/' : t('overlay.filesHome')}
        </button>
        {segments.map((s, i) => (
          <span key={i} className="flex items-center gap-1">
            <span className="text-muted">/</span>
            <button
              onClick={() => setDir(segments.slice(0, i + 1).join('/'))}
              className={
                i === segments.length - 1
                  ? 'focus-ring font-medium text-ink'
                  : 'focus-ring hover:underline'
              }
            >
              {s}
            </button>
          </span>
        ))}
      </div>

      {error !== null ? (
        <p className="text-wait-fg">{errorText(t, error)}</p>
      ) : entries === null ? (
        <p className="text-muted">…</p>
      ) : entries.length === 0 ? (
        <p className="text-muted">{t('overlay.filesEmpty')}</p>
      ) : (
        <ul className="max-h-48 divide-y divide-line overflow-y-auto rounded-control border border-line">
          {entries.map((e) => (
            <li key={e.name} className="flex items-center justify-between gap-2 px-3 py-1.5">
              {e.dir ? (
                <button
                  onClick={() => setDir(join(dir, e.name))}
                  className="focus-ring truncate text-left hover:underline"
                >
                  <Icon name="folder" className="mr-1.5 inline size-4.5" />
                  {e.name}
                </button>
              ) : canDownload && transport.href ? (
                <a
                  href={transport.href(join(dir, e.name))}
                  download={e.name}
                  className="focus-ring truncate hover:underline"
                >
                  {e.name}
                </a>
              ) : canDownload ? (
                <button
                  disabled={busy !== null}
                  onClick={() =>
                    void transfer('download', async () =>
                      transport.download?.(join(dir, e.name), e.name),
                    )
                  }
                  className="focus-ring truncate text-left hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {e.name}
                </button>
              ) : (
                <span className="truncate text-muted" title={t('overlay.deniedByPolicy')}>
                  {e.name} <Icon name="lock" className="inline size-4" />
                </span>
              )}
              {!e.dir && e.size !== undefined && (
                <span className="shrink-0 text-muted">{formatSize(e.size)}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {canUpload && (
        <label className="relative block w-full cursor-pointer rounded-control border border-dashed border-line-strong px-3 py-3 text-center text-base font-semibold hover:bg-soft has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-40 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus">
          <input
            type="file"
            multiple
            className="sr-only"
            disabled={busy !== null}
            onChange={(e) => {
              upload(e.target.files);
              e.target.value = '';
            }}
          />
          {busy === 'upload' ? t('overlay.filesUploading') : t('overlay.filesUpload')}
        </label>
      )}
      {busy === 'download' && <p className="text-muted">{t('overlay.filesDownloading')}</p>}
      {uploaded !== null && (
        <p className="text-muted">
          {t(transport.sftp ? 'overlay.filesUploadedHere' : 'overlay.filesUploaded', {
            count: uploaded,
          })}
        </p>
      )}
      <p className="text-muted">
        {t(
          `overlay.filesHint${transport.sftp ? 'Remote' : ''}${
            canUpload && canDownload ? '' : canUpload ? 'UploadOnly' : 'DownloadOnly'
          }`,
        )}
        {canUpload &&
          !!limit &&
          ` ${t(transport.sftp ? 'overlay.filesUploadLimitPerFile' : 'overlay.filesUploadLimit', { size: formatSize(limit) })}`}
      </p>
    </div>
  );
}
