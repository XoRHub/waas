import { useEffect, useId, useRef, useState } from 'react';

import { selkiesBootstrapURL } from '@/lib/selkies';
export { selkiesBootstrapURL } from '@/lib/selkies';

const grantPattern = /^[A-Za-z0-9_-]{43}$/;

interface SelkiesViewerProps {
  sessionID: string;
  // This is the portal's configured streaming zone, not an arbitrary viewer URL.
  streamingZone: string;
  bootstrapGrant: string;
  display?: { autoResize: boolean; multiScreen: boolean };
  labels: {
    viewer: string;
    opening: string;
    failed: string;
  };
}

export default function SelkiesViewer({
  sessionID,
  streamingZone,
  bootstrapGrant,
  display,
  labels,
}: SelkiesViewerProps) {
  const name = useId();
  const iframe = useRef<HTMLIFrameElement>(null);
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

  const documentLoaded = () => {
    if (!submitted.current) return;
    setSubmittedPage(submitted.current);
    setLoaded(true);
    setFailed(false);
  };

  return (
    <div className="relative h-full w-full bg-black">
      {valid && (
        <iframe
          ref={iframe}
          name={name}
          title={labels.viewer}
          className="block h-full w-full border-0"
          referrerPolicy="no-referrer"
          sandbox={
            display?.autoResize && display.multiScreen
              ? 'allow-scripts allow-same-origin allow-popups'
              : 'allow-scripts allow-same-origin'
          }
          allow="fullscreen"
          onLoad={documentLoaded}
          onError={() => setFailed(true)}
        />
      )}
      {!valid || failed ? (
        <p role="alert">{labels.failed}</p>
      ) : !loaded || submittedPage !== bootstrapGrant ? (
        <p role="status">{labels.opening}</p>
      ) : null}
    </div>
  );
}
