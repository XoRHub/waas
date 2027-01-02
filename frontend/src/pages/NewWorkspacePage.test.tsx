// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { address, browserBack, browserForward, portalTab, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import {
  action,
  create,
  goTo,
  keepsItsSteps,
  noStepButton,
  pick,
  step,
  stepButton,
  stepStates,
  submit,
} from '@/test/steps';
import { createApiMock } from '@/test/apiMock';
import { servedProtocol } from '@/test/protocolMeta';
import { t } from 'i18next';
import { displayCpu, displayMemory } from '@/lib/quantity';
import { NewWorkspacePage } from './NewWorkspacePage';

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
const get = (path: string) =>
  path.startsWith('/api/v1/workspaces/namespace-preview')
    ? Promise.resolve({ data: { namespace: 'waas-marc' } })
    : tableGet(path);
apiMock.api.get.mockImplementation(get);
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} })); // jsdom has no EventSource

const openPage = (search = '') =>
  renderPage('/workspaces/new', <NewWorkspacePage />, `/workspaces/new${search}`);
describe('NewWorkspacePage', () => {
  beforeEach(() => {
    apiMock.api.post.mockClear();
    apiMock.api.get.mockImplementation(get);
  });

  it('a template without catalog image is not offered', async () => {
    signIn({ username: 'marc' });
    openPage();

    expect(await screen.findByRole('radio', { name: /XFCE Desktop/ })).toBeEnabled();
    expect(screen.queryByRole('radio', { name: /No image/ })).toBeNull();
    expect(screen.queryByText(/contact your administrator/)).toBeNull();
  });

  it('says so when no template is available', async () => {
    apiMock.route('/api/v1/catalog', []);
    try {
      signIn({ username: 'marc' });
      openPage();
      expect(await screen.findByText(/contact your administrator/)).toBeInTheDocument();
    } finally {
      apiMock.route('/api/v1/catalog', [{ name: 'xfce-img', templates: ['xfce'] }]);
    }
  });

  it('shows the description, the size and the protocols of a template', async () => {
    signIn({ username: 'marc' });
    openPage();
    const card = await screen.findByRole('radio', { name: /XFCE Desktop/ });
    expect(card).toHaveAccessibleName(/Full XFCE desktop, VNC \+ RDP \+ SSH\..*linux · KasmVNC/);
    expect(card.closest('label')).toHaveAttribute('title', 'Full XFCE desktop, VNC + RDP + SSH.');
  });

  it('submits the template with sized resources when the right is granted', async () => {
    signIn({ username: 'marc' });
    openPage();

    await pick(/XFCE Desktop/);
    await create();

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
    await waitFor(() => expect(address()).toBe('/'));
    expect(screen.queryByRole('dialog')).toBeNull();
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
      openPage();
      await pick(/XFCE Desktop/);
      return {
        sliders: async () => {
          await goTo('Size');
          await pick(/^Custom/);
          return screen.findAllByRole('slider');
        },
        create: async () => {
          await create();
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
    ])(
      'starts a custom size at %s, and sends nothing for the template size',
      async (_what, sizing, cpu, memory) => {
        const form = await open(sizing);
        try {
          const [cpuSlider, memorySlider] = await form.sliders();
          expect(cpuSlider).toHaveAttribute('aria-valuetext', `${displayCpu(cpu)} vCPU`);
          expect(memorySlider).toHaveAttribute('aria-valuetext', displayMemory(memory));
          await pick(/^The template's/);
          expect(screen.queryByRole('slider')).toBeNull();
          expect(await form.create()).toBeUndefined();
        } finally {
          form.restore();
        }
      },
    );

    it('sends nothing for a template that fits, left untouched', async () => {
      const form = await open(sized);
      try {
        expect(await form.create()).toBeUndefined();
      } finally {
        form.restore();
      }
    });

    const template = () => screen.findByRole('radio', { name: /^The template's/ });
    it.each([
      ['it lacks a limit', { limits: { memory: '4Gi' } }, {}, /not set both/],
      ['it is below the image minimum', sized, { min: { cpu: '3' } }, /below the minimum/],
    ])('does not offer the template size when %s', async (_what, sizing, image, reason) => {
      const form = await open(sizing, {}, image);
      try {
        await goTo('Size');
        expect(await template()).toBeDisabled();
        expect(await template()).toHaveAccessibleName(reason);
        expect(screen.getByRole('radio', { name: /^Custom/ })).toBeChecked();
      } finally {
        form.restore();
      }
    });

    it('offers a template size over a maximum, and a smaller one in its place', async () => {
      const form = await open(sized, { perWorkspace: { cpu: '1' } });
      try {
        await goTo('Size');
        // The cap is said without an aggregate quota too.
        expect(screen.queryByRole('group', { name: 'Your quota' })).toBeNull();
        expect(screen.getByText('A workspace is entitled to 1 vCPU at most.')).toBeInTheDocument();
        expect(await template()).toBeEnabled();
        await userEvent.click(await template());
        expect(screen.getByText(/Choose a smaller custom size, or another/)).toBeInTheDocument();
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
        { cpu: '1', memory: '4Gi' },
      ],
      [
        'the policy cap',
        sized,
        { perWorkspace: { memory: '1Gi' } },
        {},
        { cpu: '2', memory: '1Gi' },
      ],
      ['the image max', sized, {}, { max: { cpu: '1' } }, { cpu: '1', memory: '4Gi' }],
      ['the image min', sized, {}, { min: { cpu: '3' } }, { cpu: '3', memory: '4Gi' }],
      ['requests only, policy defaults', requests, {}, {}, { cpu: '1', memory: '2Gi' }],
      ['requests only', requests, { defaults: {} }, {}, { cpu: '2', memory: '4Gi' }],
      ['one limit only', { limits: { memory: '4Gi' } }, {}, {}, { cpu: '1', memory: '4Gi' }],
    ])(
      'sends a sizing, each limit within its own caps, with %s',
      async (_what, sizing, quota, image, sent) => {
        const form = await open(sizing, quota, image);
        try {
          expect(await form.create()).toEqual(sent);
        } finally {
          form.restore();
        }
      },
    );

    it.each([
      ['CPU', sized, {}, {}, 0, 1500, { cpu: '1500m', memory: '4Gi' }],
      ['memory', sized, {}, {}, 1, 2 * gi, { cpu: '2', memory: '2Gi' }],
      [
        'CPU, limits only and an image default',
        { limits: sized.limits },
        {},
        { defaults: { memory: '1Gi' } },
        0,
        1500,
        { cpu: '1500m', memory: '4Gi' },
      ],
      [
        'CPU, no default at all',
        sized,
        { defaults: {} },
        {},
        0,
        1500,
        { cpu: '1500m', memory: '4Gi' },
      ],
      [
        'CPU, the limits filling the quota',
        sized,
        { limits: { cpu: '4', memory: '8Gi' }, used: { cpu: '2', memory: '4Gi' } },
        {},
        0,
        1500,
        { cpu: '1500m', memory: '4Gi' },
      ],
      [
        'CPU, limits above the uncapped range',
        { limits: { cpu: '8', memory: '32Gi' } },
        {},
        {},
        0,
        6000,
        { cpu: '6', memory: '32Gi' },
      ],
      [
        'CPU, the memory limit over its cap',
        sized,
        { perWorkspace: { memory: '1Gi' } },
        {},
        0,
        1500,
        { cpu: '1500m', memory: '1Gi' },
      ],
      ['memory, limits under the floor', tiny, {}, {}, 1, gi, { cpu: '100m', memory: '1Gi' }],
      [
        'memory, requests only',
        requests,
        { defaults: {} },
        {},
        1,
        2 * gi,
        { cpu: '2', memory: '2Gi' },
      ],
    ])('moves only %s', async (_what, sizing, quota, image, index, value, sent) => {
      const form = await open(sizing, quota, image);
      try {
        const sliders = await form.sliders();
        const other = sliders[1 - index];
        const shown = other.getAttribute('aria-valuetext');
        fireEvent.change(sliders[index], { target: { value: String(value) } });
        expect(other).toHaveAttribute('aria-valuetext', shown);
        expect(await form.create()).toEqual(sent);
      } finally {
        form.restore();
      }
    });

    it('keeps the other limit when the quota drops after a move', async () => {
      const form = await open(sized);
      try {
        const [cpuSlider, memorySlider] = await form.sliders();
        fireEvent.change(cpuSlider, { target: { value: '1500' } });
        apiMock.route('/api/v1/me/quota', {
          policy: 'default',
          defaults: { cpu: '1', memory: '2Gi' },
          perWorkspace: { cpu: '1' },
        });
        // Back on the tab: the quota is read again.
        fireEvent(window, new Event('visibilitychange'));
        await waitFor(() => expect(cpuSlider).toHaveAttribute('max', '1000'));
        expect(memorySlider).toHaveAttribute('aria-valuetext', displayMemory(4 * gi));
        expect(await form.create()).toEqual({ cpu: '1', memory: '4Gi' });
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
        await goTo('Check');
        const text = t('portal.fixedSizing', { cpu: '2', memory: displayMemory(4 * gi) });
        expect(screen.getByText(text)).toBeInTheDocument();
        // Never clamped to the policy's cap: said as it is, and refused.
        expect(screen.getByText(/needs 4 Gi of memory, but you can use 1 Gi/)).toBeInTheDocument();
        expect(action()).toBeDisabled();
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
      openPage();
      await pick(/XFCE Desktop/);
      await create();

      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      expect(apiMock.api.post.mock.calls[0]).toMatchObject([
        '/api/v1/workspaces',
        { resources: { cpu: '350m', memory: '556Mi' } },
      ]);
    } finally {
      apiMock.route('/api/v1/me/quota', quota.data);
    }
  });

  it('shows no quota for a resource without aggregate cap', async () => {
    const quota = await apiMock.api.get('/api/v1/me/quota');
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      limits: { memory: '8Gi' },
      used: { memory: '2Gi' },
    });
    try {
      signIn({ username: 'marc' });
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Size');
      const quotas = within(screen.getByRole('group', { name: 'Your quota' }));
      expect(quotas.getByText('2.5 / 8 Gi')).toBeInTheDocument();
      expect(quotas.queryByText('CPU')).toBeNull();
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
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Files');
      await pick(/home-old/);

      await userEvent.click(stepButton('Desktop'));
      await pick(/KDE Desktop/);
      await waitFor(() => expect(screen.queryByText('waas-marc')).toBeNull());
      if (kde) expect(screen.getByText(kde)).toBeInTheDocument();
      expect(screen.queryByRole('radio', { name: /home-old/ })).toBeNull();
      await create();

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
      openPage('?volume=waas-marc/home-old');
      expect(screen.getByText(/will start with the files of volume home-old/)).toBeInTheDocument();
      await pick(/XFCE Desktop/);
      await goTo('Files');
      expect(
        screen.getByRole('radio', { name: sent ? /home-old/ : /New empty volume/ }),
      ).toBeChecked();
      expect(screen.queryAllByText(/home-old cannot be used/)).toHaveLength(sent ? 0 : 1);

      await create();
      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      expect(apiMock.api.post.mock.calls[0][1]).toMatchObject({ templateRef: 'xfce' });
      expect(apiMock.api.post.mock.calls[0][1]).toHaveProperty('homeVolumeName', sent);
    } finally {
      apiMock.route('/api/v1/volumes', []);
    }
  });

  // Sent before the preview answers, the volume could reach another namespace.
  it('holds Create while the namespace of the volume to reuse is unknown', async () => {
    const answers: (() => void)[] = [];
    apiMock.api.get.mockImplementation((path: string) =>
      path.startsWith('/api/v1/workspaces/namespace-preview')
        ? new Promise((resolve) =>
            answers.push(() => resolve({ data: { namespace: 'waas-marc' } })),
          )
        : tableGet(path),
    );
    signIn({ username: 'marc' });
    openPage('?volume=waas-marc/home-old');
    await pick(/XFCE Desktop/);
    expect(action()).toBeDisabled();
    answers.at(-1)!();
    await waitFor(() => expect(action()).toBeEnabled());

    // A new name asks again: the previous answer does not count, not even
    // when the browser goes straight back to Check.
    await goTo('Check');
    await userEvent.click(stepButton('Desktop'));
    await userEvent.type(screen.getByLabelText(/Display name/), 'x');
    expect(action()).toBeDisabled();
    await browserBack();
    await waitFor(() => expect(step()).toBe('Check'));
    expect(action()).toBeDisabled();
    answers.at(-1)!();
    await waitFor(() => expect(action()).toBeEnabled());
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
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Size');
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
      openPage();
      await pick(/XFCE Desktop/);
      if (extra === null) {
        await goTo('Check');
        expect(screen.queryByLabelText(/Max frames per second/)).toBeNull();
        return;
      }
      await goTo('Options');
      const fps = await screen.findByRole('spinbutton', { name: 'Max frames per second' });
      // Unset in the template: said so. Set: shown as the value in force.
      expect(fps).toHaveAttribute('placeholder', 'Image default');
      expect(screen.queryByRole('option', { name: 'Default (30)' }) !== null).toBe(
        extra !== undefined,
      );
      await userEvent.type(fps, '30');
      expect(screen.queryByRole('group', { name: 'Raw keyboard' }) !== null).toBe(
        extra !== undefined,
      );
      await create();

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
    openPage();
    await pick(/XFCE Desktop/);
    // 'resources' only: a Size step, and no options.
    await goTo('Check');
    expect(stepButton('Size')).toBeInTheDocument();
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
    openPage();
    await pick(/XFCE Desktop/);

    // metadata only: no Size step, and Metadata is the single override entry.
    await goTo('Options');
    noStepButton('Size');
    await userEvent.click(screen.getByRole('button', { name: 'Metadata' }));
    await userEvent.click(screen.getByRole('button', { name: '+ Add label' }));
    await userEvent.type(screen.getByPlaceholderText('key'), 'team');
    await userEvent.type(screen.getByPlaceholderText('value'), 'blue');
    await create();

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
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Options');
      await userEvent.click(screen.getByRole('button', { name: '+ Add label' }));
      await userEvent.type(screen.getByPlaceholderText('key'), 'team');

      await userEvent.click(stepButton('Desktop'));
      await pick(/KDE Desktop/);
      await goTo('Options');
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
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Options');
      await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: /Add variable/ }));
      await userEvent.click(screen.getByRole('button', { name: /Add variable/ }));
      await userEvent.type(screen.getAllByRole('textbox', { name: 'NAME' })[0], '  A ');
      await userEvent.type(screen.getAllByRole('textbox', { name: 'value' })[0], '1');
      await userEvent.type(screen.getAllByRole('textbox', { name: 'value' })[1], 'orphan');
      await create();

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
    apiMock.api.patch.mockResolvedValueOnce({ data: { id: 'u1', username: 'marc' } });
    try {
      const kept = { protocol: 'vnc' };
      signIn({
        username: 'marc',
        role: 'admin',
        preferences: { workspaceSettings: { old: kept } },
      });
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Options');
      await userEvent.click(screen.getByRole('button', { name: /^VNC/ }));
      await userEvent.click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
      await userEvent.type(await screen.findByRole('spinbutton'), '16');
      await create();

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

  it('offers only the steps and options the template and the policy open', async () => {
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
        allowedOverrides: ['resources', 'env', 'metadata', 'schedule', 'nodeSelector'],
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      },
    ]);
    const steps = () =>
      within(screen.getByRole('navigation', { name: /^Step/ }))
        .getAllByRole('listitem')
        .map((item) => item.textContent?.slice(1));
    const options = () =>
      [...document.querySelectorAll('[data-step="options"] [data-tab]')].map((b) => b.textContent);
    const rights = () =>
      within(screen.getByRole('complementary'))
        .getAllByRole('listitem')
        .map((item) => item.textContent);
    try {
      signIn({ username: 'marc' });
      openPage();
      await screen.findByRole('radio', { name: /XFCE Desktop/ });
      expect(steps()).toEqual(['Desktop', 'Files', 'Size', 'Options', 'Check']);
      await pick(/XFCE Desktop/);
      // No retained volume: nothing to choose about files.
      await waitFor(() => expect(steps()).toEqual(['Desktop', 'Size', 'Options', 'Check']));
      expect(options()).toEqual([
        'Connection',
        'Schedule',
        'Environment',
        'Metadata',
        'Node placement',
      ]);
      expect(rights()).toEqual([
        'Resources',
        'Schedule',
        'Environment',
        'Metadata',
        'Node placement',
      ]);

      // The policy narrows the template's list down to env.
      cleanup();
      apiMock.route('/api/v1/me/quota', { ...quota, allowedOverrides: ['env'] });
      openPage();
      await pick(/XFCE Desktop/);
      await waitFor(() => expect(steps()).toEqual(['Desktop', 'Options', 'Check']));
      expect(options()).toEqual(['Connection', 'Environment']);
      expect(rights()).toEqual(['Environment']);

      // Down to nothing.
      cleanup();
      apiMock.route('/api/v1/me/quota', { ...quota, allowedOverrides: [] });
      openPage();
      await pick(/XFCE Desktop/);
      await waitFor(() => expect(steps()).toEqual(['Desktop', 'Check']));
      expect(screen.getByText(/this template and your policy set everything/)).toBeInTheDocument();
      // What the options step would have said about the connection.
      await goTo('Check');
      expect(screen.getByText('Connection details')).toBeInTheDocument();
      expect(screen.getByText(/port 6901/)).toBeInTheDocument();
    } finally {
      apiMock.route('/api/v1/workspace-templates', restoreTemplates.data);
      apiMock.route('/api/v1/me/quota', quota);
    }
  });

  it('opens to the owner of the template what its list closes, not what the policy closes', async () => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    const quota = await apiMock.api.get('/api/v1/me/quota');
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides: [],
        overridesOwner: 'marc',
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      },
    ]);
    const options = () =>
      [...document.querySelectorAll('[data-step="options"] [data-tab]')].map((b) => b.textContent);
    try {
      signIn({ username: 'marc' });
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Size');
      await goTo('Options');
      expect(options()).toEqual([
        'Connection',
        'Schedule',
        'Environment',
        'Metadata',
        'Node placement',
      ]);

      cleanup();
      apiMock.route('/api/v1/me/quota', { ...(quota.data as object), allowedOverrides: ['env'] });
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Options');
      noStepButton('Size');
      expect(options()).toEqual(['Connection', 'Environment']);
      await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: /Add variable/ }));
      await userEvent.type(screen.getByRole('textbox', { name: 'NAME' }), 'A');
      await create();
      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      expect(apiMock.api.post.mock.calls[0][1]).toEqual({
        templateRef: 'xfce',
        overrides: { env: [{ name: 'A', value: '' }] },
      });
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
      apiMock.route('/api/v1/me/quota', quota.data);
    }
  });

  it('places the workspace on nodes from its creation, with the rights to', async () => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides: ['nodeSelector', 'tolerations'],
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      },
    ]);
    try {
      signIn({ username: 'marc' });
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Options');
      await userEvent.click(screen.getByRole('button', { name: 'Node placement' }));
      await userEvent.click(screen.getByRole('button', { name: '+ Add selector' }));
      await userEvent.type(screen.getByPlaceholderText('label'), 'zone');
      await userEvent.type(screen.getAllByPlaceholderText('value')[0], 'a');
      await userEvent.click(screen.getByRole('button', { name: '+ Add toleration' }));
      await userEvent.type(screen.getByPlaceholderText('taint key'), 'gpu');
      await userEvent.selectOptions(screen.getByLabelText('Operator'), 'Exists');
      await goTo('Check');
      const check = within(document.querySelector<HTMLElement>('[data-step="check"]')!);
      expect(check.getByText('Node selector').nextElementSibling).toHaveTextContent('zone');
      expect(check.getByText('Tolerations').nextElementSibling).toHaveTextContent('gpu');
      await create();

      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      expect(apiMock.api.post.mock.calls[0][1]).toEqual({
        templateRef: 'xfce',
        overrides: {
          nodeSelector: { zone: 'a' },
          tolerations: [{ key: 'gpu', operator: 'Exists' }],
        },
      });
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
    }
  });

  // A connect may pick any protocol of the template: without the right to
  // change the workspace's own, the choice is the user's preference alone.
  it.each([
    ['in the profile alone without the protocol right', [], undefined],
    ['on the workspace too with the right', ['protocol'], { protocol: 'vnc' }],
  ])('files the protocol chosen %s', async (_where, allowedOverrides, overrides) => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides,
        protocols: [
          { name: 'kasmvnc', port: 6901, default: true },
          { name: 'vnc', port: 5901 },
        ],
      },
    ]);
    apiMock.api.post.mockResolvedValueOnce({ data: { id: 'w9' } });
    apiMock.api.patch.mockClear();
    apiMock.api.patch.mockResolvedValueOnce({ data: { id: 'u1', username: 'marc' } });
    try {
      signIn({ username: 'marc' });
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Options');
      await userEvent.click(screen.getByRole('button', { name: /^VNC/ }));
      await userEvent.click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
      await create();

      await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
      expect(apiMock.api.post.mock.calls[0][1]).toEqual({ templateRef: 'xfce', overrides });
      expect(apiMock.api.patch.mock.calls[0].slice(0, 2)).toEqual([
        '/api/v1/me',
        { preferences: { workspaceSettings: { w9: { protocol: 'vnc' } } } },
      ]);
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
    }
  });

  it('leaves a schedule emptied empty, and creates with the one of the template', async () => {
    const restore = await apiMock.api.get('/api/v1/workspace-templates');
    apiMock.route('/api/v1/workspace-templates', [
      {
        name: 'xfce',
        displayName: 'XFCE Desktop',
        os: 'linux',
        allowedOverrides: ['schedule', 'tolerations'],
        schedule: { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5'] },
        protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      },
    ]);
    try {
      signIn({ username: 'marc' });
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Options');
      await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));
      const timezone = screen.getByDisplayValue('Europe/Paris');
      await userEvent.clear(screen.getByDisplayValue('0 8 * * 1-5'));
      await userEvent.clear(timezone);
      // Not the template's again.
      expect(timezone).toHaveValue('');
      expect(screen.queryByDisplayValue('0 8 * * 1-5')).toBeNull();
      expect(screen.getByText("Left empty, the template's schedule applies.")).toBeVisible();
      // A toleration row left as added is none.
      await userEvent.click(screen.getByRole('button', { name: 'Node placement' }));
      await userEvent.click(screen.getByRole('button', { name: '+ Add toleration' }));
      await goTo('Check');
      expect(screen.getByText("The template's")).toBeInTheDocument();
      await create();

      await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
      // Never an empty schedule: it would count as an override.
      expect(JSON.parse(JSON.stringify(apiMock.api.post.mock.calls[0][1]))).toStrictEqual({
        templateRef: 'xfce',
      });
    } finally {
      apiMock.route('/api/v1/workspace-templates', restore.data);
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
    openPage();
    await pick(/XFCE Desktop/);
    // Two protocols: one to choose, whatever the rights.
    await goTo('Options');

    expect(screen.getByText(/x: 1/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^VNC/ }));
    expect(screen.queryByText(/KasmVNC configuration/)).toBeNull();
  });
});

describe('steps and address', () => {
  const template = (name: string, displayName: string, more = {}) => ({
    name,
    displayName,
    os: 'linux',
    allowedOverrides: ['resources', 'env'],
    protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
    ...more,
  });
  const quota = (more = {}) =>
    apiMock.route('/api/v1/me/quota', {
      policy: 'default',
      defaults: { cpu: '1', memory: '2Gi' },
      ...more,
    });
  beforeEach(() => {
    apiMock.api.post.mockClear();
    apiMock.api.get.mockImplementation(get);
    apiMock.route('/api/v1/workspace-templates', [
      template('xfce', 'XFCE Desktop'),
      template('kde', 'KDE Plasma'),
    ]);
    apiMock.route('/api/v1/catalog', [{ name: 'img', templates: ['xfce', 'kde'] }]);
    apiMock.route('/api/v1/volumes', []);
    apiMock.route('/api/v1/workspaces', []);
    quota();
    signIn({ username: 'marc' });
  });

  it('searches the templates by name, and keeps the chosen one', async () => {
    openPage();
    await pick(/XFCE Desktop/);
    await userEvent.type(screen.getByRole('searchbox'), 'plasma{Enter}');
    expect(step()).toBe('Desktop');
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    expect(screen.getByRole('radio', { name: /KDE Plasma/ })).not.toBeChecked();
    expect(screen.getByText('1 template')).toBeInTheDocument();
    expect(screen.getByText('Selected: XFCE Desktop')).toBeInTheDocument();
    await goTo('Size');
  });

  it('gives each step its focus, and goes back through them with the browser', async () => {
    openPage();
    const title = (name: string) => screen.getByRole('heading', { level: 2, name });
    expect(screen.getByRole('heading', { level: 1, name: 'New workspace' })).toHaveFocus();
    await pick(/XFCE Desktop/);
    await goTo('Size');
    expect(title('How much power do you need?')).toHaveFocus();
    expect(address()).toBe('/workspaces/new?template=xfce&step=size');
    fireEvent.change(screen.getAllByRole('slider')[0], { target: { value: '2000' } });

    await browserBack();
    await waitFor(() => expect(step()).toBe('Desktop'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('radio', { name: /XFCE Desktop/ })).toBeChecked();
    await goTo('Size');
    expect(screen.getAllByRole('slider')[0]).toHaveValue('2000');
  });

  const oldDesk = { name: 'home-old', namespace: 'waas-marc', size: '5Gi' };

  // The older entries hold the address of before the choice.
  it.each([
    ['chosen', '', /home-old/, 'home-old', '?template=xfce&volume=waas-marc%2Fhome-old'],
    ['deselected', '?volume=waas-marc/home-old', /New empty volume/, undefined, '?template=xfce'],
  ])('keeps a volume %s when the browser goes back', async (_what, search, choice, sent, kept) => {
    apiMock.route('/api/v1/volumes', [oldDesk]);
    openPage(search);
    await pick(/XFCE Desktop/);
    await goTo('Files');
    await pick(choice);
    await goTo('Size');
    await browserBack();
    await waitFor(() => expect(step()).toBe('Files'));
    await browserBack();
    await waitFor(() => expect(step()).toBe('Desktop'));
    await waitFor(() => expect(address()).toBe(`/workspaces/new${kept}`));
    await goTo('Files');
    expect(screen.getByRole('radio', { name: choice })).toBeChecked();
    await create();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    expect(apiMock.api.post.mock.calls[0][1]).toHaveProperty('homeVolumeName', sent);
  });

  it('goes back from Check to a step by its Edit link, what was entered kept', async () => {
    openPage();
    await pick(/XFCE Desktop/);
    await userEvent.type(screen.getByLabelText(/Display name/), 'box');
    await goTo('Check');
    const desktop = within(screen.getByRole('region', { name: 'Desktop' }));
    expect(desktop.getByText('box')).toBeInTheDocument();
    await userEvent.click(desktop.getByRole('button', { name: 'Edit Desktop' }));
    await waitFor(() => expect(step()).toBe('Desktop'));
    expect(screen.getByLabelText(/Display name/)).toHaveValue('box');
    expect(screen.getByRole('radio', { name: /XFCE Desktop/ })).toBeChecked();
  });

  it('keeps the template when the browser goes back', async () => {
    openPage();
    await pick(/XFCE Desktop/);
    await goTo('Size');
    await userEvent.click(stepButton('Desktop'));
    await pick(/KDE Plasma/);
    await browserBack();
    await waitFor(() => expect(address()).toBe('/workspaces/new?template=kde&step=size'));
    expect(step()).toBe('Size');
    await create();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    expect(apiMock.api.post.mock.calls[0][1]).toMatchObject({ templateRef: 'kde' });
  });

  it('does not create on a double click on Continue', async () => {
    apiMock.route('/api/v1/workspace-templates', [
      template('xfce', 'XFCE Desktop', { allowedOverrides: [] }),
    ]);
    openPage();
    await pick(/XFCE Desktop/);
    await waitFor(() => expect(action()).toBeEnabled());
    await userEvent.setup({ delay: 60 }).dblClick(action());
    expect(step()).toBe('Check');
    expect(apiMock.api.post).not.toHaveBeenCalled();
    await userEvent.click(action());
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalledOnce());
  });

  it('does not come back to Check once the workspace is created', async () => {
    openPage('?template=xfce&step=size');
    await waitFor(() => expect(step()).toBe('Size'));
    await create();
    await waitFor(() => expect(address()).toBe('/'));
    await browserBack();
    expect(address()).not.toContain('step=check');
  });

  it('waits for the namespace of the new template before it leaves Desktop', async () => {
    apiMock.route('/api/v1/volumes', [oldDesk]);
    let answer = () => {};
    apiMock.api.get.mockImplementation((path: string) => {
      if (!path.startsWith('/api/v1/workspaces/namespace-preview')) return tableGet(path);
      if (path.includes('template=xfce'))
        return Promise.resolve({ data: { namespace: 'waas-team' } });
      return new Promise((resolve) => {
        answer = () => resolve({ data: { namespace: 'waas-marc' } });
      });
    });
    openPage();
    await pick(/XFCE Desktop/);
    await waitFor(() => expect(action()).toBeEnabled());
    await pick(/KDE Plasma/);
    expect(action()).toBeDisabled();
    answer();
    await submit();
    await waitFor(() => expect(step()).toBe('Files'));
  });

  it('opens on the step of the address, or the next one when it is skipped', async () => {
    openPage('?template=xfce&step=files');
    await waitFor(() => expect(step()).toBe('Size'));
    cleanup();
    openPage('?template=gone&step=check');
    await screen.findByRole('radio', { name: /XFCE Desktop/ });
    expect(step()).toBe('Desktop');
    expect(action()).toBeDisabled();
  });

  it('asks before what was entered is lost', async () => {
    openPage();
    await pick(/XFCE Desktop/);
    await userEvent.type(screen.getByLabelText(/Display name/), 'API');
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = () =>
      within(screen.getByRole('dialog', { name: 'Leave without creating the workspace?' }));
    await userEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(address()).toBe('/workspaces/new?template=xfce');
    expect(screen.getByLabelText(/Display name/)).toHaveValue('API');

    await userEvent.click(screen.getByRole('button', { name: 'My workspaces' }));
    await userEvent.click(dialog().getByRole('button', { name: 'Leave the page' }));
    await waitFor(() => expect(address()).toBe('/'));
  });

  it('leaves at once while nothing was entered', async () => {
    openPage();
    await screen.findByRole('radio', { name: /XFCE Desktop/ });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(address()).toBe('/'));
    expect(portalTab()).toBe('');
  });

  it('cancels the reuse of a volume back to the volumes', async () => {
    openPage('?volume=waas-marc/home-old');
    await screen.findByRole('radio', { name: /XFCE Desktop/ });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(address()).toBe('/'));
    expect(portalTab()).toBe('volumes');
  });

  // One delegated `depth` setting, capped at 32: a field of Options to spoil.
  const depth = () => screen.getByRole('spinbutton');
  const typeDepth = (value: string) => fireEvent.change(depth(), { target: { value } });
  const withDepth = async (run: () => Promise<void>) => {
    apiMock.route('/api/v1/workspace-templates', [
      template('xfce', 'XFCE Desktop', {
        allowedOverrides: ['protocolParams'],
        protocols: [{ name: 'vnc', default: true, resolvedUserParams: ['depth'] }],
      }),
    ]);
    const meta = await apiMock.api.get('/api/v1/meta/protocols');
    apiMock.route('/api/v1/meta/protocols', [
      {
        name: 'vnc',
        params: [{ name: 'depth', kind: 'int', max: 32, tier: 'ui', category: 'display' }],
      },
    ]);
    try {
      openPage();
      await pick(/XFCE Desktop/);
      await goTo('Options');
      typeDepth('16');
      await goTo('Check');
      await run();
    } finally {
      apiMock.route('/api/v1/meta/protocols', meta.data);
    }
  };

  it('keeps its steps accepted on the way back, each holding what it needs', () =>
    withDepth(() =>
      keepsItsSteps({
        names: ['Desktop', 'Options', 'Check'],
        spoil: () => typeDepth('99'),
        mend: () => typeDepth('24'),
        kept: () => expect(depth()).toHaveValue(16),
      }),
    ));

  it('does not create over a field spoiled before a browser Forward to Check', () =>
    withDepth(async () => {
      await browserBack();
      await waitFor(() => expect(step()).toBe('Options'));
      typeDepth('99');
      await browserForward();
      await waitFor(() => expect(step()).toBe('Check'));
      await userEvent.click(action());
      await waitFor(() => expect(step()).toBe('Options'));
      expect(depth()).toBeVisible();
      expect(apiMock.api.post).not.toHaveBeenCalled();
    }));

  it('accepts the steps anew once the template changes, one that appears not reached', async () => {
    apiMock.route('/api/v1/workspace-templates', [
      template('xfce', 'XFCE Desktop', { homeVolume: { enabled: false } }),
      template('kde', 'KDE Plasma'),
    ]);
    apiMock.route('/api/v1/volumes', [oldDesk]);
    openPage();
    await pick(/XFCE Desktop/);
    expect(stepStates()).toEqual(['current', 'never', 'never', 'never']);
    await goTo('Check');
    await userEvent.click(stepButton('Desktop'));
    await waitFor(() => expect(stepStates()).toEqual(['current', 'done', 'done', 'reached']));

    await pick(/KDE Plasma/);
    await waitFor(() =>
      expect(stepStates()).toEqual(['current', 'never', 'reached', 'reached', 'reached']),
    );
    await waitFor(() => expect(stepButton('Check')).toBeEnabled());
    await userEvent.click(stepButton('Check'));
    // Files is before it: it opens, and says it was not gone through.
    await waitFor(() =>
      expect(stepStates()).toEqual(['done', 'reached', 'reached', 'reached', 'current']),
    );
  });

  it('shows live what is left of the quota', async () => {
    quota({
      limits: { cpu: '4', memory: '8Gi' },
      used: { cpu: '1', memory: '2Gi' },
      perWorkspace: { cpu: '3' },
    });
    openPage('?template=xfce&step=size');
    expect(await screen.findByText('2 / 4 vCPU')).toBeInTheDocument();
    expect(screen.getByText('2 vCPU will remain')).toBeInTheDocument();
    expect(screen.getByText('4 / 8 Gi')).toBeInTheDocument();
    expect(screen.getByText('4 Gi will remain')).toBeInTheDocument();
    expect(screen.getByText(/A workspace is entitled to 3 vCPU at most/)).toBeInTheDocument();
    fireEvent.change(screen.getAllByRole('slider')[0], { target: { value: '3000' } });
    expect(screen.getByText('4 / 4 vCPU')).toBeInTheDocument();
    expect(screen.getByText('Nothing will remain')).toBeInTheDocument();
  });

  it('says by how much the template size exceeds the quota, its sidecars included', async () => {
    quota({ limits: { cpu: '4' }, used: { cpu: '3' } });
    apiMock.route('/api/v1/workspace-templates', [
      template('xfce', 'XFCE Desktop', {
        limits: { cpu: '2', memory: '4Gi' },
        sidecarOverhead: { cpu: '500m', memory: '128Mi' },
      }),
    ]);
    openPage('?template=xfce&step=size');
    // It does not fit: a custom size that does is proposed.
    expect(await screen.findByText('4 / 4 vCPU')).toBeInTheDocument();
    await pick(/^The template's/);
    expect(screen.getByText('5.5 / 4 vCPU')).toBeInTheDocument();
    expect(screen.getByText('Exceeds by 1.5 vCPU')).toBeInTheDocument();
    expect(screen.getByText(/also count: 0.5 vCPU, 0.1 Gi/)).toBeInTheDocument();
  });

  it.each([
    ['no policy', { policy: '' }, /No policy applies/, true],
    ['no workspace left', { maxWorkspaces: 2, usedWorkspaces: 2 }, /reached your number/, true],
    [
      'not enough CPU',
      { limits: { cpu: '2' }, used: { cpu: '1900m' } },
      /needs 0\.25 vCPU, but you can use 0\.1 vCPU at most/,
      false,
    ],
    [
      'not enough storage',
      { limits: { storage: '20Gi' }, used: { storage: '15Gi' } },
      /needs 10 Gi of storage, but you can use 5 Gi at most/,
      false,
    ],
    ['a home over its cap', { perWorkspace: { home: '5Gi' } }, /needs 10 Gi of storage/, false],
  ])('blocks what the admission would refuse: %s', async (_what, more, text, atOnce) => {
    quota(more);
    openPage(atOnce ? '?template=xfce' : '?template=xfce&step=check');
    expect(await screen.findByText(text)).toBeInTheDocument();
    if (!atOnce) await waitFor(() => expect(step()).toBe('Check'));
    expect(action()).toBeDisabled();
    fireEvent.submit(action().closest('form')!);
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('lets a retained volume in when the storage is full: it already counts', async () => {
    quota({ limits: { storage: '20Gi' }, used: { storage: '20Gi' } });
    apiMock.route('/api/v1/volumes', [
      { name: 'home-old', namespace: 'waas-marc', size: '5Gi', originWorkspace: 'Old desk' },
    ]);
    openPage('?template=xfce&step=files');
    expect(await screen.findByText(/of storage, but you can use 0 Gi/)).toBeInTheDocument();
    expect(screen.getByText('Exceeds by 10 Gi')).toBeInTheDocument();
    await pick(/Old desk/);
    expect(screen.getByText('20 / 20 Gi')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/of storage, but/)).toBeNull());
    await create();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    expect(apiMock.api.post.mock.calls[0][1]).toMatchObject({ homeVolumeName: 'home-old' });
  });

  it('says why the server refused', async () => {
    apiMock.api.post.mockRejectedValueOnce(new Error('policy "default": denied'));
    openPage('?template=xfce&step=check');
    await waitFor(() => expect(step()).toBe('Check'));
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('policy "default": denied');
    expect(address()).toContain('/workspaces/new');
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
    openPage();
    await pick(/XFCE Desktop/);
    await create();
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

  it('can still create paused when the running ones use all the compute', async () => {
    apiMock.route('/api/v1/me/quota', {
      ...baseQuota,
      maxRunningWorkspaces: 1,
      runningWorkspaces: 1,
      limits: { cpu: '2', memory: '4Gi' },
      used: { cpu: '2', memory: '4Gi' },
    });
    await openAndSubmit();
    await screen.findByText('Running workspace limit reached');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    expect(apiMock.api.post.mock.calls[0][1]).toMatchObject({ paused: true });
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
