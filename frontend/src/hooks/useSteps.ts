import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

// The steps stay mounted, so a form is checked step by step from the page: the
// browser's own check would stop on a field of a step not reached yet.
const stepElement = (step: string) => document.querySelector<HTMLElement>(`[data-step="${step}"]`);
/** The first field of a step the browser refuses. A slider always holds a
 * value of its own. */
const invalidField = (step: string) =>
  [
    ...(stepElement(step)?.querySelectorAll<HTMLInputElement>(
      'input:not([type="range"]), select, textarea',
    ) ?? []),
  ].find((el) => el.willValidate && !el.validity.valid);

const union = <S>(a: readonly S[], b: readonly S[]) => [...new Set([...a, ...b])];

/**
 * The steps of a creation: the one shown, those accepted and those reached,
 * and the way from one to another. The step shown lives in the address: a
 * reload and the browser's back find it again. An unknown one reads as the
 * first, one that is not offered as the next that is.
 */
export function useSteps<S extends string>({
  steps,
  offered = steps,
  loading = false,
  unset = false,
  locked = false,
  blocks,
  onBlocked,
}: {
  /** In their order; the last one is the check. */
  steps: readonly S[];
  /** The ones there is something to choose in. */
  offered?: readonly S[];
  /** The steps offered are not known yet. */
  loading?: boolean;
  /** The first step has no answer yet: no other can be shown. */
  unset?: boolean;
  /** No step can be left for a later one. */
  locked?: boolean;
  /** Whether a step cannot be sent, beyond what the browser checks. */
  blocks?: (step: S) => boolean;
  /** The step is shown, held by `blocks`: to say why. */
  onBlocked?: (step: S) => void;
}) {
  const [params, setParams] = useSearchParams();
  const asked = Math.max(
    steps.findIndex((s) => s === params.get('step')),
    0,
  );
  const waiting = loading && asked > 0;
  const step =
    (unset ? undefined : steps.slice(asked).find((s) => offered.includes(s))) ?? steps[0];
  const position = offered.indexOf(step);
  const last = position === offered.length - 1;

  // By name, not by position: the steps offered change.
  const [accepted, setAccepted] = useState<readonly S[]>([]);
  const [reached, setReached] = useState<readonly S[]>([]);
  // The ones before the step shown too: a reload opens on any of them.
  const passed = waiting ? [] : offered.slice(0, position + 1);
  if (passed.some((s) => !reached.includes(s))) setReached(union(reached, passed));

  // A step accepted then made invalid, by its own fields or from elsewhere, is
  // no longer accepted. The one shown is only judged once left: a field is
  // often invalid while it is typed in. Only the fields, once rendered, can
  // tell: after every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const kept = accepted.filter((s) => s === step || !(invalidField(s) || blocks?.(s)));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (kept.length < accepted.length) setAccepted(kept);
  });

  /** Shows a step, whatever the one shown before it holds. */
  const show = (next: S) => {
    // Staying where it is (a Continue refused) adds nothing to the history.
    if (next === step) return;
    setParams((prev) => {
      const search = new URLSearchParams(prev);
      search.set('step', next);
      return search;
    });
  };
  /** Whether a step cannot be left: it is then shown, with what holds it. */
  const refused = (s: S) => {
    const field = invalidField(s);
    if (!field && !blocks?.(s)) return false;
    show(s);
    if (field) {
      // Shown at once: the browser only reports on a field it can focus.
      stepElement(s)!.hidden = false;
      field.reportValidity();
    } else onBlocked?.(s);
    return true;
  };
  /** To another step, a later one only once the one shown is accepted.
   * Whether it went there. */
  const open = (next: S) => {
    if (offered.indexOf(next) > position) {
      if (locked || refused(step)) return false;
      setAccepted((prev) => union(prev, [step]));
    }
    show(next);
    return true;
  };

  return {
    offered,
    step,
    position,
    last,
    waiting,
    locked,
    accepted,
    reached,
    show,
    open,
    /** Whether a step holds the creation back: the first one is shown. */
    held: () => offered.some(refused),
    /** What the other steps were accepted with is gone. */
    forgetOthers: () => setAccepted((prev) => prev.filter((s) => s === step)),
  };
}

export type Steps<S extends string> = ReturnType<typeof useSteps<S>>;

/** Each step starts at its title, at the top of the page. Not the one a page
 * opens on, which starts at its own title, nor when the focus was sent to a
 * field of the step (an invalid one). */
export function useStepTitle(step: string, waiting: boolean) {
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(waiting ? undefined : step);
  useEffect(() => {
    if (waiting || shown.current === step) return;
    shown.current = step;
    const at = document.activeElement?.closest<HTMLElement>('[data-step]')?.dataset.step;
    if (at === step) return;
    document.documentElement.scrollTop = 0;
    title.current?.focus({ preventScroll: true });
  }, [step, waiting]);
  return title;
}
