import { expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSearchParams } from 'react-router';
import en from '@/i18n/locales/en.json';

/**
 * A stepped form only offers again the steps already reached. Tests reach
 * any of them by its address, as a reload would: one button per step,
 * under the name given for it.
 */
export function StepButtons({ names }: { names: Record<string, string> }) {
  const [, setParams] = useSearchParams();
  return Object.entries(names).map(([name, step]) => (
    <button key={name} type="button" onClick={() => setParams({ step })}>
      {name}
    </button>
  ));
}

const stepper = () => within(screen.getByRole('navigation', { name: /^Step \d/ }));
/** The button to a step, when it has one: ticked or not. */
const named = (name: string) => ({
  name: new RegExp(`^(\\d ?)?${name}( ${en.portal.create.accepted})?$`),
});
export const stepButton = (name: string) => stepper().getByRole('button', named(name));
export const noStepButton = (name: string) =>
  expect(stepper().queryByRole('button', named(name))).toBeNull();

/** What the stepper says of each step, in order. */
export const stepStates = () =>
  stepper()
    .getAllByRole('listitem')
    .map((item) => {
      if (item.querySelector('[aria-current="step"]')) return 'current';
      const button = within(item).queryByRole('button');
      if (!button) return 'never';
      return button.textContent.endsWith(` ${en.portal.create.accepted}`) ? 'done' : 'reached';
    });

/**
 * What every creation does with its steps. It starts on the last one, each
 * step before it accepted by Continue; the second one holds a field that can
 * be made invalid.
 */
export async function keepsItsSteps({
  names,
  spoil,
  mend,
  kept,
}: {
  names: string[];
  /** Makes a field of the second step invalid. */
  spoil: () => void;
  mend: () => void;
  /** Expects what was typed in the second step. */
  kept: () => void;
}) {
  const check = names.length - 1;
  /** Every step accepted, but the last one and these. */
  const states = (others: Record<number, string>) =>
    names.map((_, i) => others[i] ?? (i === check ? 'reached' : 'done'));
  const to = (index: number) => userEvent.click(stepButton(names[index]));
  const at = (index: number) =>
    waitFor(() => expect(stepStates()).toEqual(states({ [index]: 'current' })));

  // Going back takes no tick away, and every step reached is one click away.
  await at(check);
  await to(1);
  await at(1);
  kept();
  await to(check);
  await at(check);
  await userEvent.click(
    screen.getByRole('button', {
      name: en.review.editSection.replace('{{section}}', names[1]),
    }),
  );
  await at(1);
  await to(check);
  await at(check);

  // A later step goes through the check of Continue, an earlier one does not.
  await to(1);
  spoil();
  await to(check);
  expect(stepStates()[1]).toBe('current');
  await to(0);
  await waitFor(() => expect(stepStates()).toEqual(states({ 0: 'current', 1: 'reached' })));
  await to(1);
  mend();
  await to(check);
  await at(check);
}

// Driving a creation through its steps.
export const pick = async (name: RegExp) =>
  userEvent.click(await screen.findByRole('radio', { name }));
export const step = () => document.querySelector('[aria-current="step"]')?.textContent?.slice(1);
export const action = () => screen.getByRole('button', { name: /^(Continue|Create)$/ });
// jsdom does not snap a range value to its step like browsers do, and would
// block a click on the button.
export const submit = async () => {
  await waitFor(() => expect(action()).toBeEnabled());
  fireEvent.submit(action().closest('form')!);
};
export const goTo = async (name: string) => {
  while (step() !== name) {
    const from = step();
    await submit();
    await waitFor(() => expect(step()).not.toBe(from));
  }
};
export const create = async () => {
  await goTo('Check');
  await submit();
};
