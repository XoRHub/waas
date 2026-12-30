// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

const darkAtRender: boolean[] = [];
vi.mock('react-dom/client', () => ({
  createRoot: () => ({
    render: () => darkAtRender.push(document.documentElement.classList.contains('dark')),
  }),
}));
vi.mock('@/App', () => ({ App: () => null }));

describe('main', () => {
  it('applies the stored theme before the first render', async () => {
    localStorage.setItem('waas-theme', 'dark');
    document.body.innerHTML = '<div id="root"></div>';
    await import('@/main');
    expect(darkAtRender).toEqual([true]);
  });
});
