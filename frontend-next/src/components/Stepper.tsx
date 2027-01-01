import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import type { Steps } from '@/hooks/useSteps';

/** Numbered steps: the ones already reached are buttons to them, the accepted
 * ones are ticked. Narrow screens only show the name of the current one. */
export function Stepper<Id extends string>({
  steps,
  nav,
  dense,
}: {
  steps: { id: Id; label: string }[];
  nav: Steps<Id>;
  /** Many steps, or a page with a side nav: the other names only show on
   * wide screens, and narrow ones drop the lines between the numbers. */
  dense?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('portal.create.progress', {
        step: nav.position + 1,
        total: nav.offered.length,
      })}
    >
      <ol className={`flex items-center gap-2.5 ${dense ? 'max-sm:gap-1.5' : ''}`}>
        {steps.map((step, i) => {
          const active = step.id === nav.step;
          const accepted = !active && nav.accepted.includes(step.id);
          const reached = nav.reached.includes(step.id);
          const content = (
            <>
              <span
                className={`flex size-6.5 shrink-0 items-center justify-center rounded-control border text-sm ${
                  active
                    ? 'border-ink bg-ink font-bold text-surface'
                    : accepted
                      ? 'border-tint bg-tint text-on-tint'
                      : `border-line-strong font-semibold ${reached ? 'text-ink' : 'text-muted'}`
                }`}
              >
                {accepted ? <Icon name="check" className="size-4" strokeWidth={2.4} /> : i + 1}
              </span>
              <span
                className={`text-[15px] ${
                  active
                    ? 'font-bold text-ink'
                    : `font-semibold ${accepted ? 'text-ink' : 'text-muted'} ${
                        dense ? 'max-xl:sr-only' : 'max-md:sr-only'
                      }`
                }`}
              >
                {step.label}
              </span>
              {accepted && (
                <>
                  {/* A real space: the accessible name reads "Label done". */}{' '}
                  <span className="sr-only">{t('portal.create.accepted')}</span>
                </>
              )}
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
              {reached && !active ? (
                <button
                  type="button"
                  // As Continue then is: a later step goes through it.
                  disabled={nav.locked && i > nav.position}
                  onClick={() => nav.open(step.id)}
                  className="focus-ring relative flex items-center gap-2 rounded-control enabled:hover:underline"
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
