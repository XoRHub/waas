// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { ResourcesFieldset } from './ResourcesFieldset';

describe('ResourcesFieldset', () => {
  it('shows current quantities and patches the edited kind only', async () => {
    const onPatch = vi.fn();
    renderWithProviders(
      <ResourcesFieldset
        requests={{ cpu: '500m', memory: '1Gi' }}
        limits={{ cpu: '2' }}
        onPatch={onPatch}
      />,
    );

    // Each column is a named group: the two cpu / memory are told apart.
    const requests = within(screen.getByRole('group', { name: 'requests' }));
    expect(requests.getByLabelText('cpu')).toHaveValue('500m');
    expect(requests.getByLabelText('memory')).toHaveValue('1Gi');
    expect(within(screen.getByRole('group', { name: 'limits' })).getByLabelText('cpu')).toHaveValue(
      '2',
    );

    await userEvent.type(screen.getByDisplayValue('2'), '000m');
    // Controlled input without state here: each keystroke patches from
    // the same props — the last call carries the final appended char.
    expect(onPatch).toHaveBeenLastCalledWith({ limits: { cpu: '2m' } });
  });

  it('clearing a field drops the key instead of keeping an empty string', async () => {
    const onPatch = vi.fn();
    renderWithProviders(
      <ResourcesFieldset requests={{ cpu: '500m' }} limits={undefined} onPatch={onPatch} />,
    );

    await userEvent.clear(screen.getByDisplayValue('500m'));
    expect(onPatch).toHaveBeenLastCalledWith({ requests: {} });
  });

  it('keeps the size placeholders by default', () => {
    renderWithProviders(<ResourcesFieldset requests={{}} limits={{}} onPatch={vi.fn()} />);
    const inputs = screen.getAllByRole('textbox');
    expect(inputs.map((i) => i.getAttribute('placeholder'))).toEqual([
      '500m',
      '1Gi',
      '500m',
      '1Gi',
    ]);
    expect(inputs[0]).not.toHaveClass('font-mono');
  });

  it('compact: one row of four named inputs, limits first, no groups', async () => {
    const onPatch = vi.fn();
    renderWithProviders(
      <ResourcesFieldset
        compact
        requests={{ cpu: '50m' }}
        limits={{ cpu: '100m', memory: '64Mi' }}
        onPatch={onPatch}
      />,
    );
    const inputs = screen.getAllByRole('textbox');
    expect(inputs.map((i) => (i as HTMLInputElement).value)).toEqual(['100m', '64Mi', '50m', '']);
    expect(screen.getByLabelText('limits cpu')).toHaveValue('100m');
    expect(screen.getByLabelText('requests memory')).toHaveValue('');
    expect(screen.queryByRole('group')).toBeNull();
    expect(inputs[0].closest('div.grid')).toHaveClass('grid-cols-2', 'sm:grid-cols-4');
    for (const input of inputs) {
      expect(input).toHaveClass('font-mono');
      expect(input).not.toHaveAttribute('placeholder');
    }

    await userEvent.clear(screen.getByLabelText('limits memory'));
    expect(onPatch).toHaveBeenLastCalledWith({ limits: { cpu: '100m' } });
  });
});
