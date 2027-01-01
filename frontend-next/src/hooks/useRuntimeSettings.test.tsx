// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TabbedPanels } from '@/components/TabbedPanels';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { UpdateOverridesInput } from '@/hooks/useApi';
import type { Workspace } from '@/types';
import { displayMemory, parseMemory } from '@/lib/quantity';
import { useRuntimeSettings } from './useRuntimeSettings';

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

function RuntimeForm({
  workspace,
  onApply,
}: {
  workspace: Workspace;
  onApply: (input: UpdateOverridesInput | null) => void;
}) {
  const { tabs, input, markSaved } = useRuntimeSettings(workspace);
  return (
    <>
      <TabbedPanels tabs={tabs} />
      <button onClick={() => onApply(input)}>Apply</button>
      <button onClick={() => input && markSaved(input)}>Mark saved</button>
    </>
  );
}

const renderForm = (ws: Workspace) => {
  const onApply = vi.fn();
  renderWithProviders(<RuntimeForm workspace={ws} onApply={onApply} />);
  return onApply;
};

const submit = async () => userEvent.click(screen.getByRole('button', { name: 'Apply' }));

describe('useRuntimeSettings', () => {
  beforeEach(() => {
    signIn({ username: 'marc' });
    apiMock.route('/api/v1/catalog', []);
    apiMock.route('/api/v1/me/quota', { policy: 'default' });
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

  it('a forbidden section is absent, a stored-but-forbidden one greyed', async () => {
    // Everything delegated: one tab row.
    const { unmount } = renderWithProviders(
      <RuntimeForm workspace={workspace(undefined)} onApply={() => {}} />,
    );
    const entries = () =>
      Array.from(document.querySelectorAll('[data-tab]'), (button) => button.textContent);
    await waitFor(() =>
      expect(entries()).toEqual([
        'Resources',
        'Schedule',
        'Environment',
        'Metadata',
        'Node placement',
      ]),
    );
    unmount();

    // Only env delegated, a nodeSelector stored: Environment editable,
    // Node placement greyed + 🔒, every other entry gone.
    apiMock.route('/api/v1/workspace-templates', [template(['env'])]);
    renderWithProviders(
      <RuntimeForm workspace={workspace({ nodeSelector: { zone: 'a' } })} onApply={() => {}} />,
    );
    await waitFor(() => expect(entries()).toEqual(['Environment', 'Node placement 🔒']));
    // (The stored section was alone, hence active, until the rights
    // loaded: move off it to see its resting look.)
    await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
    const locked = screen.getByRole('button', { name: /^Node placement/ });
    expect(locked.className).toContain('bg-soft');
    await userEvent.click(locked);
    expect(screen.getByDisplayValue('zone')).toBeDisabled();
  });

  it('opens to the owner of the template what its list closes, not what the policy closes', async () => {
    const entries = () =>
      Array.from(document.querySelectorAll('[data-tab]'), (button) => button.textContent);
    apiMock.route('/api/v1/workspace-templates', [{ ...template([]), overridesOwner: 'marc' }]);
    const { unmount } = renderWithProviders(
      <RuntimeForm workspace={workspace(undefined)} onApply={() => {}} />,
    );
    await waitFor(() =>
      expect(entries()).toEqual([
        'Resources',
        'Schedule',
        'Environment',
        'Metadata',
        'Node placement',
      ]),
    );
    unmount();

    apiMock.route('/api/v1/me/quota', { policy: 'default', allowedOverrides: ['env'] });
    const onApply = renderForm(workspace(undefined));
    await waitFor(() => expect(entries()).toEqual(['Environment']));
    await userEvent.click(screen.getByRole('button', { name: /Add variable/ }));
    await userEvent.type(screen.getByRole('textbox', { name: 'NAME' }), 'A');
    await submit();
    expect(onApply).toHaveBeenCalledWith({ env: [{ name: 'A', value: '' }] });
  });

  it('sends no toleration row left without a key', async () => {
    const onApply = renderForm(workspace(undefined));
    await userEvent.click(await screen.findByRole('button', { name: 'Node placement' }));
    await userEvent.click(screen.getByRole('button', { name: '+ Add toleration' }));
    await submit();
    expect(onApply).toHaveBeenLastCalledWith(null);

    await userEvent.click(screen.getByRole('button', { name: '+ Add toleration' }));
    await userEvent.type(screen.getAllByPlaceholderText('taint key')[1], 'gpu');
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ tolerations: [{ operator: 'Equal', key: 'gpu' }] });
  });

  it('removes a stored toleration row Kubernetes refuses', async () => {
    const onApply = renderForm(
      workspace({ tolerations: [{ operator: 'Equal' }, { key: 'gpu', operator: 'Exists' }] }),
    );
    await screen.findByRole('button', { name: /Node placement/ });
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ tolerations: [{ key: 'gpu', operator: 'Exists' }] });
  });

  it('sends no toleration value typed before Exists was chosen', async () => {
    const onApply = renderForm(workspace(undefined));
    await userEvent.click(await screen.findByRole('button', { name: 'Node placement' }));
    await userEvent.click(screen.getByRole('button', { name: '+ Add toleration' }));
    await userEvent.type(screen.getByPlaceholderText('taint key'), 'gpu');
    await userEvent.type(screen.getByPlaceholderText('value'), 'a100');
    await userEvent.selectOptions(screen.getByLabelText('Operator'), 'Exists');
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ tolerations: [{ key: 'gpu', operator: 'Exists' }] });
  });

  it('removes the value stored beside Exists, which Kubernetes refuses', async () => {
    const onApply = renderForm(
      workspace({ tolerations: [{ key: 'gpu', operator: 'Exists', value: 'a100' }] }),
    );
    await waitFor(() => expect(screen.getByDisplayValue('gpu')).toBeEnabled());
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ tolerations: [{ key: 'gpu', operator: 'Exists' }] });
  });

  it('untouched form sends nothing (null payload)', async () => {
    const onApply = renderForm(
      workspace({ labels: { team: 'blue' }, schedule: { timezone: 'Europe/Paris' } }),
    );
    await screen.findByDisplayValue('team');
    await submit();
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('a valueFrom env entry round-trips untouched beside an edited one', async () => {
    const ref = { name: 'TOKEN', valueFrom: { secretKeyRef: { name: 's', key: 'k' } } };
    const onApply = renderForm(workspace({ env: [ref, { name: 'A', value: '1' }] }));
    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    await waitFor(() => expect(screen.getByDisplayValue('1')).toBeEnabled());
    expect(screen.getAllByRole('textbox', { name: 'value' })[0]).toBeDisabled();
    await userEvent.type(screen.getByDisplayValue('1'), '2');
    await submit();
    expect(onApply).toHaveBeenCalledWith({ env: [ref, { name: 'A', value: '12' }] });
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
    const applies = "Left empty, the template's schedule applies.";
    expect(screen.queryByText(applies)).toBeNull();
    await userEvent.clear(screen.getByDisplayValue('0 9 * * *'));
    await userEvent.clear(tz);
    expect(screen.getByText(applies)).toBeInTheDocument();
    expect(tz).toHaveValue('');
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

  it('keeps off-step sizing: nothing sent untouched, the other slider stays exact', async () => {
    const onApply = renderForm(workspace({ resources: { cpu: '350m', memory: '556Mi' } }));
    const memory = await screen.findByRole('slider', { name: /Memory/ });
    await submit();
    expect(onApply).toHaveBeenLastCalledWith(null);

    fireEvent.change(memory, { target: { value: String(1024 ** 3) } });
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ resources: { cpu: '350m', memory: '1Gi' } });
  });

  it('starts an amount the stored sizing leaves out at the template value, within quota', async () => {
    apiMock.route('/api/v1/workspace-templates', [
      { ...template(['resources']), requests: { memory: '2Gi' } },
    ]);
    apiMock.route('/api/v1/catalog', [{ templates: ['xfce'], defaults: { memory: '4Gi' } }]);
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      limits: { memory: '8Gi' },
      used: { memory: '8Gi' },
    });
    renderForm(workspace({ resources: { cpu: '1' } }));

    // The quota counts the image default for it: that room is given back.
    const memory = await screen.findByRole('slider', { name: /Memory/ });
    await waitFor(() => expect(memory).toHaveValue(String(parseMemory('4Gi'))));
    expect(memory).toHaveAttribute('max', String(parseMemory('4Gi')));
  });

  it('an env-only edit leaves off-step sizing alone', async () => {
    const onApply = renderForm(workspace({ resources: { cpu: '350m', memory: '556Mi' } }));
    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    await userEvent.click(await screen.findByRole('button', { name: /Add/ }));
    await userEvent.type(screen.getByRole('textbox', { name: 'NAME' }), 'A');
    expect(screen.getByRole('textbox', { name: 'value' })).toBeInTheDocument();
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ env: [{ name: 'A', value: '' }] });
  });

  it.each([
    ['above the policy cap', { cpu: '2', memory: '4Gi' }, { cpu: '3', memory: '6Gi' }],
    ['above the no-cap fallback', undefined, { cpu: '6', memory: '12Gi' }],
    ['below the UI floor', undefined, { cpu: '100m', memory: '128Mi' }],
  ])('sends a stored value %s unchanged', async (_what, perWorkspace, resources) => {
    apiMock.route('/api/v1/me/quota', { policy: 'default', perWorkspace });
    try {
      const onApply = renderForm(workspace({ resources }));
      const cpu = await screen.findByRole('slider', { name: /CPU/ });
      const memory = screen.getByRole('slider', { name: /Memory/ });
      await submit();
      expect(onApply).toHaveBeenLastCalledWith(null);

      // Move one slider: the other keeps its real value.
      fireEvent.change(cpu, { target: { value: '1100' } });
      await submit();
      expect(onApply.mock.lastCall?.[0]?.resources?.memory).toBe(resources.memory);
      expect(memory).toHaveAttribute(
        'aria-valuetext',
        displayMemory(parseMemory(resources.memory)),
      );
    } finally {
      apiMock.route('/api/v1/me/quota', { policy: 'default' });
    }
  });

  it('gives the current sizing back to the aggregate slider cap', async () => {
    // The quota's `used` already counts this workspace.
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      limits: { cpu: '4' },
      used: { cpu: '3' },
    });
    try {
      renderForm(workspace({ resources: { cpu: '1', memory: '1Gi' } }));
      const cpu = await screen.findByRole('slider', { name: /CPU/ });
      await waitFor(() => expect(cpu).toHaveAttribute('max', '2000'));
    } finally {
      apiMock.route('/api/v1/me/quota', { policy: 'default' });
    }
  });

  // 8 vCPU, 5 used. This one takes 2, and 0.5 beside the desktop.
  it.each([
    ['running', { phase: 'Running', paused: false }, '5 / 8 vCPU', '5000'],
    ['paused, not in the used yet', { phase: 'Paused', paused: true }, '7.5 / 8 vCPU', '2500'],
  ] as const)('shows the quota with it, and bounds it: %s', async (_what, state, shown, max) => {
    apiMock.route('/api/v1/workspace-templates', [
      {
        ...template(['resources']),
        limits: { cpu: '2', memory: '4Gi' },
        sidecarOverhead: { cpu: '500m', memory: '0' },
      },
    ]);
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      limits: { cpu: '8' },
      used: { cpu: '5' },
    });
    renderForm({ ...workspace(undefined), ...state });
    // The template's size counts too.
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(screen.queryAllByText(/will count when it starts/)).toHaveLength(state.paused ? 1 : 0);
    await userEvent.click(screen.getByRole('radio', { name: /^Custom/ }));
    const cpu = screen.getByRole('slider', { name: /CPU/ });
    expect(cpu).toHaveAttribute('max', max);
    fireEvent.change(cpu, { target: { value: max } });
    expect(screen.getByText('Nothing will remain')).toBeInTheDocument();
  });

  it('shows the size and the quota, with nothing to choose, without the right', async () => {
    apiMock.route('/api/v1/workspace-templates', [template([])]);
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      limits: { cpu: '8' },
      used: { cpu: '5' },
    });
    renderForm(workspace({ resources: { cpu: '2', memory: '4Gi' } }));
    expect(await screen.findByText('5 / 8 vCPU')).toBeInTheDocument();
    // The stored size is the workspace's own, not the template's.
    expect(
      screen.getByText(/^Size saved for this workspace, not the template's: 2 vCPU/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it.each([
    ['without both limits', { cpu: '2' }, {}, /not set both/, false],
    [
      'below the image minimum',
      { cpu: '2', memory: '4Gi' },
      { min: { cpu: '3' } },
      /below the minimum/,
      false,
    ],
    ['over the image maximum', { cpu: '2', memory: '4Gi' }, { max: { cpu: '1' } }, /2 vCPU/, true],
  ])('a template size %s', async (_what, limits, image, hint, offered) => {
    apiMock.route('/api/v1/workspace-templates', [{ ...template(['resources']), limits }]);
    apiMock.route('/api/v1/catalog', [{ templates: ['xfce'], ...image }]);
    renderForm(workspace({ resources: { cpu: '1', memory: '1Gi' } }));
    const radio = await screen.findByRole('radio', { name: /^The template's/ });
    await waitFor(() => expect(radio).toHaveAccessibleName(hint));
    expect(radio.matches(':disabled')).toBe(!offered);
  });

  it('counts what was saved as stored, a cleared group included', async () => {
    apiMock.route('/api/v1/workspace-templates', [
      { ...template(['resources', 'schedule']), limits: { cpu: '2', memory: '4Gi' } },
    ]);
    const onApply = renderForm(
      workspace({ resources: { cpu: '1', memory: '1Gi' }, schedule: { timezone: 'UTC' } }),
    );
    await userEvent.click(await screen.findByRole('radio', { name: /^The template's/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await userEvent.clear(screen.getByDisplayValue('UTC'));
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ resources: {}, schedule: {} });
    await userEvent.click(screen.getByRole('button', { name: 'Mark saved' }));
    await submit();
    expect(onApply).toHaveBeenLastCalledWith(null);
    await userEvent.click(screen.getByRole('button', { name: 'Resources' }));
    // Custom again: a change from the template sizing now stored.
    await userEvent.click(screen.getByRole('radio', { name: /^Custom/ }));
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ resources: { cpu: '1', memory: '1Gi' } });
  });

  it('choosing a custom size then Apply sends the displayed values', async () => {
    const onApply = renderForm(workspace(undefined));
    await userEvent.click(await screen.findByRole('radio', { name: /^Custom/ }));
    await submit();
    expect(onApply).toHaveBeenLastCalledWith({ resources: { cpu: '250m', memory: '512Mi' } });
  });

  it('seeds from the template limits, and sends them only once a custom size is chosen', async () => {
    apiMock.route('/api/v1/workspace-templates', [
      {
        ...template(['resources']),
        requests: { cpu: '500m', memory: '1Gi' },
        limits: { cpu: '2', memory: '4Gi' },
      },
    ]);
    // The 2 vCPU this workspace counts in `used` go back to its cap.
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      limits: { cpu: '4' },
      used: { cpu: '3' },
    });
    try {
      const onApply = renderForm(workspace(undefined));
      const custom = await screen.findByRole('radio', { name: /^Custom/ });
      await submit();
      expect(onApply).toHaveBeenLastCalledWith(null);
      await userEvent.click(custom);
      await waitFor(() =>
        expect(screen.getByRole('slider', { name: /CPU/ })).toHaveAttribute('max', '3000'),
      );
      await submit();
      expect(onApply).toHaveBeenLastCalledWith({ resources: { cpu: '2', memory: '4Gi' } });
    } finally {
      apiMock.route('/api/v1/me/quota', { policy: 'default' });
    }
  });

  it.each([
    ['usual', {}, { cpu: '2', memory: '4Gi' }, '4Gi'],
    ['under the slider floor', {}, { cpu: '100m', memory: '256Mi' }, '256Mi'],
    ['above the uncapped range', {}, { cpu: '8', memory: '32Gi' }, '32Gi'],
    ['over the policy cap', { memory: '1Gi' }, { cpu: '2', memory: '4Gi' }, '1Gi'],
  ])(
    'moving CPU keeps the template memory limit: %s',
    async (_what, perWorkspace, limits, sent) => {
      apiMock.route('/api/v1/workspace-templates', [{ ...template(['resources']), limits }]);
      apiMock.route('/api/v1/me/quota', {
        policy: 'default',
        perWorkspace,
        defaults: { memory: '2Gi' },
      });
      const onApply = renderForm(workspace(undefined));
      await userEvent.click(await screen.findByRole('radio', { name: /^Custom/ }));
      const memory = screen.getByRole('slider', { name: /Memory/ });
      await waitFor(() => expect(memory).toHaveValue(String(parseMemory(sent))));
      fireEvent.change(screen.getByRole('slider', { name: /CPU/ }), { target: { value: '1500' } });
      await submit();
      expect(onApply).toHaveBeenLastCalledWith({ resources: { cpu: '1500m', memory: sent } });
    },
  );

  it('a workspace polled while open neither counts as an edit nor gets overwritten', async () => {
    const onApply = vi.fn();
    const form = (ws: Workspace) => <RuntimeForm workspace={ws} onApply={onApply} />;
    const { rerender } = renderWithProviders(form(workspace({ labels: { team: 'blue' } })));
    await userEvent.click(await screen.findByRole('button', { name: /Metadata/ }));
    await waitFor(() => expect(screen.getByDisplayValue('blue')).toBeEnabled());

    rerender(
      form(
        workspace({
          labels: { team: 'red' },
          env: [{ name: 'A', value: '1' }],
          nodeSelector: { zone: 'a' },
          schedule: { timezone: 'UTC' },
          resources: { cpu: '1', memory: '1Gi' },
        }),
      ),
    );
    await submit();
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('a downtime typed then erased is no change', async () => {
    const onApply = renderForm(workspace(undefined));
    await userEvent.click(await screen.findByRole('button', { name: /Schedule/ }));
    const downtime = await screen.findByRole('textbox', { name: /Downtime|Stop/i });
    await waitFor(() => expect(downtime).toBeEnabled());
    await userEvent.type(downtime, '0');
    await userEvent.clear(downtime);
    await submit();
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('an absent toleration operator set back to Equal is no change', async () => {
    const onApply = renderForm(workspace({ tolerations: [{ key: 'gpu' }] }));
    const operator = await screen.findByRole('combobox', { name: /operator/i });
    await waitFor(() => expect(operator).toBeEnabled());
    await userEvent.selectOptions(operator, 'Exists');
    await userEvent.selectOptions(operator, 'Equal');
    await submit();
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('a label removed and added back in another position is no change', async () => {
    const onApply = renderForm(workspace({ labels: { a: '1', b: '2' } }));
    await userEvent.click(await screen.findByRole('button', { name: /Metadata/ }));
    await waitFor(() => expect(screen.getByDisplayValue('a')).toBeEnabled());
    await userEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    await userEvent.click(screen.getByRole('button', { name: /Add label/ }));
    await userEvent.type(screen.getAllByRole('textbox', { name: 'key' })[1], 'a');
    await userEvent.type(screen.getAllByRole('textbox', { name: 'value' })[1], '1');
    await submit();
    expect(onApply).toHaveBeenCalledWith(null);
  });
});
