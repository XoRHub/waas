import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { toggleFullscreen } from '@/lib/fullscreen';
import type { SessionTarget } from '@/lib/target';

const TILE =
  'focus-ring flex min-h-14 flex-col items-center justify-center gap-1 rounded-control bg-soft px-2 py-1.5 font-semibold enabled:hover:bg-tint enabled:hover:text-on-tint disabled:cursor-not-allowed disabled:text-muted';

export function ViewSection({ target }: { target: SessionTarget }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { splitView } = target.capabilities;
  return (
    <div className="col-span-full grid max-w-md auto-cols-fr grid-flow-col gap-2 pb-4">
      {/* The whole page, not the pane: the overlay must stay
          reachable in full screen. */}
      {document.fullscreenEnabled && (
        <button type="button" onClick={() => void toggleFullscreen()} className={TILE}>
          <Icon name="fullscreen" />
          {t('overlay.fullscreen')}
        </button>
      )}
      <button
        type="button"
        onClick={() => navigate(`/view?ws=${target.id}`)}
        disabled={!splitView}
        className={TILE}
      >
        <Icon name={splitView ? 'split' : 'lock'} />
        {t('overlay.openSplitView')}
        {!splitView && (
          <span className="text-xs font-normal">{t('overlay.notAvailableRemote')}</span>
        )}
      </button>
    </div>
  );
}
