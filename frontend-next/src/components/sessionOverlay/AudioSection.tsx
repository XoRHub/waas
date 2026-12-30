import { useTranslation } from 'react-i18next';
import { OverlayToggle } from '@/components/sessionOverlay/OverlayToggle';
import { Section } from '@/components/sessionOverlay/Section';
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
    <Section icon="sound" title={t('overlay.audio')}>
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
          {audio.error && <p className="text-wait-fg">{t(audio.error)}</p>}
          {section.microphone && (
            <OverlayToggle
              label={t('overlay.microphone')}
              checked={mic.on}
              allowed
              deniedReason=""
              onChange={mic.toggle}
            />
          )}
          {mic.error && <p className="text-wait-fg">{t(mic.error)}</p>}
          <p className="text-muted">{t('overlay.audioHint')}</p>
        </>
      )}
      {section.unenforced && <UnenforcedWarning protocol={protocol} />}
    </Section>
  );
}
