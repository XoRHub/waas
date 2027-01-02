// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { QuotaGauges, QuotaShares } from './QuotaGauges';

const apiMock = createApiMock();
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

const open = (quota: object) => {
  apiMock.route('/api/v1/me/quota', {
    policy: 'team',
    usedWorkspaces: 0,
    runningWorkspaces: 0,
    ...quota,
  });
  renderWithProviders(<QuotaGauges />);
};
const gauge = (name: string) => screen.findByRole('meter', { name });
const fills = (meter: HTMLElement) =>
  [...meter.querySelectorAll<HTMLElement>('[style]')].map((el) => el.style.width);

it('shows every limit with its usage, without the policy or the retained volumes', async () => {
  open({
    maxWorkspaces: 8,
    usedWorkspaces: 3,
    maxRunningWorkspaces: 5,
    runningWorkspaces: 2,
    limits: { cpu: '16', memory: '32Gi', storage: '100Gi' },
    used: { cpu: '2500m', memory: '1536Mi', storage: '52Gi' },
    retainedVolumes: 2,
    retainedStorage: '20Gi',
  });
  expect(await gauge('Workspaces')).toHaveTextContent('3 / 8');
  expect(await gauge('Running')).toHaveTextContent('2 / 5');
  expect(await gauge('Storage')).toHaveAttribute('aria-valuetext', '52 / 100 Gi');
  expect(await gauge('Memory')).toHaveTextContent('1.5 / 32 Gi');
  expect(await gauge('CPU')).toHaveTextContent('2.5 / 16');
  expect(screen.queryByText(/team|retained/)).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
});

it.each([
  [59, 'bg-quota-1'],
  [60, 'bg-quota-2'],
  [84, 'bg-quota-2'],
  [85, 'bg-quota-3'],
  [99, 'bg-quota-3'],
  [100, 'bg-quota-4'],
  [120, 'bg-quota-4'],
])('at %i %% the gauge is %s', async (used, color) => {
  open({ maxWorkspaces: 100, usedWorkspaces: used });
  const meter = await gauge('Workspaces');
  expect(meter.querySelector('[style]')).toHaveClass(color);
  expect(fills(meter)).toEqual([`${Math.min(used, 100)}%`]);
  expect(meter).toHaveTextContent(`${used} / 100`);
});

it('has one segment per unit up to 12, a single bar above or for a fraction', async () => {
  open({
    maxWorkspaces: 12,
    maxRunningWorkspaces: 13,
    limits: { cpu: '4', memory: '1536Mi' },
    used: { cpu: '2500m', memory: '0' },
  });
  expect(fills(await gauge('Workspaces'))).toHaveLength(12);
  expect(fills(await gauge('Running'))).toHaveLength(1);
  expect(fills(await gauge('CPU'))).toEqual(['100%', '100%', '50%', '0%']);
  expect(fills(await gauge('Memory'))).toHaveLength(1);
});

it('shows ∞, read as unlimited, without a gauge, when the policy sets no limit', async () => {
  open({ usedWorkspaces: 3, used: { storage: '52Gi' } });
  expect(await screen.findByText('3 / ∞')).toHaveAttribute('aria-hidden', 'true');
  expect(screen.getByText('52 Gi / ∞')).toHaveAttribute('aria-hidden', 'true');
  expect(screen.getByText('3 / unlimited')).toHaveClass('sr-only');
  expect(screen.getByText('52 Gi / unlimited')).toHaveClass('sr-only');
  expect(screen.queryByRole('meter')).toBeNull();
});

it('shows a quantity it cannot parse as the server wrote it', async () => {
  open({ limits: { storage: '1Ei' }, used: { storage: '52Gi' } });
  expect(await screen.findByText('52 Gi / 1Ei')).toBeInTheDocument();
});

it.each([
  ['workspaces', { maxWorkspaces: 2, usedWorkspaces: 2 }, /number of workspaces/],
  ['a limit of 0', { maxWorkspaces: 0 }, /number of workspaces/],
  ['running', { maxRunningWorkspaces: 2, runningWorkspaces: 2 }, /no room left to run/],
  ['CPU', { limits: { cpu: '2' }, used: { cpu: '2000m' } }, /no room left to run/],
  ['storage', { limits: { storage: '1Gi' }, used: { storage: '1024Mi' } }, /storage is full/],
  ['no policy', { policy: '' }, /No policy applies to your account/],
])('says what to do: %s', async (_, quota, message) => {
  open(quota);
  expect(await screen.findByRole('status')).toHaveTextContent(message);
});

it.each([
  [59, 'bg-quota-1', '41 Gi will remain'],
  [60, 'bg-quota-2', '40 Gi will remain'],
  [85, 'bg-quota-3', '15 Gi will remain'],
  [100, 'bg-quota-3', 'Nothing will remain'],
  [125, '--waas-quota-full', 'Exceeds by 25 Gi'],
])('a share that brings the quota to %i %% is %s', (total, color, text) => {
  const display = (n: number) => `${n} Gi`;
  const row = { label: 'Memory', limit: 100, others: 50, own: total - 50, display };
  renderWithProviders(<QuotaShares rows={[row]} hint="" />);
  const group = screen.getByRole('group', { name: 'Your quota' });
  expect(group).toHaveTextContent(`${total} / 100 Gi`);
  expect(group).toHaveTextContent(text);
  const [others, own] = group.querySelectorAll<HTMLElement>('[style]');
  const span = Math.max(total, 100);
  expect(others!.style.width).toBe(`${(50 / span) * 100}%`);
  expect(own!.style.width).toBe(`${((total - 50) / span) * 100}%`);
  expect(own!.className).toContain(color);
});
