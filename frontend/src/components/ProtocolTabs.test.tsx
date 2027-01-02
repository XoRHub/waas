// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import en from '@/i18n/locales/en.json';
import { KasmVNCConfigView, ProtocolTabs, protocolRemovalBlock } from './ProtocolTabs';

describe('protocolRemovalBlock', () => {
  it('allows removing a protocol when others remain', () => {
    expect(protocolRemovalBlock({ count: 2 })).toBeNull();
  });

  it('blocks removing the last protocol', () => {
    expect(protocolRemovalBlock({ count: 1 })).toBe('last');
  });

  it('lets the last protocol go where an empty set is valid (template editor)', () => {
    expect(protocolRemovalBlock({ count: 1, allowEmpty: true })).toBeNull();
  });

  it('blocks removing a template-locked protocol even among several', () => {
    expect(protocolRemovalBlock({ count: 3, locked: true })).toBe('locked');
  });

  it('locked wins over last (the message must say why)', () => {
    expect(protocolRemovalBlock({ count: 1, locked: true })).toBe('locked');
  });

  it('locked wins even where an empty set is valid', () => {
    expect(protocolRemovalBlock({ count: 1, locked: true, allowEmpty: true })).toBe('locked');
  });
});

describe('ProtocolTabs', () => {
  it('keeps the remove button beside the tab, and marks the active tab', () => {
    const { container } = renderWithProviders(
      <ProtocolTabs
        protocols={['vnc', 'rdp']}
        active="vnc"
        onSelect={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
    expect(container.querySelector('button button')).toBeNull();
    expect(screen.getByRole('button', { name: 'VNC' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: 'RDP' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: 'Remove VNC' })).toBeInTheDocument();
  });
});

describe('KasmVNCConfigView', () => {
  it('renders a non-empty config through the read-only YamlEditor', async () => {
    const config = 'logging:\n  log_writer_name: all\n  level: info';
    renderWithProviders(<KasmVNCConfigView config={config} variant="effective" />);
    const area = screen.getByRole<HTMLTextAreaElement>('textbox');
    expect(area).toHaveAttribute('readonly');
    expect(area.value).toBe(config);

    // Typing must be a no-op: the value is admin/operator-owned.
    await userEvent.type(area, 'x');
    expect(area.value).toBe(config);
  });

  it('sizes the frame to the content, between 8 and 20 rows', () => {
    const { unmount } = renderWithProviders(
      <KasmVNCConfigView config={'a: 1\nb: 2'} variant="template" />,
    );
    expect(screen.getByRole('textbox')).toHaveAttribute('rows', '8');
    unmount();
    const long = Array.from({ length: 30 }, (_, i) => `k${i}: ${i}`).join('\n');
    renderWithProviders(<KasmVNCConfigView config={long} variant="template" />);
    expect(screen.getByRole('textbox')).toHaveAttribute('rows', '20');
  });

  it('keeps the italic message, not an editor, for an empty config', () => {
    renderWithProviders(<KasmVNCConfigView config={'  \n'} variant="template" />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(en.portal.kasmvncManagedConfigEmpty)).toBeInTheDocument();
  });
});
