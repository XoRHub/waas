// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { protocolMeta } from '@/test/protocolMeta';
import en from '@/i18n/locales/en.json';
import type { CatalogImage } from '@/types';
import type { TemplateInput } from '@/hooks/useApi';
import { useErrorToastStore } from '@/stores/errorToastStore';
import { TemplateEditor } from './TemplateEditor';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const catalogs: CatalogImage[] = [
  {
    name: 'browsers',
    displayName: 'Browsers',
    registry: 'ghcr.io/acme/',
    enabled: true,
    // rdp alongside vnc: the OS-bound rule must drop it on a linux
    // template; kasmvnc is dropped by exclusivity.
    protocols: ['vnc', 'rdp', 'kasmvnc'],
    discovered: [
      {
        image: 'ghcr.io/acme/firefox:128',
        app: 'firefox',
        displayName: 'Firefox',
        description: 'Managed, policy-hardened Firefox in a single-app kiosk session.',
        version: '128',
        os: 'linux',
        profile: 'hardened',
        architectures: ['amd64'],
        recommended: {
          podSecurityContext: { runAsUser: 1000 },
          securityContext: { readOnlyRootFilesystem: true },
          volumes: [{ name: 'tmp', mountPath: '/tmp' }],
          env: [
            { name: 'WAAS_VNC_RESOLUTION', default: '1920x1080', protocols: ['vnc'] },
            {
              name: 'WAAS_DESKTOP_PASSWORD',
              protocols: ['vnc'],
              description: 'Desktop password (generated when absent)',
            },
            // requires pulls VNC_USER in even though its own protocols
            // (kasmvnc) never match the applied set.
            { name: 'VNC_PW', protocols: ['vnc'], requires: ['VNC_USER'] },
            { name: 'VNC_USER', protocols: ['kasmvnc'] },
            { name: 'RDP_DOMAIN', protocols: ['rdp'] },
          ],
        },
      },
      {
        image: 'ghcr.io/acme/chromium:126',
        app: 'chromium',
        displayName: 'Chromium',
        version: '126',
        os: 'linux',
        architectures: ['amd64', 'arm64'],
      },
    ],
  },
];

const initial: TemplateInput = {
  name: 'my-template',
  displayName: 'My Template',
  os: 'linux',
  image: '',
};

const withVnc: TemplateInput = {
  ...initial,
  protocols: [{ name: 'vnc', port: 5901, default: true }],
};

beforeEach(() => {
  apiMock.route('/api/v1/admin/images', catalogs);
  apiMock.route('/api/v1/meta/placeholders', []);
  apiMock.route('/api/v1/meta/override-fields', []);
  apiMock.route('/api/v1/meta/protocols', protocolMeta);
});
afterEach(() => useErrorToastStore.getState().dismiss());

/** The entry of one tab. Regex names: the ● injection badge and the
 * count pill join the entry's accessible name. */
const entry = (label: string) =>
  screen.getByRole('button', {
    name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  });
const openSection = async (label: string) => {
  await userEvent.click(entry(label));
};

const openProtocolsTab = async () => {
  await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.tabConnection }));
};

describe('TemplateEditor — apply catalog recommendation', () => {
  it('prefills the workload YAML/env', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    const workloadYaml = (
      document.querySelector('[data-sub="workload"] textarea') as HTMLTextAreaElement
    ).value;
    expect(workloadYaml).toContain('runAsUser: 1000');
    expect(workloadYaml).toContain('readOnlyRootFilesystem: true');
    expect(workloadYaml).toContain('mountPath: /tmp');
    // env goes to EnvFieldset's input.env, not the workload YAML.
    expect(workloadYaml).not.toContain('WAAS_VNC_RESOLUTION');
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.getByDisplayValue('WAAS_VNC_RESOLUTION')).toBeInTheDocument();
    // A hint without a default never becomes a real row — it shows up
    // as a greyed suggestion instead (adoption tested separately).
    expect(screen.queryByDisplayValue('WAAS_DESKTOP_PASSWORD')).toBeNull();
    expect(screen.getByRole('button', { name: /WAAS_DESKTOP_PASSWORD/ })).toBeInTheDocument();
  });

  it('the pick adds the OS-allowed image protocols on a new template, dropping rdp (OS rule) and kasmvnc (exclusivity); the button filters the hints to them', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    // Picking Firefox already filled the list, the button leaves it as
    // is: only the vnc tab appears (rdp dropped by the OS rule, kasmvnc
    // by exclusivity), active with its registry default port.
    await openProtocolsTab();
    expect(screen.getByRole('button', { name: /vnc/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rdp/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /kasmvnc/ })).toBeNull();
    expect(screen.getByDisplayValue('5901')).toBeInTheDocument();

    // rdp never made it onto the template: its hint never lands anywhere.
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.queryByDisplayValue('RDP_DOMAIN')).toBeNull();
    expect(screen.queryByRole('button', { name: /RDP_DOMAIN/ })).toBeNull();

    // requires closure: VNC_PW (vnc, relevant) pulls VNC_USER in as a
    // suggestion despite its kasmvnc-only protocols.
    expect(screen.getByRole('button', { name: /VNC_PW/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /VNC_USER/ })).toBeInTheDocument();
  });

  it('adds no protocol without the registry, on pick or on apply (no portless entry); hints of the OS protocols still apply', async () => {
    apiMock.route('/api/v1/meta/protocols', []);
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    await openProtocolsTab();
    expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();
    // No protocol added: hints follow what the editor offers on linux
    // (vnc/kasmvnc), so an rdp-only one never lands on a linux template.
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.getByRole('button', { name: /VNC_PW/ })).toBeInTheDocument();
    expect(screen.queryByDisplayValue('RDP_DOMAIN')).toBeNull();
    expect(screen.queryByRole('button', { name: /RDP_DOMAIN/ })).toBeNull();
  });

  it('the pick adds only the first of an exclusive-only supported list', async () => {
    // Served override: vnc exclusive too, so both linux-usable image
    // protocols (vnc, kasmvnc) are exclusive.
    apiMock.route(
      '/api/v1/meta/protocols',
      protocolMeta.map((p) => (p.name === 'vnc' ? { ...p, exclusive: true } : p)),
    );
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    await openProtocolsTab();
    expect(screen.getByRole('button', { name: /^vnc/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /kasmvnc/ })).toBeNull();
  });

  it('still fills the protocols and the env of a template left without protocols', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);

    // The reference is typed, not picked: the button shows (it follows
    // the field value) while the protocol list is still empty.
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    fireEvent.change(screen.getByRole('textbox', { name: en.admin.templatesPage.image }), {
      target: { value: 'ghcr.io/acme/firefox:128' },
    });
    expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );
    await openProtocolsTab();
    expect(screen.getByRole('button', { name: /^vnc/ })).toBeInTheDocument();
    expect(screen.getByDisplayValue('5901')).toBeInTheDocument();
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.getByDisplayValue('WAAS_VNC_RESOLUTION')).toBeInTheDocument();
  });

  it('keeps configured protocols untouched and filters hints to them', async () => {
    renderWithProviders(<TemplateEditor isNew={false} initial={withVnc} onClose={() => {}} />);

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    // The protocol list is not touched: no kasmvnc/rdp tab was added.
    await openProtocolsTab();
    expect(screen.queryByRole('button', { name: /kasmvnc/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /rdp/ })).toBeNull();

    // rdp-only hints are filtered out entirely (row or suggestion).
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.queryByDisplayValue('RDP_DOMAIN')).toBeNull();
    expect(screen.queryByRole('button', { name: /RDP_DOMAIN/ })).toBeNull();

    // vnc hints still apply.
    expect(screen.getByRole('button', { name: /VNC_PW/ })).toBeInTheDocument();
  });

  it('adopts a suggestion on click: real row, description as value placeholder', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    await openSection(en.admin.templatesPage.tabAdvanced);
    await userEvent.click(screen.getByRole('button', { name: /WAAS_DESKTOP_PASSWORD/ }));

    // Suggestion became a real (empty) row and left the suggestion list.
    const nameInput = screen.getByDisplayValue('WAAS_DESKTOP_PASSWORD');
    expect(nameInput).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /WAAS_DESKTOP_PASSWORD/ })).toBeNull();
    const row = nameInput.closest('div.flex') as HTMLElement;
    const valueInput = within(row).getByLabelText('value');
    expect(valueInput).toHaveValue('');
    expect(valueInput).toHaveAttribute('placeholder', 'Desktop password (generated when absent)');
  });

  it('never overwrites an already-present env entry, while still adding non-colliding hints', async () => {
    // Pre-existing entry collides with the fixture's WAAS_VNC_RESOLUTION hint
    // (default '1920x1080') but carries a different value — the documented
    // "merge by name without overwriting" guarantee must keep it as-is.
    const initialWithEnv: TemplateInput = {
      ...initial,
      env: [{ name: 'WAAS_VNC_RESOLUTION', value: '1280x720' }],
    };
    renderWithProviders(<TemplateEditor isNew initial={initialWithEnv} onClose={() => {}} />);

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    // No duplicate row was appended for the colliding name.
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.getAllByDisplayValue('WAAS_VNC_RESOLUTION')).toHaveLength(1);

    // The pre-existing value survives untouched (not clobbered to the
    // hint's default '1920x1080').
    const nameInput = screen.getByDisplayValue('WAAS_VNC_RESOLUTION');
    const row = nameInput.closest('div.flex') as HTMLElement;
    expect(within(row).getByLabelText('value')).toHaveValue('1280x720');

    // The non-colliding no-default hint is still offered, as a suggestion.
    expect(screen.getByRole('button', { name: /WAAS_DESKTOP_PASSWORD/ })).toBeInTheDocument();
  });

  // The workload is typed by hand: a typo must not cost the whole text,
  // nor a list or a scalar be replaced by the mapping written over it.
  it.each([
    ['does not parse', 'nodeSelector:\n  disk: ssd\ntolerations: [unclosed'],
    ['is a list', '- name: sidecar\n'],
    ['is a scalar', 'later\n'],
  ])('leaves a workload YAML that %s alone, and says why', async (_what, broken) => {
    renderWithProviders(<TemplateEditor isNew initial={withVnc} onClose={() => {}} />);
    const workload = () =>
      document.querySelector('[data-sub="workload"] textarea') as HTMLTextAreaElement;
    fireEvent.change(workload(), { target: { value: broken } });

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    expect(workload().value).toBe(broken);
    expect(useErrorToastStore.getState().toast?.message).toBe(
      en.admin.templatesPage.recommendationInvalidYaml,
    );
    // Nothing half-applied either.
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.queryByDisplayValue('WAAS_VNC_RESOLUTION')).toBeNull();
  });
});

describe('TemplateEditor — env suggestions vs existing entries', () => {
  it('drops a suggestion once another control wrote the same env name', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.getByRole('button', { name: /WAAS_DESKTOP_PASSWORD/ })).toBeInTheDocument();
    // A hand-added row stands in for the Selkies fieldset writing the name.
    await userEvent.click(
      screen.getByRole('button', { name: new RegExp(en.admin.templatesPage.addEnv) }),
    );
    const names = screen.getAllByLabelText('name');
    await userEvent.type(names[names.length - 1], 'WAAS_DESKTOP_PASSWORD');
    expect(screen.queryByRole('button', { name: /WAAS_DESKTOP_PASSWORD/ })).toBeNull();
  });
});

describe('TemplateEditor — Selkies settings fieldset', () => {
  const legend = en.admin.templatesPage.selkies.legend;
  it.each([
    ['selkies', true],
    ['vnc', false],
    ['kasmvnc', false],
  ])('%s entry: fieldset shown = %s', async (name, shown) => {
    const input: TemplateInput = {
      ...initial,
      protocols: [{ name, port: 3001, default: true }],
    };
    renderWithProviders(<TemplateEditor isNew initial={input} onClose={() => {}} />);
    await openProtocolsTab();
    expect(screen.queryAllByText(legend).length > 0).toBe(shown);
  });
});

describe('TemplateEditor — protocol prefill on catalog pick', () => {
  // A kasmvnc-only catalog, like one synced from the Kasm registry;
  // Chromium carries no recommendation (no apply button at all), Firefox
  // derives its own [vnc].
  const kasmCatalog = {
    ...catalogs[0],
    protocols: ['kasmvnc'],
    discovered: [{ ...catalogs[0].discovered![0], protocols: ['vnc'] }, catalogs[0].discovered![1]],
  };
  beforeEach(() => {
    apiMock.route('/api/v1/admin/images', [kasmCatalog]);
  });

  const openCatalog = async () => {
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
  };
  const imageInput = () => screen.getByRole('textbox', { name: en.admin.templatesPage.image });
  const expectKasmvncOnly = () => {
    expect(screen.getByRole('button', { name: /kasmvnc/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^vnc/ })).toBeNull();
    expect(screen.getByDisplayValue('6901')).toBeInTheDocument();
  };

  it('fills a new template from the picked image, without any recommendation', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);
    await openCatalog();
    await userEvent.click(await screen.findByRole('option', { name: /Chromium/ }));
    expect(
      screen.queryByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    ).toBeNull();

    await openProtocolsTab();
    expectKasmvncOnly();
  });

  it('keeps the protocols it filled when another image is picked afterwards', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);
    await openCatalog();
    await userEvent.click(await screen.findByRole('option', { name: /Chromium/ }));
    await userEvent.clear(imageInput());
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    expect(imageInput()).toHaveValue('ghcr.io/acme/firefox:128');

    // Firefox serves vnc: the list is not empty any more, nothing changes.
    await openProtocolsTab();
    expectKasmvncOnly();
  });

  it('fills a new template from a single-image catalog', async () => {
    apiMock.route('/api/v1/admin/images', [
      {
        name: 'desktop',
        displayName: 'Kasm Desktop',
        image: 'docker.io/kasmweb/desktop:1.16.0',
        enabled: true,
        protocols: ['kasmvnc'],
      },
    ]);
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Kasm Desktop/ }));
    expect(imageInput()).toHaveValue('docker.io/kasmweb/desktop:1.16.0');

    await openProtocolsTab();
    expectKasmvncOnly();
  });

  it('never fills the protocols of an existing template on a pick, even an empty list', async () => {
    renderWithProviders(<TemplateEditor isNew={false} initial={initial} onClose={() => {}} />);
    await openCatalog();
    await userEvent.click(await screen.findByRole('option', { name: /Chromium/ }));
    expect(imageInput()).toHaveValue('ghcr.io/acme/chromium:126');

    expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();
  });

  it('the apply button still fills the empty list of an existing template', async () => {
    renderWithProviders(<TemplateEditor isNew={false} initial={initial} onClose={() => {}} />);
    await openCatalog();
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );
    await openProtocolsTab();
    expect(screen.getByRole('button', { name: /^vnc/ })).toBeInTheDocument();
    expect(screen.getByDisplayValue('5901')).toBeInTheDocument();
  });

  it('adds nothing for a typed reference, a catalog one included', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);
    await openCatalog();
    for (const value of ['ghcr.io/acme/chromium:126', 'docker.io/acme/other:1']) {
      fireEvent.change(imageInput(), { target: { value } });
      expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();
    }
  });
});

describe('TemplateEditor — identity prefill on catalog selection', () => {
  const selectFirefox = async () => {
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
  };
  const displayNameInput = () =>
    screen.getByRole('textbox', { name: en.admin.templatesPage.displayName });
  const descriptionInput = () =>
    screen.getByRole('textbox', { name: en.admin.templatesPage.description });

  it('fills empty displayName/description from the discovered image', async () => {
    renderWithProviders(
      <TemplateEditor
        isNew
        initial={{ ...initial, displayName: '', description: '' }}
        onClose={() => {}}
      />,
    );
    await selectFirefox();
    expect(displayNameInput()).toHaveValue('Firefox');
    expect(descriptionInput()).toHaveValue(
      'Managed, policy-hardened Firefox in a single-app kiosk session.',
    );
  });

  it('never overwrites a field the admin filled; each field decided independently', async () => {
    // displayName already typed, description still empty: only the
    // description is prefilled.
    renderWithProviders(
      <TemplateEditor isNew initial={{ ...initial, description: '' }} onClose={() => {}} />,
    );
    await selectFirefox();
    expect(displayNameInput()).toHaveValue('My Template');
    expect(descriptionInput()).toHaveValue(
      'Managed, policy-hardened Firefox in a single-app kiosk session.',
    );
  });

  it('leaves both fields untouched when the admin filled them', async () => {
    renderWithProviders(
      <TemplateEditor
        isNew
        initial={{ ...initial, description: 'Hand-written description.' }}
        onClose={() => {}}
      />,
    );
    await selectFirefox();
    expect(displayNameInput()).toHaveValue('My Template');
    expect(descriptionInput()).toHaveValue('Hand-written description.');
  });
});

describe('TemplateEditor — sectioned form', () => {
  const tp = en.admin.templatesPage;

  it('lists the seven tabs, opened on General, every former section under one of them', () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);

    expect([...document.querySelectorAll('[data-tab]')].map((tab) => tab.textContent)).toEqual([
      tp.tabGeneral,
      tp.tabConnection,
      tp.resources,
      tp.containers,
      tp.tabSchedule,
      tp.tabRights,
      tp.tabAdvanced,
    ]);
    expect(entry(tp.tabGeneral)).toHaveAttribute('aria-current', 'true');
    const advanced = document.querySelector('[data-panel="advanced"]')!;
    expect(
      [...advanced.querySelectorAll('[data-sub]')].map((sub) => sub.getAttribute('data-sub')),
    ).toEqual(['environment', 'workload', 'placement', 'homeVolume', 'imageProfile']);
    for (const title of [tp.env, tp.workload, tp.placement, tp.homeClaimSpec, tp.imageProfile]) {
      expect(within(advanced as HTMLElement).getByText(title)).toBeInTheDocument();
    }
    const rights = within(document.querySelector('[data-panel="rights"]') as HTMLElement);
    expect(rights.getByText(tp.overrides)).toBeInTheDocument();
    expect(rights.getByText(en.admin.usersPage.groups)).toBeInTheDocument();
  });

  it('a catalog prefill marks the Advanced tab with ●, then its two sections until the tab is left', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);

    const advanced = () => entry(tp.tabAdvanced);
    const marked = () =>
      [...document.querySelectorAll('[data-sub]')]
        .filter((sub) => sub.textContent?.includes(tp.prefillBadge))
        .map((sub) => sub.getAttribute('data-sub'));
    expect(advanced().textContent).not.toContain('●');

    await userEvent.click(screen.getByRole('button', { name: tp.imageCatalog }));
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(screen.getByRole('button', { name: tp.applyRecommendation }));

    // YAML and env rows/suggestions landed in a hidden tab: it signals it,
    // and says where once opened.
    expect(advanced().textContent).toContain('●');
    await userEvent.click(advanced());
    expect(advanced().textContent).not.toContain('●');
    expect(marked()).toEqual(['environment', 'workload']);

    // Seen and left: acknowledged.
    await userEvent.click(entry(tp.tabGeneral));
    expect(advanced().textContent).not.toContain('●');
    expect(marked()).toEqual([]);
  });

  it('counts the sidecar + init containers on the Containers tab, nothing at 0', async () => {
    renderWithProviders(
      <TemplateEditor
        isNew={false}
        initial={{
          ...withVnc,
          workload: {
            sidecars: [{ name: 'helper', image: 'busybox' }],
            initContainers: [
              { name: 'seed', image: 'busybox' },
              { name: 'warm', image: 'busybox' },
            ],
          },
        }}
        onClose={() => {}}
      />,
    );
    expect(entry(tp.containers).textContent).toBe(`${tp.containers} 3`);

    // The counter follows the workload YAML the Containers tab reads;
    // an empty list (or YAML the form cannot read) shows no pill.
    const textarea = document.querySelector(
      '[data-sub="workload"] textarea',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'sidecars:\n  - name: helper\n' } });
    expect(entry(tp.containers).textContent).toBe(`${tp.containers} 1`);
    fireEvent.change(textarea, { target: { value: '' } });
    expect(entry(tp.containers).textContent).toBe(tp.containers);
    fireEvent.change(textarea, { target: { value: '{bad' } });
    expect(entry(tp.containers).textContent).toBe(tp.containers);
  });

  it('a submit with invalid workload YAML jumps to the Advanced tab, where its editor is', async () => {
    renderWithProviders(
      <TemplateEditor isNew initial={{ ...withVnc, image: 'img:1' }} onClose={() => {}} />,
    );

    // Type broken YAML into the (hidden) workload editor, then submit
    // from the default General section: the error must not stay burrowed
    // in an inactive panel.
    const textarea = document.querySelector(
      '[data-sub="workload"] textarea',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '{bad' } });
    expect(textarea).not.toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.getByText(tp.workloadInvalid)).toBeVisible();
    expect(textarea).toBeVisible();
    expect(entry(tp.tabAdvanced)).toHaveAttribute('aria-current', 'true');
    expect(entry(tp.tabGeneral)).not.toHaveAttribute('aria-current');
  });

  it('a submit without any protocol jumps to the Connection tab', async () => {
    renderWithProviders(
      <TemplateEditor isNew initial={{ ...initial, image: 'img:1' }} onClose={() => {}} />,
    );
    const saves = apiMock.api.post.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(apiMock.api.post.mock.calls).toHaveLength(saves);
    expect(entry(tp.tabConnection)).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText(tp.noProtocolsYet)).toBeVisible();
  });

  // The agent block is hidden on windows (a VM has no sidecar): one
  // declared while the template was linux must not be saved unseen.
  it('submits no agent block on a windows template', async () => {
    const agent = { files: { maxUploadSize: '2Gi' } };
    const input: TemplateInput = {
      ...initial,
      image: 'img:1',
      protocols: [{ name: 'vnc', port: 5901, default: true, agent }],
    };
    const saved = () =>
      (apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>).at(-1)![1];

    renderWithProviders(<TemplateEditor isNew initial={input} onClose={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(saved().protocols?.[0].agent).toEqual(agent);

    renderWithProviders(
      <TemplateEditor isNew initial={{ ...input, os: 'windows' }} onClose={() => {}} />,
    );
    await userEvent.click(screen.getAllByRole('button', { name: 'Save' }).at(-1)!);
    expect(saved().protocols).toEqual([{ name: 'vnc', port: 5901, default: true }]);
  });
});

describe('TemplateEditor — architecture nodeSelector prefill', () => {
  const workloadYaml = () =>
    (document.querySelector('[data-sub="workload"] textarea') as HTMLTextAreaElement).value;

  const selectImage = async (name: RegExp) => {
    await userEvent.click(await screen.findByRole('option', { name }));
  };

  it('stamps kubernetes.io/arch on single-arch selection and drops it on a multi-arch one', async () => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    // Firefox is amd64-only: the label lands in the workload YAML.
    await selectImage(/Firefox/);
    expect(workloadYaml()).toContain('kubernetes.io/arch: amd64');

    // Chromium is multi-arch: the stale constraint is removed (and the
    // now-empty workload text clears entirely).
    await userEvent.clear(screen.getByRole('textbox', { name: en.admin.templatesPage.image }));
    await selectImage(/Chromium/);
    expect(workloadYaml()).not.toContain('kubernetes.io/arch');
  });

  it('never touches other nodeSelector keys', async () => {
    const withWorkload: TemplateInput = {
      ...initial,
      workload: { nodeSelector: { zone: 'eu-west' } },
    };
    renderWithProviders(<TemplateEditor isNew initial={withWorkload} onClose={() => {}} />);
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    await selectImage(/Firefox/);
    expect(workloadYaml()).toContain('zone: eu-west');
    expect(workloadYaml()).toContain('kubernetes.io/arch: amd64');

    await userEvent.clear(screen.getByRole('textbox', { name: en.admin.templatesPage.image }));
    await selectImage(/Chromium/);
    expect(workloadYaml()).toContain('zone: eu-west');
    expect(workloadYaml()).not.toContain('kubernetes.io/arch');
  });

  // Picking an image writes the label by itself: all the more reason not
  // to write over what is no mapping. Firefox is amd64-only.
  it.each([
    ['a list', '- name: sidecar\n', '- name: sidecar\n'],
    ['a scalar', 'later\n', 'later\n'],
    ['a comment alone', '# nothing yet\n', 'nodeSelector:\n  kubernetes.io/arch: amd64\n'],
  ])('picking a single-arch image over a workload that is %s', async (_what, text, after) => {
    renderWithProviders(<TemplateEditor isNew initial={initial} onClose={() => {}} />);
    fireEvent.change(document.querySelector('[data-sub="workload"] textarea')!, {
      target: { value: text },
    });
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await selectImage(/Firefox/);
    expect(workloadYaml()).toBe(after);
  });
});

describe('TemplateEditor — home PVC spec YAML', () => {
  const tp = en.admin.templatesPage;
  const spec = {
    storageClassName: 'fast',
    accessModes: ['ReadWriteOnce'],
    resources: { requests: { storage: '10Gi' } },
    unknownField: { nested: true },
  };
  const withSpec: TemplateInput = {
    ...withVnc,
    image: 'img:1',
    homeVolume: { volumeClaimTemplate: { spec } },
  };

  const yaml = () =>
    document.querySelector('[data-sub="homeVolume"] textarea') as HTMLTextAreaElement;
  const type = (value: string) => fireEvent.change(yaml(), { target: { value } });
  const size = () => screen.getByLabelText(tp.homeSize);
  const storageClass = () => screen.getByLabelText(tp.storageClass);
  const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));
  const saved = () => apiMock.api.put.mock.calls.at(-1)?.[1] as TemplateInput;
  const open = () => {
    apiMock.api.put.mockClear();
    renderWithProviders(<TemplateEditor isNew={false} initial={withSpec} onClose={() => {}} />);
  };

  it('saves unknown fields untouched', async () => {
    open();
    // Something to save: a stored template left as it is has nothing.
    fireEvent.change(screen.getByLabelText(tp.description), { target: { value: 'mine' } });
    await save();
    expect(saved().homeVolume).toEqual(withSpec.homeVolume);
  });

  it('syncs both ways without reformatting the typed text', async () => {
    open();
    const typed = 'storageClassName:   slow  # mine\nresources: {requests: {storage: 20Gi}}\n';
    type(typed);
    expect(yaml().value).toBe(typed);
    expect(size()).toHaveValue('20Gi');
    expect(storageClass()).toHaveValue('slow');

    fireEvent.change(size(), { target: { value: '30Gi' } });
    expect(yaml().value).toContain('storage: 30Gi');

    type('');
    expect(size()).toHaveValue('');
    await save();
    expect(saved().homeVolume).toBeUndefined();
  });

  it.each(['{bad', '- a list'])(
    'invalid YAML %s blocks the save and locks General',
    async (bad) => {
      open();
      type(bad);
      expect(size()).toBeDisabled();
      expect(storageClass()).toBeDisabled();
      await save();
      expect(apiMock.api.put).not.toHaveBeenCalled();
      expect(entry(tp.tabAdvanced)).toHaveAttribute('aria-current', 'true');
      expect(screen.getByText(tp.homeClaimSpecInvalid)).toBeVisible();
      expect(yaml().value).toBe(bad);
    },
  );

  it('turning persistence off and on drops the invalid text', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    open();
    type('{bad');
    const toggle = screen.getByRole('checkbox', { name: tp.homePersistent });
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    expect(yaml().value).toContain('storageClassName: fast');
    expect(size()).toBeEnabled();
    confirm.mockRestore();
  });
});
