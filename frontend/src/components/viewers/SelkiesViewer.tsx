import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { keepAnnexCookieFresh, setAnnexCookie } from '@/lib/annexCookie';
import { selkiesPath } from '@/lib/selkiesPath';
import { forwardKey } from '@/components/viewers/forwardKey';
import { watchActivity } from '@/components/viewers/activity';
import type { ViewerHandle, ViewerProps } from '@/components/viewers/types';

/**
 * Selkies ships its own web client: wwt reverse-proxies the whole app
 * (assets, API, WebSocket) under /p/selkies/{session}/, embedded here as
 * an iframe. Clipboard, files and audio are the client's own, under the
 * settings the operator stamps from the workspace policy. Unmounting the
 * iframe closes its WebSocket: that is the session's disconnect.
 */
export const SelkiesViewer = forwardRef<ViewerHandle, ViewerProps>(function SelkiesViewer(
  { result, workspaceId, onStateChange, onEnd, onActivity, autoFocus },
  ref,
) {
  const { t } = useTranslation();
  const path = selkiesPath(encodeURIComponent(result.sessionId));
  // The client is loaded only once wwt holds the session cookie, and
  // WITHOUT the token in its URL: Selkies has a `token` query parameter of
  // its own, which its client would carry on to every later request, where
  // wwt would read it, once expired, ahead of the refreshed cookie.
  const [ready, setReady] = useState(false);

  useImperativeHandle(ref, () => ({
    disconnect: () => onEnd('disconnected'),
    // The menu offers no manual exchange on selkies (menu.ts).
    sendClipboard: () => undefined,
  }));

  useEffect(() => {
    // The Selkies client refuses to run outside a secure context (it
    // decodes with WebCodecs): say so instead of framing its refusal.
    if (!window.isSecureContext) {
      onEnd('failed', false, t('connect.insecureContext'));
      return;
    }
    let cancelled = false;
    let stopRefresh: (() => void) | undefined;
    setAnnexCookie(path, result.connectionToken).then(
      () => {
        if (cancelled) return;
        setReady(true);
        stopRefresh = keepAnnexCookieFresh(
          path,
          workspaceId,
          result.sessionId,
          result.connectionToken,
        );
      },
      () => {
        if (!cancelled) onEnd('failed');
      },
    );
    return () => {
      cancelled = true;
      stopRefresh?.();
    };
  }, [path, result, workspaceId, onEnd, t]);

  if (!ready) return null;
  return (
    <iframe
      // Trailing slash: the client reads its route prefix from its own URL.
      src={`/${path}/`}
      title={t('connect.desktopFrame', 'Remote desktop')}
      className="absolute inset-0 h-full w-full border-0"
      onLoad={(e) => {
        const frame = e.currentTarget;
        const doc = frame.contentDocument;
        // The client reports nothing to its parent, so a loaded client page
        // is the connection. A page that is not the client is an error
        // page instead: wwt refusing the request in plain text (ended
        // session), or an ingress 502/503, which runs no script.
        if (doc?.contentType !== 'text/html' || doc.scripts.length === 0) {
          onEnd('failed');
          return;
        }
        // Bound to this document's window: it dies with it.
        frame.contentWindow?.addEventListener('keydown', forwardKey, true);
        if (frame.contentWindow) watchActivity(frame.contentWindow, onActivity);
        onStateChange('connected');
        if (autoFocus) frame.focus();
      }}
    />
  );
});
