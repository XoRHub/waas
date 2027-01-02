// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { parse as parseYamlText, stringify as yamlText } from 'yaml';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { keepsItsSteps, stepButton, StepButtons, stepStates } from '@/test/steps';
import { createApiMock } from '@/test/apiMock';
import { protocolMeta } from '@/test/protocolMeta';
import en from '@/i18n/locales/en.json';
import type { CatalogImage } from '@/types';
import type { TemplateInput } from '@/hooks/useApi';
import { useToastStore } from '@/stores/toastStore';
import { TemplateEditor } from './TemplateEditor';

const apiMock = createApiMock();
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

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
afterEach(() => useToastStore.getState().dismiss());

/** The entry of one tab. Regex names: the ● injection badge and the
 * count pill join the entry's accessible name. */
const entry = (label: string) =>
  screen.getByRole('button', {
    name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  });

// A new template is asked for in steps, and only the steps passed are
// offered again: the tests reach one by its address, as a reload would.
const STEPS = ['desktop', 'connection', 'size', 'containers', 'access', 'options', 'check'];
const STEP_OF: Record<string, string> = {
  [en.admin.templatesPage.tabGeneral]: 'desktop',
  [en.admin.templatesPage.tabConnection]: 'connection',
  [en.admin.templatesPage.tabAdvanced]: 'options',
};
const renderNew = (input: TemplateInput, path = '/') =>
  renderWithProviders(
    <>
      <TemplateEditor isNew initial={input} onClose={() => {}} />
      <StepButtons names={Object.fromEntries(STEPS.map((id) => [`to ${id}`, id]))} />
    </>,
    path,
  );
const toStep = (id: string) =>
  userEvent.click(screen.getAllByRole('button', { name: `to ${id}` }).at(-1)!);
/** A tab of a stored template, or the step of a new one that holds it. */
const openSection = async (label: string) => {
  if (screen.queryAllByRole('button', { name: /^to / }).length > 0) await toStep(STEP_OF[label]);
  else await userEvent.click(entry(label));
};

const openProtocolsTab = () => openSection(en.admin.templatesPage.tabConnection);

describe('TemplateEditor — apply catalog recommendation', () => {
  it('prefills the workload YAML/env', async () => {
    renderNew(initial);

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
    // as a dashed suggestion instead (adoption tested separately).
    expect(screen.queryByDisplayValue('WAAS_DESKTOP_PASSWORD')).toBeNull();
    expect(screen.getByRole('button', { name: /WAAS_DESKTOP_PASSWORD/ })).toBeInTheDocument();
  });

  it('the pick adds the OS-allowed image protocols on a new template, dropping rdp (OS rule) and kasmvnc (exclusivity); the button filters the hints to them', async () => {
    renderNew(initial);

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
    expect(screen.getByRole('button', { name: /^VNC/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /RDP/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /KasmVNC/ })).toBeNull();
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
    renderNew(initial);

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
    renderNew(initial);

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Firefox/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );

    await openProtocolsTab();
    expect(screen.getByRole('button', { name: /^VNC/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /KasmVNC/ })).toBeNull();
  });

  it('still fills the protocols and the env of a template left without protocols', async () => {
    renderNew(initial);

    // The reference is typed, not picked: the button shows (it follows
    // the field value) while the protocol list is still empty.
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    fireEvent.change(screen.getByRole('combobox', { name: en.admin.templatesPage.image }), {
      target: { value: 'ghcr.io/acme/firefox:128' },
    });
    expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );
    await openProtocolsTab();
    expect(screen.getByRole('button', { name: /^VNC/ })).toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: /KasmVNC/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /RDP/ })).toBeNull();

    // rdp-only hints are filtered out entirely (row or suggestion).
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.queryByDisplayValue('RDP_DOMAIN')).toBeNull();
    expect(screen.queryByRole('button', { name: /RDP_DOMAIN/ })).toBeNull();

    // vnc hints still apply.
    expect(screen.getByRole('button', { name: /VNC_PW/ })).toBeInTheDocument();
  });

  it('adopts a suggestion on click: real row, description as value placeholder', async () => {
    renderNew(initial);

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
    renderNew(initialWithEnv);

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
    renderNew(withVnc);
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
    expect(useToastStore.getState().toast?.message).toBe(
      en.admin.templatesPage.recommendationInvalidYaml,
    );
    // Nothing half-applied either.
    await openSection(en.admin.templatesPage.tabAdvanced);
    expect(screen.queryByDisplayValue('WAAS_VNC_RESOLUTION')).toBeNull();
  });
});

describe('TemplateEditor — env suggestions vs existing entries', () => {
  it('drops a suggestion once another control wrote the same env name', async () => {
    renderNew(initial);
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
    renderNew(input);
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
  const imageInput = () => screen.getByRole('combobox', { name: en.admin.templatesPage.image });
  const expectKasmvncOnly = () => {
    expect(screen.getByRole('button', { name: /^KasmVNC/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^VNC/ })).toBeNull();
    expect(screen.getByDisplayValue('6901')).toBeInTheDocument();
  };

  it('fills a new template from the picked image, without any recommendation', async () => {
    renderNew(initial);
    await openCatalog();
    await userEvent.click(await screen.findByRole('option', { name: /Chromium/ }));
    expect(
      screen.queryByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    ).toBeNull();

    await openProtocolsTab();
    expectKasmvncOnly();
  });

  it('keeps the protocols it filled when another image is picked afterwards', async () => {
    renderNew(initial);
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
    renderNew(initial);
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
    expect(screen.getByRole('button', { name: /^VNC/ })).toBeInTheDocument();
    expect(screen.getByDisplayValue('5901')).toBeInTheDocument();
  });

  it('adds nothing for a typed reference, a catalog one included', async () => {
    renderNew(initial);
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
    renderNew({ ...initial, displayName: '', description: '' });
    await selectFirefox();
    expect(displayNameInput()).toHaveValue('Firefox');
    expect(descriptionInput()).toHaveValue(
      'Managed, policy-hardened Firefox in a single-app kiosk session.',
    );
  });

  it('suggests the identifier from the name filled in', async () => {
    renderNew({ ...initial, name: '', displayName: '', description: '' });
    await selectFirefox();
    expect(screen.getByLabelText(en.admin.templatesPage.name)).toHaveValue('firefox');
  });

  it('never overwrites a field the admin filled; each field decided independently', async () => {
    // displayName already typed, description still empty: only the
    // description is prefilled.
    renderNew({ ...initial, description: '' });
    await selectFirefox();
    expect(displayNameInput()).toHaveValue('My Template');
    expect(descriptionInput()).toHaveValue(
      'Managed, policy-hardened Firefox in a single-app kiosk session.',
    );
  });

  it('leaves both fields untouched when the admin filled them', async () => {
    renderNew({ ...initial, description: 'Hand-written description.' });
    await selectFirefox();
    expect(displayNameInput()).toHaveValue('My Template');
    expect(descriptionInput()).toHaveValue('Hand-written description.');
  });
});

describe('TemplateEditor — sectioned form', () => {
  const tp = en.admin.templatesPage;

  it('lists the seven tabs, opened on General, every former section under one of them', () => {
    renderWithProviders(<TemplateEditor isNew={false} initial={initial} onClose={() => {}} />);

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

  it('marks the tabs holding a change not saved yet, and the footer, until it is undone', () => {
    renderWithProviders(<TemplateEditor isNew={false} initial={withVnc} onClose={() => {}} />);
    const dotted = () =>
      [...document.querySelectorAll('[data-tab]')]
        .filter((tab) => tab.querySelector(`[role="img"][aria-label="${en.tabs.changed}"]`))
        .map((tab) => tab.getAttribute('data-tab'));
    expect(dotted()).toEqual([]);
    expect(screen.queryByText(en.app.unsaved)).toBeNull();

    const name = screen.getByLabelText<HTMLInputElement>(tp.displayName);
    const stored = name.value;
    fireEvent.change(name, { target: { value: `${stored} 2` } });
    expect(dotted()).toEqual(['general']);
    expect(entry(tp.tabGeneral)).toHaveAccessibleName(`${tp.tabGeneral} ${en.tabs.changed}`);
    expect(screen.getByText(en.app.unsaved)).toBeInTheDocument();

    // The workload is shown by two tabs: both hold its change.
    const workload = document.querySelector<HTMLTextAreaElement>('[data-sub="workload"] textarea')!;
    const text = workload.value;
    fireEvent.change(workload, { target: { value: 'sidecars:\n  - name: helper\n' } });
    expect(dotted()).toEqual(['general', 'containers', 'advanced']);

    fireEvent.change(workload, { target: { value: text } });
    fireEvent.change(name, { target: { value: stored } });
    expect(dotted()).toEqual([]);
    expect(screen.queryByText(en.app.unsaved)).toBeNull();
  });

  it('names each step on the check of a new template, with the way back to it', async () => {
    renderNew(withVnc, '/?step=check');
    const connection = within(screen.getByRole('region', { name: tp.steps.connection }));
    expect(connection.getByText(/VNC/)).toBeInTheDocument();
    await userEvent.click(
      connection.getByRole('button', {
        name: en.review.editSection.replace('{{section}}', tp.steps.connection),
      }),
    );
    expect(
      screen.getByRole('heading', { level: 2, name: tp.stepTitle.connection }),
    ).toBeInTheDocument();
  });

  it('a catalog prefill marks the Advanced tab with ●, then its two sections until the tab is left', async () => {
    renderWithProviders(<TemplateEditor isNew={false} initial={initial} onClose={() => {}} />);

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
    // And the tab says it holds a change not saved yet.
    expect(entry(tp.containers)).toHaveAccessibleName(`${tp.containers} 1 changed`);
    fireEvent.change(textarea, { target: { value: '' } });
    expect(entry(tp.containers)).toHaveAccessibleName(`${tp.containers} changed`);
    fireEvent.change(textarea, { target: { value: '{bad' } });
    expect(entry(tp.containers)).toHaveAccessibleName(`${tp.containers} changed`);
  });

  it('a submit with invalid workload YAML jumps to the Advanced tab, where its editor is', async () => {
    renderWithProviders(
      <TemplateEditor isNew={false} initial={{ ...withVnc, image: 'img:1' }} onClose={() => {}} />,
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
      <TemplateEditor isNew={false} initial={{ ...initial, image: 'img:1' }} onClose={() => {}} />,
    );
    apiMock.api.put.mockClear();
    // Something to save: a stored template left as it is has nothing.
    fireEvent.change(screen.getByLabelText(tp.description), { target: { value: 'mine' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
    expect(entry(tp.tabConnection)).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText(tp.noProtocolsYet)).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(tp.protocolRequired);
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

    renderNew(input, '/?step=check');
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    expect(saved().protocols?.[0].agent).toEqual(agent);

    renderNew({ ...input, os: 'windows' }, '/?step=check');
    await userEvent.click(screen.getAllByRole('button', { name: en.app.create }).at(-1)!);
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
    renderNew(initial);
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    // Firefox is amd64-only: the label lands in the workload YAML.
    await selectImage(/Firefox/);
    expect(workloadYaml()).toContain('kubernetes.io/arch: amd64');

    // Chromium is multi-arch: the stale constraint is removed (and the
    // now-empty workload text clears entirely).
    await userEvent.clear(screen.getByRole('combobox', { name: en.admin.templatesPage.image }));
    await selectImage(/Chromium/);
    expect(workloadYaml()).not.toContain('kubernetes.io/arch');
  });

  it('never touches other nodeSelector keys', async () => {
    const withWorkload: TemplateInput = {
      ...initial,
      workload: { nodeSelector: { zone: 'eu-west' } },
    };
    renderNew(withWorkload);
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }),
    );
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    await selectImage(/Firefox/);
    expect(workloadYaml()).toContain('zone: eu-west');
    expect(workloadYaml()).toContain('kubernetes.io/arch: amd64');

    await userEvent.clear(screen.getByRole('combobox', { name: en.admin.templatesPage.image }));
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
    renderNew(initial);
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

describe('TemplateEditor — a new template, step by step', () => {
  const tp = en.admin.templatesPage;
  const next = () =>
    userEvent.click(screen.getByRole('button', { name: en.portal.create.continue }));
  const at = (id: keyof typeof tp.stepTitle) =>
    expect(screen.getByRole('heading', { level: 2, name: tp.stepTitle[id] })).toBeInTheDocument();
  const workload = () =>
    document.querySelector('[data-sub="workload"] textarea') as HTMLTextAreaElement;

  it('walks the seven steps, each checking its own before Continue, and keeps the values on the way back', async () => {
    apiMock.api.post.mockClear();
    renderNew({ name: '', displayName: '', os: 'linux', image: '' });
    expect(
      [...document.querySelectorAll('[data-step]')].map((el) => el.getAttribute('data-step')),
    ).toEqual(STEPS);

    // Desktop owns the required names: nothing of a later step is asked yet.
    await next();
    at('desktop');
    expect(screen.getByLabelText(tp.displayName)).toBeInvalid();
    fireEvent.change(screen.getByRole('combobox', { name: tp.image }), {
      target: { value: 'img:1' },
    });
    fireEvent.change(screen.getByLabelText(tp.displayName), { target: { value: 'Fresh' } });
    fireEvent.change(screen.getByLabelText(tp.name), { target: { value: 'fresh' } });
    await next();
    at('connection');

    // Connection owns the protocol the server requires.
    await next();
    at('connection');
    expect(screen.getByRole('alert')).toHaveTextContent(tp.protocolRequired);
    await userEvent.click(screen.getByRole('button', { name: `+ ${en.protocolTabs.add}` }));
    await userEvent.click(screen.getByRole('button', { name: 'VNC' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await next();
    at('size');
    await next();
    at('containers');
    await next();
    at('access');
    await next();
    at('options');

    // Options owns the texts of the advanced sections.
    fireEvent.change(workload(), { target: { value: '{bad' } });
    await next();
    at('options');
    expect(screen.getByText(tp.workloadInvalid)).toBeVisible();
    fireEvent.change(workload(), { target: { value: 'nodeSelector:\n  disk: ssd\n' } });
    await next();
    at('check');
    const summary = within(document.querySelector<HTMLElement>('[data-step="check"]')!);
    expect(summary.getByText('img:1')).toBeVisible();
    expect(summary.getByText('fresh')).toBeVisible();
    expect(apiMock.api.post).not.toHaveBeenCalled();

    // Back, by the button or by a step already passed: nothing typed is lost.
    await userEvent.click(screen.getByRole('button', { name: en.portal.create.back }));
    at('options');
    expect(workload()).toHaveValue('nodeSelector:\n  disk: ssd\n');
    await userEvent.click(stepButton(tp.steps.desktop));
    at('desktop');
    expect(screen.getByLabelText(tp.displayName)).toHaveValue('Fresh');

    await toStep('check');
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    expect(apiMock.api.post.mock.calls.at(-1)![1]).toMatchObject({
      name: 'fresh',
      displayName: 'Fresh',
      image: 'img:1',
      protocols: [{ name: 'vnc', port: 5901 }],
      workload: { nodeSelector: { disk: 'ssd' } },
    });
  });

  it('keeps its steps accepted on the way back, each holding what it needs', async () => {
    renderNew({ ...withVnc, image: 'img:1' });
    for (let step = 0; step < 6; step++) await next();
    const port = () => screen.getByLabelText(tp.port);
    const type = (value: string) => fireEvent.change(port(), { target: { value } });
    await keepsItsSteps({
      names: Object.values(tp.steps),
      spoil: () => type('70000'),
      mend: () => type('5902'),
      kept: () => expect(port()).toHaveValue(5901),
    });
  });

  it('keeps its steps accepted through the YAML, but one it made invalid', async () => {
    renderNew({ ...withVnc, image: 'img:1' });
    await next();
    await next();
    const mode = (name: string) => userEvent.click(screen.getByRole('button', { name }));
    await mode('YAML');
    const yaml = screen.getByLabelText<HTMLTextAreaElement>(tp.yaml.label);
    const typed = parseYamlText(yaml.value) as TemplateInput;
    fireEvent.change(yaml, { target: { value: yamlText({ ...typed, protocols: [] }) } });
    await mode(en.admin.editor.modeSteps);
    expect(stepStates().slice(0, 4)).toEqual(['done', 'reached', 'current', 'never']);
  });

  it('the last step sends back to the step whose field is wrong, wherever it was reached from', async () => {
    apiMock.api.post.mockClear();
    renderNew({ ...withVnc, displayName: '', image: 'img:1' }, '/?step=check');
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    at('desktop');
    expect(screen.getByLabelText(tp.displayName)).toBeVisible();
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('holds every section of the tabs, the schedule and the advanced ones under Options', () => {
    renderNew(initial);
    const options = document.querySelector('[data-step="options"]')!;
    expect(
      [...options.querySelectorAll('[data-sub]')].map((sub) => sub.getAttribute('data-sub')),
    ).toEqual(['schedule', 'environment', 'workload', 'placement', 'homeVolume', 'imageProfile']);
    // The home volume is asked with the size, not with the names.
    const step = (id: string) =>
      within(document.querySelector<HTMLElement>(`[data-step="${id}"]`)!);
    expect(step('size').getByLabelText(tp.homeMountPath)).toBeInTheDocument();
    expect(step('desktop').queryByLabelText(tp.homeMountPath)).toBeNull();
    expect(step('desktop').getByLabelText(tp.displayName)).toBeInTheDocument();
    expect(step('size').queryByLabelText(tp.displayName)).toBeNull();
  });

  it('repeats on the last step that a protocol is experimental, from the registry flag', async () => {
    // A served flag, not a list of names: a protocol that graduates loses it.
    apiMock.route(
      '/api/v1/meta/protocols',
      protocolMeta.map((p) => ({ ...p, experimental: p.name === 'vnc' })),
    );
    renderNew(
      {
        ...initial,
        image: 'img:1',
        protocols: [
          { name: 'vnc', port: 5901, default: true },
          { name: 'kasmvnc', port: 6901 },
        ],
      },
      '/?step=check',
    );
    const summary = within(document.querySelector<HTMLElement>('[data-step="check"]')!);
    expect(await summary.findByText(/^VNC is experimental/)).toBeVisible();
    expect(summary.queryByText(/^KasmVNC is experimental/)).toBeNull();
  });

  it('previews the card as the portal shows it: its state and its protocol badge', async () => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
    const description = 'A hardened browser, for a throwaway session.';
    renderNew({
      ...initial,
      image: 'img:1',
      description,
      protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
    });
    const card = within(screen.getByRole('heading', { name: tp.preview }).closest('section')!);
    expect(card.getByText(en.portal.phase.Running)).toBeInTheDocument();
    expect(card.getByText(description)).toHaveAttribute('title', description);
    expect(card.getByText('KasmVNC')).toBeInTheDocument();
    expect(await card.findByText(tp.experimental)).toHaveClass('sr-only');
  });

  it('previews on the access step what the user will be able to change', async () => {
    apiMock.route('/api/v1/meta/override-fields', [
      { name: 'resources', description: '' },
      { name: 'brandNew', description: '' },
    ]);
    renderNew(withVnc, '/?step=access');
    const preview = () =>
      within(screen.getByRole('heading', { name: tp.rightsPreview }).closest('section')!);
    expect(preview().getByText(tp.rightsPreviewNone)).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('checkbox', { name: 'resources' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'brandNew' }));
    expect(preview().getByText(en.portal.runtime.resources)).toBeInTheDocument();
    // A field the portal has no words for yet keeps its name.
    expect(preview().getByText('brandNew')).toBeInTheDocument();
    expect(preview().getByText(tp.rightsPreviewNote)).toBeInTheDocument();

    await toStep('size');
    expect(screen.queryByRole('heading', { name: tp.rightsPreview })).toBeNull();
  });
});

describe('TemplateEditor — the whole template as YAML', () => {
  const tp = en.admin.templatesPage;
  // Every field of the payload, those the form has no control for included
  // (a config on vnc, podSecurity, the claim metadata and access modes, a
  // Secret reference, the ports of a sidecar).
  const rich: TemplateInput = {
    name: 'rich',
    displayName: 'Rich',
    description: 'Every field',
    logo: 'file:logo.png',
    allowedGroups: ['team-a', 'team-b'],
    os: 'linux',
    image: 'img:1',
    requests: { cpu: '500m' },
    limits: { cpu: '2', memory: '4Gi' },
    env: [
      { name: 'A', value: '1' },
      { name: 'TOKEN', valueFrom: { secretKeyRef: { name: 'tokens', key: 'api' } } },
    ],
    workload: {
      kind: 'StatefulSet',
      nodeSelector: { disk: 'ssd' },
      securityContext: { readOnlyRootFilesystem: true },
      sidecars: [{ name: 'proxy', image: 'proxy:1', ports: [{ containerPort: 8080 }] }],
    },
    protocols: [
      {
        name: 'vnc',
        port: 5901,
        default: true,
        params: { 'color-depth': '24' },
        userParams: ['cat:audio'],
        credentialsSecretRef: 'vnc-creds',
        exposeAudioPort: true,
        config: 'first: 1\nsecond: "two"\n',
        options: { 'local-cursor': 'true' },
        agent: {
          enabled: true,
          resources: { requests: { cpu: '10m' }, limits: { memory: '64Mi' } },
          files: { maxUploadSize: '2Gi' },
        },
      },
    ],
    overrides: { allowedFields: ['resources'], owner: 'alice' },
    schedule: { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5'], downtime: ['0 19 * * 1-5'] },
    placement: {
      namespace: 'waas-{user}',
      namespaceLabels: { team: 'a' },
      namespaceAnnotations: { note: 'kept' },
      cleanup: 'Delete',
      podSecurity: { enforce: 'baseline', warn: 'restricted' },
    },
    homeVolume: {
      mountPath: '/data',
      volumeClaimTemplate: {
        metadata: { labels: { backup: 'yes' } },
        spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '20Gi' } } },
      },
    },
    imageProfile: { user: 'dev', uid: 1001, gid: 1002 },
  };

  const open = (input = rich) => {
    apiMock.api.put.mockClear();
    renderWithProviders(<TemplateEditor isNew={false} initial={input} onClose={() => {}} />);
  };
  const mode = (name: string) =>
    userEvent.click(
      within(screen.getByRole('group', { name: en.admin.editor.mode })).getByRole('button', {
        name,
      }),
    );
  const editor = () => screen.getByLabelText<HTMLTextAreaElement>(tp.yaml.label);
  const type = (value: string) => fireEvent.change(editor(), { target: { value } });
  const saveButton = () => screen.getByRole('button', { name: en.app.save });
  const saved = () => apiMock.api.put.mock.calls.at(-1)?.[1] as TemplateInput;

  it('shows the payload the form saves, every field of it, and changes nothing by itself', async () => {
    open();
    await mode('YAML');
    expect(parseYamlText(editor().value)).toEqual(rich);
    expect(saveButton()).toBeDisabled();

    await mode(en.admin.editor.modeForm);
    expect(screen.queryByLabelText(tp.yaml.label)).toBeNull();
    expect(saveButton()).toBeDisabled();
  });

  it('keeps the values both ways, and loses no field on the way to the save', async () => {
    open();
    await mode('YAML');
    type(editor().value.replace('Every field', 'Typed in YAML'));
    await mode(en.admin.editor.modeForm);
    expect(screen.getByLabelText(tp.description)).toHaveValue('Typed in YAML');

    fireEvent.change(screen.getByLabelText(tp.displayName), { target: { value: 'Richer' } });
    await mode('YAML');
    const changed = { ...rich, description: 'Typed in YAML', displayName: 'Richer' };
    expect(parseYamlText(editor().value)).toEqual(changed);

    await mode(en.admin.editor.modeForm);
    await userEvent.click(saveButton());
    expect(saved()).toEqual(changed);
  });

  it('keeps the catalog picked from while the YAML is only read; a template edited there has it chosen again', async () => {
    const image = 'ghcr.io/acme/firefox:128';
    const twin = { ...catalogs[0], name: 'twin', displayName: 'Twin' };
    apiMock.route('/api/v1/admin/images', [catalogs[0], twin]);
    open({ ...rich, image });
    const apply = () => screen.queryByRole('button', { name: tp.applyRecommendation });
    await screen.findByText('All catalogs (4 images)');
    expect(apply()).toBeNull();
    await userEvent.click(screen.getByRole('combobox', { name: tp.image }));
    await userEvent.click(screen.getByRole('option', { name: /Firefox.*Twin/ }));
    expect(apply()).toBeInTheDocument();

    await mode('YAML');
    await mode(en.admin.editor.modeForm);
    expect(apply()).toBeInTheDocument();

    // Mounted anew: the image is a typed one, two catalogs list it.
    await mode('YAML');
    type(editor().value.replace('Every field', 'Typed in YAML'));
    await mode(en.admin.editor.modeForm);
    expect(screen.getByRole('combobox', { name: tp.image })).toHaveValue(image);
    expect(apply()).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: tp.imageCatalog }));
    await userEvent.click(screen.getByRole('option', { name: /^Twin/ }));
    expect(apply()).toBeInTheDocument();
  });

  it('saves from the YAML itself, by the rules of the form', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    open();
    await mode('YAML');

    // No protocol: the server would refuse it.
    type(yamlText({ ...rich, protocols: [] }));
    await userEvent.click(saveButton());
    expect(screen.getByRole('alert')).toHaveTextContent(tp.protocolRequired);
    expect(apiMock.api.put).not.toHaveBeenCalled();

    // The stored template keeps a persistent home: dropping it asks first.
    type(yamlText({ ...rich, homeVolume: { enabled: false } }));
    await userEvent.click(saveButton());
    expect(confirm).toHaveBeenCalledWith(tp.homeDisableConfirm);
    expect(apiMock.api.put).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await userEvent.click(saveButton());
    expect(saved().homeVolume).toEqual({ enabled: false });
    confirm.mockRestore();

    // A windows VM always boots with its volume.
    type(
      yamlText({
        ...rich,
        os: 'windows',
        protocols: withVnc.protocols,
        homeVolume: { enabled: false },
      }),
    );
    expect(screen.getByText('homeVolume.enabled: not on a Windows template')).toBeInTheDocument();
  });

  it('reads a key left empty as one left out, at any depth of what it knows', async () => {
    open();
    await mode('YAML');
    type(
      yamlText({
        ...rich,
        logo: null,
        protocols: [{ name: 'vnc', port: 5901, agent: null, params: { depth: null } }],
        placement: { namespace: null, namespaceLabels: { team: null } },
        // A passthrough is the server's to read.
        workload: { kind: null, nodeSelector: { disk: null } },
      }),
    );
    await userEvent.click(saveButton());
    expect(saved()).toEqual({
      ...rich,
      logo: undefined,
      protocols: [{ name: 'vnc', port: 5901, params: {} }],
      placement: { namespaceLabels: {} },
      workload: { nodeSelector: { disk: null } },
    });
  });

  it('a change undone in the YAML is no change', async () => {
    open();
    await mode('YAML');
    type(editor().value.replace('Every field', 'Typed in YAML'));
    await mode(en.admin.editor.modeForm);
    expect(saveButton()).toBeEnabled();
    await mode('YAML');
    type(editor().value.replace('Typed in YAML', 'Every field'));
    await mode(en.admin.editor.modeForm);
    expect(saveButton()).toBeDisabled();
  });

  it('draws the form of what a passthrough holds, or says it cannot and keeps the text', async () => {
    open();
    await mode('YAML');
    const sidecar = (more: object) =>
      yamlText({
        ...rich,
        schedule: { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5 '] },
        workload: { sidecars: [{ name: 'proxy', image: 'proxy:1', ...more }] },
      });
    type(sidecar({ volumeMounts: { name: 'home' } }));
    await mode(en.admin.editor.modeForm);
    expect(screen.getByPlaceholderText('0 8 * * 1-5')).toHaveValue('0 8 * * 1-5 ');

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mode('YAML');
    type(sidecar({ env: 5 }));
    await mode(en.admin.editor.modeForm);
    expect(screen.getByRole('alert')).toHaveTextContent(tp.yaml.formBroken);
    await mode('YAML');
    expect(parseYamlText(editor().value).workload.sidecars[0].env).toBe(5);
    type(sidecar({}));
    await mode(en.admin.editor.modeForm);
    expect(screen.getByLabelText(tp.description)).toBeInTheDocument();
    logged.mockRestore();
  });

  it.each<[string, (text: string) => string, string | undefined]>([
    ['an unknown key', (text) => `${text}colour: red\n`, 'colour: unknown key'],
    [
      'an unknown key further down',
      (text) => text.replace('podSecurity:', 'podSecurty:'),
      'placement.podSecurty: unknown key',
    ],
    [
      'a value of the wrong type',
      (text) => text.replace('port: 5901', 'port: "5901"'),
      'protocols[0].port: must be a number',
    ],
    ['a required key left out', (text) => text.replace('image: img:1\n', ''), 'image: required'],
    [
      'a required text left empty',
      (text) => text.replace('name: A', 'name: ""'),
      'env[0].name: required',
    ],
    [
      'an empty list item',
      (text) => text.replace('  - team-a\n', '  -\n'),
      'allowedGroups[0]: empty list item',
    ],
    [
      'what is no number',
      (text) => text.replace('uid: 1001', 'uid: .nan'),
      'imageProfile.uid: must be a number',
    ],
    ['a key of every object', (text) => `${text}constructor: {}\n`, 'constructor: unknown key'],
    [
      'an unknown key of the workload',
      (text) => text.replace('nodeSelector:', 'nodeSelctor:'),
      'workload.nodeSelctor: unknown key',
    ],
    [
      'a merge key, in a passthrough too',
      (text) => text.replace('disk: ssd', '<<: { disk: ssd }'),
      en.admin.editor.mergeKey.replace('{{field}}', 'workload.nodeSelector.<<'),
    ],
    [
      'a container without image',
      (text) => text.replace('      image: proxy:1\n', ''),
      'workload.sidecars[0].image: required',
    ],
    [
      'two containers of one name',
      (text) =>
        text.replace('  sidecars:', '  initContainers: [{ name: proxy, image: i }]\n  sidecars:'),
      `proxy: ${tp.sidecarDuplicateName}`,
    ],
    [
      'an agent on windows',
      (text) => text.replace('os: linux', 'os: windows'),
      'protocols[0].agent: not on a Windows template',
    ],
    [
      'a workload the form refuses',
      (text) => text.replace('kind: StatefulSet', 'kind: Job'),
      en.admin.templatesPage.workloadKindInvalid.replace('{{kind}}', 'Job'),
    ],
    [
      'another name',
      (text) => text.replace('name: rich', 'name: other'),
      en.admin.templatesPage.yaml.nameFixed.replace('{{name}}', 'rich'),
    ],
    ['YAML that does not parse', () => 'name: rich\n  bad: [', undefined],
  ])(
    '%s is said, holds the switch back and the save, and keeps the text',
    async (_what, change, message) => {
      open();
      await mode('YAML');
      const text = change(editor().value);
      expect(text).not.toBe(editor().value);
      type(text);
      if (message) expect(screen.getByText(message)).toBeInTheDocument();

      await mode(en.admin.editor.modeForm);
      expect(editor()).toHaveValue(text);
      expect(screen.getByRole('alert')).toHaveTextContent(
        en.admin.editor.fix.replace(' {{issue}}', ''),
      );
      if (message) expect(screen.getByRole('alert')).toHaveTextContent(message);

      await userEvent.click(saveButton());
      expect(apiMock.api.put).not.toHaveBeenCalled();
      expect(editor()).toHaveValue(text);
    },
  );

  it('a text of the form that does not read has no YAML to become: it is shown instead', async () => {
    open();
    fireEvent.change(document.querySelector('[data-sub="workload"] textarea')!, {
      target: { value: '{bad' },
    });
    await mode('YAML');
    expect(screen.queryByLabelText(tp.yaml.label)).toBeNull();
    expect(entry(tp.tabAdvanced)).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText(tp.workloadInvalid)).toBeVisible();
  });

  it('offers the steps or the YAML on a new template, the values kept', async () => {
    apiMock.api.post.mockClear();
    renderNew({ ...withVnc, image: 'img:1' });
    await mode('YAML');
    expect(screen.queryByRole('navigation')).toBeNull();
    type(editor().value.replace('My Template', 'Named in YAML'));
    await mode(en.admin.editor.modeSteps);
    expect(screen.getByLabelText(tp.displayName)).toHaveValue('Named in YAML');

    // The name of a new template is still to choose, in YAML too.
    await mode('YAML');
    type(editor().value.replace('name: my-template', 'name: other'));
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    expect(apiMock.api.post.mock.calls.at(-1)![1]).toMatchObject({
      name: 'other',
      displayName: 'Named in YAML',
    });
  });

  const blank = { ...withVnc, name: '', displayName: '', image: '' };
  const missing = () => screen.queryByText('name: required');

  it('holds the issues of a new template until its YAML is edited', async () => {
    renderNew(blank);
    await mode('YAML');
    expect(missing()).toBeNull();

    type(`${editor().value}\n`);
    expect(missing()).toBeInTheDocument();
  });

  it('refuses to create an untouched new template, and then says why', async () => {
    apiMock.api.post.mockClear();
    renderNew(blank);
    await mode('YAML');
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    expect(apiMock.api.post).not.toHaveBeenCalled();
    expect(missing()).toBeInTheDocument();
  });

  it('goes back to the steps from an untouched new template', async () => {
    renderNew(blank);
    await mode('YAML');
    await mode(en.admin.editor.modeSteps);
    expect(screen.queryByLabelText(tp.yaml.label)).toBeNull();
  });
});
