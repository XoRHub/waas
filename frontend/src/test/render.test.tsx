// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from './render';

it('lets a render crash reach the test', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const Crash = () => {
    throw new Error('boom');
  };
  try {
    expect(() => renderWithProviders(<Crash />)).toThrow('boom');
  } finally {
    log.mockRestore();
  }
});
