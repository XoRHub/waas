import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Stepper } from '@/components/Stepper';
import { useStepTitle, type Steps } from '@/hooks/useSteps';

/** A panel beside what is edited, under it when narrow: as TabbedPanels
 * lays its own out. */
export function Beside({
  aside,
  from = 'xl',
  children,
}: {
  aside?: ReactNode;
  /** The width it stands beside from: later where the page has a side nav. */
  from?: 'lg' | 'xl';
  children: ReactNode;
}) {
  if (!aside) return children;
  return (
    <div
      className={`grid gap-x-9 gap-y-8 ${
        from === 'xl' ? 'xl:grid-cols-[minmax(0,1fr)_236px]' : 'lg:grid-cols-[minmax(0,1fr)_236px]'
      }`}
    >
      <div className="min-w-0">{children}</div>
      {aside}
    </div>
  );
}

/**
 * The steps of a creation: where one stands, then the step, under its
 * question. All stay mounted, the others hidden: what their fields hold is
 * found again, and checked on the last one.
 */
export function StepPanels<Id extends string>({
  steps,
  nav,
  notice,
  aside,
  asideFrom = 'xl',
}: {
  steps: { id: Id; label: string; title: string; intro: string; content: ReactNode }[];
  nav: Steps<Id>;
  /** Said above the step, whichever it is. */
  notice?: ReactNode;
  aside?: ReactNode;
  asideFrom?: 'lg' | 'xl';
}) {
  const { t } = useTranslation();
  const title = useStepTitle(nav.step, nav.waiting);
  const current = steps[nav.position];
  return (
    <>
      <div className="border-b border-line pb-5">
        {/* Beside a side nav there is less room. */}
        <Stepper steps={steps} nav={nav} dense={asideFrom === 'xl'} />
      </div>
      {nav.waiting && (
        <p role="status" className="py-8 text-sm text-muted">
          {t('app.loading')}
        </p>
      )}
      <div hidden={nav.waiting} className="pt-5">
        <Beside aside={aside} from={asideFrom}>
          <h2 ref={title} tabIndex={-1} className="text-lg font-bold text-ink outline-none">
            {current.title}
          </h2>
          <p className="mb-5 text-[15px] text-muted">{current.intro}</p>
          {notice}
          {steps.map((step) => (
            <div
              key={step.id}
              data-step={step.id}
              hidden={step.id !== nav.step}
              // As a panel of the tabs lays its sections out.
              className="flex flex-col gap-4"
            >
              {step.content}
            </div>
          ))}
        </Beside>
      </div>
    </>
  );
}
