// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { leftTo, renderPage } from '@/test/page';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import i18n from '@/i18n';
import en from '@/i18n/locales/en.json';
import { useEvents } from '@/hooks/useEvents';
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
// Workspace.message: reload/pause/metadata (Running), new configuration
// (Paused). A failed card leaves it to the page of the problem.
describe('refused workload write', () => {
  const message =
    'Deployment.apps "box" is invalid: [spec.template.spec.containers[0].resources.requests: ' +
    'Invalid value: "8Gi": must be less than or equal to memory limit of 4Gi, ' +
    'spec.template.metadata.labels: Invalid value: "-bad-": a valid label must be an empty ' +
    'string or consist of alphanumeric characters]';

  it.each([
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

  it('outlines its open button: one card of many is not the main action', async () => {
    await show({ phase: 'Running' });
    expect(screen.getByRole('button', { name: /Open/ })).toHaveClass('btn-outline');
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

  it("gives only the time of a transition of today, in the portal's language", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 30, 10, 0) });
    await i18n.changeLanguage('fr');
    try {
      const time = new Date(2026, 11, 30, 18, 6).toISOString();
      await show({ phase: 'Stopped', nextTransition: { time, up: true } });
      expect(screen.getByText('démarrage 18:06')).toBeInTheDocument();
      cleanup();
      // Less than a day away, but tomorrow.
      const next = new Date(2026, 11, 31, 9, 6).toISOString();
      await show({ phase: 'Running', nextTransition: { time: next, up: false } });
      expect(screen.getByText('arrêt jeu. 09:06')).toBeInTheDocument();
      cleanup();
      // Further than six days away: with the date.
      const far = new Date(2027, 0, 9, 9, 6).toISOString();
      await show({ phase: 'Running', nextTransition: { time: far, up: false } });
      expect(screen.getByText(/^arrêt sam\. 9 janv\.\D+09:06$/)).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('en');
      vi.useRealTimers();
    }
  });

  it('dates in the language displayed, not in one the portal does not have', async () => {
    await i18n.changeLanguage('de');
    try {
      const time = new Date(2040, 4, 10, 9, 6).toISOString();
      await show({ phase: 'Running', nextTransition: { time, up: false } });
      expect(screen.getByText(/^stops Thu, May 10/)).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('reads the events of each failed card once, whatever the time and the live updates', async () => {
    const stream: { onmessage?: (event: { data: string }) => void; close: () => void } = {
      close: () => {},
    };
    vi.stubGlobal('EventSource', function () {
      return stream;
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const ids = ['w1', 'w2', 'w3'];
    const box = (id: string) => ({
      id,
      name: id,
      phase: 'Failed',
      paused: false,
      protocols: [],
      message: `refused ${id}`,
    });
    for (const id of ids) {
      apiMock.route(`/api/v1/workspaces/${id}/events`, {
        events: [
          {
            type: 'Warning',
            objectKind: 'Workspace',
            reason: 'QuotaExceeded',
            message: `refused ${id}`,
          },
        ],
        pollIntervalSeconds: 10,
      });
    }
    apiMock.route('/api/v1/workspaces', ids.map(box));
    const calls = (path: RegExp) =>
      apiMock.api.get.mock.calls.filter(([asked]) => path.test(asked)).length;
    const Portal = () => {
      useEvents();
      return <WorkspacesSection onCreate={() => {}} />;
    };
    try {
      signIn({ username: 'marc' });
      apiMock.api.get.mockClear();
      renderWithProviders(<Portal />);
      await waitFor(() => expect(screen.getAllByText('quota reached')).toHaveLength(3));
      expect(calls(/\/events$/)).toBe(3);

      const lists = calls(/\/workspaces$/);
      act(() => stream.onmessage?.({ data: 'workspaces' }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      // The live update did arrive.
      expect(calls(/\/workspaces$/)).toBe(lists + 1);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(calls(/\/events$/)).toBe(3);
      expect(screen.getAllByText('quota reached')).toHaveLength(3);

      // Another message is another failure: its card alone asks again.
      apiMock.route('/api/v1/workspaces', [
        { ...box('w1'), message: 'refused again' },
        ...ids.slice(1).map(box),
      ]);
      act(() => stream.onmessage?.({ data: 'workspaces' }));
      await waitFor(() => expect(calls(/\/events$/)).toBe(4));
      // Its cause is not found: still no loop.
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(calls(/\/events$/)).toBe(4);
    } finally {
      cleanup();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  describe.each(['cards', 'list'])('failed, in the %s', (portalView) => {
    const EVENTS = '/api/v1/workspaces/w1/events';
    const alert = (reason: string) => ({
      type: 'Warning',
      objectKind: 'Workspace',
      reason,
      message: 'refused',
    });
    const fail = async (ws: object, events: object[] = []) => {
      apiMock.route(EVENTS, { events, pollIntervalSeconds: 10 });
      apiMock.route('/api/v1/workspaces', [
        { id: 'w1', name: 'box', phase: 'Failed', paused: false, protocols: [], ...ws },
      ]);
      apiMock.api.get.mockClear();
      signIn({ username: 'marc', preferences: { portalView } });
      renderWithProviders(<WorkspacesSection onCreate={() => {}} />);
      await screen.findByRole('heading', { name: 'box' });
    };

    it('names in short the cause the message carries, without asking the events', async () => {
      const message = 'container "desktop": ImagePullBackOff: back-off pulling image "x:1"';
      await fail({ message });
      expect(screen.getByText('image not downloaded')).toBeInTheDocument();
      expect(screen.queryByText(message)).toBeNull();
      expect(apiMock.api.get).not.toHaveBeenCalledWith(EVENTS);
    });

    it('finds the cause in the events', async () => {
      await fail({ message: 'refused' }, [alert('QuotaExceeded')]);
      expect(await screen.findByText('quota reached')).toBeInTheDocument();
      expect(screen.queryByText('refused')).toBeNull();
    });

    it('shows the state alone for a reason it does not know', async () => {
      const nextTransition = { time: '2040-01-02T08:00:00Z', up: false };
      await fail({ message: 'refused', nextTransition }, [alert('NewReason')]);
      await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith(EVENTS));
      const state = screen.getByText(en.portal.phase.Failed).parentElement!;
      await waitFor(() => expect(state.textContent).toBe(en.portal.phase.Failed));
      expect(screen.queryByText(/refused/)).toBeNull();
    });

    it('asks no events of a workspace that did not fail', async () => {
      await fail({ phase: 'Running', message: 'refused' }, [alert('QuotaExceeded')]);
      expect(screen.getByText('refused')).toBeInTheDocument();
      expect(apiMock.api.get).not.toHaveBeenCalledWith(EVENTS);
    });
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
