// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { servedProtocol } from '@/test/protocolMeta';
import type { ProtocolMeta } from '@/types';
import { AgentFieldset } from './AgentFieldset';

const kasmvnc = servedProtocol('kasmvnc');
const p = en.admin.templatesPage;

const toggle = () => screen.getByRole('checkbox', { name: p.agentEnable });
const upload = () => screen.getByRole('textbox', { name: p.agentMaxUpload });

describe('AgentFieldset', () => {
  it('shows nothing for a protocol without an agent, nor for a cached body', () => {
    const cached: ProtocolMeta = { ...kasmvnc };
    delete cached.agentFeatures;
    for (const meta of [servedProtocol('ssh'), servedProtocol('selkies'), cached, undefined]) {
      const { container, unmount } = renderWithProviders(
        <AgentFieldset agent={undefined} meta={meta} onChange={() => {}} />,
      );
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('is enabled by default, with the served defaults as placeholders', () => {
    renderWithProviders(<AgentFieldset agent={undefined} meta={kasmvnc} onChange={() => {}} />);

    expect(toggle()).toBeChecked();
    expect(upload()).toHaveValue('');
    expect(upload()).toHaveAttribute('placeholder', '1Gi');
    expect(upload()).toHaveAccessibleDescription(/1Gi/);
    expect(screen.getByRole('textbox', { name: 'limits cpu' })).toHaveAttribute(
      'placeholder',
      '500m',
    );
    expect(screen.getByRole('textbox', { name: 'requests memory' })).toHaveAttribute(
      'placeholder',
      '32Mi',
    );
    expect(screen.queryByText(p.agentDisabledHint)).toBeNull();
  });

  it('writes only what leaves the defaults', async () => {
    const onChange = vi.fn();
    const { rerender } = renderWithProviders(
      <AgentFieldset agent={undefined} meta={kasmvnc} onChange={onChange} />,
    );

    await userEvent.type(upload(), '5');
    expect(onChange).toHaveBeenLastCalledWith({ files: { maxUploadSize: '5' } });
    await userEvent.type(screen.getByRole('textbox', { name: 'limits memory' }), '1');
    expect(onChange).toHaveBeenLastCalledWith({ resources: { limits: { memory: '1' } } });

    // Emptying the last value takes the whole block out of the payload.
    rerender(
      <AgentFieldset
        agent={{ resources: { limits: { memory: '1' } } }}
        meta={kasmvnc}
        onChange={onChange}
      />,
    );
    await userEvent.clear(screen.getByRole('textbox', { name: 'limits memory' }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('unchecked: writes enabled false, hides the settings, says what is lost', async () => {
    const onChange = vi.fn();
    const { rerender } = renderWithProviders(
      <AgentFieldset agent={undefined} meta={kasmvnc} onChange={onChange} />,
    );

    await userEvent.click(toggle());
    expect(onChange).toHaveBeenLastCalledWith({ enabled: false });

    rerender(<AgentFieldset agent={{ enabled: false }} meta={kasmvnc} onChange={onChange} />);
    expect(toggle()).not.toBeChecked();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.getByText(p.agentDisabledHint)).toBeVisible();

    // Checked again, the default is not written.
    await userEvent.click(toggle());
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  // vnc: nothing runs unless declared, and an empty block declares it.
  it('opt-in: off until checked, an empty block switches it on', async () => {
    const vnc = servedProtocol('vnc');
    const onChange = vi.fn();
    const { rerender } = renderWithProviders(
      <AgentFieldset agent={undefined} meta={vnc} onChange={onChange} />,
    );
    expect(toggle()).not.toBeChecked();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);

    await userEvent.click(toggle());
    expect(onChange).toHaveBeenLastCalledWith({});

    rerender(<AgentFieldset agent={{}} meta={vnc} onChange={onChange} />);
    expect(toggle()).toBeChecked();
    await userEvent.type(upload(), '5');
    expect(onChange).toHaveBeenLastCalledWith({ files: { maxUploadSize: '5' } });

    // Emptying the last value keeps the declaration.
    rerender(
      <AgentFieldset agent={{ files: { maxUploadSize: '5' } }} meta={vnc} onChange={onChange} />,
    );
    await userEvent.clear(upload());
    expect(onChange).toHaveBeenLastCalledWith({});

    await userEvent.click(toggle());
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('offers no upload size when the agent serves no files', () => {
    renderWithProviders(
      <AgentFieldset
        agent={undefined}
        meta={{ ...kasmvnc, agentFeatures: ['audio'] }}
        onChange={() => {}}
      />,
    );

    expect(screen.queryByRole('textbox', { name: p.agentMaxUpload })).toBeNull();
    expect(screen.getAllByRole('textbox')).toHaveLength(4);
  });

  it('has its keys in both locales', () => {
    for (const loc of [en, fr]) {
      const t = loc.admin.templatesPage;
      for (const key of [
        'agent',
        'agentEnable',
        'agentHelpLabel',
        'agentHelp',
        'agentMaxUpload',
        'agentMaxUploadHint',
        'agentResourcesHint',
        'agentDisabledHint',
      ] as const) {
        expect(t[key]).toBeTruthy();
      }
    }
  });
});
