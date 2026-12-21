// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { ImageProfileFieldset } from './ImageProfileFieldset';

const p = en.admin.templatesPage;

describe('ImageProfileFieldset', () => {
  it('shows the stored profile and reports the full block on edit', async () => {
    const onChange = vi.fn();
    renderWithProviders(
      <ImageProfileFieldset imageProfile={{ user: 'kasm-admin', uid: 1500 }} onChange={onChange} />,
    );

    expect(screen.getByRole('textbox', { name: p.imageProfileUser })).toHaveValue('kasm-admin');
    expect(screen.getByRole('spinbutton', { name: p.imageProfileUid })).toHaveValue(1500);
    await userEvent.type(screen.getByRole('spinbutton', { name: p.imageProfileGid }), '7');
    expect(onChange).toHaveBeenLastCalledWith({ user: 'kasm-admin', uid: 1500, gid: 7 });
  });

  it('an emptied field is unset, an emptied block leaves the payload', async () => {
    const onChange = vi.fn();
    const { rerender } = renderWithProviders(
      <ImageProfileFieldset imageProfile={{ user: 'u', uid: 1500 }} onChange={onChange} />,
    );

    await userEvent.clear(screen.getByRole('spinbutton', { name: p.imageProfileUid }));
    expect(onChange).toHaveBeenLastCalledWith({ user: 'u' });

    rerender(<ImageProfileFieldset imageProfile={{ user: 'u' }} onChange={onChange} />);
    await userEvent.clear(screen.getByRole('textbox', { name: p.imageProfileUser }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('bounds uid/gid to 1..2147483647 and refuses whitespace or a colon in the user', () => {
    renderWithProviders(
      <ImageProfileFieldset
        imageProfile={{ user: 'a:b', uid: 0, gid: 2147483648 }}
        onChange={() => {}}
      />,
    );

    expect(screen.getByRole('textbox', { name: p.imageProfileUser })).toBeInvalid();
    expect(screen.getByRole('spinbutton', { name: p.imageProfileUid })).toBeInvalid();
    expect(screen.getByRole('spinbutton', { name: p.imageProfileGid })).toBeInvalid();
  });

  it('accepts the bounds themselves', () => {
    renderWithProviders(
      <ImageProfileFieldset
        imageProfile={{ user: 'kasm-admin', uid: 1, gid: 2147483647 }}
        onChange={() => {}}
      />,
    );

    expect(screen.getByRole('textbox', { name: p.imageProfileUser })).toBeValid();
    expect(screen.getByRole('spinbutton', { name: p.imageProfileUid })).toBeValid();
    expect(screen.getByRole('spinbutton', { name: p.imageProfileGid })).toBeValid();
  });

  it('suggests kasm_user only on a template that serves kasmvnc', () => {
    const { rerender } = renderWithProviders(
      <ImageProfileFieldset imageProfile={undefined} onChange={() => {}} />,
    );
    expect(screen.getByRole('textbox', { name: p.imageProfileUser })).not.toHaveAttribute(
      'placeholder',
      'kasm_user',
    );

    rerender(<ImageProfileFieldset imageProfile={undefined} hasKasmvnc onChange={() => {}} />);
    expect(screen.getByRole('textbox', { name: p.imageProfileUser })).toHaveAttribute(
      'placeholder',
      'kasm_user',
    );
  });

  it('links the hint to the three inputs', () => {
    renderWithProviders(<ImageProfileFieldset imageProfile={undefined} onChange={() => {}} />);

    const hint = screen.getByText(p.imageProfileHint);
    expect(hint.id).toBeTruthy();
    for (const name of [p.imageProfileUser, p.imageProfileUid, p.imageProfileGid]) {
      expect(
        screen.getByRole(name === p.imageProfileUser ? 'textbox' : 'spinbutton', { name }),
      ).toHaveAccessibleDescription(p.imageProfileHint);
    }
  });

  it('has its keys in both locales', () => {
    for (const loc of [en, fr]) {
      const t = loc.admin.templatesPage;
      for (const key of [
        'imageProfile',
        'imageProfileUser',
        'imageProfileUid',
        'imageProfileGid',
        'imageProfileHint',
      ] as const) {
        expect(t[key]).toBeTruthy();
      }
    }
  });
});
