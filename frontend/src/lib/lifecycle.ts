import i18n from 'i18next';
import type { Workspace } from '@/types';

/**
 * The card badge must show what is HAPPENING, not just the last observed
 * status: between a lifecycle action and the operator's reconcile, the
 * CR's spec (intent) and status (reality) disagree. This helper derives
 * the transitional display state from that disagreement — the UI never
 * invents state, it only labels the gap until the poll converges.
 *
 * 'Pausing'  = spec.paused, status still up.
 * 'Resuming' = manual Paused status, spec.paused already cleared.
 * A cron-Stopped workspace with paused=false is a STEADY state (the
 * schedule holds it down), not "Resuming" — it stays 'Stopped'.
 * A refused pause is no gap either: the operator answered, the desktop is
 * still up, and only its message says so.
 */
export type EffectivePhase = Workspace['phase'] | 'Pausing' | 'Resuming';

export function effectivePhase(ws: Workspace): EffectivePhase {
  if (ws.phase === 'Terminating' || ws.phase === 'Failed' || ws.phase === 'Pending') {
    return ws.phase;
  }
  const down = ws.phase === 'Paused' || ws.phase === 'Stopped';
  if (ws.paused && !down && !ws.message?.startsWith('pause refused')) return 'Pausing';
  if (!ws.paused && ws.phase === 'Paused') return 'Resuming';
  return ws.phase;
}

/** Phases during which the portal polls fast (state converging). */
const TRANSIENT = new Set<EffectivePhase>([
  'Pending',
  'Provisioning',
  'Terminating',
  'Pausing',
  'Resuming',
]);

export function isTransient(ws: Workspace): boolean {
  return TRANSIENT.has(effectivePhase(ws));
}

/** Whether the quota counts its compute, as the server's HoldsCompute: one
 * still up despite its pause does, one the schedule alone stopped does too. */
export const holdsCompute = (ws: Pick<Workspace, 'phase' | 'paused'>) =>
  ws.phase !== 'Terminating' &&
  (!ws.paused || ['Provisioning', 'Running', 'Failed'].includes(ws.phase));

/** Whether to go on with a pause: it is a boundary, which deletes a home
 * awaiting deletion, so the user is asked first. */
export const confirmPause = (ws?: Pick<Workspace, 'homeDeletionPending'>) =>
  !ws?.homeDeletionPending || window.confirm(i18n.t('portal.drift.homeDeletionPauseConfirm'));
