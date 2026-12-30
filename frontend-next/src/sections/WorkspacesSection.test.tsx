// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { WorkspacesSection } from './WorkspacesSection';

const apiMock = createApiMock({
  '/api/v1/workspaces': [
    {
      id: 'w1',
      name: 'box',
      phase: 'Running',
      paused: false,
      protocols: [],
      homeDeletionPending: true,
    },
  ],
  '/api/v1/workspace-templates': [],
  '/api/v1/catalog': [],
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

describe('pausing with a home awaiting deletion', () => {
  it('asks first, and pauses only on approval', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    signIn({ username: 'marc' });
    renderWithProviders(<WorkspacesSection onCreate={() => {}} />);
    const pause = await screen.findByRole('button', { name: 'Pause' });

    await userEvent.click(pause);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('PERMANENTLY DELETED'));
    expect(apiMock.api.post).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await userEvent.click(pause);
    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/pause');
  });
});

// A workload write Kubernetes refused only reaches the user through
// Workspace.message: resume (Failed), reload/pause/metadata (Running),
// new configuration (Paused).
describe('refused workload write', () => {
  const message =
    'Deployment.apps "box" is invalid: [spec.template.spec.containers[0].resources.requests: ' +
    'Invalid value: "8Gi": must be less than or equal to memory limit of 4Gi, ' +
    'spec.template.metadata.labels: Invalid value: "-bad-": a valid label must be an empty ' +
    'string or consist of alphanumeric characters]';

  it.each([
    { phase: 'Failed', paused: false },
    { phase: 'Running', paused: false },
    { phase: 'Paused', paused: true },
  ])('shows the reason on a $phase card', async ({ phase, paused }) => {
    apiMock.route('/api/v1/workspaces', [
      { id: 'w1', name: 'box', phase, paused, protocols: [], message },
    ]);
    signIn({ username: 'marc' });
    renderWithProviders(<WorkspacesSection onCreate={() => {}} />);

    expect(await screen.findByText(message)).toBeVisible();
  });
});
