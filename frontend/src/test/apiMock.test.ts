import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { createApiMock } from './apiMock';

const apiMock = createApiMock({ '/kept': 'first' });
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

it('replaces the client only: the other exports are the real ones', () => {
  expect(api).toBe(apiMock.api);
  expect(new ApiError({ type: '', title: 'gone', status: 404 }).message).toBe('gone');
});

it('reset() gives back the routes, the answers and the empty call lists', async () => {
  apiMock.route('/kept', 'second');
  apiMock.route('/added', 'x');
  apiMock.api.get.mockImplementation(() => Promise.reject(new Error('down')));
  apiMock.api.post.mockResolvedValue({ data: 'changed' });
  apiMock.api.delete.mockRejectedValueOnce(new Error('never consumed'));
  await apiMock.api.post('/kept');

  apiMock.reset();

  expect(apiMock.api.post).not.toHaveBeenCalled();
  await expect(apiMock.api.get('/kept')).resolves.toEqual({ data: 'first' });
  await expect(apiMock.api.get('/added')).rejects.toThrow('unmocked GET /added');
  for (const method of ['post', 'put', 'patch', 'delete'] as const) {
    await expect(apiMock.api[method]('/kept')).resolves.toEqual({ data: {} });
  }
});

describe('from one test to the next', () => {
  // A failure in between skips the last lines of a test, never this.
  afterEach(() => apiMock.route('/left', 'behind'));

  it.each([1, 2])('resets on its own (%i)', async () => {
    await expect(apiMock.api.get('/left')).rejects.toThrow('unmocked GET /left');
    expect(apiMock.api.get).toHaveBeenCalledTimes(1);
  });
});
