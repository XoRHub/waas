// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { protocolMeta } from '@/test/protocolMeta';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import type { TemplateInput } from '@/hooks/useApi';
import { SidecarsFieldset } from './SidecarsFieldset';
import { TemplateEditor } from './TemplateEditor';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const tp = en.admin.templatesPage;

const proxy = {
  name: 'proxy',
  image: 'proxy:1',
  args: ['--listen', ':8080'],
  ports: [{ containerPort: 8080 }],
  securityContext: { runAsNonRoot: true },
  resources: { limits: { cpu: '100m', memory: '64Mi' } },
};
const setup = { name: 'setup', image: 'busybox:1', command: ['sh', '-c', 'echo "hi there"'] };
const workload = {
  kind: 'Deployment',
  volumes: [{ name: 'cache', emptyDir: {} }],
  sidecars: [proxy],
  initContainers: [setup],
};

const template = (over?: Record<string, unknown>): TemplateInput => ({
  name: 'my-template',
  displayName: 'My Template',
  os: 'linux',
  image: 'img:1',
  protocols: [{ name: 'vnc', port: 5901, default: true }],
  workload: over ?? workload,
});

beforeEach(() => {
  apiMock.api.put.mockClear();
  apiMock.route('/api/v1/admin/images', []);
  apiMock.route('/api/v1/meta/placeholders', []);
  apiMock.route('/api/v1/meta/override-fields', []);
  apiMock.route('/api/v1/meta/protocols', protocolMeta);
});

/** The editor on its Containers tab (regex: the count joins the name). */
const openSidecars = async (input = template()) => {
  renderWithProviders(<TemplateEditor isNew={false} initial={input} onClose={() => {}} />);
  await userEvent.click(screen.getByRole('button', { name: new RegExp(`^${tp.containers}`) }));
};
const workloadYaml = () =>
  (document.querySelector('[data-sub="workload"] textarea') as HTMLTextAreaElement).value;
/** One container's fieldset, unfolded. */
const unfold = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name: `${en.app.edit} ${name}` }));
  return within(screen.getByRole('group', { name: new RegExp(`^${name} `) }));
};
const savedWorkload = async () => {
  await userEvent.click(screen.getByRole('button', { name: en.app.save }));
  await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
  return (apiMock.api.put.mock.calls[0][1] as TemplateInput).workload;
};

describe('TemplateEditor — Containers tab', () => {
  it('lists the containers of the template, collapsed, with their summary', async () => {
    await openSidecars();
    expect(screen.getByText(tp.sidecarsHint)).toBeVisible();
    // Visible word + hidden container name: WCAG 2.5.3 label in name.
    const toggle = screen.getByRole('button', { name: 'Edit proxy' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent(/^Edit proxy$/);
    expect(screen.getByRole('button', { name: 'Edit setup' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByText(tp.sidecarsWindows)).toBeNull();
    // The image is truncated on a narrow page: its title has it whole.
    expect(screen.getByTitle('proxy:1')).toHaveTextContent(/^proxy:1$/);
    expect(screen.getByText('cpu 100m · memory 64Mi')).toBeInTheDocument();
    expect(screen.getByTitle('busybox:1')).toBeVisible();
    expect(screen.getByText(tp.containerNoLimits)).toBeInTheDocument();
    expect(screen.getByDisplayValue('proxy:1')).not.toBeVisible();

    const fields = await unfold('proxy');
    expect(screen.getByRole('button', { name: 'Collapse proxy' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Collapse proxy' })).toHaveTextContent(
      /^Collapse proxy$/,
    );
    expect(screen.queryByRole('button', { name: 'Edit proxy' })).toBeNull();
    // The group is named by the container and its type only.
    expect(screen.getByRole('group', { name: 'proxy Sidecar' })).toBeInTheDocument();
    expect(fields.getByLabelText(tp.sidecarKind)).toHaveValue('sidecar');
    expect(fields.getByLabelText(tp.name)).toHaveValue('proxy');
    expect(fields.getByLabelText(tp.image)).toBeVisible();
    expect(fields.getByLabelText(tp.sidecarArgs)).toHaveValue('--listen\n:8080');
    expect(fields.getByDisplayValue('100m')).toBeVisible();
    expect((await unfold('setup')).getByLabelText(tp.sidecarCommand)).toHaveValue(
      'sh\n-c\necho "hi there"',
    );
  });

  it('writes an edit into the Workload YAML and submits it, the rest untouched', async () => {
    await openSidecars();
    const fields = await unfold('proxy');
    fireEvent.change(fields.getByLabelText(tp.image), { target: { value: 'proxy:2' } });
    fireEvent.change(fields.getByLabelText(tp.sidecarArgs), {
      target: { value: '--listen\n:8080\n--motd=hello "you two"' },
    });
    // limits.memory cleared: the key goes, limits.cpu stays.
    fireEvent.change(fields.getByDisplayValue('64Mi'), { target: { value: '' } });

    expect(workloadYaml()).toContain('image: proxy:2');
    expect(workloadYaml()).toContain('containerPort: 8080');
    expect(workloadYaml()).toContain('kind: Deployment');

    expect(await savedWorkload()).toEqual({
      ...workload,
      sidecars: [
        {
          ...proxy,
          image: 'proxy:2',
          args: ['--listen', ':8080', '--motd=hello "you two"'],
          resources: { limits: { cpu: '100m' } },
        },
      ],
    });
  });

  it('follows a YAML edit made in the Workload tab', async () => {
    await openSidecars();
    fireEvent.change(document.querySelector('[data-sub="workload"] textarea')!, {
      target: { value: 'sidecars:\n  - name: logger\n    image: fluent:3\n' },
    });
    expect(screen.getByRole('button', { name: 'Edit logger' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /proxy/ })).toBeNull();
  });

  it('moves a container between the lists with its type', async () => {
    await openSidecars();
    const fields = await unfold('proxy');
    await userEvent.selectOptions(fields.getByLabelText(tp.sidecarKind), 'initRestartable');
    // Still unfolded, now among the init containers.
    expect(screen.getByRole('button', { name: 'Collapse proxy' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    // Its new group remounts it: the keyboard stays on the control used.
    expect(
      within(screen.getByRole('group', { name: /^proxy / })).getByLabelText(tp.sidecarKind),
    ).toHaveFocus();
    expect(await savedWorkload()).toEqual({
      kind: 'Deployment',
      volumes: workload.volumes,
      initContainers: [{ ...proxy, restartPolicy: 'Always' }, setup],
    });
  });

  it('puts a sidecar made a plain init container after the existing ones', async () => {
    await openSidecars();
    const fields = await unfold('proxy');
    await userEvent.selectOptions(fields.getByLabelText(tp.sidecarKind), 'init');
    expect((await savedWorkload())?.initContainers).toEqual([setup, proxy]);
  });

  it('carries what the form has no control for through the edits of a container', async () => {
    const job = {
      name: 'job',
      image: 'job:1',
      restartPolicy: 'OnFailure',
      resources: { limits: { cpu: 1, memory: '64Mi' } },
      env: [{ name: 'POD', valueFrom: { fieldRef: { fieldPath: 'metadata.name' } } }],
      volumeMounts: [{ name: 'cache', mountPath: '/c', readOnly: true, subPath: 'job' }],
    };
    await openSidecars(template({ volumes: workload.volumes, initContainers: [job] }));
    const fields = await unfold('job');
    // Only `Always` makes an init container restartable.
    expect(fields.getByLabelText(tp.sidecarKind)).toHaveValue('init');
    fireEvent.change(fields.getByLabelText(tp.image), { target: { value: 'job:2' } });
    fireEvent.change(fields.getByDisplayValue('64Mi'), { target: { value: '128Mi' } });
    fireEvent.change(fields.getByLabelText(tp.sidecarMountPath), { target: { value: '/d' } });

    expect(await savedWorkload()).toEqual({
      volumes: workload.volumes,
      initContainers: [
        {
          ...job,
          image: 'job:2',
          // The numeric cpu of the YAML stays a number.
          resources: { limits: { cpu: 1, memory: '128Mi' } },
          volumeMounts: [{ name: 'cache', mountPath: '/d', readOnly: true, subPath: 'job' }],
        },
      ],
    });
  });

  it('adds a sidecar to a list the YAML holds as null', async () => {
    await openSidecars(template({ sidecars: null }));
    expect(workloadYaml()).toContain('sidecars: null');
    await userEvent.click(screen.getByRole('button', { name: `+ ${tp.sidecarAdd}` }));
    const added = within(screen.getByRole('group', { name: new RegExp(tp.sidecarUnnamed) }));
    fireEvent.change(added.getByLabelText(tp.name), { target: { value: 'logger' } });
    fireEvent.change(
      within(screen.getByRole('group', { name: /^logger / })).getByLabelText(tp.image),
      { target: { value: 'fluent:3' } },
    );
    expect(await savedWorkload()).toEqual({ sidecars: [{ name: 'logger', image: 'fluent:3' }] });
  });

  it('gives unnamed containers and mounts distinct remove labels', async () => {
    await openSidecars(template({ volumes: workload.volumes }));
    await userEvent.click(screen.getByRole('button', { name: `+ ${tp.sidecarAdd}` }));
    await userEvent.click(screen.getByRole('button', { name: `+ ${tp.sidecarAdd}` }));
    expect(screen.getByRole('button', { name: 'Remove (unnamed 1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove (unnamed 2)' })).toBeInTheDocument();
    const [first] = screen.getAllByRole('group', { name: /unnamed/ });
    await userEvent.click(within(first).getByRole('button', { name: `+ ${tp.sidecarAddMount}` }));
    fireEvent.change(within(first).getByLabelText(tp.sidecarMountPath), {
      target: { value: '/m' },
    });
    expect(
      within(first).getByRole('button', { name: tp.sidecarRemoveMount.replace('{{name}}', '/m') }),
    ).toBeInTheDocument();
  });

  it('marks a mounted volume the workload no longer declares', async () => {
    const mounts = [
      { name: 'gone', mountPath: '/x' },
      { name: 'cache', mountPath: '/c' },
    ];
    await openSidecars(
      template({ volumes: workload.volumes, sidecars: [{ ...proxy, volumeMounts: mounts }] }),
    );
    const [gone, cache] = (await unfold('proxy')).getAllByLabelText(tp.sidecarMountVolume);
    expect(gone).toHaveValue('gone');
    expect(within(gone).getAllByRole('option')).toHaveLength(3);
    expect(
      within(gone).getByRole('option', {
        name: tp.sidecarMountMissing.replace('{{name}}', 'gone'),
      }),
    ).toBeInTheDocument();
    expect(within(cache).getAllByRole('option')).toHaveLength(2);
  });

  it('is read-only on a Windows template, with a notice', async () => {
    await openSidecars({
      ...template(),
      os: 'windows',
      protocols: [{ name: 'rdp', port: 3389, default: true }],
    });
    expect(screen.getByText(tp.sidecarsWindows)).toBeVisible();
    expect(screen.getByRole('button', { name: `+ ${tp.sidecarAdd}` })).toBeDisabled();
    expect(screen.getByRole('button', { name: `+ ${tp.sidecarAddInit}` })).toBeDisabled();
    const remove = screen.getByRole('button', {
      name: tp.sidecarRemove.replace('{{name}}', 'proxy'),
    });
    expect(remove).toBeDisabled();
    await userEvent.click(remove);
    expect(workloadYaml()).toContain('proxy');
  });

  it('adds a container unfolded, with env and a mount, and removes one', async () => {
    await openSidecars();
    await userEvent.click(screen.getByRole('button', { name: `+ ${tp.sidecarAdd}` }));
    const added = within(screen.getByRole('group', { name: new RegExp(tp.sidecarUnnamed) }));
    expect(added.getByLabelText(tp.name)).toBeVisible();
    expect(added.getByLabelText(tp.name)).toBeRequired();
    expect(added.getByLabelText(tp.image)).toBeRequired();
    fireEvent.change(added.getByLabelText(tp.name), { target: { value: 'logger' } });

    const fields = within(screen.getByRole('group', { name: /^logger / }));
    fireEvent.change(fields.getByLabelText(tp.image), { target: { value: 'fluent:3' } });
    // Env through the shared EnvFieldset.
    await userEvent.click(fields.getByRole('button', { name: `+ ${tp.addEnv}` }));
    fireEvent.change(fields.getByLabelText('name'), { target: { value: 'LEVEL' } });
    fireEvent.change(fields.getByLabelText('value'), { target: { value: 'info' } });
    // One combined hint; EnvFieldset's own is suppressed in bare mode.
    expect(fields.getByText(tp.sidecarEnvHint)).toBeVisible();
    expect(fields.queryByText(tp.envHint)).toBeNull();
    // Compact resources: mono, no suggested sizes, 2 / 4 columns.
    const limitsCpu = fields.getByLabelText('limits cpu');
    expect(limitsCpu).toHaveClass('font-mono');
    expect(limitsCpu).not.toHaveAttribute('placeholder');
    expect(limitsCpu.closest('div.grid')).toHaveClass('grid-cols-2', 'sm:grid-cols-4');
    expect(fields.getByLabelText(tp.name)).toHaveClass('font-mono');
    // Mounts: the workload's volumes, then the home volume.
    await userEvent.click(fields.getByRole('button', { name: `+ ${tp.sidecarAddMount}` }));
    const volume = fields.getByLabelText(tp.sidecarMountVolume);
    expect(within(volume).getAllByRole('option')).toHaveLength(2);
    expect(within(volume).getByRole('option', { name: 'cache' })).toBeInTheDocument();
    await userEvent.selectOptions(volume, tp.sidecarHomeVolume);
    fireEvent.change(fields.getByLabelText(tp.sidecarMountPath), { target: { value: '/logs' } });

    await userEvent.click(screen.getByRole('button', { name: `+ ${tp.sidecarAddInit}` }));
    const init = within(screen.getByRole('group', { name: new RegExp(tp.sidecarUnnamed) }));
    expect(init.getByLabelText(tp.sidecarKind)).toHaveValue('init');
    fireEvent.change(init.getByLabelText(tp.name), { target: { value: 'warm' } });
    fireEvent.change(
      within(screen.getByRole('group', { name: /^warm / })).getByLabelText(tp.image),
      { target: { value: 'busybox:2' } },
    );

    await userEvent.click(
      screen.getByRole('button', { name: tp.sidecarRemove.replace('{{name}}', 'setup') }),
    );
    expect(workloadYaml()).not.toContain('setup');

    expect(await savedWorkload()).toEqual({
      ...workload,
      sidecars: [
        proxy,
        {
          name: 'logger',
          image: 'fluent:3',
          env: [{ name: 'LEVEL', value: 'info' }],
          volumeMounts: [{ name: 'home', mountPath: '/logs' }],
        },
      ],
      initContainers: [{ name: 'warm', image: 'busybox:2' }],
    });
  });

  it('removing the last container clears the list key, down to an empty workload', async () => {
    await openSidecars(template({ sidecars: [proxy] }));
    await userEvent.click(
      screen.getByRole('button', { name: tp.sidecarRemove.replace('{{name}}', 'proxy') }),
    );
    expect(workloadYaml()).toBe('');
    expect(await savedWorkload()).toBeUndefined();
  });

  it('names a duplicate across sidecars and init containers', async () => {
    await openSidecars();
    expect(screen.queryByText(tp.sidecarDuplicateName)).toBeNull();
    const fields = await unfold('setup');
    fireEvent.change(fields.getByLabelText(tp.name), { target: { value: 'proxy' } });
    expect(screen.getAllByText(tp.sidecarDuplicateName)).toHaveLength(2);
  });

  it('refuses to save a duplicate name, unfolding the container that holds it', async () => {
    await openSidecars();
    const fields = await unfold('setup');
    fireEvent.change(fields.getByLabelText(tp.name), { target: { value: 'proxy' } });
    await userEvent.click(fields.getByRole('button', { name: 'Collapse proxy' }));
    expect(fields.getByLabelText(tp.name)).not.toBeVisible();
    // Submit from another section: the tab and the container both open.
    await userEvent.click(screen.getByRole('button', { name: tp.tabGeneral }));
    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
    expect(fields.getByLabelText(tp.name)).toBeVisible();
    expect(fields.getByLabelText(tp.name)).toBeInvalid();

    // Fixed: nothing holds the save back any more.
    fireEvent.change(fields.getByLabelText(tp.name), { target: { value: 'setup-2' } });
    expect(fields.getByLabelText(tp.name)).toBeValid();
    expect(await savedWorkload()).toEqual({
      ...workload,
      initContainers: [{ ...setup, name: 'setup-2' }],
    });
  });

  it('unfolds a collapsed container holding an invalid field instead of saving', async () => {
    await openSidecars();
    const fields = await unfold('proxy');
    fireEvent.change(fields.getByLabelText(tp.image), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: 'Collapse proxy' }));
    expect(fields.getByLabelText(tp.image)).not.toBeVisible();
    // Submit from another section: the tab and the container both open.
    await userEvent.click(screen.getByRole('button', { name: tp.tabGeneral }));
    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
    expect(fields.getByLabelText(tp.image)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Collapse proxy' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('points to the Workload tab when the YAML cannot be read, and edits nothing', async () => {
    await openSidecars();
    fireEvent.change(document.querySelector('[data-sub="workload"] textarea')!, {
      target: { value: '{bad' },
    });
    expect(screen.getByText(tp.sidecarsWorkloadInvalid)).toBeVisible();
    expect(screen.queryByRole('button', { name: `+ ${tp.sidecarAdd}` })).toBeNull();
    expect(screen.queryByRole('button', { name: /proxy/ })).toBeNull();
    expect(workloadYaml()).toBe('{bad');
  });
});

describe('SidecarsFieldset', () => {
  const group = (title: string) =>
    within(screen.getByRole('heading', { name: title }).closest('section')!);
  const names = (title: string) =>
    group(title)
      .queryAllByRole('group')
      .map((row) => row.getAttribute('aria-labelledby')!.split(' ')[0])
      .map((id) => document.getElementById(id)!.textContent);

  it('parts what runs before the desktop, numbered, from what runs beside it', async () => {
    const onChange = vi.fn();
    const warm = { name: 'warm', image: 'busybox:2' };
    const native = { name: 'native', image: 'native:1', restartPolicy: 'Always' };
    renderWithProviders(
      <SidecarsFieldset
        workload={{ sidecars: [proxy], initContainers: [setup, native, warm] }}
        onChange={onChange}
      />,
    );
    // Init containers in their order; a restartable one runs beside the desktop.
    expect(names(tp.containersBefore)).toEqual(['setup', 'warm']);
    expect(group(tp.containersBefore).getByText('1')).toBeInTheDocument();
    expect(group(tp.containersBefore).getByText('2')).toBeInTheDocument();
    expect(names(tp.containersBeside)).toEqual(['proxy', 'native']);
    expect(group(tp.containersBeside).queryByText('1')).toBeNull();

    // Each moment adds its own kind.
    await userEvent.click(
      group(tp.containersBefore).getByRole('button', { name: `+ ${tp.sidecarAddInit}` }),
    );
    expect(onChange.mock.calls.at(-1)![0].initContainers).toHaveLength(4);
    await userEvent.click(
      group(tp.containersBeside).getByRole('button', { name: `+ ${tp.sidecarAdd}` }),
    );
    expect(onChange.mock.calls.at(-1)![0].sidecars).toHaveLength(2);
    // An edit reaches the container it shows, whatever its group.
    await userEvent.click(
      screen.getByRole('button', { name: tp.sidecarRemove.replace('{{name}}', 'warm') }),
    );
    expect(onChange.mock.calls.at(-1)![0].initContainers).toEqual([setup, native]);
  });

  it('shows the agent row and the footprint only when given, with what is known', () => {
    const { rerender } = renderWithProviders(
      <SidecarsFieldset workload={{}} onChange={() => {}} />,
    );
    expect(screen.queryByText('waas-agent')).toBeNull();
    expect(screen.queryByText(/Always on beside/)).toBeNull();

    rerender(<SidecarsFieldset workload={{}} agent={{}} onChange={() => {}} />);
    expect(group(tp.containersBeside).getByText('waas-agent')).toBeInTheDocument();
    expect(screen.getByText(tp.containersAgent)).toBeInTheDocument();
    // Not a container of the form: nothing to edit or remove.
    expect(group(tp.containersBeside).queryAllByRole('group')).toHaveLength(0);

    rerender(
      <SidecarsFieldset
        workload={{}}
        agent={{ limits: 'cpu 100m · memory 64Mi' }}
        footprint="0.5 vCPU, 640 MiB"
        onChange={() => {}}
      />,
    );
    expect(screen.getByText('cpu 100m · memory 64Mi')).toBeInTheDocument();
    expect(
      screen.getByText(tp.containersFootprint.replace('{{value}}', '0.5 vCPU, 640 MiB')),
    ).toBeInTheDocument();
  });

  it('keeps a command the line form cannot hold read-only', () => {
    const onChange = vi.fn();
    const script = { name: 'job', image: 'sh:1', command: ['sh', '-c', 'set -e\necho hi'] };
    renderWithProviders(
      <SidecarsFieldset workload={{ initContainers: [script] }} onChange={onChange} />,
    );
    const command = screen.getByLabelText(tp.sidecarCommand);
    expect(command).toHaveAttribute('readonly');
    expect(command).toHaveAccessibleDescription(tp.sidecarTokensYamlOnly);
    expect(screen.getByLabelText(tp.sidecarArgs)).not.toHaveAccessibleDescription();
    expect(screen.getByLabelText(tp.sidecarArgs)).not.toHaveAttribute('readonly');
  });

  it('has every sidecar key in both locales', () => {
    const keys = Object.keys(tp).filter((key) => key.startsWith('sidecar'));
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) {
      expect(fr.admin.templatesPage[key as keyof typeof fr.admin.templatesPage]).toBeTruthy();
    }
  });
});
