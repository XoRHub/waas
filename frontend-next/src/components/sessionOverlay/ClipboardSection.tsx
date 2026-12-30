import { useTranslation } from 'react-i18next';
import { ClipboardStatus } from '@/components/sessionOverlay/ClipboardStatus';
import { OverlayToggle } from '@/components/sessionOverlay/OverlayToggle';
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
  // A denied direction names its gate: the user's own disable-* connection
  // setting (undoable: re-enable there, reconnect) reads differently from
  // an admin policy denial — mislabeling one as the other was a bug.
  const deniedText = (d: ClipboardDirection) =>
    t(d.deniedBy === 'settings' ? 'overlay.disabledBySettings' : 'overlay.deniedByPolicy');
  const effCopy = copyOn ?? section.copy.allowed;
  const effPaste = pasteOn ?? section.paste.allowed;
  return (
    <section className="space-y-2">
      <h4 className="text-xs uppercase tracking-wide text-slate-400">{t('overlay.clipboard')}</h4>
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
        <div className="space-y-1.5">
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
          <p className="text-[11px] text-slate-500">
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
        <details className="rounded-md bg-slate-800/60 px-3 py-1.5">
          <summary className="cursor-pointer text-slate-300">
            {t('overlay.clipboardManual')}
          </summary>
          <div className="mt-2 space-y-2">
            {!hasClipboardApi() && (
              <p className="text-[11px] text-amber-300/90">{t('overlay.clipboardInsecureHint')}</p>
            )}
            <div className="space-y-1">
              <p className="text-[11px] uppercase tracking-wide text-slate-400">
                {t('overlay.clipboardReceived')}
              </p>
              {effCopy && received ? (
                <textarea
                  readOnly
                  value={received}
                  rows={3}
                  onFocus={(e) => e.target.select()}
                  className="w-full rounded-md bg-slate-950/60 p-2 text-xs text-slate-100"
                />
              ) : (
                <p className="text-[11px] text-slate-500">
                  {effCopy ? t('overlay.clipboardReceivedEmpty') : deniedText(section.copy)}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <textarea
                value={draft}
                onChange={(e) => onDraftChange(e.target.value)}
                placeholder={t('overlay.clipboardSendPlaceholder')}
                rows={2}
                disabled={!effPaste}
                className="w-full rounded-md bg-slate-950/60 p-2 text-xs text-slate-100 disabled:opacity-40"
              />
              <button
                onClick={onSend}
                disabled={!effPaste || draft === ''}
                className="w-full rounded-md bg-slate-700/70 px-3 py-1.5 text-left hover:bg-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t('overlay.clipboardSend')}
              </button>
            </div>
          </div>
        </details>
      )}
    </section>
  );
}
