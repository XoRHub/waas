// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { ProductVersion } from './ProductVersion';

const VERSION = '/api/v1/meta/version';
const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));
beforeEach(() => {
  apiMock.api.get.mockClear();
});

it('shows the version the platform reports', async () => {
  apiMock.route(VERSION, { version: '0.9.0' });
  renderWithProviders(<ProductVersion />);
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
});

it('names the product under a logo that is not its own, whatever the width of that logo', async () => {
  apiMock.route(VERSION, { version: '0.9.0' });
  renderWithProviders(<ProductVersion named />);
  const version = await screen.findByText('WaaS v0.9.0');
  // In the flow, for the parent to be as wide: nothing clips it.
  expect(version).not.toHaveClass('absolute', 'overflow-hidden', 'max-w-full');
  expect(version).toHaveClass('h-0');
});

it.each([
  ['it is empty', () => apiMock.route(VERSION, { version: '' })],
  ['the request fails', () => apiMock.api.get.mockRejectedValueOnce(new Error('down'))],
])('shows nothing when %s', async (_, arrange) => {
  arrange();
  const { container } = renderWithProviders(<ProductVersion />);
  await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith(VERSION));
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(container).toBeEmptyDOMElement();
});
