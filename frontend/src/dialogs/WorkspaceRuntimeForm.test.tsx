// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { UpdateOverridesInput } from '@/hooks/useApi';
import type { Workspace } from '@/types';
import { WorkspaceRuntimeForm } from './WorkspaceRuntimeForm';

const template = (allowedOverrides: string[]) => ({
  name: 'xfce',
  displayName: 'XFCE',
  os: 'linux',
  allowedOverrides,
  schedule: { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5'] },
});

const apiMock = createApiMock({
  '/api/v1/catalog': [],
  '/api/v1/me/quota': { policy: 'default' },
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const workspace = (runtime?: Workspace['runtime']): Workspace =>
  ({
    id: 'w1',
    name: 'marc-box',
    templateRef: 'xfce',
    ownerId: 'u1',
    phase: 'Running',
    paused: false,
    createdAt: '2026-01-01T00:00:00Z',
    // The model's EFFECTIVE schedule (override ?? template).
    schedule: runtime?.schedule ?? { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5'] },
    runtime,
  }) as Workspace;

const renderForm = (ws: Workspace) => {
  const onApply = vi.fn();
  renderWithProviders(
    <>
      <WorkspaceRuntimeForm workspace={ws} formId="rt" onApply={onApply} />
      <button type="submit" form="rt">
        Apply
      </button>
    </>,
  );
  return onApply;
};

const submit = async () => userEvent.click(screen.getByRole('button', { name: 'Apply' }));

describe('WorkspaceRuntimeForm', () => {
  beforeEach(() => {
    signIn({ username: 'marc' });
    apiMock.route('/api/v1/workspace-templates', [
      template(['env', 'nodeSelector', 'tolerations', 'resources', 'metadata', 'schedule']),
    ]);
  });

  it('right-less groups lose their tab, unless a value is stored (then read-only)', async () => {
    apiMock.route('/api/v1/workspace-templates', [template([])]);
    const onApply = renderForm(workspace({ labels: { team: 'blue' } }));

    // Only metadata has a stored override: its tab shows, locked; every
    // other group has no right and nothing stored — no tab at all.
    const metaTab = await screen.findByRole('button', { name: /Metadata/ });
    expect(metaTab.textContent).toContain('🔒');
    expect(screen.queryByRole('button', { name: 'Environment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Node placement' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Schedule' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resources' })).toBeNull();
    // Locked metadata still SHOWS the stored override, read-only.
    expect(screen.getByDisplayValue('team')).toBeDisabled();

    await submit();
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('groups the sections; a forbidden one is absent, a stored-but-forbidden one greyed', async () => {
    // Everything delegated: one navigation, grouped.
    const { unmount } = renderWithProviders(
      <WorkspaceRuntimeForm workspace={workspace(undefined)} formId="rt" onApply={() => {}} />,
    );
    const entries = () =>
      within(screen.getByRole('navigation', { name: 'Sections' }))
        .getAllByRole('button')
        .map((button) => button.textContent);
    await waitFor(() =>
      expect(entries()).toEqual([
        'Resources',
        'Schedule',
        'Environment',
        'Metadata',
        'Node placement',
      ]),
    );
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    for (const group of ['Compute', 'Containers', 'Placement']) {
      expect(within(nav).getByText(group)).toBeInTheDocument();
    }
    unmount();

    // Only env delegated, a nodeSelector stored: Environment editable,
    // Node placement greyed + 🔒, every other entry (and the Compute
    // group) gone.
    apiMock.route('/api/v1/workspace-templates', [template(['env'])]);
    renderWithProviders(
      <WorkspaceRuntimeForm
        workspace={workspace({ nodeSelector: { zone: 'a' } })}
        formId="rt"
        onApply={() => {}}
      />,
    );
    await waitFor(() => expect(entries()).toEqual(['Environment', 'Node placement 🔒']));
    expect(
      within(screen.getByRole('navigation', { name: 'Sections' })).queryByText('Compute'),
    ).toBeNull();
    // (The stored section was alone, hence active, until the rights
    // loaded: move off it to see its resting look.)
    await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
    const locked = screen.getByRole('button', { name: /^Node placement/ });
    expect(locked.className).toContain('text-slate-400');
    await userEvent.click(locked);
    expect(screen.getByDisplayValue('zone')).toBeDisabled();
  });

  it('says so inside the host section when no runtime section exists, and only then', async () => {
    const host = [{ id: 'connection', label: 'Connection', content: <p>host content</p> }];
    apiMock.route('/api/v1/workspace-templates', [template([])]);
    const { unmount } = renderWithProviders(
      <WorkspaceRuntimeForm
        workspace={workspace(undefined)}
        formId="rt"
        onApply={() => {}}
        leadingTabs={host}
      />,
    );
    const note = await screen.findByText(/delegates no runtime setting/);
    expect(note).toBeVisible();
    expect(note.closest('[data-panel]')).toHaveAttribute('data-panel', 'connection');
    unmount();

    // A delegated right brings its section: nothing to explain.
    apiMock.route('/api/v1/workspace-templates', [template(['env'])]);
    renderWithProviders(
      <WorkspaceRuntimeForm
        workspace={workspace(undefined)}
        formId="rt"
        onApply={() => {}}
        leadingTabs={host}
      />,
    );
    await screen.findByRole('button', { name: 'Environment' });
    expect(screen.queryByText(/delegates no runtime setting/)).toBeNull();
  });

  it('untouched form sends nothing (null payload)', async () => {
    const onApply = renderForm(
      workspace({ labels: { team: 'blue' }, schedule: { timezone: 'Europe/Paris' } }),
    );
    await screen.findByDisplayValue('team');
    await submit();
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('metadata edits travel alone — only the changed fields', async () => {
    const onApply = renderForm(workspace({ labels: { team: 'blue' } }));
    await userEvent.click(await screen.findByRole('button', { name: /Metadata/ }));
    // The rights arrive with the templates query: editable once loaded.
    await waitFor(() => expect(screen.getByDisplayValue('blue')).toBeEnabled());

    await userEvent.type(screen.getByDisplayValue('blue'), 's');
    await submit();
    const input = onApply.mock.calls[0][0] as UpdateOverridesInput;
    // env/schedule untouched: absent. Annotations untouched: absent.
    expect(input).toEqual({ labels: { team: 'blues' } });
  });

  it('clearing the schedule sends the empty struct (back to template)', async () => {
    const onApply = renderForm(
      workspace({ schedule: { timezone: 'Europe/Paris', uptime: ['0 9 * * *'] } }),
    );
    await userEvent.click(await screen.findByRole('button', { name: /Schedule/ }));
    const tz = await screen.findByDisplayValue('Europe/Paris');
    await waitFor(() => expect(tz).toBeEnabled());
    await userEvent.clear(screen.getByDisplayValue('0 9 * * *'));
    await userEvent.clear(tz);
    await submit();
    expect(onApply).toHaveBeenCalledWith({ schedule: {} });
  });

  it('editing the schedule sends the full schedule', async () => {
    const onApply = renderForm(workspace(undefined));
    // The Schedule tab only exists once the rights load (nothing stored).
    await userEvent.click(await screen.findByRole('button', { name: /Schedule/ }));
    // Seeded from the effective (template) schedule.
    const uptime = await screen.findByDisplayValue('0 8 * * 1-5');
    await waitFor(() => expect(uptime).toBeEnabled());
    await userEvent.clear(uptime);
    await userEvent.type(uptime, '0 9 * * 1-5');
    await submit();
    expect(onApply).toHaveBeenCalledWith({
      schedule: { timezone: 'Europe/Paris', uptime: ['0 9 * * 1-5'] },
    });
  });
});
