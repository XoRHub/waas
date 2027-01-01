// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createApiMock } from '@/test/apiMock';
import { address, browserBack, leftTo, poll, portalTab, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { WorkspaceEventsPage } from './WorkspaceEventsPage';

const EVENTS = '/api/v1/workspaces/w1/events';
const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));
vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} }));

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const event = (over: object) => ({
  type: 'Normal',
  reason: 'Ready',
  message: 'desktop is up',
  objectKind: 'Workspace',
  objectName: 'box',
  count: 1,
  firstSeen: ago(5),
  lastSeen: ago(5),
  ...over,
});
const crash =
  'container "desktop": CrashLoopBackOff: back-off 5m0s (last exit code 1, Error, 7 restarts)';

const open = async (ws: object, events: object[] = [], query = '') => {
  apiMock.route('/api/v1/workspaces', [
    { id: 'w1', name: 'box', phase: 'Running', paused: false, protocols: [], ...ws },
  ]);
  apiMock.route(EVENTS, { events, pollIntervalSeconds: 10 });
  renderPage('/workspaces/:id/events', <WorkspaceEventsPage />, [
    '/',
    `/workspaces/w1/events${query}`,
  ]);
  await screen.findByText(/^Updated every 10 seconds/);
};
const verdict = () => screen.getByRole('status');

beforeEach(() => {
  apiMock.route('/api/v1/workspace-templates', []);
  apiMock.route('/api/v1/catalog', []);
  apiMock.route('/api/v1/me/quota', {});
  signIn({ username: 'alice' });
});
afterEach(() => vi.useRealTimers());

it('says that the desktop runs, and tells the events in plain words', async () => {
  await open({ displayName: 'My box' }, [
    event({}),
    event({
      type: 'Warning',
      reason: 'Unhealthy',
      message: 'Readiness probe failed',
      objectKind: 'Pod',
      count: 3,
    }),
  ]);
  expect(screen.getByRole('heading', { level: 1, name: 'Events “My box”' })).toHaveFocus();
  expect(verdict()).toHaveTextContent(/^The desktop is running$/);
  const [ready, unhealthy] = screen.getAllByRole('listitem');
  expect(ready).toHaveTextContent('Success:The desktop is readyWorkspace5 min. ago');
  expect(unhealthy).toHaveTextContent('Alert:A health check failed× 33 timesDesktop5 min. ago');
  expect(screen.queryByText('Unhealthy')).toBeNull();
});

it('keeps the detailed view in the address, and back leaves the page', async () => {
  await open({}, [event({ reason: 'Pulled', message: 'raw words', objectKind: 'Pod' })]);
  expect(screen.queryByText(/raw words/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Detailed' }));
  expect(address()).toBe('/workspaces/w1/events?view=detailed');
  const row = screen.getByRole('listitem');
  expect(row).toHaveTextContent('Pulledraw words');
  expect(row).toHaveTextContent('Pod/box');
  await browserBack();
  await leftTo('/');
});

it('opens detailed from the address', async () => {
  await open({}, [event({ message: 'raw words' })], '?view=detailed');
  expect(screen.getByText(/raw words/)).toBeInTheDocument();
});

it('names the cause the message carries, whatever the other alerts', async () => {
  await open({ phase: 'Failed', message: crash }, [
    event({ type: 'Warning', reason: 'QuotaExceeded', message: 'an old one' }),
  ]);
  expect(verdict()).toHaveTextContent('The desktop is unavailable');
  expect(verdict()).toHaveTextContent('A container of the desktop stops each time it starts');
  expect(verdict()).not.toHaveTextContent('back-off');
  await userEvent.click(screen.getByRole('button', { name: 'Detailed' }));
  expect(verdict()).toHaveTextContent(`CrashLoopBackOff ${crash}`);
});

it('shows the message of a failure when there is no event to switch to the details', async () => {
  await open({ phase: 'Failed', message: crash });
  expect(screen.queryByRole('button', { name: 'Detailed' })).toBeNull();
  expect(verdict()).toHaveTextContent('A container of the desktop stops each time it starts');
  expect(verdict()).toHaveTextContent(crash);
});

it('names the cause of the alert that says the same as the workspace', async () => {
  const message = 'policy "team": 3 running workspaces reached (3/3)';
  await open({ phase: 'Failed', message }, [
    event({ type: 'Warning', reason: 'QuotaExceeded', message }),
  ]);
  expect(verdict()).toHaveTextContent('Your quota does not allow this workspace to start');
});

it.each([
  ['another alert', [event({ type: 'Warning', reason: 'QuotaExceeded', message: 'other' })]],
  ['an unknown reason', [event({ type: 'Warning', reason: 'NewReason', message: 'boom' })]],
  ['no event', []],
])('guesses no cause from %s', async (_, events) => {
  await open({ phase: 'Failed', message: 'boom' }, events);
  expect(verdict()).toHaveTextContent(
    'The desktop is unavailable' +
      'WaaS has no simple explanation for this error. The details can help support.' +
      'boom',
  );
});

it('shows a refused change on a desktop that runs', async () => {
  await open({ message: 'pause refused, the desktop is still running' });
  expect(verdict()).toHaveTextContent(
    'The desktop is runningpause refused, the desktop is still running',
  );
});

it('says that a refused pause left the desktop running, and why', async () => {
  const message = 'pause refused, the desktop is still running (configuration ab12): denied';
  await open({ paused: true, message }, [
    event({ type: 'Warning', reason: 'WorkloadUpdateRejected', message }),
  ]);
  expect(verdict()).toHaveTextContent(/^The desktop is running/);
  expect(verdict()).toHaveTextContent(message);
});

it.each([
  ['Terminating', { phase: 'Terminating' }, 'The workspace is being deleted'],
  ['Resuming', { phase: 'Paused', paused: false }, 'The workspace is being resumed'],
  ['Pausing', { phase: 'Provisioning', paused: true }, 'The workspace is being paused'],
])('does not show the cause of the previous state when %s', async (_, ws, text) => {
  await open({ ...ws, message: crash }, [], '?view=detailed');
  expect(verdict().textContent).toBe(text);
});

it('says that the deletion fails, even once its event is gone', async () => {
  await open({
    phase: 'Terminating',
    message: 'workload failed: denied — deletion is retried with backoff and resumes once fixed',
  });
  expect(verdict().textContent).toBe(
    'The workspace is being deleted' +
      'A step of the deletion failed, it is tried again automatically',
  );
});

it.each([
  [
    { phase: 'Paused', paused: true },
    'workspace is paused (scaled to 0); workload object and home volume retained',
  ],
  [
    { phase: 'Paused', paused: true },
    'workspace is paused (scaled to 0); workload object retained, no persistent home',
  ],
  [
    { phase: 'Stopped' },
    'workspace is in a scheduled downtime window (scaled to 0); resumes at the next uptime edge',
  ],
  [{ phase: 'Provisioning' }, 'waiting for desktop to become ready'],
])('keeps the routine message of %o for the detailed view', async (ws, message) => {
  await open({ ...ws, message }, [event({})]);
  expect(verdict()).not.toHaveTextContent(message);
  await userEvent.click(screen.getByRole('button', { name: 'Detailed' }));
  expect(verdict()).toHaveTextContent(message);
});

it.each([
  [{ phase: 'Pending' }, 'template "xfce" not found'],
  [{ phase: 'Provisioning' }, 'waiting for desktop to become ready: 0/3 nodes are available'],
  [
    { phase: 'Paused', paused: true },
    'scheduled start refused, the workspace stays paused: policy "team": quota reached',
  ],
])('shows the useful message of %o', async (ws, message) => {
  await open({ ...ws, message });
  expect(verdict()).toHaveTextContent(message);
});

it.each(['WorkloadUpdateRejected', 'ResourcesOutOfBounds', 'ProtocolMismatch'])(
  'shows the message of the server with %s, which has several causes',
  async (reason) => {
    await open({ phase: 'Failed', message: 'the exact cause' }, [
      event({ type: 'Warning', reason, message: 'the exact cause' }),
    ]);
    expect(verdict()).toHaveTextContent('the exact cause');
    expect(screen.getByRole('listitem')).toHaveTextContent('the exact cause');
  },
);

it('does not say that a new error is unknown before it reads its events', async () => {
  await open({});
  const answer = apiMock.api.get.getMockImplementation()!;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  apiMock.api.get.mockImplementation((path) =>
    path === EVENTS ? held.then(() => answer(path)) : answer(path),
  );
  apiMock.route('/api/v1/workspaces', [
    { id: 'w1', name: 'box', phase: 'Failed', message: 'boom', protocols: [] },
  ]);
  await poll();
  await waitFor(() => expect(verdict().textContent).toBe('The desktop is unavailableboom'));
  release();
  await waitFor(() => expect(verdict()).toHaveTextContent('no simple explanation'));
  apiMock.api.get.mockImplementation(answer);
});

it('shows the raw event when it has no words for its reason', async () => {
  await open({}, [
    event({ type: 'Warning', reason: 'NewReason', message: 'raw words', objectKind: 'NewKind' }),
    // The volume's, not the operator's milestone of the same name.
    event({ reason: 'Provisioning', message: 'volume', objectKind: 'PersistentVolumeClaim' }),
    event({ reason: '', message: 'nameless' }),
  ]);
  const [unknown, volume, nameless] = screen.getAllByRole('listitem');
  expect(unknown).toHaveTextContent('Alert:Another alertNewKind5 min. agoNewReasonraw words');
  expect(volume).toHaveTextContent('Another eventVolume5 min. agoProvisioningvolume');
  expect(nameless).toHaveTextContent('Another eventWorkspace5 min. agonameless');
});

it('copies the raw events', async () => {
  const user = userEvent.setup();
  await open({ phase: 'Failed', message: crash }, [
    event({ firstSeen: '2026-12-30T10:00:00Z', lastSeen: '2026-12-30T10:05:00Z', count: 3 }),
  ]);
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  expect(await screen.findByRole('button', { name: 'Copied' })).toHaveFocus();
  expect(await navigator.clipboard.readText()).toBe(
    `Workspace: box (w1)\nPhase: Failed\nMessage: ${crash}\n\n` +
      '2026-12-30T10:00:00Z to 2026-12-30T10:05:00Z (x3)  Normal  Ready  Workspace/box  desktop is up',
  );
});

it('gives the text to select when the browser refuses the copy', async () => {
  const user = userEvent.setup();
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
  await open({}, [event({})]);
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /did not allow/ });
  expect(field.value).toContain('Ready  Workspace/box  desktop is up');
});

it('says when there is no event', async () => {
  await open({});
  expect(screen.getByText('No recent events for this workspace.')).toBeInTheDocument();
  expect(screen.queryByRole('list')).toBeNull();
});

it('says why the events are missing, and tries again', async () => {
  apiMock.route('/api/v1/workspaces', [
    { id: 'w1', name: 'box', phase: 'Failed', message: 'boom' },
  ]);
  const answer = apiMock.api.get.getMockImplementation()!;
  let down = true;
  apiMock.api.get.mockImplementation((path) =>
    path === EVENTS && down ? Promise.reject(new Error('listing events failed')) : answer(path),
  );
  apiMock.route(EVENTS, { events: [event({})], pollIntervalSeconds: 10 });
  renderPage('/workspaces/:id/events', <WorkspaceEventsPage />, '/workspaces/w1/events');
  expect(await screen.findByRole('alert')).toHaveTextContent('listing events failed');
  // Nothing was read: whether the error is a known one is not known.
  expect(verdict().textContent).toBe('The desktop is unavailableboom');
  down = false;
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('listitem')).toHaveTextContent('The desktop is ready');

  // A failed refresh keeps what was read.
  down = true;
  await poll();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.getByRole('listitem')).toBeInTheDocument();
  apiMock.api.get.mockImplementation(answer);
});

it('refreshes at the pace of the server, ages included', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await open({}, [event({})]);
  const reads = () => apiMock.api.get.mock.calls.filter(([path]) => path === EVENTS).length;
  const before = reads();
  vi.setSystemTime(Date.now() + 3 * 60_000);
  await vi.advanceTimersByTimeAsync(10_000);
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  await waitFor(() => expect(screen.getByRole('listitem')).toHaveTextContent('8 min. ago'));
});

it('asks no events for a workspace that is not one of the caller', async () => {
  signIn({ username: 'root', role: 'admin' });
  apiMock.route('/api/v1/workspaces', []);
  apiMock.api.get.mockClear();
  renderPage('/workspaces/:id/events', <WorkspaceEventsPage />, '/workspaces/w1/events');
  expect(await screen.findByText(en.connect.notFound)).toBeInTheDocument();
  expect(apiMock.api.get).not.toHaveBeenCalledWith(EVENTS);
});

it('goes back to the workspaces', async () => {
  await open({});
  await userEvent.click(
    within(screen.getByRole('main')).getByRole('button', { name: 'My workspaces' }),
  );
  await leftTo('/');
  expect(portalTab()).toBe('workspaces');
});

it('announces the loss of the home volume in full', async () => {
  await open({}, [
    event({ type: 'Warning', reason: 'HomeVolumeDeletionPending' }),
    event({ type: 'Warning', reason: 'MaxLifetimeReached' }),
  ]);
  const [pending, lifetime] = screen.getAllByRole('listitem');
  for (const part of ['PERMANENTLY', 'pause (idle suspend included)', 'scheduled stop', 'reload'])
    expect(pending).toHaveTextContent(part);
  expect(lifetime).toHaveTextContent('home volume included');
});

it('has the same words in both languages', () => {
  const keys = (value: unknown, path = ''): string[] =>
    typeof value === 'object' && value
      ? Object.entries(value).flatMap(([key, child]) => keys(child, `${path}.${key}`))
      : [path];
  expect(keys(fr.portal.events)).toEqual(keys(en.portal.events));
  // The short cause of a card always has its sentence here.
  expect(Object.keys(en.portal.events.reasons.workspace)).toEqual(
    expect.arrayContaining(Object.keys(en.portal.events.causes)),
  );
});
