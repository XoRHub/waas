import { useTranslation } from 'react-i18next';
import { OverlayToggle } from '@/components/sessionOverlay/OverlayToggle';
import { UnenforcedWarning } from '@/components/sessionOverlay/UnenforcedWarning';
import type { useAudioLink } from '@/hooks/useAudioLink';
import type { MenuSection } from '@/lib/viewers/menu';

export function AudioSection({
  section,
  protocol,
  connected,
  audio,
  mic,
}: {
  section: Extract<MenuSection, { id: 'audio' }>;
  protocol: string;
  /** A session id is known: the links have something to address. */
  connected: boolean;
  audio: ReturnType<typeof useAudioLink>;
  mic: ReturnType<typeof useAudioLink>;
}) {
  const { t } = useTranslation();
  const controls = section.controls && connected;
  if (!controls && !section.unenforced) return null;
  return (
    <section className="space-y-2">
      <h4 className="text-xs uppercase tracking-wide text-muted">{t('overlay.audio')}</h4>
      {controls && (
        <>
          {section.playback && (
            <OverlayToggle
              label={t('overlay.audioPlayback')}
              checked={audio.on}
              allowed
              deniedReason=""
              onChange={audio.toggle}
            />
          )}
          {audio.error && <p className="text-[11px] text-wait-fg">{t(audio.error)}</p>}
          {section.microphone && (
            <OverlayToggle
              label={t('overlay.microphone')}
              checked={mic.on}
              allowed
              deniedReason=""
              onChange={mic.toggle}
            />
          )}
          {mic.error && <p className="text-[11px] text-wait-fg">{t(mic.error)}</p>}
          <p className="text-[11px] text-muted">{t('overlay.audioHint')}</p>
        </>
      )}
      {section.unenforced && <UnenforcedWarning protocol={protocol} />}
    </section>
  );
}
