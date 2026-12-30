/** Numbered steps: the ones already passed are buttons to go back to them.
 * Narrow screens only show the name of the current one. */
export function Stepper<Id extends string>({
  steps,
  current,
  label,
  onSelect,
}: {
  steps: { id: Id; label: string }[];
  current: Id;
  /** Accessible name of the list. */
  label: string;
  onSelect: (id: Id) => void;
}) {
  const position = steps.findIndex((s) => s.id === current);
  return (
    <nav aria-label={label}>
      <ol className="flex items-center gap-2.5">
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
                className={`text-[15px] ${active ? 'font-bold text-ink' : 'font-semibold text-muted max-md:sr-only'}`}
              >
                {step.label}
              </span>
            </>
          );
          return (
            <li key={step.id} className={`flex items-center gap-2.5 ${i > 0 ? 'flex-1' : ''}`}>
              {i > 0 && <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-line-strong" />}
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
