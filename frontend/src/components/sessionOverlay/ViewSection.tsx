import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { toggleFullscreen } from '@/lib/fullscreen';
import type { SessionTarget } from '@/lib/target';

export function ViewSection({ target }: { target: SessionTarget }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <section className="space-y-2">
      <h4 className="text-xs uppercase tracking-wide text-slate-400">{t('overlay.view')}</h4>
      <button
        onClick={() => target.capabilities.splitView && navigate(`/view?ws=${target.id}`)}
        disabled={!target.capabilities.splitView}
        title={!target.capabilities.splitView ? t('overlay.notAvailableRemote') : undefined}
        className="w-full rounded-md bg-slate-700/70 px-3 py-1.5 text-left hover:bg-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {t('overlay.openSplitView')}
        {!target.capabilities.splitView && <span className="ml-1 text-xs">🔒</span>}
      </button>
      {/* The whole page, not the pane: the overlay must stay
          reachable in full screen. */}
      {document.fullscreenEnabled && (
        <button
          onClick={() => void toggleFullscreen()}
          className="w-full rounded-md bg-slate-700/70 px-3 py-1.5 text-left hover:bg-slate-600"
        >
          {t('overlay.fullscreen')}
        </button>
      )}
    </section>
  );
}
