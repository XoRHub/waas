import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnexCookie } from '@/hooks/useAnnexCookie';
import { desktopRoute } from '@/lib/desktopRoute';
import { selkiesPath } from '@/lib/selkiesPath';
import { DesktopFrame, type DesktopFrameHandle } from '@/components/viewers/DesktopFrame';
import type { ViewerHandle, ViewerProps } from '@/components/viewers/types';

/**
 * Selkies ships its own web client: wwt reverse-proxies the whole app
 * (assets, API, WebSocket) under /p/selkies/{session}/, embedded here
 * through the session's wrapper page (DesktopFrame), the same-origin
 * parent its client posts to. Clipboard, files and audio are the client's
 * own, under the settings the operator stamps from the workspace policy.
 * Unmounting the iframe closes its WebSocket: that is the session's
 * disconnect.
 */
export const SelkiesViewer = forwardRef<ViewerHandle, ViewerProps>(function SelkiesViewer(
  { result, workspaceId, onStateChange, onEnd, onActivity, autoFocus },
  ref,
) {
  const { t } = useTranslation();
  const frameRef = useRef<DesktopFrameHandle>(null);
  const caps = result.capabilities;
  const path = desktopRoute(selkiesPath(encodeURIComponent(result.sessionId)), result.desktopsHost);
  // The Selkies client refuses to run outside a secure context (it
  // decodes with WebCodecs): say so instead of framing its refusal.
  const secure = window.isSecureContext;
  useEffect(() => {
    if (!secure) onEnd('failed', false, t('connect.insecureContext'));
  }, [secure, onEnd, t]);
  // The client is loaded WITHOUT the token in its URL: besides what the
  // hook says of it, Selkies has a `token` query parameter of its own,
  // which its client would carry on to every later request, where wwt
  // would read it, once expired, ahead of the refreshed cookie.
  const ready = useAnnexCookie(path, result, workspaceId, () => onEnd('failed'), {
    enabled: secure,
  });

  useImperativeHandle(ref, () => ({
    disconnect: () => onEnd('disconnected'),
    // The menu offers no manual exchange on selkies (menu.ts).
    sendClipboard: () => undefined,
  }));

  if (!ready) return null;
  return (
    <DesktopFrame
      ref={frameRef}
      path={path}
      capabilities={caps}
      // The client asks for its devices itself, under the settings the
      // operator stamps; the policy models these two only.
      features={[
        caps?.microphone && 'microphone',
        caps?.audioPlayback && 'autoplay',
        'camera',
        'gamepad',
        'fullscreen',
      ]}
      // The client reports nothing to its parent, so a loaded client page
      // is the connection (each of them: the client may reload itself).
      onReady={() => frameRef.current?.awaitFrame()}
      onDrawn={() => {
        onStateChange('connected');
        if (autoFocus) frameRef.current?.focusOnce();
      }}
      onFailed={() => onEnd('failed')}
      onActivity={onActivity}
    />
  );
});
