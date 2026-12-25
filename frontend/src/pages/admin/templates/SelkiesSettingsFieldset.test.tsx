// @vitest-environment jsdom
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import en from '@/i18n/locales/en.json';
import type { TemplateEnvVar } from '@/types';
import { SELKIES_SETTING_NAMES, SelkiesSettingsFieldset } from './SelkiesSettingsFieldset';

const s = en.admin.templatesPage.selkies;
const last: { env: TemplateEnvVar[] } = { env: [] };

function Host({ initial = [] }: { initial?: TemplateEnvVar[] }) {
  const [env, setEnv] = useState(initial);
  return (
    <SelkiesSettingsFieldset
      env={env}
      onChange={(next) => {
        setEnv(next);
        last.env = next;
      }}
    />
  );
}

const tab = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const row = (label: string) => screen.getByRole('group', { name: label });

describe('SelkiesSettingsFieldset', () => {
  it('writes an enum, locks it with one value, and removes the var on image default', async () => {
    renderWithProviders(<Host initial={[{ name: 'FOO', value: 'bar' }]} />);
    await tab(s.groups.encoding);
    const select = screen.getByRole('combobox', { name: s.settings.SELKIES_ENCODER });
    await userEvent.selectOptions(select, 'vp8enc');
    expect(last.env).toEqual([
      { name: 'FOO', value: 'bar' },
      { name: 'SELKIES_ENCODER', value: 'vp8enc,h264enc,h265enc,vp9enc,av1enc,jpeg' },
    ]);
    await userEvent.click(within(row(s.settings.SELKIES_ENCODER)).getByRole('checkbox'));
    expect(last.env[1].value).toBe('vp8enc');
    await userEvent.selectOptions(select, 'Image default (h264enc)');
    expect(last.env).toEqual([{ name: 'FOO', value: 'bar' }]);
  });

  it('writes a bool with its lock, and a range initial value then lock', async () => {
    renderWithProviders(<Host />);
    await tab(s.groups.display);
    const resize = row(s.settings.SELKIES_ENABLE_RESIZE);
    await userEvent.click(within(resize).getByRole('button', { name: 'Off' }));
    await userEvent.click(within(resize).getByRole('checkbox'));
    expect(last.env).toEqual([{ name: 'SELKIES_ENABLE_RESIZE', value: 'false|locked' }]);

    await tab(s.groups.encoding);
    await userEvent.type(
      screen.getByRole('spinbutton', { name: s.settings.SELKIES_FRAMERATE }),
      '30',
    );
    expect(last.env[1]).toEqual({ name: 'SELKIES_FRAMERATE', value: '30' });
    await userEvent.click(within(row(s.settings.SELKIES_FRAMERATE)).getByRole('checkbox'));
    expect(last.env[1].value).toBe('30-30');
  });

  it('keeps range limits when editing the value, and an unreadable value as typed', async () => {
    renderWithProviders(
      <Host
        initial={[
          { name: 'SELKIES_FRAMERATE', value: '60,8-120' },
          { name: 'SELKIES_VIDEO_CRF', value: 'weird' },
        ]}
      />,
    );
    await tab(s.groups.encoding);
    const fps = screen.getByRole('spinbutton', { name: s.settings.SELKIES_FRAMERATE });
    await userEvent.clear(fps);
    await userEvent.type(fps, '30');
    expect(last.env[0].value).toBe('30,8-120');
    const raw = screen.getByRole('textbox', { name: s.settings.SELKIES_VIDEO_CRF });
    expect(raw).toHaveValue('weird');
    expect(screen.getByText(s.rawKept)).toBeInTheDocument();
    await userEvent.clear(raw);
    expect(last.env).toEqual([{ name: 'SELKIES_FRAMERATE', value: '30,8-120' }]);
  });

  it('leaves a Secret-backed var of the same name alone and disabled', async () => {
    const secret = {
      name: 'TZ',
      valueFrom: { secretKeyRef: { name: 'tz', key: 'zone' } },
    };
    renderWithProviders(<Host initial={[secret]} />);
    await tab(s.groups.image);
    expect(screen.getByText(s.secretBacked)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: s.settings.TZ })).toBeNull();
    // Another control does not disturb it.
    await userEvent.click(within(row(s.settings.NO_DECOR)).getByRole('checkbox'));
    expect(last.env).toEqual([secret, { name: 'NO_DECOR', value: 'true' }]);
  });

  it('shows the policy-managed row and never offers a managed name', async () => {
    renderWithProviders(<Host />);
    expect(screen.getByText(s.managedHint, { exact: false })).toBeInTheDocument();
    for (const t of Object.values(s.groups)) {
      await tab(t);
      expect(screen.queryByText('SELKIES_ENABLE_CLIPBOARD')).toBeNull();
      expect(screen.queryByText('SELKIES_UI_SIDEBAR_SHOW_CLIPBOARD')).toBeNull();
    }
  });

  it('locks then unlocks a range (v-v back to v) and clearing a locked range drops the var', async () => {
    renderWithProviders(<Host />);
    await tab(s.groups.encoding);
    await userEvent.type(
      screen.getByRole('spinbutton', { name: s.settings.SELKIES_FRAMERATE }),
      '30',
    );
    const lock = () => within(row(s.settings.SELKIES_FRAMERATE)).getByRole('checkbox');
    await userEvent.click(lock());
    expect(last.env[0].value).toBe('30-30');
    await userEvent.click(lock());
    expect(last.env[0].value).toBe('30');
    await userEvent.click(lock());
    await userEvent.clear(screen.getByRole('spinbutton', { name: s.settings.SELKIES_FRAMERATE }));
    expect(last.env).toEqual([]);
  });

  it('keeps pre-existing limits until Lock is ticked', async () => {
    renderWithProviders(<Host initial={[{ name: 'SELKIES_FRAMERATE', value: '60,8-120' }]} />);
    await tab(s.groups.encoding);
    await userEvent.click(within(row(s.settings.SELKIES_FRAMERATE)).getByRole('checkbox'));
    expect(last.env[0].value).toBe('60-60');
  });

  it('unlocks an enum back to the full choice list', async () => {
    renderWithProviders(<Host initial={[{ name: 'SELKIES_RATE_CONTROL_MODE', value: 'cbr' }]} />);
    await tab(s.groups.encoding);
    const box = within(row(s.settings.SELKIES_RATE_CONTROL_MODE)).getByRole('checkbox');
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(last.env[0].value).toBe('cbr,crf');
  });

  it('writes a hardening flag and numeric inputs for the manual size', async () => {
    renderWithProviders(<Host />);
    await tab(s.groups.display);
    expect(
      screen.getByRole('spinbutton', { name: s.settings.SELKIES_MANUAL_WIDTH }),
    ).toBeInTheDocument();
    await tab(s.groups.hardening);
    await userEvent.click(within(row(s.settings.DISABLE_OPEN_TOOLS)).getByRole('checkbox'));
    expect(last.env).toEqual([{ name: 'DISABLE_OPEN_TOOLS', value: 'true' }]);
  });

  it('never writes a name the operator owns', () => {
    // Mirrors operator/pkg/selkiescfg/selkiescfg.go ManagedEnv (PolicyEnv + refused names).
    const managed = [
      'SELKIES_ENABLE_CLIPBOARD',
      'SELKIES_FILE_TRANSFERS',
      'SELKIES_AUDIO_ENABLED',
      'SELKIES_MICROPHONE_ENABLED',
      'SELKIES_PRINTING_ENABLED',
      'SELKIES_ENABLE_SHARING',
      'SELKIES_UI_SIDEBAR_SHOW_CLIPBOARD',
      'SELKIES_UI_SIDEBAR_SHOW_FILES',
      'SELKIES_UI_SIDEBAR_SHOW_AUDIO_SETTINGS',
      'SELKIES_UI_SIDEBAR_SHOW_SHARING',
      'SELKIES_CLIPBOARD_ENABLED',
      'SELKIES_ENABLE_BASIC_AUTH',
      'SUBFOLDER',
      'SELKIES_SUBFOLDER',
      'SELKIES_BASIC_AUTH_PASSWORD',
      'SELKIES_MASTER_TOKEN',
      'SELKIES_ENABLE_HTTPS',
    ];
    expect(managed).toHaveLength(17);
    expect(SELKIES_SETTING_NAMES.filter((n) => managed.includes(n))).toEqual([]);
  });

  it('hides the lock emoji from assistive tech and renders no empty hint', () => {
    renderWithProviders(<Host />);
    expect(screen.getByText('🔒')).toHaveAttribute('aria-hidden', 'true');
    // label + hint box only: no empty hint span.
    expect(row(s.managed).querySelectorAll(':scope > span')).toHaveLength(2);
  });
});
