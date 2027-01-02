// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { renderWithProviders, signIn } from '@/test/render';
import { StepButtons } from '@/test/steps';
import { createApiMock } from '@/test/apiMock';
import type { TemplateInput } from '@/hooks/useApi';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import i18n from '@/i18n';
import { useAuthStore } from '@/stores/authStore';
import { useToastStore } from '@/stores/toastStore';
import { protocolMeta, servedProtocol } from '@/test/protocolMeta';
import { TemplatePage } from './TemplatePage';
import { TemplatesPage } from './TemplatesPage';
import { TemplateEditor } from './templates/TemplateEditor';
import { OS_PROTOCOLS } from './templates/prefill';

const apiMock = createApiMock({
  '/api/v1/meta/protocols': [],
  '/api/v1/meta/override-fields': [],
  '/api/v1/meta/placeholders': [],
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const base = (protocol: string, config?: string): TemplateInput => ({
  name: 'tpl1',
  displayName: 'Tpl 1',
  os: 'linux',
  image: 'img:1',
  protocols: [
    { name: protocol, port: protocol === 'kasmvnc' ? 6901 : 5901, default: true, config },
  ],
});

/** The list and the editor it leads to, on their routes as in the app. */
const renderAdmin = () =>
  renderWithProviders(
    <Routes>
      <Route path="/admin/templates" element={<TemplatesPage />} />
      <Route path="/admin/templates/new" element={<TemplatePage />} />
      <Route path="/admin/templates/:name" element={<TemplatePage />} />
    </Routes>,
    '/admin/templates',
  );
/** Something to save: a stored template left as it is has nothing. */
const touch = () =>
  userEvent.type(screen.getByLabelText(en.admin.templatesPage.description), 'mine');

const renderDialog = async (input: TemplateInput, isNew = true) => {
  signIn({ username: 'admin', role: 'admin' });
  renderWithProviders(
    <>
      <TemplateEditor isNew={isNew} initial={input} onClose={() => {}} />
      {/* A new template is asked for in steps: the tests go to the one that
          holds a tab's fields as they would to the tab. */}
      {isNew && (
        <StepButtons
          names={{
            [en.admin.templatesPage.tabGeneral]: 'desktop',
            [en.admin.templatesPage.tabConnection]: 'connection',
            'to check': 'check',
          }}
        />
      )}
    </>,
  );
  // Everything these tests exercise (protocol picker, kasmvnc config
  // editor) lives in the Connection tab.
  await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }));
};
/** The YAML view of the KasmVNC settings: the page has another YAML button
 * before it, for the whole template. */
const kasmvncYamlTab = () =>
  waitFor(() => {
    const found = screen.getAllByRole('button', { name: en.admin.templatesPage.kasmvncTabYaml });
    expect(found).toHaveLength(2);
    return found[1];
  });
/** Saves from where the test stands: a new template is created from its
 * last step. */
const save = async () => {
  const last = screen.queryByRole('button', { name: 'to check' });
  if (last) await userEvent.click(last);
  await userEvent.click(screen.getByRole('button', { name: last ? en.app.create : en.app.save }));
};

describe('TemplateEditor kasmvnc config field', () => {
  // The editor and the options follow the served registry
  // (configAllowed, optionKeys).
  beforeEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
  });
  afterEach(() => {
    apiMock.route('/api/v1/meta/protocols', []);
  });

  it('hides the textarea when no kasmvnc protocol is present', async () => {
    // The field is gated on the async /meta/protocols request: assert the
    // absence once it was made, not right after render.
    await renderDialog(base('vnc'));
    await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/meta/protocols'));
    await expect(
      screen.findByText('KasmVNC configuration', {}, { timeout: 250 }),
    ).rejects.toThrow();
  });

  it('renders the textarea when kasmvnc is in the protocol list', async () => {
    await renderDialog(base('kasmvnc'));
    expect(await screen.findByText('KasmVNC configuration')).toBeInTheDocument();
    // The doc reference link is present.
    const link = screen.getByRole('link', { name: en.admin.templatesPage.kasmvncConfigDocLink });
    expect(link).toHaveAttribute(
      'href',
      'https://kasmweb.com/kasmvnc/docs/latest/configuration.html',
    );
  });

  it('round-trips the value and submits it', async () => {
    await renderDialog(base('kasmvnc', 'desktop:\n  resolution:\n    width: 800'));
    // The raw YAML editor sits behind its own tab (hidden panels cannot be focused).
    await userEvent.click(await kasmvncYamlTab());
    const area = (await screen.findByPlaceholderText(/resolution/)) as HTMLTextAreaElement;
    // Reloads the saved value.
    expect(area.value).toContain('width: 800');

    await userEvent.clear(area);
    await userEvent.type(area, 'logging:\n  level: info');
    await save();

    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    const payload = calls[calls.length - 1][1];
    expect(payload.protocols?.[0].config).toContain('level: info');
  });

  it('round-trips the template sidebar opt-in', async () => {
    const input = base('kasmvnc');
    input.protocols![0].options = { showSidebar: 'true' };
    await renderDialog(input);
    const checkbox = await screen.findByRole('checkbox', {
      name: en.admin.templatesPage.protocolOptions.kasmvnc.showSidebar,
    });
    expect(checkbox).toBeChecked();
    await userEvent.click(checkbox);
    await save();

    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls.at(-1)?.[1].protocols?.[0].options).toEqual({ showSidebar: 'false' });
  });

  it('keeps the entry’s other options when the sidebar is toggled', async () => {
    const input = base('kasmvnc');
    input.protocols![0].options = { showSidebar: 'true', other: 'kept' };
    await renderDialog(input);
    await userEvent.click(
      await screen.findByRole('checkbox', {
        name: en.admin.templatesPage.protocolOptions.kasmvnc.showSidebar,
      }),
    );
    await save();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls.at(-1)?.[1].protocols?.[0].options).toEqual({
      showSidebar: 'false',
      other: 'kept',
    });
  });

  it('writes a checked sidebar as the "true" option', async () => {
    await renderDialog(base('kasmvnc'));
    await userEvent.click(
      await screen.findByRole('checkbox', {
        name: en.admin.templatesPage.protocolOptions.kasmvnc.showSidebar,
      }),
    );
    await save();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls.at(-1)?.[1].protocols?.[0].options).toEqual({ showSidebar: 'true' });
  });

  it('reads configAllowed and optionKeys from the served registry, not the protocol name', async () => {
    // Also what a cached pre-lot-5 body (no such fields) looks like.
    apiMock.route('/api/v1/meta/protocols', [
      { ...servedProtocol('kasmvnc'), configAllowed: undefined, optionKeys: undefined },
    ]);
    await renderDialog(base('kasmvnc'));
    await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/meta/protocols'));
    await expect(
      screen.findByText('KasmVNC configuration', {}, { timeout: 250 }),
    ).rejects.toThrow();
    expect(
      screen.queryByRole('checkbox', {
        name: en.admin.templatesPage.protocolOptions.kasmvnc.showSidebar,
      }),
    ).toBeNull();
  });

  it('flags a non-mapping config live in the YAML editor', async () => {
    await renderDialog(base('kasmvnc'));
    await userEvent.click(await kasmvncYamlTab());
    const area = await screen.findByPlaceholderText(/resolution/);
    // A sequence parses fine as YAML but is not a mapping.
    await userEvent.type(area, '- item');
    expect(
      await screen.findByText(en.admin.templatesPage.kasmvncConfigMustBeMapping),
    ).toBeInTheDocument();
  });
});

describe('TemplateEditor protocol picker (OS-bound rule + kasmvnc exclusivity)', () => {
  // These tests need a populated registry; the route is restored to the
  // file-wide empty default afterwards so the other describes keep
  // their behavior. The served registry lists all four protocols: ssh
  // and rdp stay registered for remote workspaces, the editor is what
  // must keep them off a linux template.
  beforeEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
  });
  afterEach(() => {
    apiMock.route('/api/v1/meta/protocols', []);
    apiMock.route('/api/v1/admin/images', []);
  });

  const withProtocols = (...names: string[]): TemplateInput => ({
    name: 'tpl1',
    displayName: 'Tpl 1',
    os: 'linux',
    image: 'img:1',
    protocols: names.map((name, i) => ({
      name,
      port: name === 'kasmvnc' ? 6901 : 5901 + i,
      default: i === 0,
    })),
  });

  it('offers nothing else once vnc is configured on a linux template', async () => {
    // kasmvnc is exclusive against a non-empty list; rdp/ssh are not
    // linux in-cluster protocols — so no "+" at all, even once the
    // registry query settles.
    await renderDialog(withProtocols('vnc'));
    await expect(
      screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }, { timeout: 250 }),
    ).rejects.toThrow();
  });

  it('offers rdp only on a windows template', async () => {
    await renderDialog({ ...withProtocols(), os: 'windows' });
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    expect(screen.getByRole('button', { name: 'RDP' })).toBeInTheDocument();
    for (const p of ['VNC', 'SSH', 'KasmVNC']) {
      expect(screen.queryByRole('button', { name: new RegExp(`^${p}`) })).toBeNull();
    }
  });

  const selectOs = async (os: string) => {
    await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabGeneral }));
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: en.admin.templatesPage.os }),
      os,
    );
  };
  const savedProtocols = async () => {
    await save();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    return calls[calls.length - 1][1].protocols;
  };

  it('derives no protocol from the OS of a new template, either way', async () => {
    await renderDialog(withProtocols());
    await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/meta/protocols'));
    for (const os of ['windows', 'linux']) {
      await selectOs(os);
      await userEvent.click(
        screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }),
      );
      expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();
    }
  });

  it('saves a new template switched to windows with the rdp 3389 the admin adds', async () => {
    await renderDialog(withProtocols());
    await selectOs('windows');
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }),
    );
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    await userEvent.click(screen.getByRole('button', { name: 'RDP' }));
    expect(await savedProtocols()).toEqual([{ name: 'rdp', port: 3389, default: true }]);
  });

  it('never swaps the protocols a pick filled on a new template on an OS flip', async () => {
    apiMock.route('/api/v1/admin/images', [
      {
        name: 'ubuntu',
        displayName: 'Ubuntu Desktop',
        image: 'img:1',
        enabled: true,
        protocols: ['vnc'],
      },
    ]);
    await renderDialog(withProtocols());
    await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabGeneral }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Ubuntu Desktop/ }));
    await selectOs('windows');
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }),
    );
    expect(
      screen.getByText(/vnc: not supported by the portal on a windows template/),
    ).toBeInTheDocument();
    expect(await savedProtocols()).toEqual([{ name: 'vnc', port: 5901, default: true }]);
  });

  it('names a configured protocol the OS flip makes invalid instead of dropping it', async () => {
    // An existing template: its protocols are the admin's, never swapped.
    await renderDialog(withProtocols('vnc'), false);
    await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabGeneral }));
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: en.admin.templatesPage.os }),
      'windows',
    );
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }),
    );
    // The vnc tab survives with its params — the admin removes it
    // knowingly, guided by the warning that names it.
    expect(screen.getByRole('button', { name: /^VNC/ })).toBeInTheDocument();
    expect(
      screen.getByText(/vnc: not supported by the portal on a windows template/),
    ).toBeInTheDocument();
    // The "+" menu already follows the new OS.
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    expect(screen.getByRole('button', { name: 'RDP' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^KasmVNC/ })).toBeNull();
  });

  it('leaves an empty home to the server default when kasmvnc is added', async () => {
    await renderDialog(withProtocols());
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    await userEvent.click(screen.getByRole('button', { name: /^KasmVNC/ }));
    // The placeholder follows the default the operator applies to kasmvnc.
    await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabGeneral }));
    expect(screen.getByPlaceholderText('/home/kasm-user')).toHaveValue('');
    expect(screen.queryByPlaceholderText('/home/waas_user')).toBeNull();
    await save();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls[calls.length - 1][1].homeVolume).toBeUndefined();
  });

  it.each([
    ['a vnc-only template', withProtocols('vnc')],
    ['a template with no protocol entry yet', withProtocols()],
  ])('shows the waas_user home placeholder on %s', async (_name, input) => {
    await renderDialog(input);
    await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabGeneral }));
    expect(screen.getByPlaceholderText('/home/waas_user')).toHaveValue('');
    expect(screen.queryByPlaceholderText('/home/kasm-user')).toBeNull();
  });

  it('keeps an admin-set home when kasmvnc is added', async () => {
    await renderDialog({ ...withProtocols(), homeVolume: { mountPath: '/home/custom' } });
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    await userEvent.click(screen.getByRole('button', { name: /^KasmVNC/ }));
    await save();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls[calls.length - 1][1].homeVolume).toEqual({ mountPath: '/home/custom' });
  });

  it('offers no other protocol once kasmvnc is configured', async () => {
    await renderDialog(withProtocols('kasmvnc'));
    // The registry query resolves async: the "+" menu must stay absent
    // even after it settles, so wait out a findBy instead of asserting
    // on the initial render only.
    await expect(
      screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }, { timeout: 250 }),
    ).rejects.toThrow();
  });

  it('keeps the sidebar opt-in when a non-kasmvnc protocol is removed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const input = withProtocols('vnc', 'kasmvnc');
    input.protocols![1].options = { showSidebar: 'true' };
    await renderDialog(input);

    await userEvent.click(
      await screen.findByTitle(en.protocolTabs.remove.replace('{{protocol}}', 'VNC')),
    );
    expect(confirm).toHaveBeenCalled();
    expect(
      screen.getByRole('checkbox', {
        name: en.admin.templatesPage.protocolOptions.kasmvnc.showSidebar,
      }),
    ).toBeChecked();
    confirm.mockRestore();
  });

  it('never offers a protocol outside the served inClusterOs of the OS', () => {
    // The editor may offer less than the registry (vnc on windows is
    // admitted but unproven), never more.
    for (const [os, names] of Object.entries(OS_PROTOCOLS)) {
      for (const name of names) expect(servedProtocol(name).inClusterOs).toContain(os);
    }
  });

  it('adds a protocol with its served template port', async () => {
    apiMock.route('/api/v1/meta/protocols', [
      { ...servedProtocol('vnc'), templateDefaultPort: 5999 },
      servedProtocol('kasmvnc'),
    ]);
    await renderDialog(withProtocols());
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    await userEvent.click(screen.getByRole('button', { name: 'VNC' }));
    await save();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls.at(-1)?.[1].protocols).toEqual([{ name: 'vnc', port: 5999, default: true }]);
  });

  it('reads exclusivity from the served registry, not the protocol name', async () => {
    apiMock.route('/api/v1/meta/protocols', [
      servedProtocol('vnc'),
      { ...servedProtocol('kasmvnc'), exclusive: false },
    ]);
    await renderDialog(withProtocols('vnc'));
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    expect(screen.getByRole('button', { name: /^KasmVNC/ })).toBeInTheDocument();
  });

  it('tolerates a pre-upgrade cached registry without the placement fields', async () => {
    // The browser may serve a /meta/protocols body from before lot 4 for
    // up to an hour: no crash, the admin types the port (the webhook
    // still gates the combination).
    apiMock.route(
      '/api/v1/meta/protocols',
      protocolMeta.map(({ name, class: cls, params, capabilities }) => ({
        name,
        class: cls,
        params,
        capabilities,
      })),
    );
    await renderDialog(withProtocols());
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    await userEvent.click(screen.getByRole('button', { name: 'VNC' }));
    expect(screen.getByRole('spinbutton', { name: en.admin.templatesPage.port })).toHaveValue(null);
  });

  it('promotes the first survivor when the default protocol is removed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await renderDialog(withProtocols('vnc', 'selkies', 'kasmvnc'));
    await userEvent.click(
      await screen.findByTitle(en.protocolTabs.remove.replace('{{protocol}}', 'VNC')),
    );
    await save();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls.at(-1)?.[1].protocols?.map((p) => [p.name, p.default])).toEqual([
      ['selkies', true],
      ['kasmvnc', false],
    ]);
    confirm.mockRestore();
  });

  it('removes the last protocol, then refuses to save until one is declared', async () => {
    // kasmvnc-only is the worst case: exclusivity blocks any addition,
    // so removing the last protocol is the ONLY way to change course.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const input = withProtocols('kasmvnc');
    input.protocols![0].config = 'logging:\n  level: info';
    await renderDialog(input);

    await userEvent.click(
      await screen.findByTitle(en.protocolTabs.remove.replace('{{protocol}}', 'KasmVNC')),
    );
    expect(confirm).toHaveBeenCalled();
    expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();

    // A template must declare a protocol (the server refuses it without):
    // the save is held back, from any tab, and lands on the Protocols one.
    const saves = apiMock.api.post.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabGeneral }));
    await save();
    expect(apiMock.api.post.mock.calls).toHaveLength(saves);
    expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeVisible();

    // The empty template is fully editable again: every protocol the
    // OS rule allows on linux is addable, kasmvnc included — rdp/ssh
    // stay remote-only.
    await userEvent.click(await screen.findByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    for (const p of ['VNC', 'KasmVNC']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${p}`) })).toBeInTheDocument();
    }
    for (const p of ['RDP', 'SSH']) {
      expect(screen.queryByRole('button', { name: p })).toBeNull();
    }
    await userEvent.click(screen.getByRole('button', { name: 'VNC' }));

    // The save must not smuggle the removed entry's config along, nor the
    // pre-v1alpha2 top-level field (the server refuses it).
    await save();
    await waitFor(() => expect(apiMock.api.post.mock.calls).toHaveLength(saves + 1));
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    const payload = calls[calls.length - 1][1];
    expect(payload.protocols).toEqual([{ name: 'vnc', port: 5901, default: true }]);
    expect(payload).not.toHaveProperty('kasmvncConfig');
    confirm.mockRestore();
  });
});

describe('TemplateEditor while the registry is loading or failed', () => {
  const table = apiMock.api.get.getMockImplementation()!;
  afterEach(() => {
    apiMock.api.get.mockImplementation(table);
  });

  it.each([
    ['loading', () => new Promise<never>(() => {})],
    ['failed', () => Promise.reject(new Error('down'))],
  ])('keeps an existing template editable and savable (%s)', async (_, meta) => {
    apiMock.api.get.mockImplementation((path: string) =>
      path === '/api/v1/meta/protocols' ? meta() : table(path),
    );
    await renderDialog(base('vnc'));
    expect(screen.getByRole('spinbutton', { name: en.admin.templatesPage.port })).toHaveValue(5901);
    await save();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls.at(-1)?.[1].protocols).toEqual([{ name: 'vnc', port: 5901, default: true }]);
  });
});

describe('TemplatesPage edit round-trip', () => {
  beforeEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
  });
  afterEach(() => {
    apiMock.route('/api/v1/workspace-templates', []);
    apiMock.route('/api/v1/meta/protocols', []);
  });

  it('starts a new template without any protocol', async () => {
    apiMock.route('/api/v1/workspace-templates', []);
    signIn({ username: 'admin', role: 'admin' });
    renderAdmin();
    await userEvent.click(await screen.findByRole('link', { name: en.admin.templatesPage.new }));
    // The Connection step, still ahead.
    const connection = document.querySelector<HTMLElement>('[data-step="connection"]')!;
    expect(within(connection).getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();
    expect(connection.querySelector('input[type="number"]')).toBeNull();
  });

  it('carries the sidebar opt-in from the API projection into the editor', async () => {
    apiMock.route('/api/v1/workspace-templates', [
      {
        id: 't1',
        name: 'tpl1',
        displayName: 'Tpl 1',
        os: 'linux',
        image: 'img:1',
        protocols: [
          { name: 'kasmvnc', port: 6901, default: true, options: { showSidebar: 'true' } },
        ],
        createdAt: '2026-07-10T00:00:00Z',
      },
      {
        id: 't2',
        name: 'tpl2',
        displayName: 'Tpl 2',
        os: 'linux',
        image: 'img:1',
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
        createdAt: '2026-07-10T00:00:00Z',
      },
    ]);
    signIn({ username: 'admin', role: 'admin' });
    renderAdmin();
    const edits = () => screen.findAllByRole('link', { name: /^Edit / });
    await userEvent.click((await edits())[0]);
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }),
    );
    expect(
      await screen.findByRole('checkbox', {
        name: en.admin.templatesPage.protocolOptions.kasmvnc.showSidebar,
      }),
    ).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: en.app.cancel }));
    await userEvent.click((await edits())[1]);
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }),
    );
    // Absent option = off.
    expect(
      await screen.findByRole('checkbox', {
        name: en.admin.templatesPage.protocolOptions.kasmvnc.showSidebar,
      }),
    ).not.toBeChecked();
  });
});

describe('TemplatesPage config round-trip', () => {
  beforeEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
  });
  afterEach(() => {
    apiMock.route('/api/v1/workspace-templates', []);
    apiMock.route('/api/v1/meta/protocols', []);
  });

  it('carries the kasmvnc entry config from the API projection into the editor', async () => {
    apiMock.route('/api/v1/workspace-templates', [
      {
        id: 't1',
        name: 'tpl1',
        displayName: 'Tpl 1',
        os: 'linux',
        image: 'img:1',
        protocols: [
          { name: 'kasmvnc', port: 6901, default: true, config: 'logging:\n  level: info\n' },
        ],
        createdAt: '2026-07-10T00:00:00Z',
      },
    ]);
    signIn({ username: 'admin', role: 'admin' });
    renderAdmin();
    await userEvent.click(await screen.findByRole('link', { name: /^Edit / }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }),
    );
    await userEvent.click(await kasmvncYamlTab());
    const area = (await screen.findByPlaceholderText(/resolution/)) as HTMLTextAreaElement;
    expect(area.value).toContain('level: info');
  });
});

describe('TemplatesPage imageProfile round-trip', () => {
  beforeEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
  });
  afterEach(() => {
    apiMock.route('/api/v1/workspace-templates', []);
    apiMock.route('/api/v1/meta/protocols', []);
  });

  it('saves the stored imageProfile back untouched', async () => {
    const imageProfile = { user: 'kasm-admin', uid: 1500, gid: 1600 };
    apiMock.route('/api/v1/workspace-templates', [
      {
        id: 't1',
        name: 'tpl1',
        displayName: 'Tpl 1',
        os: 'linux',
        image: 'img:1',
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
        imageProfile,
        createdAt: '2026-07-10T00:00:00Z',
      },
    ]);
    signIn({ username: 'admin', role: 'admin' });
    renderAdmin();
    await userEvent.click(await screen.findByRole('link', { name: /^Edit / }));
    await userEvent.click(
      await screen.findByRole('button', { name: en.admin.templatesPage.tabAdvanced }),
    );
    expect(
      screen.getByRole('textbox', { name: en.admin.templatesPage.imageProfileUser }),
    ).toHaveValue('kasm-admin');
    // The fieldset gets the template's protocols resolved against the
    // served metadata: the placeholder is the served default user.
    expect(
      screen.getByRole('textbox', { name: en.admin.templatesPage.imageProfileUser }),
    ).toHaveAttribute('placeholder', 'kasm_user');
    await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabGeneral }));
    await touch();
    await save();
    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    const calls = apiMock.api.put.mock.calls as unknown as Array<[string, TemplateInput]>;
    expect(calls.at(-1)?.[1].imageProfile).toEqual(imageProfile);
  });
});

describe('TemplatesPage sidecars footprint badge', () => {
  const tpl = (name: string, sidecarOverhead?: Record<string, string>) => ({
    id: name,
    name,
    displayName: `Display ${name}`,
    os: 'linux',
    image: 'img:1',
    createdAt: '2026-07-10T00:00:00Z',
    sidecarOverhead,
  });
  afterEach(() => {
    apiMock.route('/api/v1/workspace-templates', []);
  });

  it('shows the server figure in the list, only where there is one', async () => {
    apiMock.route('/api/v1/workspace-templates', [
      tpl('both', { cpu: '150m', memory: '192Mi' }),
      // The server always sends both keys: a zero resource is left out.
      tpl('cpu-only', { cpu: '100m', memory: '0' }),
      tpl('memory-only', { cpu: '0', memory: '64Mi' }),
      tpl('none'),
      tpl('zero', { cpu: '0', memory: '0Mi' }),
      tpl('empty', {}),
    ]);
    signIn({
      username: 'admin',
      role: 'admin',
      preferences: { adminTemplatesView: 'list' },
    });
    renderWithProviders(<TemplatesPage />);

    const badge = await screen.findByText('always on: 150m · 192Mi');
    expect(badge).toHaveAttribute('title', en.admin.templatesPage.sidecarsFootprint);
    expect(badge.closest('tr')).toHaveTextContent('Display both');
    expect(screen.getByText('always on: 100m')).toBeInTheDocument();
    expect(screen.getByText('always on: 64Mi')).toBeInTheDocument();
    expect(screen.getAllByText(/^always on: /)).toHaveLength(3);
    expect(fr.admin.templatesPage.sidecarsFootprint).toBeTruthy();
  });
});

describe('TemplatesPage container pills', () => {
  const tpl = (name: string, workloadSpec?: unknown) => ({
    id: name,
    name,
    displayName: `Display ${name}`,
    os: 'linux',
    image: 'img:1',
    createdAt: '2026-07-10T00:00:00Z',
    workloadSpec,
  });
  const p = en.admin.templatesPage;
  const render = async (...tpls: ReturnType<typeof tpl>[]) => {
    apiMock.route('/api/v1/workspace-templates', tpls);
    signIn({ username: 'admin', role: 'admin' });
    renderWithProviders(<TemplatesPage />);
    await screen.findByText(`Display ${tpls[0].name}`);
  };
  afterEach(() => {
    apiMock.route('/api/v1/workspace-templates', []);
  });

  it('shows one pill per container, sidecars first, with the kind in the text', async () => {
    await render(
      tpl('t', {
        initContainers: [
          { name: 'seed', image: 'seed:1' },
          { name: 'watch', image: 'w:1', restartPolicy: 'Always' },
        ],
        sidecars: [
          { name: 'helper', image: 'h:1', resources: { limits: { cpu: '50m', memory: '32Mi' } } },
        ],
      }),
    );
    const list = screen.getByRole('list', { name: p.containersList });
    const pills = within(list).getAllByRole('listitem');
    expect(pills.map((li) => li.firstElementChild?.textContent)).toEqual([
      'helper',
      'seed',
      'watch',
    ]);
    expect(pills.map((li) => li.textContent)).toEqual([
      expect.stringContaining('helper'),
      expect.stringContaining('seed · init'),
      expect.stringContaining('watch · init ↻'),
    ]);
    // The title sits on the visible name, not on the listitem (which
    // would make it the accessible name and read twice).
    expect(pills[0]).not.toHaveAttribute('title');
    expect(pills[0]).toHaveClass('bg-tint');
    expect(pills[1]).toHaveClass('bg-soft');
    expect(pills[2]).toHaveClass('bg-line');
    expect(pills[0].firstElementChild).toHaveAttribute(
      'title',
      `${p.sidecarKindSidecar}\nh:1\ncpu 50m · memory 32Mi`,
    );
    expect(pills[1].firstElementChild).toHaveAttribute(
      'title',
      `${p.sidecarKindInit}\nseed:1\n${p.containerNoLimits}`,
    );
    expect(pills[2].textContent).toContain(p.sidecarKindInitRestartable);
    // Not tooltip-only: the details are also text for screen readers.
    expect(pills[0].textContent).toContain('h:1');
  });

  it('collapses beyond three into a +N pill listing the rest', async () => {
    await render(
      tpl('t', {
        sidecars: ['a', 'b', 'c', 'd', 'e'].map((n) => ({ name: n, image: `${n}:1` })),
      }),
    );
    const pills = within(screen.getByRole('list', { name: p.containersList })).getAllByRole(
      'listitem',
    );
    expect(pills).toHaveLength(4);
    expect(pills[3].firstElementChild?.textContent).toBe('+2');
    expect(pills[3].firstElementChild).toHaveAttribute(
      'title',
      `2 more containers\n\nd\n${p.sidecarKindSidecar}\nd:1\n\ne\n${p.sidecarKindSidecar}\ne:1`,
    );
    expect(pills[3].textContent).toContain('e, Sidecar, e:1');
  });

  const pillsOf = (name = p.containersList) =>
    within(screen.getByRole('list', { name })).getAllByRole('listitem');
  const sidecars = (n: number) => ({
    sidecars: ['a', 'b', 'c', 'd'].slice(0, n).map((x) => ({ name: x, image: `${x}:1` })),
  });

  it('shows exactly three containers without a +N pill', async () => {
    await render(tpl('t', sidecars(3)));
    expect(pillsOf()).toHaveLength(3);
    expect(screen.queryByText(/^\+\d/)).not.toBeInTheDocument();
  });

  it('uses the singular for exactly four containers', async () => {
    await render(tpl('t', sidecars(4)));
    const more = pillsOf()[3];
    expect(more.firstElementChild?.textContent).toBe('+1');
    expect(more.firstElementChild).toHaveAttribute(
      'title',
      expect.stringMatching(/^1 more container\n/),
    );
  });

  it('shows only the limit that is set, numbers included', async () => {
    await render(
      tpl('t', {
        sidecars: [
          { name: 'a', image: 'a:1', resources: { limits: { cpu: '50m' } } },
          { name: 'b', image: 'b:1', resources: { limits: { memory: '32Mi' } } },
          { name: 'c', image: 'c:1', resources: { limits: { cpu: 1 } } },
        ],
      }),
    );
    const titles = pillsOf().map((li) => li.firstElementChild?.getAttribute('title'));
    expect(titles).toEqual([
      `${p.sidecarKindSidecar}\na:1\ncpu 50m`,
      `${p.sidecarKindSidecar}\nb:1\nmemory 32Mi`,
      `${p.sidecarKindSidecar}\nc:1\ncpu 1`,
    ]);
  });

  it('keeps one pill per container when names are duplicated', async () => {
    await render(
      tpl('t', {
        sidecars: [
          { name: 'x', image: 'a:1' },
          { name: 'x', image: 'b:1' },
        ],
      }),
    );
    expect(pillsOf()).toHaveLength(2);
    expect(screen.getAllByText('x')).toHaveLength(2);
  });

  it('renders in French', async () => {
    await i18n.changeLanguage('fr');
    try {
      await render(tpl('t', { ...sidecars(4), initContainers: [{ name: 'seed', image: 's:1' }] }));
      const f = fr.admin.templatesPage;
      expect(screen.getByRole('list', { name: f.containersList })).toBeVisible();
      const pills = pillsOf(f.containersList);
      expect(pills[0].textContent).toContain(
        `, ${f.sidecarKindSidecar}, a:1, ${f.containerNoLimits}`,
      );
      expect(pills[3].firstElementChild?.textContent).toBe('+2');
      expect(pills[3].firstElementChild).toHaveAttribute(
        'title',
        expect.stringMatching(/^2 autres conteneurs\n/),
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('falls back on an unnamed container', async () => {
    await render(tpl('t', { sidecars: [{ image: 'x:1' }] }));
    expect(screen.getByText(p.sidecarUnnamed)).toBeInTheDocument();
  });

  it('shows no pills without containers or with a malformed workloadSpec', async () => {
    await render(
      tpl('none'),
      tpl('empty', { sidecars: [], initContainers: [] }),
      tpl('bad', { sidecars: 'nope', initContainers: [1, 'x'] }),
      tpl('badlist', { sidecars: { name: 'x' } }),
    );
    await screen.findByText('Display bad');
    expect(screen.queryByRole('list', { name: p.containersList })).not.toBeInTheDocument();
  });

  it('has the same keys in both locales', () => {
    const keys = (loc: typeof en) =>
      Object.keys(loc.admin.templatesPage)
        .filter((k) => k.startsWith('container') || k === 'sidecarsFootprintBadge')
        .sort();
    expect(keys(fr)).toEqual(keys(en));
    expect(keys(en)).toContain('containersMore_one');
  });
});

describe('TemplatesPage save warnings', () => {
  const stored = {
    id: 't1',
    name: 'tpl1',
    displayName: 'Tpl 1',
    os: 'linux',
    image: 'img:1',
    protocols: [{ name: 'vnc', port: 5901, default: true }],
    createdAt: '2026-07-10T00:00:00Z',
  };
  beforeEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
    apiMock.route('/api/v1/workspace-templates', [stored]);
  });
  afterEach(() => {
    apiMock.route('/api/v1/workspace-templates', []);
    apiMock.route('/api/v1/meta/protocols', []);
  });
  const save = async () => {
    signIn({ username: 'admin', role: 'admin' });
    renderAdmin();
    await userEvent.click(await screen.findByRole('link', { name: /^Edit / }));
    await screen.findByRole('button', { name: en.app.save });
    await touch();
    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
  };

  it('shows the warnings the server returned, until dismissed', async () => {
    const warning = 'workload containers without both resources.limits.cpu and .memory: proxy';
    apiMock.api.put.mockResolvedValueOnce({ data: stored, warnings: [warning] } as never);
    await save();
    // By its words: the editor being left has a status of its own.
    const title = await screen.findByText(en.admin.templatesPage.savedWithWarnings);
    expect(title.closest('[role="status"]')).toHaveTextContent(warning);
    // Back on the list: the save went through.
    expect(screen.queryByRole('button', { name: en.app.save })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en.app.close }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows nothing after a save without warnings', async () => {
    const before = apiMock.api.put.mock.calls.length;
    await save();
    await waitFor(() => expect(apiMock.api.put.mock.calls.length).toBe(before + 1));
    await waitFor(() => expect(screen.queryByRole('button', { name: en.app.save })).toBeNull());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('has the key in both locales', () => {
    for (const loc of [en, fr]) {
      expect(loc.admin.templatesPage.savedWithWarnings).toBeTruthy();
      expect(loc.governance.sidecarsCap).toBeTruthy();
    }
  });
});

describe('TemplatesPage list', () => {
  const tpl = (name: string, extra: object = {}) => ({
    id: name,
    name,
    displayName: `Display ${name}`,
    os: 'linux',
    image: `img/${name}:1`,
    protocols: [{ name: 'vnc', port: 5901, default: true }],
    createdAt: '2026-07-10T00:00:00Z',
    ...extra,
  });
  const p = en.admin.templatesPage;
  const render = async (view: 'cards' | 'list', ...tpls: ReturnType<typeof tpl>[]) => {
    apiMock.route('/api/v1/workspace-templates', tpls);
    signIn({ username: 'admin', role: 'admin', preferences: { adminTemplatesView: view } });
    renderWithProviders(<TemplatesPage />);
    await screen.findByText((tpls[0] as { displayName: string }).displayName);
  };
  beforeEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
  });
  afterEach(() => {
    apiMock.route('/api/v1/workspace-templates', []);
    apiMock.route('/api/v1/meta/protocols', []);
    useToastStore.setState(useToastStore.getInitialState());
  });

  it('shows one row per template, with its size, files and access', async () => {
    await render(
      'list',
      tpl('a', {
        requests: { cpu: '2', memory: '4Gi' },
        homeVolume: { enabled: false },
        allowedGroups: ['dev', 'support'],
      }),
      tpl('b'),
    );
    const [, a, b] = screen.getAllByRole('row');
    expect(a).toHaveTextContent('2 vCPU, 4 Gi');
    expect(a).toHaveTextContent(p.homeWiped);
    expect(a).toHaveTextContent('dev, support');
    expect(a).toHaveTextContent(p.scheduleManual);
    expect(b).toHaveTextContent('10 Gi of files');
    expect(b).toHaveTextContent(en.governance.everyone);
    expect(within(a as HTMLElement).getByTitle('img/a:1')).toBeInTheDocument();
  });

  it('keeps the cards light: access only when restricted, no footprint, a quiet delete', async () => {
    const sidecarOverhead = { cpu: '100m', memory: '64Mi' };
    await render('cards', tpl('a', { allowedGroups: ['dev'] }), tpl('b', { sidecarOverhead }));
    const [a, b] = screen.getAllByRole('listitem');
    expect(a).toHaveTextContent(`${p.access}dev`);
    expect(b).not.toHaveTextContent(p.access);
    expect(b).not.toHaveTextContent(en.governance.everyone);
    expect(b).not.toHaveTextContent('always on');
    expect(screen.getByRole('button', { name: 'Delete Display a' })).toHaveClass('text-muted');
  });

  it('saves the view choice apart from the portal one', async () => {
    apiMock.api.patch.mockImplementation(async (_path, input) => ({
      data: { ...useAuthStore.getState().user, ...(input as object) },
    }));
    await render('cards', tpl('a'));
    expect(screen.queryByRole('table')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en.portal.view.list }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMock.api.patch).toHaveBeenCalledWith(
        '/api/v1/me',
        { preferences: { adminTemplatesView: 'list' } },
        expect.anything(),
      ),
    );
  });

  it('filters by name, accents aside', async () => {
    await render('cards', tpl('a', { displayName: 'Été' }), tpl('b'));
    const search = screen.getByRole('searchbox', { name: p.search });
    await userEvent.type(search, 'ete');
    expect(screen.queryByText('Display b')).toBeNull();
    await userEvent.type(search, 'zzz');
    expect(screen.getByRole('status')).toHaveTextContent(p.noMatch);
  });

  it('marks experimental protocols as served, with one legend', async () => {
    await render(
      'cards',
      tpl('a', { protocols: [{ name: 'kasmvnc', port: 6901, default: true }] }),
    );
    expect(await screen.findByText(p.experimentalLegend)).toBeInTheDocument();
    expect(screen.getByText(p.experimental)).toHaveClass('sr-only');
  });

  it('shows no legend without an experimental protocol', async () => {
    await render('cards', tpl('a'));
    expect(screen.queryByText(p.experimentalLegend)).toBeNull();
  });

  it('deletes after a confirmation naming the template, and keeps it open on failure', async () => {
    apiMock.api.delete.mockRejectedValueOnce(new Error('in use'));
    await render('cards', tpl('a'));
    await userEvent.click(screen.getByRole('button', { name: 'Delete Display a' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete template “Display a”?' });
    expect(apiMock.api.delete).not.toHaveBeenCalled();
    const confirm = within(dialog).getByRole('button', { name: en.app.delete });
    await userEvent.click(confirm);
    await waitFor(() => expect(useToastStore.getState().toast?.message).toBe('in use'));
    expect(dialog).toBeInTheDocument();
    await userEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(apiMock.api.delete).toHaveBeenLastCalledWith('/api/v1/workspace-templates/a');
  });
});

describe('kasmvnc config i18n', () => {
  it('has the keys in both locales', () => {
    for (const loc of [en, fr]) {
      const p = loc.admin.templatesPage;
      expect(p.kasmvncConfig).toBeTruthy();
      expect(p.kasmvncConfigHint).toBeTruthy();
      expect(p.kasmvncConfigDocLink).toBeTruthy();
      expect(p.kasmvncConfigPlaceholder).toBeTruthy();
      expect(p.kasmvncConfigMustBeMapping).toBeTruthy();
      expect(p.protocolOptions.kasmvnc.showSidebar).toBeTruthy();
      // No protocol is synthesized any more: the hint may not promise one.
      expect(p.noProtocolsYet).toBeTruthy();
      expect(p.noProtocolsYet).not.toMatch(/OS/);
      // The server admits vnc on windows: the warning may not claim a refusal.
      expect(p.protocolsOsMismatch).toBeTruthy();
      expect(p.protocolsOsMismatch).not.toMatch(/admission/);
    }
  });
});
