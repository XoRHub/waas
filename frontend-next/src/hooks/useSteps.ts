import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';

/** The step of a stepped page lives in its address: a reload and the
 * browser's back find it again. An unknown one reads as the first. */
export function useStepParam<S extends string>(steps: readonly S[]) {
  const [params, setParams] = useSearchParams();
  const current = steps.find((s) => s === params.get('step')) ?? steps[0];
  // Staying where it is (a Continue refused) adds nothing to the history.
  const goTo = (step: S) => {
    if (step === current) return;
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('step', step);
      return next;
    });
  };
  return [current, goTo] as const;
}

/** Each step starts at its title, at the top of the page. Not when the focus
 * was sent to a field of the step (an invalid one). */
export function useStepTitle(step: string, waiting = false) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (waiting) return;
    const at = document.activeElement?.closest<HTMLElement>('[data-step]')?.dataset.step;
    if (at === step) return;
    document.documentElement.scrollTop = 0;
    title.current?.focus({ preventScroll: true });
  }, [step, waiting]);
  return title;
}

/**
 * Whether the browser refuses a field of this step: the step is then shown
 * (`open`), with what the browser says of the field. The steps stay mounted,
 * so the browser's own check would stop on a field of a step not reached yet.
 */
export function reportInvalid(root: HTMLElement | null, step: string, open: () => void) {
  const owner = root?.querySelector<HTMLElement>(`[data-step="${step}"]`);
  const field = [
    ...(owner?.querySelectorAll<HTMLInputElement>('input, select, textarea') ?? []),
  ].find((el) => el.willValidate && !el.validity.valid);
  if (!owner || !field) return false;
  // Shown at once: the browser only reports on a field it can focus.
  owner.hidden = false;
  open();
  field.reportValidity();
  return true;
}
