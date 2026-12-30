import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ClipboardStatus } from '@/components/sessionOverlay/ClipboardStatus';
import { OverlayToggle } from '@/components/sessionOverlay/OverlayToggle';
import { Section } from '@/components/sessionOverlay/Section';
import { UnenforcedWarning } from '@/components/sessionOverlay/UnenforcedWarning';
import { hasClipboardApi } from '@/lib/clipboard';
import type { ClipboardDirection, MenuSection } from '@/lib/viewers/menu';

export function ClipboardSection({
  section,
  protocol,
  copyOn,
  pasteOn,
  onToggle,
  received,
  draft,
  onDraftChange,
  onSend,
}: {
  section: Extract<MenuSection, { id: 'clipboard' }>;
  protocol: string;
  /** Live toggle state; null until the user flips it: the grant stands. */
  copyOn: boolean | null;
  pasteOn: boolean | null;
  onToggle: (direction: 'copy' | 'paste', enabled: boolean) => void;
  received: string;
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: () => void;
}) {
  const { t } = useTranslation();
  const receivedId = useId();
  const [copied, setCopied] = useState<string>();
  // A denied direction names its gate: the user's own disable-* connection
  // setting (undoable: re-enable there, reconnect) reads differently from
  // an admin policy denial — mislabeling one as the other was a bug.
  const deniedText = (d: ClipboardDirection) =>
    t(d.deniedBy === 'settings' ? 'overlay.disabledBySettings' : 'overlay.deniedByPolicy');
  const effCopy = copyOn ?? section.copy.allowed;
  const effPaste = pasteOn ?? section.paste.allowed;
  const state = effCopy
    ? effPaste
      ? 'overlay.clipboardOn'
      : 'overlay.clipboardCopyOnly'
    : effPaste
      ? 'overlay.clipboardPasteOnly'
      : 'overlay.clipboardOff';
  return (
    <Section icon="clipboard" title={t('overlay.clipboard')} value={t(state)}>
      {section.live ? (
        <>
          <OverlayToggle
            label={t('overlay.clipboardCopy')}
            live
            checked={effCopy}
            allowed={section.copy.allowed}
            deniedReason={deniedText(section.copy)}
            onChange={(v) => onToggle('copy', v)}
          />
          <OverlayToggle
            label={t('overlay.clipboardPaste')}
            live
            checked={effPaste}
            allowed={section.paste.allowed}
            deniedReason={deniedText(section.paste)}
            onChange={(v) => onToggle('paste', v)}
          />
        </>
      ) : (
        /* Enforced in the desktop itself (kasmvnc: data_loss_prevention
           in kasmvnc.yaml), so wwt cannot flip it live: the enforced
           state is shown read-only instead of dead toggles, straight
           from the grants so it never drifts from what is enforced. */
        <div>
          <ClipboardStatus
            label={t('overlay.clipboardCopy')}
            allowed={section.copy.allowed}
            allowedText={t('overlay.clipboardAllowed')}
            deniedText={deniedText(section.copy)}
          />
          <ClipboardStatus
            label={t('overlay.clipboardPaste')}
            allowed={section.paste.allowed}
            allowedText={t('overlay.clipboardAllowed')}
            deniedText={deniedText(section.paste)}
          />
          <p className="text-muted">
            {t('overlay.clipboardNative', { client: section.nativeClient })}
          </p>
        </div>
      )}
      {section.unenforced && <UnenforcedWarning protocol={protocol} />}

      {/* Manual exchange: the fallback wherever the portal reaches the
          session's clipboard, kasmvnc included (through the client's
          clipboardsnd/clipboardrx messages); not on selkies (menu.ts).
          Remote→local has no other path without the Clipboard API
          (plain HTTP, or Firefox denying readText); it also makes
          clipboard flows verifiable regardless of browser
          permissions. */}
      {section.manual && (
        <>
          {!hasClipboardApi() && (
            <p className="text-wait-fg">{t('overlay.clipboardInsecureHint')}</p>
          )}
          <div className="space-y-1.5">
            <p id={receivedId} className="font-semibold">
              {t('overlay.clipboardReceived')}
            </p>
            {effCopy && received ? (
              <div className="flex items-start gap-1 rounded-control bg-soft p-1">
                <textarea
                  readOnly
                  aria-labelledby={receivedId}
                  value={received}
                  rows={2}
                  onFocus={(e) => e.target.select()}
                  className="focus-ring field-sizing-content max-h-24 min-w-0 flex-1 resize-none rounded-control bg-soft px-2 py-1.5 font-mono text-ink"
                />
                {hasClipboardApi() && (
                  <button
                    type="button"
                    onClick={() =>
                      void navigator.clipboard.writeText(received).then(
                        () => setCopied(received),
                        () => undefined, // refused: the text is there to select
                      )
                    }
                    className="btn font-semibold hover:bg-tint hover:text-on-tint"
                  >
                    {t(
                      copied === received
                        ? 'overlay.clipboardCopied'
                        : 'overlay.clipboardCopyReceived',
                    )}
                  </button>
                )}
              </div>
            ) : (
              <p className="text-muted">
                {effCopy
                  ? t('overlay.clipboardReceivedEmpty')
                  : section.copy.allowed
                    ? t('overlay.clipboardOff')
                    : deniedText(section.copy)}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <label className="block space-y-1.5">
              <span className="font-semibold">{t('overlay.clipboardSendLabel')}</span>
              <textarea
                value={draft}
                onChange={(e) => onDraftChange(e.target.value)}
                placeholder={t('overlay.clipboardSendPlaceholder')}
                rows={2}
                disabled={!effPaste}
                className="field"
              />
            </label>
            <button
              type="button"
              onClick={onSend}
              disabled={!effPaste || draft === ''}
              className="btn-outline w-full py-2 text-base"
            >
              {t('overlay.clipboardSend')}
            </button>
          </div>
        </>
      )}
    </Section>
  );
}
