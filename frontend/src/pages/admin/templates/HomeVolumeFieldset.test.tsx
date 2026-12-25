// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { HomeVolumeFieldset } from './HomeVolumeFieldset';

const blue = { volumeClaimTemplate: { metadata: { labels: { team: 'blue' } } } };
const specProps = { specText: '', onSpecText: () => {}, specError: '' };

describe('HomeVolumeFieldset', () => {
  it('shows existing metadata and reports the whole homeVolume on edit', async () => {
    const onChange = vi.fn();
    renderWithProviders(
      <HomeVolumeFieldset
        homeVolume={{
          mountPath: '/data',
          volumeClaimTemplate: {
            metadata: { labels: { 'recurring-job.longhorn.io/source': 'enabled' } },
            spec: { accessModes: ['ReadWriteMany'] },
          },
        }}
        onChange={onChange}
        {...specProps}
      />,
    );

    const value = screen.getByDisplayValue('enabled');
    await userEvent.clear(value);
    await userEvent.type(value, 'x');
    expect(onChange).toHaveBeenLastCalledWith({
      mountPath: '/data',
      volumeClaimTemplate: {
        metadata: { labels: { 'recurring-job.longhorn.io/source': 'x' } },
        spec: { accessModes: ['ReadWriteMany'] },
      },
    });
  });

  it('an emptied block leaves the payload (undefined, never {})', async () => {
    const onChange = vi.fn();
    renderWithProviders(
      <HomeVolumeFieldset homeVolume={blue} onChange={onChange} {...specProps} />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('adding an annotation keeps the labels side intact', async () => {
    const onChange = vi.fn();
    renderWithProviders(
      <HomeVolumeFieldset homeVolume={blue} onChange={onChange} {...specProps} />,
    );

    await userEvent.click(screen.getByRole('button', { name: '+ Add annotation' }));
    await userEvent.type(screen.getAllByPlaceholderText('key')[1], 'backup.example.com/tier');
    await userEvent.type(screen.getAllByPlaceholderText('value')[1], 'gold');
    expect(onChange).toHaveBeenLastCalledWith({
      volumeClaimTemplate: {
        metadata: {
          labels: { team: 'blue' },
          annotations: { 'backup.example.com/tier': 'gold' },
        },
      },
    });
  });
});
