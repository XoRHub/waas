import { useEffect, useId, useRef, useState } from 'react';

import { selkiesBootstrapURL } from '@/lib/selkies';
export { selkiesBootstrapURL } from '@/lib/selkies';

const grantPattern = /^[A-Za-z0-9_-]{43}$/;

interface SelkiesViewerProps {
  sessionID: string;
  // This is the portal's configured streaming zone, not an arbitrary viewer URL.
  streamingZone: string;
  bootstrapGrant: string;
  onReconnect: () => void;
  onUseVNC?: () => void;
  clipboard?: { copy: boolean; paste: boolean };
  display?: { autoResize: boolean; multiScreen: boolean };
  labels: {
    viewer: string; opening: string; failed: string; reconnect: string; useVNC?: string;
    settings?: string; fit?: string; nativeSize?: string; fullscreen?: string;
    leaveFullscreen?: string; fullscreenFailed?: string; clipboardPolicy?: string;
    clipboardCopy?: string; clipboardPaste?: string; allowed?: string; blocked?: string;
    viewport?: string; autoResize?: string; fixedResolution?: string; secondDisplay?: string;
  };
}

export default function SelkiesViewer({
  sessionID,
  streamingZone,
  bootstrapGrant,
  onReconnect,
  onUseVNC,
  clipboard,
  display,
  labels,
}: SelkiesViewerProps) {
  const name = useId();
  const iframe = useRef<HTMLIFrameElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<'fit' | 'native'>('fit');
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const submitted = useRef('');
  const [submittedPage, setSubmittedPage] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const endpoint = selkiesBootstrapURL(sessionID, streamingZone)?.href;
  const valid = endpoint !== undefined && grantPattern.test(bootstrapGrant);

  useEffect(() => {
    if (!valid || !endpoint || !iframe.current || submitted.current === bootstrapGrant) return;
    submitted.current = bootstrapGrant;

    const form = document.createElement('form');
    form.method = 'POST';
    form.action = endpoint;
    form.target = name;
    form.hidden = true;
    const grant = document.createElement('input');
    grant.name = 'grant';
    grant.type = 'hidden';
    grant.value = bootstrapGrant;
    form.append(grant);
    document.body.append(form);
    try {
      form.submit();
    } finally {
      form.remove();
    }
  }, [bootstrapGrant, endpoint, name, valid]);

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === surface.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  const toggleFullscreen = async () => {
    const element = surface.current;
    if (!element || !document.fullscreenEnabled) return;
    setFullscreenError(false);
    try {
      if (document.fullscreenElement === element) await document.exitFullscreen();
      else await element.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  };

  const documentLoaded = () => {
    if (!submitted.current) return;
    setSubmittedPage(submitted.current);
    setLoaded(true);
    setFailed(false);
  };

  return (
    <div ref={surface} className="relative h-full w-full bg-black">
      {valid && (
        <div className={size === 'fit' ? 'h-full w-full' : 'h-full w-full overflow-auto'}>
          <iframe
            ref={iframe}
            name={name}
            title={labels.viewer}
            className={size === 'fit' ? 'block h-full w-full border-0' : 'block h-[1080px] w-[1920px] max-w-none border-0'}
            referrerPolicy="no-referrer"
            sandbox={display?.autoResize && display.multiScreen
              ? 'allow-scripts allow-same-origin allow-popups'
              : 'allow-scripts allow-same-origin'}
            allow="fullscreen"
            onLoad={documentLoaded}
            onError={() => setFailed(true)}
          />
        </div>
      )}
      {!valid || failed ? (
        <p role="alert">{labels.failed}</p>
      ) : !loaded || submittedPage !== bootstrapGrant ? (
        <p role="status">{labels.opening}</p>
      ) : null}
      {/* Keep the lower-right corner clear for the portal's floating session menu. */}
      <div className="absolute bottom-16 right-2 flex items-center gap-2 rounded bg-black/80 p-2 text-sm text-white">
        <details className="relative">
          <summary className="cursor-pointer">{labels.settings ?? 'Settings'}</summary>
          <div className="absolute bottom-full right-0 mb-2 w-56 space-y-3 rounded bg-slate-950 p-3">
            <label className="block">
              <span className="sr-only">{labels.viewport ?? 'Viewport size'}</span>
              <select value={size} onChange={(e) => setSize(e.currentTarget.value === 'native' ? 'native' : 'fit')}
                className="w-full rounded bg-slate-800 px-2 py-1 text-white">
                <option value="fit">{labels.fit ?? 'Fit to window'}</option>
                <option value="native">{labels.nativeSize ?? '1920 × 1080 viewport'}</option>
              </select>
            </label>
            {document.fullscreenEnabled && (
              <button type="button" onClick={() => void toggleFullscreen()}>
                {fullscreen ? labels.leaveFullscreen ?? 'Exit fullscreen' : labels.fullscreen ?? 'Enter fullscreen'}
              </button>
            )}
            {fullscreenError && <p role="status">{labels.fullscreenFailed ?? 'Fullscreen is unavailable.'}</p>}
            <div className="space-y-1 text-xs text-slate-300">
              <p>{display?.autoResize ? labels.autoResize ?? 'The remote desktop can resize automatically.' : labels.fixedResolution ?? 'Remote resolution is fixed.'}</p>
              {display?.autoResize && display.multiScreen && (
                <p>{labels.secondDisplay ?? 'Use the Selkies display menu to open a second monitor.'}</p>
              )}
              <p>{labels.clipboardCopy ?? 'Copy from desktop'}: {clipboard?.copy ? labels.allowed ?? 'Allowed' : labels.blocked ?? 'Blocked'}</p>
              <p>{labels.clipboardPaste ?? 'Paste into desktop'}: {clipboard?.paste ? labels.allowed ?? 'Allowed' : labels.blocked ?? 'Blocked'}</p>
              {(clipboard?.copy || clipboard?.paste) && (
                <p>{labels.clipboardPolicy ?? 'Use the viewer’s Clipboard panel for the directions this workspace allows.'}</p>
              )}
            </div>
          </div>
        </details>
        <button type="button" onClick={onReconnect}>
          {labels.reconnect}
        </button>
        {onUseVNC && (
          <button type="button" onClick={onUseVNC}>
            {labels.useVNC}
          </button>
        )}
      </div>
    </div>
  );
}
