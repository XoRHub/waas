// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servedProtocol } from '@/test/protocolMeta';
import { renderWithProviders } from '@/test/render';
import en from '@/i18n/locales/en.json';
import type { ProtocolMeta } from '@/types';
import type { TemplateProtocolInput } from '@/hooks/useApi';
import { ProtocolsFieldset } from './ProtocolsFieldset';

// Two ui-tier params in one category: enough to exercise the per-param
// delegation toggle AND the whole-category selector absorption.
const meta: ProtocolMeta[] = [
  {
    ...servedProtocol('vnc'),
    params: [
      {
        name: 'color-depth',
        protocols: ['vnc'],
        kind: 'enum',
        enum: ['16', '24'],
        tier: 'ui',
        category: 'display',
        live: false,
        description: 'depth',
      },
      {
        name: 'swap-red-blue',
        protocols: ['vnc'],
        kind: 'bool',
        tier: 'ui',
        category: 'display',
        live: false,
        description: 'swap',
      },
    ],
  },
];

/** The "Editable" checkbox of a setting. */
const editable = (setting: string) =>
  within(screen.getByRole('group', { name: setting })).getByRole('checkbox', {
    name: en.admin.templatesPage.editable,
  });

const vnc: TemplateProtocolInput = { name: 'vnc', port: 5901, default: true };

function renderFieldset(over: Partial<Parameters<typeof ProtocolsFieldset>[0]> = {}) {
  const onPatchActive = vi.fn();
  const onMakeDefault = vi.fn();
  renderWithProviders(
    <ProtocolsFieldset
      protocols={[vnc]}
      meta={meta}
      active="vnc"
      onSelect={() => {}}
      os="linux"
      osRejected={[]}
      addable={[]}
      onAdd={() => {}}
      onRemove={() => {}}
      onPatchActive={onPatchActive}
      onMakeDefault={onMakeDefault}
      {...over}
    />,
  );
  return { onPatchActive, onMakeDefault };
}

const kasm: ProtocolMeta = {
  ...servedProtocol('kasmvnc'),
  settings: [
    {
      name: 'encoding.max_frame_rate',
      protocols: ['kasmvnc'],
      kind: 'int',
      min: 1,
      max: 120,
      tier: 'ui',
      category: 'display',
      live: false,
      description: 'fps',
    },
  ],
};

describe('ProtocolsFieldset', () => {
  it('shows the empty-state hint when no protocol is configured', () => {
    renderFieldset({ protocols: [], active: '' });
    expect(screen.getByText(en.admin.templatesPage.noProtocolsYet)).toBeInTheDocument();
  });

  it.each([
    [true, 1],
    [false, 0],
    [undefined, 0],
  ])('badges a protocol as experimental from the registry flag (%s)', (experimental, count) => {
    renderFieldset({ meta: [{ ...servedProtocol('vnc'), experimental }] });
    expect(screen.queryAllByText(en.admin.templatesPage.experimental)).toHaveLength(count);
    // Next to the choice, and a notice under it naming the protocol.
    expect(
      screen.queryAllByText(en.admin.templatesPage.experimentalHint.replace('{{protocol}}', 'VNC')),
    ).toHaveLength(count);
  });

  it('patches the active protocol port (state stays in the dialog)', () => {
    const { onPatchActive } = renderFieldset();
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5902' } });
    expect(onPatchActive).toHaveBeenCalledWith({ port: 5902 });
  });

  it('reports the default radio through onMakeDefault', async () => {
    const { onMakeDefault } = renderFieldset({
      protocols: [vnc, { name: 'rdp', port: 3389 }],
      active: 'rdp',
    });
    await userEvent.click(screen.getByRole('radio'));
    expect(onMakeDefault).toHaveBeenCalled();
  });

  it('delegates one param by name via its checkbox', async () => {
    const { onPatchActive } = renderFieldset();
    await userEvent.click(editable('color-depth'));
    expect(onPatchActive).toHaveBeenCalledWith({ userParams: ['color-depth'] });
  });

  it('delegates a whole category with a cat: selector absorbing the names', async () => {
    const { onPatchActive } = renderFieldset({
      protocols: [{ ...vnc, userParams: ['color-depth'] }],
    });
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: `${en.admin.templatesPage.allowCategory} ${en.protocolTabs.paramCategory.display}`,
      }),
    );
    // The individual name is absorbed by the selector, not kept alongside.
    expect(onPatchActive).toHaveBeenCalledWith({ userParams: ['cat:display'] });
  });

  it('ticks and disables the per-param checkboxes until the category is released', async () => {
    const { onPatchActive } = renderFieldset({
      protocols: [{ ...vnc, userParams: ['cat:display'] }],
    });
    for (const name of ['color-depth', 'swap-red-blue']) {
      expect(editable(name)).toBeDisabled();
      expect(editable(name)).toBeChecked();
    }
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: `${en.admin.templatesPage.allowCategory} ${en.protocolTabs.paramCategory.display}`,
      }),
    );
    expect(onPatchActive).toHaveBeenCalledWith({ userParams: [] });
  });

  it('delegates kasmvnc settings, with bounds and no value input', async () => {
    const { onPatchActive } = renderFieldset({
      protocols: [{ name: 'kasmvnc', port: 6901, userParams: ['cat:input'] }],
      meta: [kasm],
      active: 'kasmvnc',
    });
    expect(screen.getByText('fps')).toBeInTheDocument();
    expect(screen.getByText('1–120')).toBeInTheDocument();
    // The port is the only number input.
    expect(screen.getAllByRole('spinbutton')).toHaveLength(1);
    await userEvent.click(editable('Max frames per second'));
    expect(onPatchActive).toHaveBeenCalledWith({
      userParams: ['cat:input', 'encoding.max_frame_rate'],
    });
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: `${en.admin.templatesPage.allowCategory} ${en.protocolTabs.paramCategory.display}`,
      }),
    );
    expect(onPatchActive).toHaveBeenCalledWith({ userParams: ['cat:input', 'cat:display'] });
  });

  it('drops the override warning once protocolParams is allowed', () => {
    renderFieldset({
      protocols: [{ name: 'kasmvnc', port: 6901, userParams: ['cat:display'] }],
      meta: [{ ...servedProtocol('kasmvnc'), settings: [{ ...meta[0].params![0] }] }],
      active: 'kasmvnc',
      allowedFields: ['protocolParams'],
    });
    expect(screen.queryByText(en.admin.templatesPage.settingsNeedOverride)).toBeNull();
  });

  it('does not warn when the delegated entries match no setting', () => {
    renderFieldset({
      protocols: [{ name: 'kasmvnc', port: 6901, userParams: ['cat:audio'] }],
      meta: [kasm],
      active: 'kasmvnc',
    });
    expect(screen.queryByText(en.admin.templatesPage.settingsNeedOverride)).toBeNull();
  });

  it('keeps a hidden userParams entry when a setting is un-delegated', async () => {
    const { onPatchActive } = renderFieldset({
      protocols: [
        { name: 'kasmvnc', port: 6901, userParams: ['hidden.entry', 'encoding.max_frame_rate'] },
      ],
      meta: [kasm],
      active: 'kasmvnc',
    });
    expect(screen.getByText(en.admin.templatesPage.settingsNeedOverride)).toBeInTheDocument();
    await userEvent.click(editable('Max frames per second'));
    expect(onPatchActive).toHaveBeenCalledWith({ userParams: ['hidden.entry'] });
  });
});
