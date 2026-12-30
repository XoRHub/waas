// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/render';
import { ResourceSlider } from './ResourceSlider';

// 100m and 1900m are off the 250m steps.
const open = (value: number, bounds = { min: 100, max: 1900 }) => {
  const onChange = vi.fn();
  renderWithProviders(
    <ResourceSlider
      label="CPU"
      value={value}
      bounds={{ ...bounds, initial: value }}
      step={250}
      display={(v) => `${v}m`}
      onChange={onChange}
    />,
  );
  return { slider: screen.getByRole('slider', { name: /CPU/ }), onChange };
};

it('keeps the steps on round values, with both ends within reach', () => {
  const { slider, onChange } = open(1000);
  // Browsers count the steps from min.
  expect(slider).toHaveAttribute('min', '0');
  expect(slider).toHaveAttribute('max', '2000');
  for (const [moved, sent] of [
    [250, 250],
    [0, 100],
    [2000, 1900],
  ]) {
    fireEvent.change(slider, { target: { value: String(moved) } });
    expect(onChange).toHaveBeenLastCalledWith(sent);
  }
});

// 200m would snap to 250m, and 1850m to 1750m: one step off their end.
it.each([
  ['lowest', 200, '0'],
  ['highest', 1850, '2000'],
])('puts the %s value at its end of the track, and says it as it is', (_what, value, at) => {
  const { slider } = open(value, { min: 200, max: 1850 });
  expect(slider).toHaveValue(at);
  expect(slider).toHaveAttribute('aria-valuetext', `${value}m`);
});
