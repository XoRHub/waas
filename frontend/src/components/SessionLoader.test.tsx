// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import '@/test/render';
import { SessionLoader } from './SessionLoader';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const back = () => screen.queryByRole('button', { name: 'Back to my workspaces' });
const action = { label: 'Retry', onClick: () => {} };
const loader = (phase: 'busy' | 'off' | 'error' | 'done', since?: number) => (
  <SessionLoader
    phase={phase}
    text={`text ${phase}`}
    name="Desk"
    since={since}
    onBack={() => {}}
    action={action}
  />
);

it('names the step, and offers the way back only once the wait is long', async () => {
  const { container } = render(loader('busy'));
  expect(screen.getByRole('status')).toHaveTextContent('text busy');
  expect(container.querySelector('.session-line')).not.toBeNull();

  await wait(9_000);
  expect(back()).toBeNull();
  await wait(1_500);
  expect(back()).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('taking longer than usual');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('counts the wait from where it began', async () => {
  render(loader('busy', Date.now() - 60_000));
  await wait(0);
  expect(back()).toBeInTheDocument();
});

it.each(['off', 'error'] as const)(
  'replaces the wait with the cause and what to do: %s',
  async (phase) => {
    const { container, rerender } = render(loader('busy'));
    rerender(loader(phase));
    expect(screen.getByRole('status')).toHaveTextContent(`text ${phase}`);
    expect(container.querySelector('.session-line')).toBeNull();
    // Next Tab: the buttons, not the desktop that is gone.
    expect(screen.getByRole('group', { name: `text ${phase}` })).toHaveFocus();
    expect(back()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    // A retry is a wait of its own.
    await wait(60_000);
    rerender(loader('busy'));
    await wait(9_000);
    expect(back()).toBeNull();
  },
);

it('stays under a connected desktop, silent but for the announcement', () => {
  const { container } = render(
    <SessionLoader phase="done" text="text done" name="Desk" morph="workspace-leave" />,
  );
  const frame = container.querySelector<HTMLElement>('.session-frame');
  expect(frame).toHaveAttribute('aria-hidden', 'true');
  expect(frame?.style.viewTransitionName).toBeFalsy();
  expect(screen.getByRole('status')).toHaveTextContent('text done');
  expect(screen.queryByRole('heading')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});
