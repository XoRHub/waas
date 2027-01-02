// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parse as parseYamlText, stringify as yamlText } from 'yaml';
import { address, browserBack, leftTo, poll, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { ApiError } from '@/lib/api';
import { protocolMeta } from '@/test/protocolMeta';
import type { TemplateInput } from '@/hooks/useApi';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { TemplatePage, templatePath } from './TemplatePage';

const apiMock = createApiMock({
  '/api/v1/meta/protocols': protocolMeta,
  '/api/v1/meta/override-fields': [],
  '/api/v1/meta/placeholders': [],
  '/api/v1/admin/images': [],
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

const tp = en.admin.templatesPage;
const LIST = '/admin/templates';
const TEMPLATES = '/api/v1/workspace-templates';

// Every facet the form holds, so that a facet rewritten on load would show.
const stored = {
  id: 't1',
  name: 'tpl1',
  displayName: 'Tpl 1',
  description: 'A desktop',
  os: 'linux',
  image: 'img:1',
  requests: { cpu: '500m' },
  limits: { cpu: '2', memory: '4Gi' },
  env: [{ name: 'A', value: '1' }],
  allowedGroups: ['team-a'],
  allowedOverrides: ['resources'],
  overridesOwner: 'alice',
  logo: 'file:logo.png',
  workloadSpec: { sidecars: [{ name: 'proxy', image: 'proxy:1' }] },
  protocols: [
    {
      name: 'vnc',
      port: 5901,
      default: true,
      params: { 'color-depth': '24' },
      userParams: ['cat:audio'],
      credentialsSecretRef: 'vnc-creds',
      exposeAudioPort: true,
      config: 'raw: true',
      options: { 'local-cursor': 'true' },
      agent: {},
    },
  ],
  schedule: { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5'] },
  placement: { namespace: 'waas-{user}', podSecurity: { enforce: 'baseline' } },
  homeVolume: {
    mountPath: '/data',
    volumeClaimTemplate: { spec: { resources: { requests: { storage: '20Gi' } } } },
  },
  imageProfile: { user: 'dev' },
  sidecarOverhead: { cpu: '500m', memory: '640Mi' },
  createdAt: '2026-07-10T00:00:00Z',
};

const saveButton = () => screen.getByRole('button', { name: en.app.save });
const description = () => screen.getByLabelText(tp.description);
// A container of the template has a name too.
const nameField = () =>
  within(
    document.querySelector<HTMLElement>('[data-panel="general"], [data-step="desktop"]')!,
  ).getByLabelText(tp.name);
const continueButton = () => screen.getByRole('button', { name: en.portal.create.continue });
const mode = (name: string) =>
  userEvent.click(
    within(screen.getByRole('group', { name: en.admin.editor.mode })).getByRole('button', { name }),
  );
const yamlEditor = () => screen.getByLabelText<HTMLTextAreaElement>(tp.yaml.label);
/** Reads everything again, and waits for the templates to be back. */
const readAgain = async () => {
  const reads = () => apiMock.api.get.mock.calls.filter(([path]) => path === TEMPLATES).length;
  const before = reads();
  await poll();
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
};
const leaveDialog = () => screen.findByRole('dialog', { name: tp.leaveTitle });
const reloadAsks = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

/** The editor of a stored template, reached from the list. */
const edit = async (name = 'tpl1') => {
  const view = renderPage(`${LIST}/:name`, <TemplatePage />, [LIST, `${LIST}/${name}`]);
  await screen.findByRole('button', { name: en.app.save });
  return view;
};

const serve = apiMock.api.get.getMockImplementation()!;

beforeEach(() => {
  apiMock.api.get.mockImplementation(serve);
  apiMock.api.put.mockClear();
  apiMock.api.post.mockClear();
  apiMock.route(TEMPLATES, [stored]);
  signIn({ username: 'admin', role: 'admin' });
});

describe('TemplatePage', () => {
  it('opens a template by the name in the address, as a reload does', async () => {
    renderPage(`${LIST}/:name`, <TemplatePage />, `${LIST}/tpl1`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Tpl 1' })).toBeInTheDocument();
    expect(nameField()).toHaveValue('tpl1');
    expect(nameField()).toBeDisabled();
    expect(nameField()).toHaveAccessibleDescription(tp.nameHint);
    expect(description()).toHaveValue('A desktop');
  });

  it('says an unknown name does not exist, with the way back to the list', async () => {
    renderPage(`${LIST}/:name`, <TemplatePage />, `${LIST}/nope`);
    expect(await screen.findByText(tp.notFound)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.app.save })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en.admin.templates }));
    await leftTo(LIST);
  });

  it('offers to retry when the templates cannot be read', async () => {
    const table = apiMock.api.get.getMockImplementation()!;
    let down = true;
    apiMock.api.get.mockImplementation((path: string) =>
      path === TEMPLATES && down ? Promise.reject(new Error('down')) : table(path),
    );
    try {
      renderPage(`${LIST}/:name`, <TemplatePage />, `${LIST}/tpl1`);
      const retry = await screen.findByRole('button', { name: en.app.retry });
      down = false;
      await userEvent.click(retry);
      expect(await screen.findByRole('button', { name: en.app.save })).toBeInTheDocument();
    } finally {
      apiMock.api.get.mockImplementation(table);
    }
  });

  it('has nothing to save nor to lose on a template just opened', async () => {
    await edit();
    expect(saveButton()).toBeDisabled();
    expect(reloadAsks()).toBe(false);
    // Visiting the tabs changes nothing either.
    for (const tab of [tp.tabConnection, tp.containers, tp.tabRights, tp.tabAdvanced]) {
      await userEvent.click(screen.getByRole('button', { name: new RegExp(`^${tab}`) }));
    }
    expect(saveButton()).toBeDisabled();
    await browserBack();
    await leftTo(LIST);
  });

  it('asks before unsaved changes are left, in the app and on a reload', async () => {
    await edit();
    await userEvent.type(description(), '!');
    expect(saveButton()).toBeEnabled();
    expect(reloadAsks()).toBe(true);

    await browserBack();
    await userEvent.click(within(await leaveDialog()).getByRole('button', { name: en.app.cancel }));
    expect(address()).toBe(`${LIST}/tpl1`);
    expect(description()).toHaveValue('A desktop!');

    // Cancel and the link above the title are guarded alike.
    await userEvent.click(screen.getByRole('button', { name: en.app.cancel }));
    await userEvent.click(within(await leaveDialog()).getByRole('button', { name: en.app.leave }));
    await leftTo(LIST);
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('a change undone is no change', async () => {
    await edit();
    await userEvent.type(description(), '!');
    await userEvent.type(description(), '{Backspace}');
    expect(saveButton()).toBeDisabled();
    expect(reloadAsks()).toBe(false);
  });

  it('saves the whole template back, then returns to the list without asking', async () => {
    await edit();
    await userEvent.type(description(), '!');
    await userEvent.click(saveButton());
    await leftTo(LIST);
    expect(screen.queryByRole('dialog')).toBeNull();

    const [path, sent] = apiMock.api.put.mock.calls[0] as unknown as [string, TemplateInput];
    expect(path).toBe(`${TEMPLATES}/tpl1`);
    expect(sent).toMatchObject({
      name: 'tpl1',
      description: 'A desktop!',
      requests: stored.requests,
      limits: stored.limits,
      env: stored.env,
      allowedGroups: stored.allowedGroups,
      logo: stored.logo,
      overrides: { allowedFields: ['resources'], owner: 'alice' },
      workload: stored.workloadSpec,
      protocols: stored.protocols,
      schedule: stored.schedule,
      placement: stored.placement,
      homeVolume: stored.homeVolume,
      imageProfile: stored.imageProfile,
    });
    // Back must not reopen what was just saved.
    await browserBack();
    expect(address()).not.toBe(`${LIST}/tpl1`);
  });

  it('takes a change of the workload text alone for a change', async () => {
    await edit();
    await userEvent.click(screen.getByRole('button', { name: tp.tabAdvanced }));
    const workload = document.querySelector<HTMLElement>('[data-sub="workload"] textarea')!;
    // A comment: nothing the parsed value shows.
    await userEvent.type(workload, '# note');
    expect(saveButton()).toBeEnabled();
    expect(reloadAsks()).toBe(true);
    await browserBack();
    expect(await leaveDialog()).toBeInTheDocument();
  });

  it('takes an env list or a placement emptied again for no change', async () => {
    apiMock.route(TEMPLATES, [{ ...stored, env: undefined, placement: undefined }]);
    await edit();
    await userEvent.click(screen.getByRole('button', { name: tp.tabAdvanced }));
    const pattern = screen.getByLabelText(new RegExp(`^${tp.placementPattern}`));
    await userEvent.type(pattern, 'x');
    expect(saveButton()).toBeEnabled();
    await userEvent.clear(pattern);
    expect(saveButton()).toBeDisabled();
  });

  it('saves over the version it opened on only, and says the template changed since', async () => {
    const version = { uid: 'u1', generation: 3 };
    apiMock.route(TEMPLATES, [{ ...stored, ...version }]);
    await edit();
    await userEvent.type(description(), '!');
    apiMock.route(TEMPLATES, [{ ...stored, ...version, generation: 4 }]);
    await readAgain();
    // Not for the admin to edit.
    await mode('YAML');
    expect(yamlEditor().value).not.toContain('generation');
    apiMock.api.put.mockRejectedValueOnce(
      new ApiError({ type: 'about:blank', title: 'Conflict', status: 409, detail: 'changed' }),
    );
    await userEvent.click(saveButton());
    expect(await screen.findByText(en.admin.editor.changedMeanwhile)).toBeInTheDocument();
    expect(apiMock.api.put.mock.calls[0][1]).toMatchObject(version);
    expect(address()).toBe(`${LIST}/tpl1`);

    apiMock.api.put.mockRejectedValueOnce(
      new ApiError({ type: 'about:blank', title: 'Not Found', status: 404, detail: 'gone' }),
    );
    await userEvent.click(saveButton());
    expect(await screen.findByText(en.admin.editor.deletedMeanwhile)).toBeInTheDocument();
  });

  it('stays on the page, the text kept, when the save fails', async () => {
    apiMock.api.put.mockRejectedValueOnce(new Error('refused'));
    await edit();
    await userEvent.type(description(), '!');
    await userEvent.click(saveButton());
    expect(await screen.findByText('refused')).toBeInTheDocument();
    expect(address()).toBe(`${LIST}/tpl1`);
    expect(description()).toHaveValue('A desktop!');
    expect(reloadAsks()).toBe(true);
  });

  it('returns to the list without asking once created', async () => {
    renderPage(`${LIST}/new`, <TemplatePage />, [LIST, `${LIST}/new`]);
    await screen.findByRole('heading', { level: 1, name: tp.new });
    await userEvent.type(nameField(), 'fresh');
    await userEvent.type(screen.getByLabelText(tp.displayName), 'Fresh');
    await userEvent.type(screen.getByRole('combobox', { name: tp.image }), 'img:1');
    await userEvent.click(continueButton());
    expect(address()).toBe(`${LIST}/new?step=connection`);
    await userEvent.click(screen.getByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    await userEvent.click(screen.getByRole('button', { name: 'VNC' }));
    // Size, Containers, Access, Options, then the check.
    for (let i = 0; i < 5; i++) await userEvent.click(continueButton());
    expect(address()).toBe(`${LIST}/new?step=check`);
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    await leftTo(LIST);
    expect(apiMock.api.post).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the step in the address: back returns to the one before, the values kept', async () => {
    renderPage(`${LIST}/new`, <TemplatePage />, [LIST, `${LIST}/new`]);
    await screen.findByRole('heading', { level: 1, name: tp.new });
    // A Continue refused is no step: back would not leave it.
    await userEvent.click(continueButton());
    expect(address()).toBe(`${LIST}/new`);
    await userEvent.type(nameField(), 'fresh');
    await userEvent.type(screen.getByLabelText(tp.displayName), 'Fresh');
    await userEvent.type(screen.getByRole('combobox', { name: tp.image }), 'img:1');
    await userEvent.click(continueButton());
    expect(address()).toBe(`${LIST}/new?step=connection`);
    // A step is no other page: nothing asks before it is left.
    await browserBack();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(address()).toBe(`${LIST}/new`);
    expect(nameField()).toHaveValue('fresh');
    await browserBack();
    expect(await leaveDialog()).toBeInTheDocument();
  });

  it('keeps an identifier written in the YAML, even the suggested one', async () => {
    renderPage(`${LIST}/new`, <TemplatePage />, [LIST, `${LIST}/new`]);
    await screen.findByRole('heading', { level: 1, name: tp.new });
    await mode('YAML');
    fireEvent.change(yamlEditor(), {
      target: {
        value: yamlText({
          name: 'fresh',
          displayName: 'Fresh',
          os: 'linux',
          image: 'img:1',
          protocols: [{ name: 'vnc', port: 5901, default: true }],
        }),
      },
    });
    await mode(en.admin.editor.modeSteps);
    await userEvent.type(screen.getByLabelText(tp.displayName), ' bis');
    expect(screen.getByLabelText(tp.name)).toHaveValue('fresh');
  });

  it('creates from the YAML on /new', async () => {
    renderPage(`${LIST}/new`, <TemplatePage />, [LIST, `${LIST}/new`]);
    await screen.findByRole('heading', { level: 1, name: tp.new });
    await mode('YAML');
    // What an empty form would save: the default home size included.
    expect(parseYamlText(yamlEditor().value)).toMatchObject({ name: '', os: 'linux' });
    expect(reloadAsks()).toBe(false);
    const typed = {
      name: 'fresh',
      displayName: 'Fresh',
      os: 'linux',
      image: 'img:1',
      protocols: [{ name: 'vnc', port: 5901, default: true }],
    };
    fireEvent.change(yamlEditor(), { target: { value: yamlText(typed) } });
    expect(reloadAsks()).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    await leftTo(LIST);
    expect(apiMock.api.post.mock.calls[0][1]).toEqual(typed);
  });

  it('takes what is typed in the YAML for unsaved changes, and reads a stored template back without complaint', async () => {
    await edit();
    await mode('YAML');
    expect(saveButton()).toBeDisabled();
    expect(reloadAsks()).toBe(false);

    fireEvent.change(yamlEditor(), {
      target: { value: yamlEditor().value.replace('A desktop', 'A desktop, typed') },
    });
    expect(saveButton()).toBeEnabled();
    expect(reloadAsks()).toBe(true);
    await browserBack();
    await userEvent.click(within(await leaveDialog()).getByRole('button', { name: en.app.cancel }));
    expect(yamlEditor().value).toContain('A desktop, typed');

    // Every facet the server serves is one the YAML knows.
    await mode(en.admin.editor.modeForm);
    expect(screen.queryByLabelText(tp.yaml.label)).toBeNull();
    expect(description()).toHaveValue('A desktop, typed');
    expect(nameField()).toBeDisabled();
    await userEvent.click(saveButton());
    await leftTo(LIST);
    expect(apiMock.api.put.mock.calls[0][1]).toMatchObject({
      name: 'tpl1',
      description: 'A desktop, typed',
      workload: stored.workloadSpec,
      protocols: stored.protocols,
      placement: stored.placement,
      homeVolume: stored.homeVolume,
      imageProfile: stored.imageProfile,
    });
  });

  it('keeps what is being typed when the templates are read again', async () => {
    await edit();
    await userEvent.type(description(), '!');
    apiMock.route(TEMPLATES, [{ ...stored, description: 'Changed elsewhere', displayName: 'X' }]);
    await readAgain();
    expect(description()).toHaveValue('A desktop!');
    expect(screen.getByLabelText(tp.displayName)).toHaveValue('Tpl 1');
    expect(saveButton()).toBeEnabled();

    // Nor does the form close when the template is gone from the list.
    apiMock.route(TEMPLATES, []);
    await readAgain();
    expect(description()).toHaveValue('A desktop!');
  });

  it('creates on /new, with nothing to lose until something is typed', async () => {
    renderPage(`${LIST}/new`, <TemplatePage />, [LIST, `${LIST}/new`]);
    expect(await screen.findByRole('heading', { level: 1, name: tp.new })).toBeInTheDocument();
    expect(nameField()).toBeEnabled();
    expect(continueButton()).toBeEnabled();
    expect(reloadAsks()).toBe(false);
    await userEvent.type(nameField(), 'fresh');
    expect(reloadAsks()).toBe(true);
    await browserBack();
    expect(await leaveDialog()).toBeInTheDocument();
  });

  const catalog = {
    name: 'cat',
    displayName: 'Cat',
    enabled: true,
    protocols: ['kasmvnc'],
    discovered: [
      {
        image: 'reg/firefox:2',
        displayName: 'Fire Fox',
        description: 'A browser',
        architectures: ['arm64'],
      },
    ],
  };
  const fromImage = (image: string) =>
    `${LIST}/new?${new URLSearchParams({ catalog: 'cat', image })}`;

  it('starts a new template from a catalog image, as its pick in the field does', async () => {
    apiMock.route('/api/v1/admin/images', [catalog]);
    renderPage(`${LIST}/new`, <TemplatePage />, [LIST, fromImage('reg/firefox:2')]);
    await waitFor(() => expect(nameField()).toHaveValue('fire-fox'));
    expect(screen.getByRole('combobox', { name: tp.image })).toHaveValue('reg/firefox:2');
    expect(screen.getByLabelText(tp.displayName)).toHaveValue('Fire Fox');
    expect(description()).toHaveValue('A browser');
    await mode('YAML');
    expect(parseYamlText(yamlEditor().value)).toMatchObject({
      os: 'linux',
      protocols: [{ name: 'kasmvnc' }],
      workload: { nodeSelector: { 'kubernetes.io/arch': 'arm64' } },
    });
    // Like a pick, it is something to lose.
    await browserBack();
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('takes nothing from the address that no enabled catalog lists', async () => {
    apiMock.route('/api/v1/admin/images', [catalog]);
    renderPage(`${LIST}/new`, <TemplatePage />, fromImage('evil/image:1'));
    expect(await screen.findByText(tp.imagePickMissing)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: tp.image })).toHaveValue('');
  });

  /** Holds the images back; the function returned lets them arrive. */
  const holdImages = () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    apiMock.route('/api/v1/admin/images', [catalog]);
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/admin/images' ? held.then(() => serve(path)) : serve(path),
    );
    return () =>
      act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
  };

  it('leaves an image typed while the catalogs were read', async () => {
    const arrive = holdImages();
    renderPage(`${LIST}/new`, <TemplatePage />, fromImage('reg/firefox:2'));
    await userEvent.type(await screen.findByRole('combobox', { name: tp.image }), 'mine:1');
    await arrive();
    expect(screen.getByRole('combobox', { name: tp.image })).toHaveValue('mine:1');
    expect(screen.getByLabelText(tp.displayName)).toHaveValue('');
    expect(screen.queryByText(tp.imagePickMissing)).toBeNull();
  });

  it('keeps the pick pending while the YAML is written', async () => {
    const arrive = holdImages();
    renderPage(`${LIST}/new`, <TemplatePage />, fromImage('reg/firefox:2'));
    await screen.findByRole('combobox', { name: tp.image });
    await mode('YAML');
    await arrive();
    expect(yamlEditor().value).not.toContain('reg/firefox:2');
    await mode(en.admin.editor.modeSteps);
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: tp.image })).toHaveValue('reg/firefox:2'),
    );
  });

  it('keeps the pick while the images cannot be read', async () => {
    apiMock.route('/api/v1/admin/images', [catalog]);
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/admin/images' ? Promise.reject(new Error('down')) : serve(path),
    );
    renderPage(`${LIST}/new`, <TemplatePage />, fromImage('reg/firefox:2'));
    await screen.findByRole('combobox', { name: tp.image });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByText(tp.imagePickMissing)).toBeNull();
    apiMock.api.get.mockImplementation(serve);
    await poll();
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: tp.image })).toHaveValue('reg/firefox:2'),
    );
  });

  it('takes nothing from a disabled catalog, even an image it lists', async () => {
    apiMock.route('/api/v1/admin/images', [{ ...catalog, enabled: false }]);
    renderPage(`${LIST}/new`, <TemplatePage />, fromImage('reg/firefox:2'));
    expect(await screen.findByText(tp.imagePickMissing)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: tp.image })).toHaveValue('');
    expect(screen.getByLabelText(tp.displayName)).toHaveValue('');
  });

  // "new" is a name the server accepts: its editor is not the creation page.
  it('edits a template named "new" at an address of its own', async () => {
    expect(templatePath()).toBe(`${LIST}/new`);
    expect(templatePath('tpl1')).toBe(`${LIST}/tpl1`);
    expect(templatePath('new')).toBe(`${LIST}/new?existing`);

    apiMock.route(TEMPLATES, [{ ...stored, name: 'new', displayName: 'Named new' }]);
    renderPage(`${LIST}/new`, <TemplatePage />, templatePath('new'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Named new' })).toBeInTheDocument();
    expect(nameField()).toHaveValue('new');
    expect(nameField()).toBeDisabled();
    await userEvent.type(description(), '!');
    await userEvent.click(saveButton());
    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    expect(apiMock.api.put.mock.calls[0][0]).toBe(`${TEMPLATES}/new`);
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('shows the stored footprint and the agent row in Containers, until what they count is edited', async () => {
    await edit();
    await userEvent.click(screen.getByRole('button', { name: new RegExp(`^${tp.containers}`) }));
    expect(screen.getByText('waas-agent')).toBeInTheDocument();
    expect(screen.getByText(/^Always on beside the desktop: 0\.5 vCPU, /)).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: tp.sidecarRemove.replace('{{name}}', 'proxy') }),
    );
    expect(screen.queryByText(/^Always on beside the desktop/)).toBeNull();
    // The agent is turned off in Connection: its row leaves.
    await userEvent.click(screen.getByRole('button', { name: tp.tabConnection }));
    await userEvent.click(screen.getByRole('checkbox', { name: tp.agentEnable }));
    expect(screen.queryByText('waas-agent')).toBeNull();
  });

  it('has its keys in both locales', () => {
    const keys = [
      'tabConnection',
      'tabRights',
      'tabAdvanced',
      'nameHint',
      'leaveTitle',
      'notFound',
      'preview',
      'previewLabel',
      'previewName',
      'containersBefore',
      'containersBeforeHint',
      'containersBeside',
      'containersBesideHint',
      'containersAgent',
      'containersFootprint',
      'steps',
      'stepTitle',
      'stepIntro',
      'protocolRequired',
      'rightsPreview',
      'rightsPreviewNote',
      'rightsPreviewNone',
      'check',
      'yaml',
    ] as const;
    for (const key of keys) {
      expect(en.admin.templatesPage[key]).toBeTruthy();
      expect(fr.admin.templatesPage[key]).toBeTruthy();
    }
  });
});
