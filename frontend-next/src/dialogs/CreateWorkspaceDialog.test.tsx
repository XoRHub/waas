// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { servedProtocol } from '@/test/protocolMeta';
import { t } from 'i18next';
import { displayMemory } from '@/lib/quantity';
import { CreateWorkspaceDialog } from './CreateWorkspaceDialog';

const apiMock = createApiMock({
  '/api/v1/workspace-templates': [
    {
      name: 'xfce',
      displayName: 'XFCE Desktop',
      description: 'Full XFCE desktop, VNC + RDP + SSH.',
      os: 'linux',
      allowedOverrides: ['resources'],
      protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
    },
    // Catalog approves xfce only: "blocked" must not be offered.
    { name: 'blocked', displayName: 'No image', os: 'linux' },
  ],
  '/api/v1/catalog': [{ name: 'xfce-img', templates: ['xfce'] }],
  '/api/v1/me/quota': {
    policy: 'default',
    perWorkspace: { cpu: '2', memory: '4Gi' },
    defaults: { cpu: '1', memory: '2Gi' },
  },
  '/api/v1/meta/protocols': [servedProtocol('kasmvnc')],
  '/api/v1/volumes': [],
  '/api/v1/workspaces': [],
});
// The namespace preview carries query parameters: prefix-match it.
const tableGet = apiMock.api.get.getMockImplementation()!;
apiMock.api.get.mockImplementation((path: string) => {
  if (path.startsWith('/api/v1/workspaces/namespace-preview')) {
    return Promise.resolve({ data: { namespace: 'waas-marc' } });
  }
  return tableGet(path);
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

describe('CreateWorkspaceDialog', () => {
  beforeEach(() => {
    apiMock.api.post.mockClear();
  });

  it('a template without catalog image is not offered', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    expect(await screen.findByRole('option', { name: /XFCE Desktop/ })).toBeEnabled();
    expect(screen.queryByRole('option', { name: /No image/ })).toBeNull();
    expect(screen.queryByText(/contact your administrator/)).toBeNull();
  });

  it('says so when no template is available', async () => {
    apiMock.route('/api/v1/catalog', []);
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      expect(await screen.findByText(/contact your administrator/)).toBeInTheDocument();
    } finally {
      apiMock.route('/api/v1/catalog', [{ name: 'xfce-img', templates: ['xfce'] }]);
    }
  });

  it('takes the fixed (tall) frame only once a template brings sections', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
    const frame = () => screen.getByRole('heading', { name: 'New workspace' }).parentElement!;
    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await screen.findByRole('option', { name: /XFCE Desktop/ });
    expect(frame().className).not.toContain('h-[80vh]');

    await userEvent.click(screen.getByRole('option', { name: /XFCE Desktop/ }));
    await screen.findByRole('navigation', { name: 'Sections' });
    expect(frame().className).toContain('h-[80vh]');
  });

  it('a template with a description gets the "?" tooltip affordance on its card', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await screen.findByRole('option', { name: /XFCE Desktop/ });
    const hint = screen.getByText('?');
    expect(hint).toHaveAttribute('title', 'Full XFCE desktop, VNC + RDP + SSH.');
    // Exactly one "?" in the list.
    expect(screen.getAllByText('?')).toHaveLength(1);
  });

  it('submits the template with sized resources when the right is granted', async () => {
    signIn({ username: 'marc' });
    const onClose = vi.fn();
    renderWithProviders(<CreateWorkspaceDialog onClose={onClose} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const [path, input] = apiMock.api.post.mock.calls[0] as unknown as [
      string,
      { templateRef: string; resources?: { cpu: string; memory: string }; overrides?: unknown },
    ];
    expect(path).toBe('/api/v1/workspaces');
    expect(input.templateRef).toBe('xfce');
    // Policy defaults (1 vCPU / 2Gi) seed the sliders; the payload
    // carries them because the template grants the resources right.
    expect(input.resources).toEqual({ cpu: '1', memory: '2Gi' });
    // No protocol/env/schedule touched: no overrides block at all.
    expect(input.overrides).toBeUndefined();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  // A sizing override sets requests = limits: resending the template's own
  // sizing would lower its limits.
  describe('a template with its own sizing', () => {
    const open = async (sizing: object, quota: object = {}, image: object = {}) => {
      const paths = ['/api/v1/workspace-templates', '/api/v1/me/quota', '/api/v1/catalog'];
      const restore = await Promise.all(paths.map((p) => apiMock.api.get(p)));
      apiMock.route(paths[0], [
        {
          name: 'xfce',
          displayName: 'XFCE Desktop',
          os: 'linux',
          allowedOverrides: ['resources'],
          protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
          ...sizing,
        },
      ]);
      apiMock.route(paths[1], {
        policy: 'default',
        defaults: { cpu: '1', memory: '2Gi' },
        ...quota,
      });
      apiMock.route(paths[2], [{ name: 'xfce-img', templates: ['xfce'], ...image }]);
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      return {
        sliders: async () => {
          await userEvent.click(screen.getByRole('button', { name: 'Resources' }));
          return screen.findAllByRole('slider');
        },
        create: async () => {
          fireEvent.submit(screen.getByRole('button', { name: 'Create' }).closest('form')!);
          await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
          return (apiMock.api.post.mock.calls[0] as unknown as [string, { resources?: object }])[1]
            .resources;
        },
        restore: () => paths.forEach((p, i) => apiMock.route(p, restore[i].data)),
      };
    };
    const sized = {
      requests: { cpu: '500m', memory: '1Gi' },
      limits: { cpu: '2', memory: '4Gi' },
    };
    const tiny = { limits: { cpu: '100m', memory: '256Mi' } };
    const gi = 1024 ** 3;

    it.each([
      ['its limits', sized, 2000, 4 * gi],
      ['limits under the slider floor', tiny, 100, gi / 4],
    ])('shows %s and sends nothing untouched', async (_what, sizing, cpu, memory) => {
      const form = await open(sizing);
      try {
        const [cpuSlider, memorySlider] = await form.sliders();
        expect(cpuSlider).toHaveValue(String(cpu));
        expect(memorySlider).toHaveValue(String(memory));
        expect(await form.create()).toBeUndefined();
      } finally {
        form.restore();
      }
    });

    const requests = { requests: { cpu: '2', memory: '4Gi' } };
    it.each([
      [
        'the remaining quota',
        sized,
        { limits: { cpu: '3' }, used: { cpu: '2' } },
        {},
        { cpu: '1', memory: '2Gi' },
      ],
      [
        'the policy cap',
        sized,
        { perWorkspace: { memory: '1Gi' } },
        {},
        { cpu: '1', memory: '1Gi' },
      ],
      ['the image max', sized, {}, { max: { cpu: '1' } }, { cpu: '1', memory: '2Gi' }],
      ['the image min', sized, {}, { min: { cpu: '3' } }, { cpu: '3', memory: '2Gi' }],
      ['requests only, policy defaults', requests, {}, {}, { cpu: '1', memory: '2Gi' }],
      ['requests only', requests, { defaults: {} }, {}, { cpu: '2', memory: '4Gi' }],
      ['one limit only', { limits: { memory: '4Gi' } }, {}, {}, { cpu: '1', memory: '2Gi' }],
    ])('sends a sizing as usual with %s', async (_what, sizing, quota, image, sent) => {
      const form = await open(sizing, quota, image);
      try {
        expect(await form.create()).toEqual(sent);
      } finally {
        form.restore();
      }
    });

    it.each([
      ['both fit', sized, {}, 0, 1500, { cpu: '1500m', memory: '2Gi' }],
      [
        'the other is over its cap',
        sized,
        { perWorkspace: { memory: '1Gi' } },
        0,
        1500,
        { cpu: '1500m', memory: '1Gi' },
      ],
      ['under the floor', tiny, { defaults: {} }, 1, gi, { cpu: '250m', memory: '1Gi' }],
    ])('sends both once a slider moved: %s', async (_what, sizing, quota, index, value, sent) => {
      const form = await open(sizing, quota);
      try {
        const sliders = await form.sliders();
        fireEvent.change(sliders[index], { target: { value: String(value) } });
        expect(await form.create()).toEqual(sent);
      } finally {
        form.restore();
      }
    });

    it('shows the template sizing without the override right', async () => {
      const form = await open(
        { ...sized, allowedOverrides: [] },
        { perWorkspace: { memory: '1Gi' } },
      );
      try {
        const text = t('portal.fixedSizing', { cpu: '2', memory: displayMemory(4 * gi) });
        expect(screen.getByText(text)).toBeInTheDocument();
        expect(await form.create()).toBeUndefined();
      } finally {
        form.restore();
      }
    });
  });

  it('posts an off-step default as is, not snapped to the slider step', async () => {
    const quota = await apiMock.api.get('/api/v1/me/quota');
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      defaults: { cpu: '350m', memory: '556Mi' },
    });
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      // jsdom does not snap a range value to its step like browsers do, and would
      // block a click on the submit button.
      fireEvent.submit(screen.getByRole('button', { name: 'Create' }).closest('form')!);

      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      expect(apiMock.api.post.mock.calls[0]).toMatchObject([
        '/api/v1/workspaces',
        { resources: { cpu: '350m', memory: '556Mi' } },
      ]);
    } finally {
      apiMock.route('/api/v1/me/quota', quota.data);
    }
  });

  it('says a resource without aggregate cap is unlimited, not that none is left', async () => {
    const quota = await apiMock.api.get('/api/v1/me/quota');
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      limits: { memory: '8Gi' },
      used: { memory: '2Gi' },
    });
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Resources' }));
      expect(await screen.findByText('Remaining quota: unlimited CPU / 6 Gi')).toBeInTheDocument();
    } finally {
      apiMock.route('/api/v1/me/quota', quota.data);
    }
  });

  // A retained volume lives in one namespace: chosen under a template,
  // it must not follow to a template that resolves to another one, where
  // the selector no longer shows it. Only a resolved namespace can tell:
  // with the preview failed the choice goes as made, for the server to
  // judge.
  it.each([
    ['drops', 'changes namespace', 'waas-team', undefined],
    ['keeps', 'has no namespace preview', null, 'home-old'],
  ])('%s the chosen retained volume when the template %s', async (_verb, _when, kde, sent) => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    const template = (name: string, displayName: string) => ({
      name,
      displayName,
      os: 'linux',
      protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
    });
    apiMock.route('/api/v1/workspace-templates', [
      template('xfce', 'XFCE Desktop'),
      template('kde', 'KDE Desktop'),
    ]);
    apiMock.route('/api/v1/catalog', [{ name: 'img', templates: ['xfce', 'kde'] }]);
    apiMock.route('/api/v1/volumes', [{ name: 'home-old', namespace: 'waas-marc', size: '5Gi' }]);
    apiMock.api.get.mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/workspaces/namespace-preview')) {
        if (!path.includes('template=kde'))
          return Promise.resolve({ data: { namespace: 'waas-marc' } });
        return kde
          ? Promise.resolve({ data: { namespace: kde } })
          : Promise.reject(new Error('down'));
      }
      return tableGet(path);
    });
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      const offered = await screen.findByRole('option', { name: /home-old/ });
      await userEvent.selectOptions(offered.closest('select')!, 'home-old');

      await userEvent.click(screen.getByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /KDE Desktop/ }));
      await waitFor(() => expect(screen.queryByText('waas-marc')).toBeNull());
      if (kde) expect(screen.getByText(kde)).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: /home-old/ })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      const [, input] = apiMock.api.post.mock.calls[0] as unknown as [
        string,
        { templateRef: string; homeVolumeName?: string },
      ];
      expect(input.templateRef).toBe('kde');
      expect(input.homeVolumeName).toBe(sent);
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
      apiMock.route('/api/v1/catalog', [{ name: 'xfce-img', templates: ['xfce'] }]);
      apiMock.route('/api/v1/volumes', []);
    }
  });

  // Reuse, from the volumes page: chosen before the template is.
  it.each([
    ['its own namespace', 'waas-marc', 'home-old'],
    // Same name, other namespace: another volume.
    ['another namespace', 'waas-team', undefined],
  ])('starts from the volume to reuse only in %s', async (_where, namespace, sent) => {
    const reuse = { name: 'home-old', namespace: 'waas-marc', size: '5Gi', ownerId: 'u1' };
    apiMock.route('/api/v1/volumes', [reuse, { ...reuse, namespace: 'waas-team' }]);
    apiMock.api.get.mockImplementation((path: string) =>
      path.startsWith('/api/v1/workspaces/namespace-preview')
        ? Promise.resolve({ data: { namespace } })
        : tableGet(path),
    );
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog reuse={reuse} onClose={() => {}} />);
      expect(screen.getByText(/will start with the files of volume home-old/)).toBeInTheDocument();
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      const select = (await screen.findByRole('option', { name: /home-old/ })).closest('select');
      expect(select).toHaveValue(sent ?? '');
      expect(screen.queryAllByText(/home-old cannot be used/)).toHaveLength(sent ? 0 : 1);

      await userEvent.click(screen.getByRole('button', { name: 'Create' }));
      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      expect(apiMock.api.post.mock.calls[0][1]).toMatchObject({ templateRef: 'xfce' });
      expect(apiMock.api.post.mock.calls[0][1]).toHaveProperty('homeVolumeName', sent);
    } finally {
      apiMock.route('/api/v1/volumes', []);
    }
  });

  // Sent before the preview answers, the volume could reach another namespace.
  it('holds Create while the namespace of the volume to reuse is unknown', async () => {
    const reuse = { name: 'home-old', namespace: 'waas-marc', size: '5Gi', ownerId: 'u1' };
    const answers: (() => void)[] = [];
    apiMock.api.get.mockImplementation((path: string) =>
      path.startsWith('/api/v1/workspaces/namespace-preview')
        ? new Promise((resolve) =>
            answers.push(() => resolve({ data: { namespace: 'waas-marc' } })),
          )
        : tableGet(path),
    );
    signIn({ username: 'marc' });
    renderWithProviders(<CreateWorkspaceDialog reuse={reuse} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
    const createButton = screen.getByRole('button', { name: 'Create' });
    expect(createButton).toBeDisabled();
    answers.at(-1)!();
    await waitFor(() => expect(createButton).toBeEnabled());

    // A new name asks again: the previous answer does not count.
    await userEvent.type(screen.getByLabelText(/Display name/), 'x');
    expect(createButton).toBeDisabled();
    answers.at(-1)!();
    await waitFor(() => expect(createButton).toBeEnabled());
  });

  // The overhead is the template's own (waas-agent, its sidecars):
  // the server computes it, the dialog only subtracts it.
  it.each([
    // 3 cap - 1 used - 0.5 waas-agent: the desktop can take 1.5 vCPU.
    ['the waas-agent', { cpu: '500m', memory: '128Mi' }, '1500'],
    // ... - 0.5 waas-agent - 0.25 template sidecar.
    ['a template with sidecars', { cpu: '750m', memory: '192Mi' }, '1250'],
    ['a template running nothing along', undefined, '2000'],
  ])('keeps room for %s in the aggregate slider cap', async (_what, sidecarOverhead, max) => {
    const templates = [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides: ['resources'],
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
        sidecarOverhead,
      },
    ];
    const quota = {
      policy: 'default',
      perWorkspace: { cpu: '4', memory: '4Gi' },
      limits: { cpu: '3' },
      used: { cpu: '1' },
    };
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    apiMock.route('/api/v1/workspace-templates', templates);
    apiMock.route('/api/v1/me/quota', quota);
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Resources' }));
      const [cpuSlider] = await screen.findAllByRole('slider');
      expect(cpuSlider).toHaveAttribute('max', max);
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
      apiMock.route('/api/v1/me/quota', {
        policy: 'default',
        perWorkspace: { cpu: '2', memory: '4Gi' },
        defaults: { cpu: '1', memory: '2Gi' },
      });
    }
  });

  // The template's owner skips its lists (allowedOverrides, userParams),
  // like an admin; a plain user gets the delegated names with the right.
  it.each([
    ['its owner', 'marc', [], 'Raw keyboard'],
    ['a user with the right', 'zoe', ['protocolParams'], undefined],
    ['a user without the right', 'zoe', [], null],
  ])('offers the template settings to %s', async (_who, owner, allowedOverrides, extra) => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    const meta = await apiMock.api.get('/api/v1/meta/protocols');
    const setting = (name: string) => ({ name, kind: 'int', tier: 'ui', category: 'display' });
    apiMock.route('/api/v1/meta/protocols', [
      {
        name: 'kasmvnc',
        params: [],
        settings: [setting('encoding.max_frame_rate'), setting('keyboard.raw_keyboard')],
      },
    ]);
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides,
        overridesOwner: owner,
        protocols: [
          {
            name: 'kasmvnc',
            port: 6901,
            default: true,
            resolvedUserParams: ['encoding.max_frame_rate'],
            config: 'keyboard:\n  raw_keyboard: 30\n',
          },
        ],
      },
    ]);
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      if (extra === null) {
        expect(screen.queryByLabelText(/Max frames per second/)).toBeNull();
        return;
      }
      const fps = await screen.findByLabelText(/Max frames per second/);
      // Unset in the template: said so. Set: shown as the value in force.
      expect(fps).toHaveAttribute('placeholder', 'Image default');
      expect(screen.queryByRole('option', { name: '(default: 30)' }) !== null).toBe(
        extra !== undefined,
      );
      await userEvent.type(fps, '30');
      expect(screen.queryByLabelText(/Raw keyboard/) !== null).toBe(extra !== undefined);
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      const [, input] = apiMock.api.post.mock.calls[0] as unknown as [
        string,
        { overrides?: unknown },
      ];
      expect(input.overrides).toEqual({ protocolSettings: { 'encoding.max_frame_rate': '30' } });
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
      apiMock.route('/api/v1/meta/protocols', meta.data);
    }
  });

  it('the metadata tab is gated on the right and lands in the overrides', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
    // 'resources' only: a Resources entry exists but no Metadata one.
    expect(screen.getByRole('button', { name: 'Resources' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Metadata' })).toBeNull();

    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides: ['metadata'],
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      },
    ]);
    cleanup();
    renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));

    // metadata only: Metadata is the single override entry.
    await userEvent.click(screen.getByRole('button', { name: 'Metadata' }));
    await userEvent.click(screen.getByRole('button', { name: '+ Add label' }));
    await userEvent.type(screen.getByPlaceholderText('key'), 'team');
    await userEvent.type(screen.getByPlaceholderText('value'), 'blue');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const [, input] = apiMock.api.post.mock.calls[0] as unknown as [
      string,
      { resources?: unknown; overrides?: { labels?: Record<string, string> } },
    ];
    // No resources right: the sizing is left to the template.
    expect(input.resources).toBeUndefined();
    expect(input.overrides).toEqual({ labels: { team: 'blue' } });
  });

  it('drops the label rows of the previous template on a template change', async () => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    const template = (name: string, displayName: string) => ({
      name,
      displayName,
      os: 'linux',
      allowedOverrides: ['metadata'],
    });
    apiMock.route('/api/v1/workspace-templates', [
      template('xfce', 'XFCE Desktop'),
      template('kde', 'KDE Desktop'),
    ]);
    apiMock.route('/api/v1/catalog', [{ name: 'img', templates: ['xfce', 'kde'] }]);
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Metadata' }));
      await userEvent.click(screen.getByRole('button', { name: '+ Add label' }));
      await userEvent.type(screen.getByPlaceholderText('key'), 'team');

      await userEvent.click(screen.getByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /KDE Desktop/ }));
      expect(screen.queryByDisplayValue('team')).toBeNull();
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
      apiMock.route('/api/v1/catalog', [{ name: 'xfce-img', templates: ['xfce'] }]);
    }
  });

  it('sends env overrides with names trimmed and blank rows dropped', async () => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides: ['env'],
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      },
    ]);
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: /Add variable/ }));
      await userEvent.click(screen.getByRole('button', { name: /Add variable/ }));
      await userEvent.type(screen.getAllByRole('textbox', { name: 'NAME' })[0], '  A ');
      await userEvent.type(screen.getAllByRole('textbox', { name: 'value' })[0], '1');
      await userEvent.type(screen.getAllByRole('textbox', { name: 'value' })[1], 'orphan');
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      expect(apiMock.api.post.mock.calls[0]).toMatchObject([
        '/api/v1/workspaces',
        { overrides: { env: [{ name: 'A', value: '1' }] } },
      ]);
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
    }
  });

  it('writes the chosen protocol and its params to the profile after creation', async () => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    const meta = await apiMock.api.get('/api/v1/meta/protocols');
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        protocols: [
          { name: 'kasmvnc', port: 6901, default: true },
          { name: 'vnc', port: 5901 },
        ],
      },
    ]);
    apiMock.route('/api/v1/meta/protocols', [
      {
        name: 'vnc',
        params: [
          {
            name: 'color-depth',
            protocols: ['vnc'],
            kind: 'int',
            tier: 'ui',
            category: 'display',
            live: false,
            description: '',
          },
        ],
      },
    ]);
    apiMock.api.post.mockResolvedValueOnce({ data: { id: 'w9' } });
    apiMock.api.patch.mockClear();
    try {
      const kept = { protocol: 'vnc' };
      signIn({
        username: 'marc',
        role: 'admin',
        preferences: { workspaceSettings: { old: kept } },
      });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      await userEvent.click(screen.getByRole('button', { name: /^vnc/ }));
      await userEvent.click(screen.getByRole('radio'));
      await userEvent.type(await screen.findByRole('spinbutton'), '16');
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
      expect(apiMock.api.patch.mock.calls[0]).toEqual([
        '/api/v1/me',
        {
          preferences: {
            workspaceSettings: {
              old: kept,
              w9: {
                protocol: 'vnc',
                params: { 'color-depth': '16' },
                paramsByProtocol: { vnc: { 'color-depth': '16' } },
              },
            },
          },
        },
        expect.any(AbortSignal),
      ]);
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
      apiMock.route('/api/v1/meta/protocols', meta.data);
    }
  });

  it('lists one grouped navigation: sections the policy forbids are absent, their group with them', async () => {
    const restoreTemplates = await apiMock.api.get('/api/v1/workspace-templates');
    const quota = {
      policy: 'default',
      perWorkspace: { cpu: '2', memory: '4Gi' },
      defaults: { cpu: '1', memory: '2Gi' },
    };
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides: ['resources', 'env', 'metadata', 'schedule'],
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      },
    ]);
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));

      const entries = () =>
        within(screen.getByRole('navigation', { name: 'Sections' }))
          .getAllByRole('button')
          .map((button) => button.textContent);
      // The template delegates everything and the policy restricts
      // nothing: one level, Connection first.
      expect(entries()).toEqual(['Connection', 'Resources', 'Schedule', 'Environment', 'Metadata']);
      const nav = screen.getByRole('navigation', { name: 'Sections' });
      expect(within(nav).getByText('Compute')).toBeInTheDocument();
      expect(within(nav).getByText('Containers')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Connection' })).toHaveAttribute(
        'aria-current',
        'true',
      );

      // The policy narrows the template's list down to env: the other
      // entries are ABSENT (never greyed: nothing is stored yet at
      // creation), and the emptied Compute group goes with them.
      cleanup();
      apiMock.route('/api/v1/me/quota', { ...quota, allowedOverrides: ['env'] });
      renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
      await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
      await waitFor(() => expect(entries()).toEqual(['Connection', 'Environment']));
      expect(
        within(screen.getByRole('navigation', { name: 'Sections' })).queryByText('Compute'),
      ).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: /Add variable/ }));
      expect(screen.getByRole('textbox', { name: 'NAME' })).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'value' })).toBeInTheDocument();
    } finally {
      apiMock.route('/api/v1/workspace-templates', restoreTemplates.data);
      apiMock.route('/api/v1/me/quota', quota);
    }
  });

  it('shows the template config read-only on the kasmvnc tab only', async () => {
    // kasmvnc+vnc never coexist on a real template (exclusive): this pair
    // only contrasts the native-config viewer with a guacd one.
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        protocols: [
          { name: 'kasmvnc', port: 6901, default: true, config: 'x: 1\n' },
          { name: 'vnc', port: 5901 },
        ],
      },
    ]);
    signIn({ username: 'marc' });
    renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Connection' }));

    expect(screen.getByText(/x: 1/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^vnc/ }));
    expect(screen.queryByText(/KasmVNC configuration/)).toBeNull();
  });
});

describe('running workspace limit', () => {
  const baseQuota = {
    policy: 'default',
    perWorkspace: { cpu: '2', memory: '4Gi' },
    defaults: { cpu: '1', memory: '2Gi' },
  };

  beforeEach(() => {
    apiMock.api.post.mockClear();
    apiMock.route('/api/v1/me/quota', {
      ...baseQuota,
      maxRunningWorkspaces: 1,
      runningWorkspaces: 1,
    });
    apiMock.route('/api/v1/workspaces', [
      { id: 'w-busy', name: 'busy', displayName: 'Busy', phase: 'Running', paused: false },
    ]);
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides: ['resources'],
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      },
    ]);
  });

  afterEach(() => {
    apiMock.route('/api/v1/me/quota', baseQuota);
    apiMock.route('/api/v1/workspaces', []);
    cleanup();
  });

  const openAndSubmit = async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<CreateWorkspaceDialog onClose={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Template' }));
    await userEvent.click(await screen.findByRole('option', { name: /XFCE Desktop/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
  };

  it('detours through the choice dialog instead of submitting', async () => {
    await openAndSubmit();

    expect(await screen.findByText('Running workspace limit reached')).toBeInTheDocument();
    expect(apiMock.api.post).not.toHaveBeenCalled();

    // Default choice: create paused — the payload says so.
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const [path, input] = apiMock.api.post.mock.calls[0] as unknown as [
      string,
      { templateRef: string; paused?: boolean },
    ];
    expect(path).toBe('/api/v1/workspaces');
    expect(input.paused).toBe(true);
  });

  it('pause-first confirms a pending home deletion first', async () => {
    apiMock.route('/api/v1/workspaces', [
      { id: 'w-busy', name: 'busy', phase: 'Running', paused: false, homeDeletionPending: true },
    ]);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await openAndSubmit();

    await screen.findByText('Running workspace limit reached');
    await userEvent.click(screen.getByRole('radio', { name: /Pause another workspace first/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('PERMANENTLY DELETED'));
    expect(apiMock.api.post).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('pause-first waits for the sibling to be paused, then creates running', async () => {
    await openAndSubmit();

    await screen.findByText('Running workspace limit reached');
    await userEvent.click(screen.getByRole('radio', { name: /Pause another workspace first/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    // Still running: it holds its slot, the creation would be refused.
    expect(await screen.findByRole('button', { name: 'Pausing…' })).toBeDisabled();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(apiMock.api.post).toHaveBeenCalledTimes(1);

    apiMock.route('/api/v1/workspaces', [
      { id: 'w-busy', name: 'busy', displayName: 'Busy', phase: 'Paused', paused: true },
    ]);
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalledTimes(2), { timeout: 4000 });
    expect(apiMock.api.post.mock.calls[0][0]).toBe('/api/v1/workspaces/w-busy/pause');
    const [path, input] = apiMock.api.post.mock.calls[1] as unknown as [
      string,
      { templateRef: string; paused?: boolean },
    ];
    expect(path).toBe('/api/v1/workspaces');
    expect(input.paused).toBeUndefined();
  });
});
