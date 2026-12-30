import { useTranslation } from 'react-i18next';
import type { EffectivePhase } from '@/lib/lifecycle';

// Traffic-light colors for the fleet dashboard and the portal cards.
// Pausing/Resuming are DERIVED transitional states (spec intent vs CR
// status, see lib/lifecycle) — amber like the other converging phases.
const PHASE_STYLES: Record<EffectivePhase, string> = {
  Running: 'bg-ok-bg text-ok-fg',
  Provisioning: 'bg-wait-bg text-wait-fg',
  Pending: 'bg-wait-bg text-wait-fg',
  Pausing: 'bg-wait-bg text-wait-fg',
  Resuming: 'bg-wait-bg text-wait-fg',
  // Paused = manual scale-to-0 (blue, user-driven); Stopped = scheduled
  // downtime (grey, system-driven).
  Paused: 'bg-pause-bg text-pause-fg',
  Stopped: 'bg-stop-bg text-stop-fg',
  Failed: 'bg-error-bg text-error-fg',
  Terminating: 'bg-stop-bg text-stop-fg',
};

export function StatusBadge({ phase }: { phase: EffectivePhase }) {
  const { t } = useTranslation();
  const style = PHASE_STYLES[phase] ?? PHASE_STYLES.Stopped;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${style}`}
    >
      {t(`portal.phase.${phase}`)}
    </span>
  );
}
