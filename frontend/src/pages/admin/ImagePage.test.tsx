// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parse as parseYamlText, stringify as yamlText } from 'yaml';
import {
  address,
  browserBack,
  browserForward,
  leftTo,
  poll,
  renderPage,
  tabName,
} from '@/test/page';
import { signIn } from '@/test/render';
import { keepsItsSteps, stepButton, stepStates } from '@/test/steps';
import { createApiMock } from '@/test/apiMock';
import { protocolMeta } from '@/test/protocolMeta';
import en from '@/i18n/locales/en.json';
import { ApiError } from '@/lib/api';
import { ImagePage, imagePath } from './ImagePage';

// The skeleton the api-server generates from UpsertImageInput.
const scaffold = `displayName: Example desktop
description: ""
image: registry.example.com/desktop:1.0.0
registry: ""
tagPolicy: ""
imagePullSecretRef: ""
protocols: [vnc] # vnc | rdp | kasmvnc | selkies
architectures: [] # e.g. [amd64, arm64]
enabled: true
allowedGroups: [] # IdP (OIDC) groups; [] = everyone
defaults: {}
min: {}
max: {}
catalog: # leave empty for none
    from: # exactly one
        url: ""
        configMapKeyRef:
            name: ""
            key: ""
        secretKeyRef:
            name: ""
            key: ""
        registryAPI:
            type: ""
            url: ""
            channel: ""
    auth:
        bearerToken:
            secretRef: ""
`;

const IMAGES = '/api/v1/admin/images';
const TEMPLATES = '/api/v1/workspace-templates';
const templates = [
  { name: 't1', displayName: 'Kasm terminal', image: 'docker.io/kasmweb/terminal:1' },
  { name: 't2', displayName: 'Ubuntu 24', image: 'registry.example/ubuntu:24.04' },
  { name: 't3', displayName: 'Elsewhere', image: 'docker.io/kasmweb-evil/x:1' },
];
const apiMock = createApiMock({
  '/api/v1/meta/protocols': protocolMeta,
  '/api/v1/meta/scaffold/workspaceimage': { scaffold },
  '/api/v1/admin/groups': ['devs', 'ops'],
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

const ip = en.admin.imagesPage;
const LIST = '/admin/images';

// Every field of the payload, and the read-only ones of the listing.
const payload = {
  displayName: 'Kasm catalog',
  description: 'Every Kasm desktop',
  registry: 'docker.io/kasmweb',
  tagPolicy: 'digest',
  imagePullSecretRef: 'pull-kasm',
  protocols: ['kasmvnc', 'vnc'],
  architectures: ['amd64'],
  enabled: false,
  allowedGroups: ['devs'],
  defaults: { cpu: '2', memory: '4Gi' },
  min: { cpu: '500m' },
  max: { memory: '16Gi' },
};
const source = {
  from: { registryAPI: { type: 'kasm', url: 'https://mirror.example/list.json', channel: '1.19' } },
};
const rich = {
  name: 'kasm',
  ...payload,
  catalogSource: source,
  catalog: { source: 'Fetched', lastSyncTime: '2026-07-01T10:00:00Z' },
  discovered: [{ image: 'docker.io/kasmweb/terminal:1' }],
  templates: ['t1'],
};
const sent = { ...payload, catalog: source };
const single = {
  name: 'ubuntu',
  displayName: 'Ubuntu',
  image: 'registry.example/ubuntu:24.04',
  protocols: ['vnc'],
  enabled: true,
};

const saveButton = () => screen.getByRole('button', { name: en.app.save });
const createButton = () => screen.getByRole('button', { name: en.app.create });
const continueButton = () => screen.getByRole('button', { name: en.portal.create.continue });
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const tab = (name: string) => userEvent.click(screen.getByRole('button', { name: tabName(name) }));
const mode = (name: string) =>
  userEvent.click(
    within(screen.getByRole('group', { name: en.admin.editor.mode })).getByRole('button', { name }),
  );
const yamlEditor = () => screen.getByLabelText<HTMLTextAreaElement>(ip.yaml.label);
const typeYaml = (text: string) => fireEvent.change(yamlEditor(), { target: { value: text } });
const put = () => apiMock.api.put.mock.calls[0] as unknown as [string, Record<string, unknown>];
// A creation: answered 409 when the name is taken.
const post = () => apiMock.api.post.mock.calls[0] as unknown as [string, Record<string, unknown>];
const reloadAsks = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

/** The editor of a stored image, reached from the list. */
const edit = async (name = 'kasm') => {
  renderPage(`${LIST}/:name`, <ImagePage />, [LIST, `${LIST}/${name}`]);
  await screen.findByRole('button', { name: en.app.save });
  // A catalog with a list opens on what was found in it.
  if (screen.queryByRole('button', { name: ip.tabFound })) await tab(ip.tabImage);
};
const create = async (step = '') => {
  renderPage(`${LIST}/new`, <ImagePage />, [LIST, `${LIST}/new${step}`]);
  await screen.findByRole('group', { name: en.admin.editor.mode });
};

beforeEach(() => {
  apiMock.api.put.mockClear();
  apiMock.api.post.mockClear();
  apiMock.route(IMAGES, [rich, single]);
  apiMock.route(TEMPLATES, templates);
  signIn({ username: 'admin', role: 'admin' });
});

describe('a stored image', () => {
  it('opens by the name in the address, as a reload does, its name fixed', async () => {
    renderPage(`${LIST}/:name`, <ImagePage />, `${LIST}/kasm`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Kasm catalog' }),
    ).toBeInTheDocument();
    expect(field(ip.name)).toHaveValue('kasm');
    expect(field(ip.name)).toBeDisabled();
    expect(field(ip.description)).toHaveValue('Every Kasm desktop');
  });

  it('saves over the version it opened on only, and says the image changed since', async () => {
    const version = { uid: 'u1', generation: 3 };
    apiMock.route(IMAGES, [{ ...rich, ...version }]);
    await edit();
    await mode('YAML');
    expect(yamlEditor().value).not.toContain('generation');
    typeYaml(yamlEditor().value.replace('Every Kasm desktop', 'Mine'));
    apiMock.api.put.mockRejectedValueOnce(
      new ApiError({ type: 'about:blank', title: 'Conflict', status: 409, detail: 'changed' }),
    );
    await userEvent.click(saveButton());
    expect(await screen.findByText(en.admin.editor.changedMeanwhile)).toBeInTheDocument();
    expect(put()[1]).toEqual({ ...sent, description: 'Mine', ...version });

    apiMock.api.put.mockRejectedValueOnce(
      new ApiError({ type: 'about:blank', title: 'Not Found', status: 404, detail: 'gone' }),
    );
    await userEvent.click(saveButton());
    expect(await screen.findByText(en.admin.editor.deletedMeanwhile)).toBeInTheDocument();
  });

  it('says an unknown name does not exist, with the way back to the list', async () => {
    renderPage(`${LIST}/:name`, <ImagePage />, `${LIST}/nope`);
    expect(await screen.findByText(ip.notFound)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.app.save })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en.admin.images }));
    await leftTo(LIST);
  });

  it('tells an image named "new" from the creation', async () => {
    expect(imagePath()).toBe(`${LIST}/new`);
    expect(imagePath('kasm')).toBe(`${LIST}/kasm`);
    apiMock.route(IMAGES, [{ ...single, name: 'new' }]);
    renderPage(`${LIST}/new`, <ImagePage />, imagePath('new'));
    expect(await screen.findByRole('button', { name: en.app.save })).toBeInTheDocument();
    expect(field(ip.name)).toHaveValue('new');
  });

  it('has nothing to save nor to lose when just opened, tabs visited', async () => {
    await edit();
    expect(saveButton()).toBeDisabled();
    await tab(ip.tabSource);
    await tab(ip.tabSizes);
    expect(saveButton()).toBeDisabled();
    expect(reloadAsks()).toBe(false);
    await browserBack();
    await leftTo(LIST);
  });

  it('shows every field of the payload in the form', async () => {
    await edit();
    expect(field(ip.displayName)).toHaveValue('Kasm catalog');
    expect(field(ip.tagPolicy)).toHaveValue('digest');
    expect(field(ip.enabled)).not.toBeChecked();
    const group = (name: string) => within(screen.getByRole('group', { name }));
    expect(group(en.governance.protocols).getByLabelText('KasmVNC')).toBeChecked();
    expect(group(en.governance.protocols).getByLabelText('VNC')).toBeChecked();
    expect(group(en.governance.protocols).getByLabelText('RDP')).not.toBeChecked();
    // A protocol of remote machines only is not one of an image.
    expect(group(en.governance.protocols).queryByLabelText('SSH')).toBeNull();
    expect(group(ip.architectures).getByLabelText('amd64')).toBeChecked();
    expect(screen.getByRole('button', { name: 'devs ✕' })).toBeInTheDocument();

    await tab(ip.tabSource);
    expect(
      within(screen.getByRole('group', { name: ip.kind })).getByRole('button', {
        name: ip.kindCatalog,
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(field(ip.registry)).toHaveValue('docker.io/kasmweb');
    expect(field(ip.listSource)).toHaveValue('registry:kasm');
    expect(field(ip.listUrl)).toHaveValue('https://mirror.example/list.json');
    expect(field(ip.channel)).toHaveValue('1.19');
    expect(field(ip.pullSecret)).toHaveValue('pull-kasm');

    await tab(ip.tabSizes);
    const size = (name: string, resource: string) => group(name).getByLabelText(resource);
    expect(size(ip.sizeDefault, en.portal.cpu)).toHaveValue('2');
    expect(size(ip.sizeDefault, en.portal.memory)).toHaveValue('4Gi');
    expect(size(ip.sizeMin, en.portal.cpu)).toHaveValue('500m');
    expect(size(ip.sizeMin, en.portal.memory)).toHaveValue('');
    expect(size(ip.sizeMax, en.portal.memory)).toHaveValue('16Gi');
  });

  it('sends the other fields back as received, and no read-only one', async () => {
    await edit();
    await userEvent.type(field(ip.description), '!');
    await userEvent.click(saveButton());
    await leftTo(LIST);
    expect(put()).toEqual([`${IMAGES}/kasm`, { ...sent, description: 'Every Kasm desktop!' }]);
  });

  it('takes a change undone, or a field filled then emptied, for no change', async () => {
    await edit();
    await userEvent.type(field(ip.description), '!');
    expect(saveButton()).toBeEnabled();
    await userEvent.type(field(ip.description), '{Backspace}');
    expect(saveButton()).toBeDisabled();
    await tab(ip.tabSizes);
    const memory = within(screen.getByRole('group', { name: ip.sizeMin })).getByLabelText(
      en.portal.memory,
    );
    await userEvent.type(memory, '1Gi');
    expect(saveButton()).toBeEnabled();
    await userEvent.clear(memory);
    expect(saveButton()).toBeDisabled();
  });

  it('asks before unsaved changes are left, in the app and on a reload', async () => {
    await edit();
    await userEvent.type(field(ip.description), '!');
    expect(reloadAsks()).toBe(true);
    await browserBack();
    const dialog = await screen.findByRole('dialog', { name: ip.leaveTitle });
    await userEvent.click(within(dialog).getByRole('button', { name: en.app.cancel }));
    expect(address()).toBe(`${LIST}/kasm`);
    expect(field(ip.description)).toHaveValue('Every Kasm desktop!');
    await userEvent.click(screen.getByRole('button', { name: en.app.cancel }));
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: ip.leaveTitle })).getByRole('button', {
        name: en.app.leave,
      }),
    );
    await leftTo(LIST);
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('keeps what is typed when the list is read again', async () => {
    await edit();
    await userEvent.type(field(ip.description), '!');
    apiMock.route(IMAGES, [{ ...rich, description: 'From the server' }]);
    const reads = () => apiMock.api.get.mock.calls.filter(([path]) => path === IMAGES).length;
    const before = reads();
    await poll();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(field(ip.description)).toHaveValue('Every Kasm desktop!');
  });

  it('stays on the page, the text kept, when the save fails', async () => {
    apiMock.api.put.mockRejectedValueOnce(new Error('refused'));
    await edit();
    await userEvent.type(field(ip.description), '!');
    await userEvent.click(saveButton());
    expect(await screen.findByText('refused')).toBeInTheDocument();
    expect(address()).toBe(`${LIST}/kasm`);
    expect(field(ip.description)).toHaveValue('Every Kasm desktop!');
  });

  it('holds a save without a protocol, on the tab that fixes it', async () => {
    await edit('ubuntu');
    await userEvent.click(
      within(screen.getByRole('group', { name: en.governance.protocols })).getByLabelText('VNC'),
    );
    await tab(ip.tabSizes);
    await userEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(ip.protocolRequired);
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('lists the templates that use it, as the admission tells them apart', async () => {
    await edit();
    const panel = screen.getByRole('heading', { name: ip.usedBy }).closest('section')!;
    expect(within(panel).getByText('Kasm terminal')).toBeInTheDocument();
    // Another entry approves it, and a look-alike prefix is not a path.
    expect(within(panel).queryByText('Ubuntu 24')).toBeNull();
    expect(within(panel).queryByText('Elsewhere')).toBeNull();
    expect(panel).toHaveTextContent(ip.usedByDisabled);
  });

  it('lists two templates of one display name, both', async () => {
    const error = vi.spyOn(console, 'error');
    apiMock.route(TEMPLATES, [templates[0], { ...templates[0], name: 't4' }]);
    await edit();
    expect(await screen.findAllByText('Kasm terminal')).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('drops the address and channel of a registry when its type changes', async () => {
    await edit();
    await tab(ip.tabSource);
    await userEvent.selectOptions(field(ip.listSource), 'registry:linuxserver');
    await userEvent.click(saveButton());
    await leftTo(LIST);
    expect(put()[1]).toEqual({
      ...sent,
      catalog: { from: { registryAPI: { type: 'linuxserver' } } },
    });
  });

  it('refuses a list address of spaces only', async () => {
    await edit();
    await tab(ip.tabSource);
    await userEvent.selectOptions(field(ip.listSource), 'url');
    await userEvent.type(field(ip.listUrl), '   ');
    expect(field(ip.listUrl)).toBeInvalid();
    await userEvent.click(saveButton());
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it.each([
    [
      'url',
      async () => {
        await userEvent.type(field(ip.listUrl), 'https://example.com/c.yaml');
        await userEvent.type(field(ip.bearerSecret), 'token-secret');
      },
      {
        from: { url: 'https://example.com/c.yaml' },
        auth: { bearerToken: { secretRef: 'token-secret' } },
      },
    ],
    [
      'configMap',
      async () => {
        await userEvent.type(field(ip.listName), 'catalog-cm');
        await userEvent.type(field(ip.listKey), 'list.yaml');
      },
      { from: { configMapKeyRef: { name: 'catalog-cm', key: 'list.yaml' } } },
    ],
    [
      'secret',
      async () => {
        await userEvent.type(field(ip.listName), 'catalog-secret');
        await userEvent.type(field(ip.listKey), 'list.yaml');
      },
      { from: { secretKeyRef: { name: 'catalog-secret', key: 'list.yaml' } } },
    ],
    [
      'registry:linuxserver',
      async () => {
        await userEvent.type(field(ip.channel), 'ubuntu-xfce');
      },
      { from: { registryAPI: { type: 'linuxserver', channel: 'ubuntu-xfce' } } },
    ],
  ])('turns an image into a catalog listed from %s', async (kind, fill, catalog) => {
    await edit('ubuntu');
    await tab(ip.tabSource);
    await userEvent.click(screen.getByRole('button', { name: ip.kindCatalog }));
    // What was typed follows.
    expect(field(ip.registry)).toHaveValue(single.image);
    await userEvent.clear(field(ip.registry));
    await userEvent.type(field(ip.registry), 'registry.example');
    await userEvent.selectOptions(field(ip.listSource), kind);
    await fill();
    await userEvent.click(saveButton());
    await leftTo(LIST);
    expect(put()).toEqual([
      `${IMAGES}/ubuntu`,
      {
        displayName: 'Ubuntu',
        protocols: ['vnc'],
        enabled: true,
        registry: 'registry.example',
        catalog,
      },
    ]);
  });

  it('drops the list of a catalog, and what it held', async () => {
    await edit();
    await tab(ip.tabSource);
    await userEvent.selectOptions(field(ip.listSource), 'none');
    await userEvent.click(saveButton());
    await leftTo(LIST);
    expect(put()[1]).toEqual(payload);
  });
});

describe('what the sync of a catalog found', () => {
  const found = [
    {
      image: 'docker.io/kasmweb/terminal:2',
      defaultImage: 'docker.io/kasmweb/terminal:2',
      displayName: 'Terminal',
      version: '2.0',
      architectures: ['arm64'],
      profile: 'hardened',
    },
    {
      image: 'docker.io/kasmweb/terminal:1',
      defaultImage: 'docker.io/kasmweb/terminal:2',
      version: '1.0',
    },
    { image: 'docker.io/kasmweb/gimp:1', displayName: 'Éditeur GIMP' },
  ];
  const open = async (image: object = { ...rich, discovered: found }) => {
    apiMock.route(IMAGES, [image, single]);
    renderPage(`${LIST}/:name`, <ImagePage />, [LIST, `${LIST}/kasm`]);
    await screen.findByRole('button', { name: en.app.save });
  };
  const list = () => within(screen.getByRole('region', { name: ip.found }));
  const rows = () => list().getAllByRole('row').slice(1);

  it('is the first tab, one line per entry, searched over every version', async () => {
    await open();
    expect(screen.getByRole('button', { name: ip.tabFound })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toHaveTextContent('Terminal');
    expect(rows()[0]).toHaveTextContent('docker.io/kasmweb/terminal:2');
    expect(rows()[0]).toHaveTextContent('2.0, 1 more');
    expect(rows()[0]).toHaveTextContent('arm64');
    expect(rows()[0]).toHaveTextContent(en.admin.templatesPage.profileHardened);
    // What an entry leaves out is the catalog's.
    expect(rows()[1]).toHaveTextContent('amd64');
    expect(rows()[1]).toHaveTextContent('KasmVNC, VNC');

    const search = list().getByRole('searchbox', { name: ip.search });
    await userEvent.type(search, 'editeur');
    expect(rows()).toHaveLength(1);
    await userEvent.clear(search);
    await userEvent.type(search, '1.0');
    expect(rows()[0]).toHaveTextContent('Terminal');
    await userEvent.type(search, 'zzz');
    expect(list().getByRole('status')).toHaveTextContent(ip.noMatch);
  });

  it('opens the creation of a template from a row, by click or keyboard', async () => {
    const to = `/admin/templates/new?${new URLSearchParams({ catalog: 'kasm', image: found[0].image })}`;
    const name = ip.createFrom.replace('{{name}}', 'Terminal');
    await open({ ...rich, enabled: true, discovered: found });
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey']) {
      fireEvent.click(within(rows()[0]).getByText(found[0].image), { [key]: true });
    }
    expect(address()).toBe(`${LIST}/kasm`);
    await userEvent.click(within(rows()[0]).getByText(found[0].image));
    await leftTo(to);
    cleanup();
    await open({ ...rich, enabled: true, discovered: found });
    const link = list().getByRole('link', { name });
    expect(link).toHaveAttribute('href', to);
    link.focus();
    await userEvent.keyboard('{Enter}');
    await leftTo(to);
  });

  it('asks before leaving unsaved changes for a new template', async () => {
    await open({ ...rich, enabled: true, discovered: found });
    await tab(ip.tabImage);
    await userEvent.type(field(ip.description), '!');
    await tab(ip.tabFound);
    await userEvent.click(within(rows()[0]).getByRole('link'));
    expect(await screen.findByRole('dialog')).toHaveTextContent(en.app.leaveHint);
    expect(address()).toBe(`${LIST}/kasm`);
  });

  it('offers no template from a disabled catalog', async () => {
    await open();
    expect(list().queryByRole('link')).toBeNull();
    await userEvent.click(within(rows()[0]).getByText(found[0].image));
    expect(address()).toBe(`${LIST}/kasm`);
  });

  it('does not save on Enter in its search', async () => {
    await open();
    await tab(ip.tabImage);
    await userEvent.type(field(ip.description), '!');
    await tab(ip.tabFound);
    await userEvent.type(list().getByRole('searchbox'), 'term{Enter}');
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('syncs without losing what is typed', async () => {
    await open();
    await tab(ip.tabImage);
    await userEvent.type(field(ip.description), '!');
    await tab(ip.tabFound);
    apiMock.route(IMAGES, [{ ...rich, description: 'From the server', discovered: [found[2]] }]);
    await userEvent.click(
      list().getByRole('button', { name: ip.sync.replace('{{name}}', 'Kasm catalog') }),
    );
    expect(apiMock.api.post).toHaveBeenCalledWith(`${IMAGES}/kasm/sync`);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(field(ip.description)).toHaveValue('Every Kasm desktop!');
  });

  it('says when it failed, and when it never ran', async () => {
    await open({ ...rich, discovered: [], catalog: { lastSyncError: '401 Unauthorized' } });
    expect(list().getByText(ip.foundNever)).toBeInTheDocument();
    expect(list().getByText(en.governance.syncNever)).toBeInTheDocument();
    expect(list().getByText(/401 Unauthorized/)).toBeInTheDocument();
  });

  it('flags a version as the template picker does', async () => {
    await open({
      ...rich,
      discovered: [{ ...found[2], deprecated: true, channel: 'edge', compatible: false }],
    });
    const tp = en.admin.templatesPage;
    expect(rows()[0]).toHaveTextContent(
      `(${tp.versionEdge}, ${tp.versionDeprecated}, ${tp.versionIncompatible})`,
    );
  });

  it('shows the error of a failed sync once, the stored one read again', async () => {
    await open();
    const error = 'catalog sync failed: 401 Unauthorized';
    apiMock.api.post.mockRejectedValueOnce(new Error(error));
    apiMock.route(IMAGES, [{ ...rich, catalog: { lastSyncError: '401 Unauthorized' } }]);
    await userEvent.click(list().getByRole('button', { name: /Kasm catalog/ }));
    expect(await list().findByText(en.governance.syncNever)).toBeInTheDocument();
    expect(list().getAllByText(/401 Unauthorized/)).toHaveLength(1);
  });

  it('does not sync a source changed but not saved', async () => {
    await open();
    await tab(ip.tabSource);
    await userEvent.type(field(ip.registry), '2');
    await tab(ip.tabFound);
    expect(list().getByRole('button', { name: /Kasm catalog/ })).toBeDisabled();
    expect(list().getByText(ip.syncUnsaved)).toBeInTheDocument();
  });

  it('has no tab for a single image, nor for a catalog without a list', async () => {
    await edit('ubuntu');
    expect(screen.queryByRole('button', { name: ip.tabFound })).toBeNull();
    cleanup();
    await open({ ...rich, catalog: undefined, catalogSource: undefined });
    expect(screen.queryByRole('button', { name: ip.tabFound })).toBeNull();
  });
});

describe('the identifier of a new image', () => {
  it('follows the name until one is typed', async () => {
    await create('?step=description');
    await userEvent.type(field(ip.displayName), 'Bureau Étudiant (2)');
    expect(field(ip.name)).toHaveValue('bureau-etudiant-2');
    await userEvent.clear(field(ip.name));
    await userEvent.type(field(ip.name), 'mine');
    await userEvent.type(field(ip.displayName), ' bis');
    expect(field(ip.name)).toHaveValue('mine');
  });

  it('keeps one typed first, even when the name comes to match it', async () => {
    await create('?step=description');
    await userEvent.type(field(ip.name), 'my');
    await userEvent.type(field(ip.displayName), 'My desktop');
    expect(field(ip.name)).toHaveValue('my');
  });

  it('is suggested again once emptied', async () => {
    await create('?step=description');
    await userEvent.type(field(ip.name), 'mine');
    await userEvent.clear(field(ip.name));
    await userEvent.type(field(ip.displayName), 'My desktop');
    expect(field(ip.name)).toHaveValue('my-desktop');
  });

  it('keeps one written in the YAML, even the suggested one', async () => {
    await create('?step=description');
    await mode('YAML');
    typeYaml(yamlText({ ...single, name: 'ubuntu-desk', displayName: 'Ubuntu desk' }));
    await mode(en.admin.editor.modeSteps);
    await userEvent.type(field(ip.displayName), ' 24');
    expect(field(ip.name)).toHaveValue('ubuntu-desk');
  });
});

describe('an image as YAML', () => {
  it('shows the whole payload, with the keys of the scaffold it leaves out', async () => {
    await edit();
    await mode('YAML');
    const shown = parseYamlText(yamlEditor().value) as Record<string, unknown>;
    expect(shown).toMatchObject({ name: 'kasm', ...sent, image: '' });
    // A key of the scaffold the image does not use, without its example.
    expect(shown.catalog).toMatchObject({ from: { secretKeyRef: { name: '', key: '' } } });
    expect(yamlEditor().value).not.toContain('Example desktop');
    // Nothing typed: nothing to save, and the form is as it was.
    expect(saveButton()).toBeDisabled();
    await mode(en.admin.editor.modeForm);
    expect(saveButton()).toBeDisabled();
    expect(field(ip.description)).toHaveValue('Every Kasm desktop');
  });

  it('keeps the values both ways, and saves the same payload from either', async () => {
    await edit();
    await userEvent.type(field(ip.description), '!');
    await mode('YAML');
    const typed = parseYamlText(yamlEditor().value) as Record<string, unknown>;
    expect(typed.description).toBe('Every Kasm desktop!');
    typeYaml(yamlText({ ...typed, displayName: 'Kasm desktops', max: { cpu: '8' } }));
    await mode(en.admin.editor.modeForm);
    expect(field(ip.displayName)).toHaveValue('Kasm desktops');
    expect(field(ip.description)).toHaveValue('Every Kasm desktop!');
    await userEvent.click(saveButton());
    await leftTo(LIST);
    const expected = {
      ...sent,
      description: 'Every Kasm desktop!',
      displayName: 'Kasm desktops',
      max: { cpu: '8' },
    };
    expect(put()).toEqual([`${IMAGES}/kasm`, expected]);
  });

  it('saves from the YAML itself, without the keys left empty', async () => {
    await edit();
    await mode('YAML');
    const typed = parseYamlText(yamlEditor().value) as Record<string, unknown>;
    typeYaml(yamlText({ ...typed, description: null, min: { cpu: '', memory: '1Gi' } }));
    await userEvent.click(saveButton());
    await leftTo(LIST);
    const { description: _description, ...rest } = sent;
    void _description;
    expect(put()).toEqual([`${IMAGES}/kasm`, { ...rest, min: { memory: '1Gi' } }]);
  });

  const field1 = (key: string, name: string) => key.replace('{{field}}', name);
  const alerted = (message: string) =>
    screen.getAllByRole('alert').some((alert) => alert.textContent.includes(message));
  type Text = Record<string, unknown>;
  const over = (patch: Text) => (base: Text) => yamlText({ ...base, ...patch });
  it.each<[string, (base: Text) => string, string]>([
    ['an unknown key', over({ colour: 'blue' }), field1(en.admin.editor.unknownKey, 'colour')],
    [
      'an unknown nested key',
      over({ catalog: { from: { uri: 'x' } } }),
      field1(en.admin.editor.unknownKey, 'catalog.from.uri'),
    ],
    ['a wrong type', over({ enabled: 'yes' }), 'enabled'],
    ['a number for a quantity', over({ max: { cpu: 4 } }), 'max.cpu'],
    [
      'an empty list item',
      over({ protocols: ['vnc', null] }),
      field1(en.admin.editor.emptyItem, 'protocols[1]'),
    ],
    ['another name', over({ name: 'other' }), ip.yaml.nameFixed.replace('{{name}}', 'kasm')],
    [
      'a configMap without its name',
      over({ catalog: { from: { configMapKeyRef: { key: 'k' } } } }),
      en.admin.editor.required.replace('{{field}}', 'catalog.from.configMapKeyRef.name'),
    ],
    [
      'a secret without its name',
      over({ catalog: { from: { secretKeyRef: { key: 'k' } } } }),
      en.admin.editor.required.replace('{{field}}', 'catalog.from.secretKeyRef.name'),
    ],
    [
      'a secret without its key',
      over({ catalog: { from: { secretKeyRef: { name: 's' } } } }),
      en.admin.editor.required.replace('{{field}}', 'catalog.from.secretKeyRef.key'),
    ],
    [
      'a blank list address',
      over({ catalog: { from: { url: '  ' } } }),
      en.admin.editor.required.replace('{{field}}', 'catalog.from.url'),
    ],
    [
      'an empty enabled',
      over({ enabled: null }),
      en.admin.editor.required.replace('{{field}}', 'enabled'),
    ],
    [
      'no enabled',
      over({ enabled: undefined }),
      en.admin.editor.required.replace('{{field}}', 'enabled'),
    ],
    ['two sources', over({ image: 'a:1' }), ip.yaml.oneOf.replace('{{fields}}', 'image, registry')],
    [
      'an auth without its address',
      over({
        catalog: {
          from: { configMapKeyRef: { name: 'c' } },
          auth: { bearerToken: { secretRef: 's' } },
        },
      }),
      ip.yaml.authNeedsUrl,
    ],
    ['a text that is no mapping', () => '- a', ip.yaml.mustBeMapping],
    ['a text that does not parse', () => 'a: [', ''],
    ['an unknown alias', () => 'a: *b', ''],
    ['nothing', () => '', ip.yaml.mustBeMapping],
  ])('refuses %s, the text kept', async (_what, text, message) => {
    await edit();
    await mode('YAML');
    typeYaml(text(parseYamlText(yamlEditor().value) as Text));
    const typed = yamlEditor().value;

    await mode(en.admin.editor.modeForm);
    expect(alerted(message)).toBe(true);
    expect(yamlEditor().value).toBe(typed);
    await userEvent.click(saveButton());
    expect(apiMock.api.put).not.toHaveBeenCalled();
    // What was typed is guarded like the rest.
    expect(reloadAsks()).toBe(true);
  });
});

describe('a new image', () => {
  it('goes through the steps, each holding what it needs', async () => {
    await create();
    // Source: a reference is needed.
    await userEvent.click(continueButton());
    expect(address()).toBe(`${LIST}/new`);
    expect(field(ip.reference)).toBeInvalid();
    await userEvent.type(field(ip.reference), 'registry.example/app:1');
    await userEvent.click(continueButton());
    await leftTo(`${LIST}/new?step=description`);

    // Description: a display name, a valid identifier, a protocol.
    await userEvent.type(field(ip.displayName), 'App');
    await userEvent.type(field(ip.name), 'Not Valid');
    await userEvent.click(continueButton());
    expect(address()).toBe(`${LIST}/new?step=description`);
    await userEvent.clear(field(ip.name));
    await userEvent.type(field(ip.name), 'app');
    await userEvent.click(continueButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(ip.protocolRequired);
    expect(address()).toBe(`${LIST}/new?step=description`);
    await userEvent.click(screen.getByLabelText('Selkies'));
    await userEvent.click(continueButton());
    await leftTo(`${LIST}/new?step=access`);

    // Access and sizes: all optional.
    await userEvent.click(screen.getByRole('button', { name: '+ ops' }));
    await userEvent.type(
      within(screen.getByRole('group', { name: ip.sizeMax })).getByLabelText(en.portal.cpu),
      '4',
    );
    await userEvent.click(continueButton());
    await leftTo(`${LIST}/new?step=check`);
    const review = document.querySelector<HTMLElement>('[data-step="check"]')!;
    expect(review).toHaveTextContent('registry.example/app:1');
    expect(review).toHaveTextContent('Selkies');
    expect(review).toHaveTextContent('ops');
    expect(review).toHaveTextContent('4 vCPU');

    await userEvent.click(createButton());
    await leftTo(LIST);
    expect(post()).toEqual([
      `${IMAGES}/app`,
      {
        displayName: 'App',
        image: 'registry.example/app:1',
        protocols: ['selkies'],
        enabled: true,
        allowedGroups: ['ops'],
        max: { cpu: '4' },
      },
    ]);
  });

  const fillSource = () => userEvent.type(field(ip.reference), 'registry.example/app:1');
  const fillDescription = async () => {
    await userEvent.type(field(ip.displayName), 'App');
    await userEvent.click(screen.getByLabelText('VNC'));
  };

  it('keeps its steps accepted on the way back, each holding what it needs', async () => {
    await create();
    await fillSource();
    await userEvent.click(continueButton());
    await fillDescription();
    await userEvent.click(continueButton());
    await userEvent.click(continueButton());
    const vnc = () => fireEvent.click(screen.getByLabelText('VNC'));
    await keepsItsSteps({
      names: [ip.steps.source, ip.steps.description, ip.steps.access, ip.steps.check],
      // No protocol: what the browser does not check.
      spoil: vnc,
      mend: () => {
        expect(screen.getByRole('alert')).toHaveTextContent(ip.protocolRequired);
        vnc();
      },
      kept: () => expect(field(ip.displayName)).toHaveValue('App'),
    });
  });

  it('follows the browser back and forward, the tick of a step left invalid lost', async () => {
    await create();
    await fillSource();
    await userEvent.click(continueButton());
    await fillDescription();
    await userEvent.click(continueButton());
    await browserBack();
    await waitFor(() => expect(stepStates()).toEqual(['done', 'current', 'reached', 'never']));
    await userEvent.clear(field(ip.displayName));
    // Nothing holds the browser: the creation will.
    await browserForward();
    await waitFor(() => expect(stepStates()).toEqual(['done', 'reached', 'current', 'never']));
  });

  it('reaches the steps before the one it opens on, none accepted', async () => {
    await create('?step=access');
    expect(stepStates()).toEqual(['reached', 'reached', 'current', 'never']);
    await userEvent.click(stepButton(ip.steps.source));
    await leftTo(`${LIST}/new?step=source`);
  });

  it('keeps its steps accepted through the YAML, but one it made invalid', async () => {
    await create();
    await fillSource();
    await userEvent.click(continueButton());
    await fillDescription();
    await userEvent.click(continueButton());
    await mode('YAML');
    await mode(en.admin.editor.modeSteps);
    expect(stepStates()).toEqual(['done', 'done', 'current', 'never']);
    await mode('YAML');
    typeYaml(yamlText({ name: 'app', displayName: 'App', image: 'a:1', enabled: true }));
    await mode(en.admin.editor.modeSteps);
    expect(stepStates()).toEqual(['done', 'reached', 'current', 'never']);
  });

  it('checks every step again before it creates', async () => {
    await create('?step=check');
    await userEvent.click(createButton());
    await leftTo(`${LIST}/new?step=source`);
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('does not write over an image of the same name', async () => {
    await create();
    await mode('YAML');
    typeYaml(yamlText({ name: 'kasm', displayName: 'Twin', image: 'a:1', protocols: ['vnc'] }));
    await userEvent.click(createButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      ip.nameTaken.replace('{{name}}', 'kasm'),
    );
    expect(apiMock.api.post).not.toHaveBeenCalled();
    // Said of what was typed then, not of what is typed since.
    typeYaml(yamlText({ name: 'kasm2' }));
    expect(screen.queryByText(ip.nameTaken.replace('{{name}}', 'kasm'))).toBeNull();
  });

  it('creates without replacing: a name taken since the list was read is said so', async () => {
    apiMock.api.post.mockRejectedValueOnce(
      new ApiError({ type: 'about:blank', title: 'Conflict', status: 409, detail: 'exists' }),
    );
    await create();
    await mode('YAML');
    typeYaml(yamlText({ name: 'late', displayName: 'Late', image: 'a:1', protocols: ['vnc'] }));
    await userEvent.click(createButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      ip.nameTaken.replace('{{name}}', 'late'),
    );
    expect(address()).toBe(`${LIST}/new`);
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('cannot create before the list is read, and offers to read it again', async () => {
    const table = apiMock.api.get.getMockImplementation()!;
    apiMock.api.get.mockImplementation((path: string) =>
      path === IMAGES ? Promise.reject(new Error('down')) : table(path),
    );
    try {
      renderPage(`${LIST}/new`, <ImagePage />, `${LIST}/new`);
      const retry = await screen.findByRole('button', { name: en.app.retry });
      expect(screen.getByRole('alert')).toHaveTextContent(en.app.error);
      expect(screen.queryByRole('button', { name: en.app.create })).toBeNull();
      expect(screen.queryByRole('button', { name: en.portal.create.continue })).toBeNull();
      apiMock.api.get.mockImplementation(table);
      await userEvent.click(retry);
      expect(await screen.findByRole('button', { name: en.portal.create.continue })).toBeEnabled();
    } finally {
      apiMock.api.get.mockImplementation(table);
    }
  });

  it('starts its YAML from the keys of the scaffold, quiet until typed in', async () => {
    await create();
    await mode('YAML');
    const shown = parseYamlText(yamlEditor().value) as Record<string, unknown>;
    expect(Object.keys(shown)).toEqual(['name', ...Object.keys(parseYamlText(scaffold))]);
    expect(shown).toMatchObject({ name: '', displayName: '', image: '', enabled: true });
    expect(screen.queryByRole('alert')).toBeNull();
    // Only a name of the cluster reaches the address of the save.
    typeYaml(
      yamlText({ ...shown, name: 'a/b', displayName: 'X', protocols: ['vnc'], image: 'a:1' }),
    );
    await userEvent.click(createButton());
    expect(screen.getAllByText(new RegExp(ip.yaml.nameInvalid))).not.toHaveLength(0);
    expect(apiMock.api.post).not.toHaveBeenCalled();

    typeYaml(yamlText({ ...shown, name: 'x', displayName: 'X', protocols: ['vnc'], image: 'a:1' }));
    await userEvent.click(createButton());
    await leftTo(LIST);
    expect(post()).toEqual([
      `${IMAGES}/x`,
      { displayName: 'X', image: 'a:1', protocols: ['vnc'], enabled: true },
    ]);
  });

  it('opens its YAML without the scaffold, the image alone', async () => {
    const table = apiMock.api.get.getMockImplementation()!;
    apiMock.api.get.mockImplementation((path: string) =>
      path.includes('scaffold') ? Promise.reject(new Error('down')) : table(path),
    );
    try {
      await create();
      await mode('YAML');
      expect(parseYamlText(yamlEditor().value)).toEqual({ name: '', enabled: true });
      // Back in the steps, what the YAML said is in the fields.
      typeYaml('name: x\ndisplayName: X\nregistry: registry.example\n');
      await mode(en.admin.editor.modeSteps);
      expect(field(ip.registry)).toHaveValue('registry.example');
    } finally {
      apiMock.api.get.mockImplementation(table);
    }
  });
});
