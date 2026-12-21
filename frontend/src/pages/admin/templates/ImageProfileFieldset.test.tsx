// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { servedProtocol } from '@/test/protocolMeta';
import type { ProtocolMeta } from '@/types';
import { ImageProfileFieldset } from './ImageProfileFieldset';

const kasmvnc = [servedProtocol('kasmvnc')];

const p = en.admin.templatesPage;

describe('ImageProfileFieldset', () => {
  it('shows the stored profile and reports the full block on edit', async () => {
    const onChange = vi.fn();
    renderWithProviders(
      <ImageProfileFieldset
        imageProfile={{ user: 'kasm-admin', uid: 1500 }}
        protocols={kasmvnc}
        onChange={onChange}
      />,
    );

    expect(screen.getByRole('textbox', { name: p.imageProfileUser })).toHaveValue('kasm-admin');
    expect(screen.getByRole('spinbutton', { name: p.imageProfileUid })).toHaveValue(1500);
    await userEvent.type(screen.getByRole('spinbutton', { name: p.imageProfileGid }), '7');
    expect(onChange).toHaveBeenLastCalledWith({ user: 'kasm-admin', uid: 1500, gid: 7 });
  });

  it('an emptied field is unset, an emptied block leaves the payload', async () => {
    const onChange = vi.fn();
    const { rerender } = renderWithProviders(
      <ImageProfileFieldset
        imageProfile={{ user: 'u', uid: 1500 }}
        protocols={kasmvnc}
        onChange={onChange}
      />,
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
        protocols={kasmvnc}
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
        protocols={kasmvnc}
        onChange={() => {}}
      />,
    );

    expect(screen.getByRole('textbox', { name: p.imageProfileUser })).toBeValid();
    expect(screen.getByRole('spinbutton', { name: p.imageProfileUid })).toBeValid();
    expect(screen.getByRole('spinbutton', { name: p.imageProfileGid })).toBeValid();
  });

  const user = () => screen.getByRole('textbox', { name: p.imageProfileUser });
  const ids = () => screen.queryAllByRole('spinbutton');

  it('a template with no protocol gets a bare user field and no uid/gid', () => {
    renderWithProviders(<ImageProfileFieldset imageProfile={undefined} onChange={() => {}} />);

    expect(user()).not.toHaveAttribute('placeholder');
    expect(ids()).toHaveLength(0);
    expect(screen.queryByText(p.imageProfileIdHint)).toBeNull();
  });

  it('offers uid/gid and the default user of the one protocol that has them', () => {
    renderWithProviders(
      <ImageProfileFieldset imageProfile={undefined} protocols={kasmvnc} onChange={() => {}} />,
    );

    expect(user()).toHaveAttribute('placeholder', 'kasm_user');
    expect(ids()).toHaveLength(2);
  });

  it('a protocol that does not read the identity gets its default user, no uid/gid', () => {
    renderWithProviders(
      <ImageProfileFieldset
        imageProfile={undefined}
        protocols={[servedProtocol('vnc')]}
        onChange={() => {}}
      />,
    );

    expect(user()).toHaveAttribute('placeholder', 'waas_user');
    expect(ids()).toHaveLength(0);
  });

  it('several default users: no placeholder, each one listed in the help', () => {
    renderWithProviders(
      <ImageProfileFieldset
        imageProfile={undefined}
        protocols={[servedProtocol('vnc'), servedProtocol('kasmvnc')]}
        onChange={() => {}}
      />,
    );

    expect(user()).not.toHaveAttribute('placeholder');
    expect(user()).toHaveAccessibleDescription(/vnc: waas_user; kasmvnc: kasm_user/);
    // "any" rule, as the webhook: one reader among the protocols is enough.
    expect(ids()).toHaveLength(2);
  });

  it('a cached body without the two fields: bare user field, no uid/gid', () => {
    const cached: ProtocolMeta = { ...servedProtocol('kasmvnc') };
    delete cached.defaultUser;
    delete cached.readsProfileIdentity;
    renderWithProviders(
      <ImageProfileFieldset imageProfile={undefined} protocols={[cached]} onChange={() => {}} />,
    );

    expect(user()).not.toHaveAttribute('placeholder');
    expect(ids()).toHaveLength(0);
  });

  it('keeps a stored uid/gid reachable when no protocol reads them, so it can be cleared', () => {
    renderWithProviders(<ImageProfileFieldset imageProfile={{ uid: 1500 }} onChange={() => {}} />);

    expect(screen.getByRole('spinbutton', { name: p.imageProfileUid })).toHaveValue(1500);
  });

  it('links each hint to the inputs it documents', () => {
    renderWithProviders(
      <ImageProfileFieldset imageProfile={undefined} protocols={kasmvnc} onChange={() => {}} />,
    );

    expect(user()).toHaveAccessibleDescription(p.imageProfileHint);
    for (const name of [p.imageProfileUid, p.imageProfileGid]) {
      expect(screen.getByRole('spinbutton', { name })).toHaveAccessibleDescription(
        p.imageProfileIdHint,
      );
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
        'imageProfileIdHint',
        'imageProfileDefaultUsers',
        'imageProfileDefaultUserEntry',
      ] as const) {
        expect(t[key]).toBeTruthy();
      }
    }
  });
});
