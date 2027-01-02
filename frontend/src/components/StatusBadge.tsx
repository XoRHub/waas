import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { EffectivePhase } from '@/lib/lifecycle';

// Chip and square of each state color.
export const TONES = {
  ok: ['bg-ok-bg text-ok-fg', 'bg-ok'],
  wait: ['bg-wait-bg text-wait-fg', 'bg-wait'],
  pause: ['bg-pause-bg text-pause-fg', 'bg-pause'],
  stop: ['bg-stop-bg text-stop-fg', 'bg-stop'],
  error: ['bg-error-bg text-error-fg', 'bg-error'],
  // Not a state: something that only informs.
  neutral: ['bg-line text-ink', 'bg-line-strong'],
};
export type Tone = keyof typeof TONES;

/** A state: its word, behind a small square of its color, which pulses while
 * it is on its way to another. */
export function StateChip({
  tone,
  large,
  children,
}: {
  tone: Tone;
  /** On a card. */
  large?: boolean;
  children: ReactNode;
}) {
  const [chip, square] = TONES[tone];
  return (
    <span
      className={`chip inline-flex items-center gap-1.5 ${large ? 'text-state' : 'text-state-dense'} ${chip}`}
    >
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-[2px] ${square} ${
          tone === 'wait'
            ? 'animate-pulse [animation-duration:1.1s] motion-reduce:animate-none'
            : ''
        }`}
      />
      {children}
    </span>
  );
}

// Traffic-light colors for the fleet dashboard and the portal cards.
// Pausing/Resuming are DERIVED transitional states (spec intent vs CR
// status, see lib/lifecycle) — amber like the other converging phases.
const PHASE_TONES: Record<EffectivePhase, Tone> = {
  Running: 'ok',
  Provisioning: 'wait',
  Pending: 'wait',
  Pausing: 'wait',
  Resuming: 'wait',
  // Paused = manual scale-to-0 (blue, user-driven); Stopped = scheduled
  // downtime (grey, system-driven).
  Paused: 'pause',
  Stopped: 'stop',
  Failed: 'error',
  Terminating: 'stop',
};

/** The tone of a phase; one this portal does not know yet reads as stopped. */
export const phaseTone = (phase: EffectivePhase): Tone => PHASE_TONES[phase] ?? 'stop';

export function StatusBadge({ phase, large }: { phase: EffectivePhase; large?: boolean }) {
  const { t } = useTranslation();
  return (
    <StateChip tone={phaseTone(phase)} large={large}>
      {t(`portal.phase.${phase}`)}
    </StateChip>
  );
}
