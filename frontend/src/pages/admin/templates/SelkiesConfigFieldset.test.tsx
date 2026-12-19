// @vitest-environment jsdom
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { SelkiesConfigFieldset, validateSelkiesConfig } from './SelkiesConfigFieldset';
import type { SelkiesSettingOption } from '@/hooks/useApi';

const options: SelkiesSettingOption[] = [
  {
    name: 'display_mode',
    kind: 'enum',
    editable: true,
    essential: true,
    allowed: ['fixed', 'dual'],
  },
  {
    name: 'video_crf',
    kind: 'range',
    editable: true,
    essential: true,
    min: 5,
    max: 50,
    initial: 25,
  },
  {
    name: 'enable_clipboard',
    kind: 'string',
    editable: false,
    essential: false,
    reason: 'Managed by WaaS',
  },
  { name: 'manual_width', kind: 'int', editable: true, essential: true, min: 320, max: 7680 },
];

function Host() {
  const [value, setValue] = useState('display_mode: dual\nvideo_crf: 18');
  return <SelkiesConfigFieldset value={value} onChange={setValue} options={options} supported />;
}

describe('Selkies settings', () => {
  it('round-trips an essential through the YAML editor and shows managed keys', async () => {
    renderWithProviders(<Host />);
    expect(screen.getByRole('combobox', { name: /display_mode/ })).toHaveValue('dual');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /display_mode/ }), 'fixed');
    await userEvent.click(screen.getByRole('button', { name: 'YAML' }));
    expect(
      (screen.getByPlaceholderText(/display_mode: dual/) as HTMLTextAreaElement).value,
    ).toContain('display_mode: fixed');
    await userEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.getByText('enable_clipboard')).toBeInTheDocument();
    expect(screen.getByText('Managed by WaaS')).toBeInTheDocument();
  });

  it('rejects managed keys, unknown values and invalid display combinations', () => {
    expect(validateSelkiesConfig({ video_crf: '18,5-50', display_mode: 'dual' }, options)).toEqual(
      [],
    );
    expect(validateSelkiesConfig({ enableClipboard: true }, options)[0].message).toContain(
      'Managed by WaaS',
    );
    expect(validateSelkiesConfig({ video_crf: '40,5-20' }, options)).toHaveLength(1);
    expect(
      validateSelkiesConfig({ display_mode: 'dual', manual_width: 1920 }, options),
    ).toHaveLength(1);
  });

  it('validates the new 2.3.1 display settings', () => {
    const added: SelkiesSettingOption[] = [
      {
        name: 'ui_unfocused_image',
        kind: 'enum',
        editable: true,
        essential: false,
        allowed: ['logo', 'none'],
      },
      {
        name: 'resize_min_short_side',
        kind: 'int',
        editable: true,
        essential: false,
        min: 0,
        max: 4080,
      },
    ];
    expect(
      validateSelkiesConfig({ ui_unfocused_image: 'none', resize_min_short_side: 720 }, added),
    ).toEqual([]);
    expect(
      validateSelkiesConfig(
        { ui_unfocused_image: 'logo,none', resize_min_short_side: 4081 },
        added,
      ),
    ).toHaveLength(2);
    expect(validateSelkiesConfig({ ui_unfocused_image: '/tmp/image.png' }, added)).toHaveLength(1);
  });
});
