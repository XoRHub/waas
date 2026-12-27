// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PullDownTab } from './PullDownTab';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

const leave = <button type="button">leave</button>;
const panel = () => screen.getByRole('button', { name: 'leave' }).parentElement!;
const shown = () => panel().classList.contains('translate-y-0');

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PullDownTab', () => {
  it('shows new warnings by itself, then retracts, Leave staying there', () => {
    const warnings = ['dropped: audio'];
    render(<PullDownTab actions={leave} warnings={warnings} onDismiss={() => undefined} />);

    expect(shown()).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('dropped: audio');
    act(() => vi.advanceTimersByTime(8_000));

    expect(shown()).toBe(false);
    expect(panel().className).toContain('group-hover:translate-y-0');
    expect(panel().className).toContain('group-focus-within:translate-y-0');
    expect(screen.getByRole('button', { name: 'leave' })).toBeTruthy();
  });

  it('closes through onDismiss', () => {
    const onDismiss = vi.fn();
    render(<PullDownTab actions={leave} warnings={['w']} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: 'app.close' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('stays retracted without warnings, and is absent with nothing to show', () => {
    const { container, rerender } = render(
      <PullDownTab actions={leave} warnings={[]} onDismiss={() => undefined} />,
    );
    expect(shown()).toBe(false);
    rerender(<PullDownTab warnings={[]} onDismiss={() => undefined} />);
    expect(container.firstChild).toBeNull();
  });
});
