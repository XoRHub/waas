// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { leftTo, renderPage } from '@/test/page';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { useToastStore } from '@/stores/toastStore';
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

describe('workspace card', () => {
  const show = async (ws: object, templates: object[] = []) => {
    apiMock.route('/api/v1/workspaces', [
      { id: 'w1', name: 'box', templateRef: 'xfce', paused: false, protocols: [], ...ws },
    ]);
    apiMock.route('/api/v1/workspace-templates', templates);
    signIn({ username: 'marc' });
    renderWithProviders(<WorkspacesSection onCreate={() => {}} />);
    await screen.findByRole('heading', { name: 'box' });
  };
  const template = {
    name: 'xfce',
    displayName: 'XFCE desktop',
    requests: { cpu: '1', memory: '2Gi' },
    limits: { memory: '4Gi' },
  };

  it("shows the template's name, and the workspace's own sizing over the template's", async () => {
    await show({ phase: 'Running', runtime: { resources: { cpu: '1500m' } } }, [template]);
    expect(await screen.findByText('XFCE desktop')).toBeInTheDocument();
    // The override replaces the whole block: no memory from the template.
    expect(screen.getByText('1.5 vCPU')).toBeInTheDocument();
  });

  it('keeps the focus on the card when its pause button goes away', async () => {
    await show({ phase: 'Running' });
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByRole('button', { name: 'Open desktop' })).toHaveFocus();
  });

  it('invents no sizing when the template is unknown', async () => {
    await show({ phase: 'Running' });
    expect(screen.getByText('xfce')).toBeInTheDocument();
    expect(screen.queryByText(/vCPU/)).toBeNull();
  });

  it.each([
    { days: 2, dated: false },
    { days: 10, dated: true },
  ])('dates a transition $days days away: $dated', async ({ days, dated }) => {
    const at = new Date(Date.now() + days * 24 * 3600 * 1000);
    await show({ phase: 'Running', nextTransition: { time: at.toISOString(), up: false } });
    const month = at.toLocaleString(undefined, { month: 'short' });
    expect(screen.getByText(/^stops /).textContent!.includes(month)).toBe(dated);
  });

  it.each([
    { phase: 'Running', paused: false, label: 'Open desktop', pause: true },
    { phase: 'Provisioning', paused: false, label: 'Starting…', pause: true },
    { phase: 'Paused', paused: true, label: 'Resume & open', pause: false },
    { phase: 'Stopped', paused: false, label: 'Wake & open', pause: false },
    { phase: 'Failed', paused: false, label: 'See the problem', pause: false },
  ])('offers "$label" when $phase, pause and resume in the menu', async (c) => {
    await show({ phase: c.phase, paused: c.paused });
    expect(screen.getByRole('button', { name: c.label })).toBeEnabled();
    expect(screen.queryAllByRole('button', { name: 'Pause' })).toHaveLength(c.pause ? 1 : 0);

    await userEvent.click(screen.getByRole('button', { name: 'Actions for box' }));
    await userEvent.click(screen.getByRole('menuitem', { name: c.paused ? 'Resume' : 'Pause' }));
    expect(apiMock.api.post).toHaveBeenLastCalledWith(
      `/api/v1/workspaces/w1/${c.paused ? 'resume' : 'pause'}`,
    );
  });

  it.each([
    ['its button', ['See the problem']],
    ['the menu', ['Actions for box', 'Events']],
  ])('opens the events of a failed workspace from %s', async (_, clicks) => {
    apiMock.route('/api/v1/workspaces', [
      { id: 'w1', name: 'box', phase: 'Failed', paused: false, protocols: [] },
    ]);
    signIn({ username: 'marc' });
    renderPage('/', <WorkspacesSection onCreate={() => {}} />, '/');
    for (const name of clicks)
      await userEvent.click(
        await screen.findByRole(name === 'Events' ? 'menuitem' : 'button', { name }),
      );
    await leftTo('/workspaces/w1/events');
  });
});

describe('what a card says once the server did it', () => {
  const show = async (ws: object = {}) => {
    apiMock.route('/api/v1/workspaces', [
      { id: 'w1', name: 'box', phase: 'Running', paused: false, protocols: [], ...ws },
    ]);
    apiMock.api.delete.mockClear();
    signIn({ username: 'marc', preferences: { workspaceFolders: { w1: 'Work' } } });
    renderWithProviders(<WorkspacesSection onCreate={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for box' }));
  };
  const said = () => useToastStore.getState().toast;
  const home = { homeVolume: { name: 'home-box', size: '5Gi' } };

  it.each([
    ['without files', {}, [], en.toast.workspaceDeleted],
    ['its files kept', home, [], en.toast.workspaceDeletedKept],
    ['its files deleted', home, [/Also delete my files/], en.toast.workspaceDeletedAll],
  ])('a workspace deleted %s', async (_what, ws, choices, word) => {
    await show(ws);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    for (const choice of choices) {
      await userEvent.click(screen.getByRole('radio', { name: choice }));
      await userEvent.type(screen.getByRole('textbox'), 'box');
    }
    expect(said()).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Delete the workspace/ }));
    await waitFor(() => expect(said()).toMatchObject({ message: word, tone: 'success' }));
    expect(apiMock.api.delete).toHaveBeenCalledWith(
      `/api/v1/workspaces/w1?keepVolume=${choices.length === 0}`,
    );
  });

  it('a workspace taken out of its folder', async () => {
    await show();
    apiMock.api.patch.mockResolvedValueOnce({ data: { id: 'u1', username: 'marc' } });
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from folder' }));
    await waitFor(() =>
      expect(said()).toMatchObject({ message: en.toast.unfiled, tone: 'success' }),
    );
  });
});
