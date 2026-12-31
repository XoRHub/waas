import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Stepper } from '@/components/Stepper';
import { useStepTitle } from '@/hooks/useSteps';

/** A panel beside what is edited, under it when narrow: as TabbedPanels
 * lays its own out. */
export function Beside({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  if (!aside) return children;
  return (
    <div className="grid gap-x-9 gap-y-8 xl:grid-cols-[minmax(0,1fr)_236px]">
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
  current,
  onSelect,
  aside,
}: {
  steps: { id: Id; label: string; title: string; intro: string; content: ReactNode }[];
  current: Id;
  onSelect: (id: Id) => void;
  aside?: ReactNode;
}) {
  const { t } = useTranslation();
  const title = useStepTitle(current);
  const position = steps.findIndex((step) => step.id === current);
  return (
    <>
      <div className="border-b border-line pb-5">
        <Stepper
          steps={steps}
          current={current}
          // Beside the admin nav.
          dense
          label={t('portal.create.progress', { step: position + 1, total: steps.length })}
          onSelect={onSelect}
        />
      </div>
      <div className="pt-5">
        <Beside aside={aside}>
          <h2 ref={title} tabIndex={-1} className="text-lg font-bold text-ink outline-none">
            {steps[position].title}
          </h2>
          <p className="mb-5 text-[15px] text-muted">{steps[position].intro}</p>
          {steps.map((step) => (
            <div
              key={step.id}
              data-step={step.id}
              hidden={step.id !== current}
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
