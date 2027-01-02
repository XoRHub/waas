// @vitest-environment jsdom
import { useState, type FormEvent } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import type { CatalogImage, DeploymentRecommendation } from '@/types';
import { CatalogImageField, type PickedImage } from './CatalogImageField';

const firefoxRecommendation: DeploymentRecommendation = {
  podSecurityContext: { runAsUser: 1000 },
  securityContext: { readOnlyRootFilesystem: true },
  volumes: [{ name: 'tmp', mountPath: '/tmp' }],
  env: [{ name: 'RDP_DOMAIN', protocols: ['rdp'] }],
};

// A vendored-style entry: carries a recommendation but no per-image
// protocols (the server had no tagged hints to derive from).
const edgeRecommendation: DeploymentRecommendation = {
  podSecurityContext: { runAsUser: 1000 },
};

// A kasmvnc image: kasmvnc is never derived from hints (exception by
// nature), so its per-image protocols are empty and the [kasmvnc]
// entry-level list is what the prefill must carry.
const kasmRecommendation: DeploymentRecommendation = {
  podSecurityContext: { runAsUser: 1000 },
};

// Two versions of one entry with distinct recommendations.
const stableRecommendation: DeploymentRecommendation = { podSecurityContext: { runAsUser: 1 } };
const betaRecommendation: DeploymentRecommendation = { podSecurityContext: { runAsUser: 2 } };

const apiMock = createApiMock();
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

// One catalog per mode, plus a disabled one that must never be offered.
const catalogs: CatalogImage[] = [
  {
    name: 'browsers',
    displayName: 'Browsers',
    registry: 'ghcr.io/acme/',
    enabled: true,
    architectures: ['amd64', 'arm64'],
    protocols: ['rdp'],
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
        protocols: ['vnc'],
        recommended: firefoxRecommendation,
      },
      {
        image: 'ghcr.io/acme/chromium:126',
        app: 'chromium',
        displayName: 'Chromium',
        version: '126',
        os: 'linux',
      },
      {
        image: 'ghcr.io/acme/edge:127',
        app: 'edge',
        displayName: 'Edge',
        version: '127',
        os: 'linux',
        recommended: edgeRecommendation,
      },
    ],
  },
  {
    name: 'kasm',
    displayName: 'Kasm',
    registry: 'ghcr.io/acme/',
    enabled: true,
    architectures: ['amd64'],
    protocols: ['kasmvnc'],
    discovered: [
      {
        image: 'ghcr.io/acme/kasm-terminal:1',
        app: 'terminal',
        displayName: 'Terminal',
        version: '1',
        os: 'linux',
        recommended: kasmRecommendation,
      },
    ],
  },
  // A versioned entry (three rows sharing defaultImage, default not
  // first in API order) next to an unversioned one.
  {
    name: 'mail',
    displayName: 'Mail',
    registry: 'ghcr.io/acme/',
    enabled: true,
    architectures: ['amd64'],
    discovered: [
      {
        image: 'ghcr.io/acme/thunderbird:1.2.0-beta1',
        displayName: 'Thunderbird',
        version: '1.2.0-beta1',
        channel: 'edge',
        compatible: true,
        architectures: ['arm64'],
        recommended: betaRecommendation,
        defaultImage: 'ghcr.io/acme/thunderbird:1.1.0',
      },
      {
        image: 'ghcr.io/acme/thunderbird:1.1.0',
        displayName: 'Thunderbird',
        description: 'Mail client',
        version: '1.1.0',
        channel: 'stable',
        architectures: ['amd64', 'arm64'],
        recommended: stableRecommendation,
        defaultImage: 'ghcr.io/acme/thunderbird:1.1.0',
      },
      {
        image: 'ghcr.io/acme/thunderbird:0.9.0',
        displayName: 'Thunderbird',
        version: '0.9.0',
        compatible: false,
        waas: '>=9.0',
        defaultImage: 'ghcr.io/acme/thunderbird:1.1.0',
      },
      {
        image: 'ghcr.io/acme/thunderbird:1.0.0',
        displayName: 'Thunderbird',
        description: 'Mail client',
        version: '1.0.0',
        channel: 'stable',
        deprecated: true,
        compatible: false,
        waas: '>=0.1 <0.2',
        defaultImage: 'ghcr.io/acme/thunderbird:1.1.0',
      },
      {
        image: 'ghcr.io/acme/calendar:3',
        displayName: 'Calendar',
        version: '3',
      },
      // A versioned entry with a single, deprecated version: no select.
      {
        image: 'ghcr.io/acme/notes:2',
        displayName: 'Notes',
        version: '2',
        deprecated: true,
        defaultImage: 'ghcr.io/acme/notes:2',
      },
    ],
  },
  {
    name: 'ubuntu',
    displayName: 'Ubuntu Desktop',
    image: 'docker.io/acme/ubuntu:24.04',
    enabled: true,
    architectures: ['arm64'],
    protocols: ['vnc'],
  },
  {
    name: 'legacy',
    displayName: 'Legacy',
    image: 'docker.io/acme/legacy:1',
    enabled: false,
  },
];

// The image input is controlled by the parent (the value IS the fuzzy
// query), so the tests need the real round-trip, not a bare spy.
function Harness({
  initial,
  onChange,
  onProtocols,
  onApplyRecommendation,
  onArchitectures,
  onIdentity,
  picked,
}: {
  initial: string;
  picked?: PickedImage;
  onChange: (v: string) => void;
  onProtocols?: (imageProtocols: string[]) => void;
  onApplyRecommendation?: (recommended: DeploymentRecommendation, imageProtocols: string[]) => void;
  onArchitectures?: (architectures: string[]) => void;
  onIdentity?: (displayName: string, description: string) => void;
}) {
  const [image, setImage] = useState(initial);
  const [pending, setPending] = useState(picked);
  return (
    <CatalogImageField
      image={image}
      onChange={(v) => {
        onChange(v);
        setImage(v);
      }}
      onProtocols={onProtocols}
      onApplyRecommendation={onApplyRecommendation}
      onArchitectures={onArchitectures}
      onIdentity={onIdentity}
      picked={pending}
      onPicked={() => setPending(undefined)}
    />
  );
}

function renderField(initial = '', picked?: PickedImage) {
  const onChange = vi.fn();
  const onProtocols = vi.fn();
  const onApplyRecommendation = vi.fn();
  const onArchitectures = vi.fn();
  const onIdentity = vi.fn();
  renderWithProviders(
    <Harness
      initial={initial}
      onChange={onChange}
      onProtocols={onProtocols}
      onApplyRecommendation={onApplyRecommendation}
      onArchitectures={onArchitectures}
      onIdentity={onIdentity}
      picked={picked}
    />,
  );
  return { onChange, onProtocols, onApplyRecommendation, onArchitectures, onIdentity };
}

// A string name is an exact match: never collides with "Image catalog".
const imageInput = () => screen.getByRole('combobox', { name: en.admin.templatesPage.image });

async function openPicker() {
  await userEvent.click(screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }));
}

beforeEach(() => {
  apiMock.route('/api/v1/admin/images', catalogs);
});

describe('CatalogImageField', () => {
  it('offers only enabled catalogs, all of them by default', async () => {
    renderField();
    await openPicker();
    await screen.findByRole('option', { name: /Browsers/ });
    // 3 + 1 + 3 entries and the single image: versions count once.
    const all = screen.getByRole('option', { name: 'All catalogs (8 images)' });
    expect(all).toHaveAttribute('aria-selected', 'true');
    expect(all.querySelector('img')).toBeNull();
    expect(screen.getByRole('option', { name: /Ubuntu Desktop/ }));
    expect(screen.queryByRole('option', { name: /Legacy/ })).toBeNull();
  });

  it('registry mode: typing in the image field fuzzy-filters, selecting fills the value', async () => {
    const { onChange } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    // The suggestions open on catalog selection, unfiltered.
    expect(screen.getByRole('option', { name: /Firefox/ }));
    await userEvent.type(imageInput(), 'chrom');
    expect(screen.queryByRole('option', { name: /Firefox/ })).toBeNull();

    await userEvent.click(screen.getByRole('option', { name: /Chromium/ }));
    expect(onChange).toHaveBeenLastCalledWith('ghcr.io/acme/chromium:126');
    expect(imageInput()).toHaveValue('ghcr.io/acme/chromium:126');
    // Selection closes the suggestions.
    expect(screen.queryByRole('listbox', { name: en.admin.templatesPage.image })).toBeNull();
  });

  it('single-image mode: selecting the catalog fills the image directly, no suggestions', async () => {
    const { onChange } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Ubuntu Desktop/ }));
    expect(onChange).toHaveBeenCalledWith('docker.io/acme/ubuntu:24.04');
    expect(screen.queryByRole('listbox', { name: en.admin.templatesPage.image })).toBeNull();
  });

  it('moves the catalog menu to the one of the picked image, until something is typed', async () => {
    renderField();
    const menu = () => screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog });
    await userEvent.click(imageInput());
    await userEvent.click((await screen.findAllByRole('option'))[0]!);
    expect(menu()).toHaveTextContent('Browsers');

    await userEvent.type(imageInput(), 'x');
    expect(menu()).toHaveTextContent('All catalogs');
  });

  it('shows a catalog chosen after a pick whole, until something is typed', async () => {
    renderField('registry.test/not-listed:1');
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    // The reference in the field is no search: the catalog is all there.
    const all = within(screen.getByRole('listbox')).getAllByRole('option').length;
    expect(all).toBe(3);

    await userEvent.type(imageInput(), 'x');
    expect(screen.queryByRole('listbox')?.children.length ?? 0).not.toBe(all);
  });

  it('a value matching no catalog entry is kept as-is, with the empty note shown', async () => {
    const { onChange } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    await userEvent.clear(imageInput());
    await userEvent.type(imageInput(), 'docker.io/zzz');
    expect(onChange).toHaveBeenLastCalledWith('docker.io/zzz');
    expect(screen.getByText(en.admin.templatesPage.imageSearchEmpty)).toBeInTheDocument();
  });

  it('going back to all the catalogs widens the search without touching the image value', async () => {
    const { onChange } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
    expect(screen.queryByRole('option', { name: /Terminal/ })).toBeNull();

    await openPicker();
    await userEvent.click(screen.getByRole('option', { name: /^All catalogs/ }));
    expect(screen.getByRole('option', { name: /Terminal/ })).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports the per-image architectures on selection, entry-level as fallback', async () => {
    const { onArchitectures } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    // Firefox carries its own list.
    await userEvent.click(screen.getByRole('option', { name: /Firefox/ }));
    expect(onArchitectures).toHaveBeenLastCalledWith(['amd64']);

    // Chromium has none: the entry-level list applies.
    await userEvent.clear(imageInput());
    await userEvent.click(await screen.findByRole('option', { name: /Chromium/ }));
    expect(onArchitectures).toHaveBeenLastCalledWith(['amd64', 'arm64']);

    // Free typing never reports architectures.
    onArchitectures.mockClear();
    await userEvent.clear(imageInput());
    await userEvent.type(imageInput(), 'docker.io/zzz');
    expect(onArchitectures).not.toHaveBeenCalled();
  });

  it('reports the per-image protocols on selection, entry-level as fallback, never on free typing', async () => {
    const { onProtocols } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    // Firefox derives its own list.
    await userEvent.click(screen.getByRole('option', { name: /Firefox/ }));
    expect(onProtocols).toHaveBeenLastCalledWith(['vnc']);

    // Chromium has none (and no recommendation either): the catalog's
    // spec.protocols applies.
    await userEvent.clear(imageInput());
    await userEvent.click(await screen.findByRole('option', { name: /Chromium/ }));
    expect(onProtocols).toHaveBeenLastCalledWith(['rdp']);

    onProtocols.mockClear();
    await userEvent.clear(imageInput());
    await userEvent.type(imageInput(), 'ghcr.io/acme/firefox:128');
    expect(onProtocols).not.toHaveBeenCalled();
  });

  it('single-image mode reports the catalog protocols, never on free typing', async () => {
    const { onProtocols } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Ubuntu Desktop/ }));
    expect(onProtocols).toHaveBeenCalledExactlyOnceWith(['vnc']);

    await userEvent.type(imageInput(), '-rc1');
    expect(onProtocols).toHaveBeenCalledOnce();
  });

  it('single-image mode reports the entry-level architectures', async () => {
    const { onArchitectures } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Ubuntu Desktop/ }));
    expect(onArchitectures).toHaveBeenCalledWith(['arm64']);
  });

  it('reports the discovered displayName/description on selection, never on free typing', async () => {
    const { onIdentity } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    // Firefox carries both; the description also rides in the card's
    // native tooltip.
    const firefoxCard = screen.getByRole('option', { name: /Firefox/ });
    expect(firefoxCard).toHaveAttribute(
      'title',
      expect.stringContaining('Managed, policy-hardened Firefox'),
    );
    await userEvent.click(firefoxCard);
    expect(onIdentity).toHaveBeenLastCalledWith(
      'Firefox',
      'Managed, policy-hardened Firefox in a single-app kiosk session.',
    );

    // Chromium has no description: an empty string, not undefined.
    await userEvent.clear(imageInput());
    await userEvent.click(await screen.findByRole('option', { name: /Chromium/ }));
    expect(onIdentity).toHaveBeenLastCalledWith('Chromium', '');

    // Free typing never reports an identity.
    onIdentity.mockClear();
    await userEvent.clear(imageInput());
    await userEvent.type(imageInput(), 'docker.io/zzz');
    expect(onIdentity).not.toHaveBeenCalled();
  });

  it('single-image mode never reports an identity (no discovered metadata)', async () => {
    const { onIdentity } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Ubuntu Desktop/ }));
    expect(onIdentity).not.toHaveBeenCalled();
  });

  it('shows an apply-recommendation button only for a discovered image carrying one', async () => {
    const { onApplyRecommendation } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));

    // Firefox carries a recommendation: the button is offered once
    // selected. Its own derived protocols ride along, not the
    // entry-level list.
    await userEvent.click(screen.getByRole('option', { name: /Firefox/ }));
    const applyButton = screen.getByRole('button', {
      name: en.admin.templatesPage.applyRecommendation,
    });
    await userEvent.click(applyButton);
    expect(onApplyRecommendation).toHaveBeenCalledWith(firefoxRecommendation, ['vnc']);

    // Chromium has no recommendation: no button once it's the current value.
    await userEvent.clear(imageInput());
    await userEvent.click(await screen.findByRole('option', { name: /Chromium/ }));
    expect(
      screen.queryByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    ).toBeNull();

    // Edge has a recommendation but no per-image protocols: the
    // entry-level list is the fallback.
    await userEvent.clear(imageInput());
    await userEvent.click(await screen.findByRole('option', { name: /Edge/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );
    expect(onApplyRecommendation).toHaveBeenLastCalledWith(edgeRecommendation, ['rdp']);
  });

  it('a kasmvnc image prefills [kasmvnc] via the entry-level fallback', async () => {
    // kasmvnc is never derived from env hints, so the image derives no
    // per-image protocols; the catalog's [kasmvnc] spec.protocols is
    // the only path it reaches the prefill — this is what makes kasmvnc
    // work at all.
    const { onApplyRecommendation } = renderField();
    await openPicker();
    await userEvent.click(await screen.findByRole('option', { name: /Kasm/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Terminal/ }));
    await userEvent.click(
      screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
    );
    expect(onApplyRecommendation).toHaveBeenCalledWith(kasmRecommendation, ['kasmvnc']);
  });

  it('counts entries, not version rows, in the catalog option subtitle', async () => {
    renderField();
    await openPicker();
    // Mail: 6 rows but 3 entries (Thunderbird x4 versions, Calendar, Notes).
    const mail = await screen.findByRole('option', { name: /Mail/ });
    expect(mail).toHaveTextContent('3 images');
    // Browsers is unversioned: its row count is unchanged.
    expect(screen.getByRole('option', { name: /Browsers/ })).toHaveTextContent('3 images');
    expect(screen.getByRole('option', { name: /Kasm/ })).toHaveTextContent('1 image');
  });

  describe('versioned entries', () => {
    const p = en.admin.templatesPage;
    const versionSelect = () => screen.queryByRole('combobox', { name: p.imageVersion });

    async function openMail() {
      const callbacks = renderField();
      await openPicker();
      await userEvent.click(await screen.findByRole('option', { name: /Mail/ }));
      return callbacks;
    }

    it('shows one card per entry and picks its default version', async () => {
      const { onChange, onArchitectures, onIdentity } = await openMail();
      const cards = screen.getAllByRole('option', { name: /Thunderbird/ });
      expect(cards).toHaveLength(1);
      expect(cards[0]).toHaveTextContent('4 versions, Mail');

      await userEvent.click(cards[0]);
      expect(onChange).toHaveBeenLastCalledWith('ghcr.io/acme/thunderbird:1.1.0');
      expect(onArchitectures).toHaveBeenLastCalledWith(['amd64', 'arm64']);
      expect(onIdentity).toHaveBeenLastCalledWith('Thunderbird', 'Mail client');
    });

    it('an entry without versions renders no version select', async () => {
      await openMail();
      await userEvent.click(screen.getByRole('option', { name: /Calendar/ }));
      expect(imageInput()).toHaveValue('ghcr.io/acme/calendar:3');
      expect(versionSelect()).toBeNull();
    });

    it('lists the versions with markers and switches image + architectures, not identity', async () => {
      const { onChange, onArchitectures, onIdentity } = await openMail();
      await userEvent.click(screen.getByRole('option', { name: /Thunderbird/ }));
      const select = versionSelect()!;
      expect(select).toHaveValue('ghcr.io/acme/thunderbird:1.1.0');
      expect(Array.from((select as HTMLSelectElement).options).map((o) => o.textContent)).toEqual([
        `1.2.0-beta1 (${p.versionEdge})`,
        `1.1.0 (${p.versionDefault})`,
        // Incompatible alone carries only its marker; compatible absent (1.1.0) carries none.
        `0.9.0 (${p.versionIncompatible})`,
        `1.0.0 (${p.versionDeprecated}, ${p.versionIncompatible})`,
      ]);

      onIdentity.mockClear();
      await userEvent.selectOptions(select, 'ghcr.io/acme/thunderbird:1.2.0-beta1');
      expect(onChange).toHaveBeenLastCalledWith('ghcr.io/acme/thunderbird:1.2.0-beta1');
      expect(onArchitectures).toHaveBeenLastCalledWith(['arm64']);

      // No per-version list: the catalog's applies.
      await userEvent.selectOptions(select, 'ghcr.io/acme/thunderbird:1.0.0');
      expect(imageInput()).toHaveValue('ghcr.io/acme/thunderbird:1.0.0');
      expect(onArchitectures).toHaveBeenLastCalledWith(['amd64']);
      expect(onIdentity).not.toHaveBeenCalled();
    });

    it('warns on a deprecated or incompatible version, not on unknown compatibility', async () => {
      await openMail();
      await userEvent.click(screen.getByRole('option', { name: /Thunderbird/ }));
      // The default row's compatibility is unknown: no warning.
      expect(screen.queryByText(p.versionDeprecatedWarning, { exact: false })).toBeNull();

      expect(versionSelect()).not.toHaveAttribute('aria-describedby');

      await userEvent.selectOptions(versionSelect()!, 'ghcr.io/acme/thunderbird:1.0.0');
      const warning = screen.getByText(p.versionDeprecatedWarning, { exact: false });
      expect(screen.getByText(/>=0\.1 <0\.2/)).toBe(warning);
      expect(versionSelect()).toHaveAttribute('aria-describedby', warning.id);

      // Incompatible only: the range warning without the deprecation one.
      await userEvent.selectOptions(versionSelect()!, 'ghcr.io/acme/thunderbird:0.9.0');
      expect(screen.getByText(/>=9\.0/)).toBeInTheDocument();
      expect(screen.queryByText(p.versionDeprecatedWarning, { exact: false })).toBeNull();

      await userEvent.selectOptions(versionSelect()!, 'ghcr.io/acme/thunderbird:1.2.0-beta1');
      expect(screen.queryByText(p.versionDeprecatedWarning, { exact: false })).toBeNull();
      expect(screen.queryByText(/>=0\.1 <0\.2/)).toBeNull();
      expect(versionSelect()).not.toHaveAttribute('aria-describedby');
    });

    it('warns on a single-version deprecated entry, with no version select', async () => {
      await openMail();
      await userEvent.click(screen.getByRole('option', { name: /Notes/ }));
      expect(imageInput()).toHaveValue('ghcr.io/acme/notes:2');
      expect(versionSelect()).toBeNull();
      expect(screen.getByText(p.versionDeprecatedWarning, { exact: false })).toBeInTheDocument();
    });

    it('keeps the group card selected after switching to a non-default version', async () => {
      await openMail();
      await userEvent.click(screen.getByRole('option', { name: /Thunderbird/ }));
      await userEvent.selectOptions(versionSelect()!, 'ghcr.io/acme/thunderbird:1.2.0-beta1');
      await userEvent.click(imageInput());
      expect(screen.getByRole('option', { name: /Thunderbird/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    it('keeps the version when its own card is clicked again', async () => {
      await openMail();
      await userEvent.click(screen.getByRole('option', { name: /Thunderbird/ }));
      await userEvent.selectOptions(versionSelect()!, 'ghcr.io/acme/thunderbird:1.0.0');
      await userEvent.click(imageInput());
      await userEvent.click(screen.getByRole('option', { name: /Thunderbird/ }));
      expect(imageInput()).toHaveValue('ghcr.io/acme/thunderbird:1.0.0');
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('applies the recommendation of the version behind the current image', async () => {
      const { onApplyRecommendation } = await openMail();
      await userEvent.click(screen.getByRole('option', { name: /Thunderbird/ }));
      await userEvent.selectOptions(versionSelect()!, 'ghcr.io/acme/thunderbird:1.2.0-beta1');
      await userEvent.click(
        screen.getByRole('button', { name: en.admin.templatesPage.applyRecommendation }),
      );
      expect(onApplyRecommendation).toHaveBeenCalledWith(betaRecommendation, []);
    });

    it('searching a non-default version still shows the entry default card', async () => {
      await openMail();
      await userEvent.type(imageInput(), 'beta');
      expect(screen.queryByRole('option', { name: /Calendar/ })).toBeNull();
      const card = screen.getByRole('option', { name: /Thunderbird/ });
      await userEvent.click(card);
      expect(imageInput()).toHaveValue('ghcr.io/acme/thunderbird:1.1.0');
    });
  });

  describe('across catalogs', () => {
    const p = en.admin.templatesPage;
    const shared = 'ghcr.io/acme/firefox:128';
    const firefox = (version: string) => ({
      image: `ghcr.io/acme/firefox:${version}`,
      displayName: 'Firefox',
      version,
      defaultImage: shared,
    });
    // The same entry in two catalogs, each with its protocols.
    const twins: CatalogImage[] = [
      {
        name: 'one',
        displayName: 'One',
        registry: 'ghcr.io/acme/',
        enabled: true,
        protocols: ['vnc'],
        architectures: ['amd64'],
        discovered: [{ ...firefox('128'), recommended: stableRecommendation }, firefox('127')],
      },
      {
        name: 'two',
        displayName: 'Two',
        registry: 'ghcr.io/acme/',
        enabled: true,
        protocols: ['kasmvnc'],
        architectures: ['arm64'],
        discovered: [
          { ...firefox('128'), recommended: betaRecommendation },
          { ...firefox('127'), recommended: betaRecommendation },
        ],
      },
    ];
    const apply = () => screen.queryByRole('button', { name: p.applyRecommendation });
    const ready = () => screen.findByText('All catalogs (8 images)');
    const options = () => screen.getAllByRole('option').map((o) => o.textContent);

    it('searches every enabled catalog, single-image ones included, and names it', async () => {
      const { onChange, onProtocols, onArchitectures, onIdentity } = renderField();
      await ready();
      await userEvent.click(imageInput());
      expect(options()).toEqual([
        expect.stringContaining('128, Browsers'),
        'Chromium126, Browsers',
        'Edge127, Browsers',
        'Terminal1, Kasm',
        expect.stringContaining('4 versions, Mail'),
        'Calendar3, Mail',
        'Notes2, Mail',
        'Ubuntu DesktopUbuntu Desktop, docker.io/acme/ubuntu:24.04',
      ]);

      await userEvent.type(imageInput(), 'ubuntu');
      await userEvent.click(screen.getByRole('option'));
      expect(onChange).toHaveBeenLastCalledWith('docker.io/acme/ubuntu:24.04');
      expect(onProtocols).toHaveBeenLastCalledWith(['vnc']);
      expect(onArchitectures).toHaveBeenLastCalledWith(['arm64']);
      expect(onIdentity).not.toHaveBeenCalled();
    });

    it('takes the protocols, architectures and recommendation of the catalog picked from', async () => {
      apiMock.route('/api/v1/admin/images', twins);
      const { onProtocols, onArchitectures, onApplyRecommendation } = renderField();
      await screen.findByText('All catalogs (2 images)');
      await userEvent.click(imageInput());
      // Two catalogs never merge.
      expect(options()).toEqual(['Firefox2 versions, One', 'Firefox2 versions, Two']);

      await userEvent.click(screen.getByRole('option', { name: /Two/ }));
      expect(onProtocols).toHaveBeenLastCalledWith(['kasmvnc']);
      expect(onArchitectures).toHaveBeenLastCalledWith(['arm64']);
      await userEvent.click(apply()!);
      expect(onApplyRecommendation).toHaveBeenLastCalledWith(betaRecommendation, ['kasmvnc']);

      // Another version stays in that catalog.
      await userEvent.selectOptions(
        screen.getByRole('combobox', { name: p.imageVersion }),
        'ghcr.io/acme/firefox:127',
      );
      expect(onProtocols).toHaveBeenLastCalledWith(['kasmvnc']);
      expect(onArchitectures).toHaveBeenLastCalledWith(['arm64']);
      await userEvent.click(apply()!);
      expect(onApplyRecommendation).toHaveBeenLastCalledWith(betaRecommendation, ['kasmvnc']);
      await userEvent.click(imageInput());
      // The menu followed the pick: its catalog alone is listed.
      expect(screen.queryByRole('option', { name: /One/ })).toBeNull();
      expect(screen.getByRole('option', { name: /Two/ })).toHaveAttribute('aria-selected', 'true');
    });

    it('ranks the same name in the order of the catalogs, however long their registry', async () => {
      const image = 'registry.example.com/a/long/path/firefox:127';
      apiMock.route('/api/v1/admin/images', [
        { ...twins[0], discovered: [{ image, displayName: 'Firefox', version: '127' }] },
        twins[1],
      ]);
      renderField();
      await screen.findByText('All catalogs (2 images)');
      await userEvent.type(imageInput(), 'fire');
      expect(options()).toEqual(['Firefox127, One', 'Firefox2 versions, Two']);
    });

    it('recommends nothing for a typed reference several catalogs list', async () => {
      apiMock.route('/api/v1/admin/images', twins);
      renderField();
      await screen.findByText('All catalogs (2 images)');
      fireEvent.change(imageInput(), { target: { value: shared } });
      expect(apply()).toBeNull();
      expect(screen.queryByRole('option', { selected: true })).toBeNull();

      // Picked, then typed over: the pick is forgotten.
      await userEvent.click(screen.getByRole('option', { name: /One/ }));
      expect(apply()).toBeInTheDocument();
      await userEvent.type(imageInput(), 'x{Backspace}');
      expect(imageInput()).toHaveValue(shared);
      expect(apply()).toBeNull();
    });

    it('recommends for a typed reference one catalog lists, without choosing it', async () => {
      const { onProtocols } = renderField();
      await ready();
      fireEvent.change(imageInput(), { target: { value: shared } });
      expect(apply()).toBeInTheDocument();
      expect(onProtocols).not.toHaveBeenCalled();
    });

    it('the chosen catalog settles a typed reference several list', async () => {
      apiMock.route('/api/v1/admin/images', twins);
      const { onApplyRecommendation } = renderField(shared);
      await screen.findByText('All catalogs (2 images)');
      const version = () => screen.queryByRole('combobox', { name: p.imageVersion });
      expect(version()).toBeNull();

      await openPicker();
      await userEvent.click(screen.getByRole('option', { name: /^Two/ }));
      expect(version()).toHaveValue(shared);
      await userEvent.click(apply()!);
      expect(onApplyRecommendation).toHaveBeenLastCalledWith(betaRecommendation, ['kasmvnc']);

      await openPicker();
      await userEvent.click(screen.getByRole('option', { name: /^All catalogs/ }));
      expect(version()).toBeNull();
      expect(apply()).toBeNull();
    });

    it('takes a single-image catalog chosen outside the field', async () => {
      const image = 'docker.io/acme/ubuntu:24.04';
      const { onProtocols, onArchitectures, onIdentity } = renderField('', {
        catalog: 'ubuntu',
        image,
      });
      await vi.waitFor(() => expect(imageInput()).toHaveValue(image));
      expect(onProtocols).toHaveBeenCalledExactlyOnceWith(['vnc']);
      expect(onArchitectures).toHaveBeenCalledExactlyOnceWith(['arm64']);
      expect(onIdentity).not.toHaveBeenCalled();
    });

    it('takes an image chosen outside the field from its own catalog', async () => {
      apiMock.route('/api/v1/admin/images', twins);
      const { onProtocols, onApplyRecommendation } = renderField('', {
        catalog: 'two',
        image: shared,
      });
      await vi.waitFor(() => expect(imageInput()).toHaveValue(shared));
      expect(onProtocols).toHaveBeenCalledExactlyOnceWith(['kasmvnc']);
      await userEvent.click(apply()!);
      expect(onApplyRecommendation).toHaveBeenCalledWith(betaRecommendation, ['kasmvnc']);
    });
  });

  describe('keyboard', () => {
    const activeOption = () =>
      document.getElementById(imageInput().getAttribute('aria-activedescendant') ?? '');

    it('moves through the suggestions from the input, and Enter picks one', async () => {
      renderField();
      await screen.findByText('All catalogs (8 images)');
      await userEvent.click(imageInput());
      expect(imageInput()).toHaveAttribute('aria-expanded', 'true');
      expect(activeOption()).toBeNull();
      await userEvent.keyboard('{ArrowUp}');
      expect(activeOption()).toHaveTextContent('Ubuntu Desktop');
      await userEvent.keyboard('{ArrowDown}{ArrowDown}');
      expect(activeOption()).toHaveTextContent('Chromium');
      await userEvent.keyboard('{Enter}');
      expect(imageInput()).toHaveValue('ghcr.io/acme/chromium:126');
      expect(imageInput()).toHaveFocus();
      expect(imageInput()).toHaveAttribute('aria-expanded', 'false');
    });

    it.each(['fire', 'docker.io/zzz'])(
      'Enter on "%s", nothing highlighted, closes the list; the next one submits',
      async (typed) => {
        const onSubmit = vi.fn((e: FormEvent) => e.preventDefault());
        renderWithProviders(
          <form onSubmit={onSubmit}>
            <Harness initial="" onChange={() => {}} />
            <button type="submit">Save</button>
          </form>,
        );
        await screen.findByText('All catalogs (8 images)');
        await userEvent.type(imageInput(), `${typed}{Enter}`);
        expect(onSubmit).not.toHaveBeenCalled();
        expect(imageInput()).toHaveValue(typed);
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(screen.getByRole('status')).toBeEmptyDOMElement();

        await userEvent.keyboard('{Enter}');
        expect(onSubmit).toHaveBeenCalledOnce();
      },
    );

    it('Escape closes the list, and keeps the focus and the value', async () => {
      renderField();
      await screen.findByText('All catalogs (8 images)');
      await userEvent.type(imageInput(), 'fire{Escape}');
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(imageInput()).toHaveFocus();
      expect(imageInput()).toHaveValue('fire');
    });

    it('goes on in the input after a catalog with several images is chosen', async () => {
      renderField();
      await openPicker();
      await userEvent.click(await screen.findByRole('option', { name: /Browsers/ }));
      expect(imageInput()).toHaveFocus();
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });

    it('closes the list when the focus is moved without a key or a press', async () => {
      renderField();
      await screen.findByText('All catalogs (8 images)');
      await userEvent.click(imageInput());
      act(() => screen.getByRole('button', { name: en.admin.templatesPage.imageCatalog }).focus());
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('Tab leaves the list in one press', async () => {
      renderField();
      await screen.findByText('All catalogs (8 images)');
      await userEvent.click(imageInput());
      await userEvent.tab();
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(imageInput()).not.toHaveFocus();
    });

    it('says how many images match', async () => {
      renderField();
      await screen.findByText('All catalogs (8 images)');
      await userEvent.type(imageInput(), 'chromium');
      expect(screen.getByRole('status')).toHaveTextContent('1 image');
    });
  });

  it('a press outside closes the list on its click, not before: what it aims at must not move', async () => {
    renderField();
    await screen.findByText('All catalogs (8 images)');
    await userEvent.click(imageInput());
    await userEvent.pointer({ keys: '[MouseLeft>]', target: document.body });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await userEvent.pointer([
      { keys: '[MouseLeft>]', target: document.body },
      { keys: '[/MouseLeft]', target: document.body },
    ]);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
