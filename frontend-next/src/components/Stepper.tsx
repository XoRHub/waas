/** Numbered steps: the ones already passed are buttons to go back to them.
 * Narrow screens only show the name of the current one. */
export function Stepper<Id extends string>({
  steps,
  current,
  label,
  onSelect,
  dense,
}: {
  steps: { id: Id; label: string }[];
  current: Id;
  /** Accessible name of the list. */
  label: string;
  onSelect: (id: Id) => void;
  /** Many steps, or a page with a side nav: the other names only show on
   * wide screens, and narrow ones drop the lines between the numbers. */
  dense?: boolean;
}) {
  const position = steps.findIndex((s) => s.id === current);
  return (
    <nav aria-label={label}>
      <ol className={`flex items-center gap-2.5 ${dense ? 'max-sm:gap-1.5' : ''}`}>
        {steps.map((step, i) => {
          const active = i === position;
          const content = (
            <>
              <span
                className={`flex size-6.5 shrink-0 items-center justify-center rounded-control border text-sm font-bold ${
                  active ? 'border-ink bg-ink text-surface' : 'border-line-strong text-muted'
                }`}
              >
                {i + 1}
              </span>
              <span
                className={`text-[15px] ${
                  active
                    ? 'font-bold text-ink'
                    : `font-semibold text-muted ${dense ? 'max-xl:sr-only' : 'max-md:sr-only'}`
                }`}
              >
                {step.label}
              </span>
            </>
          );
          return (
            <li key={step.id} className={`flex items-center gap-2.5 ${i > 0 ? 'flex-1' : ''}`}>
              {i > 0 && (
                <span
                  aria-hidden="true"
                  className={`h-px min-w-2 flex-1 bg-line-strong ${dense ? 'max-sm:hidden' : ''}`}
                />
              )}
              {i < position ? (
                <button
                  type="button"
                  onClick={() => onSelect(step.id)}
                  className="focus-ring relative flex items-center gap-2 rounded-control hover:underline"
                >
                  {content}
                </button>
              ) : (
                <span
                  aria-current={active ? 'step' : undefined}
                  className="relative flex items-center gap-2"
                >
                  {content}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
