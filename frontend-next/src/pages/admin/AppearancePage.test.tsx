// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { address, browserBack, renderPage, tabName } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { useToastStore } from '@/stores/toastStore';
import type { Branding } from '@/types';
import { AppearancePage } from './AppearancePage';

const ap = en.admin.appearancePage;
const READ = '/api/v1/branding';
const SETTINGS = '/api/v1/admin/branding';
const slotPath = (slot: string) => `${SETTINGS}/images/${slot}`;
const served = (slot: string, version = '0a1b') => `/api/v1/branding/images/${slot}?v=${version}`;

const acme = (): Branding => ({
  productName: 'Bureau ACME',
  logoHeight: 0,
  colors: {},
  cornerStyle: 'default',
  login: { layout: 'split', title: '', subtitle: '', visual: 'image' },
  wallpaper: { mode: 'color', pattern: 'w', color: '#ab12ef', veil: 80 },
  footerLinks: [
    {
      label: 'Legal',
      url: 'https://example.org/legal',
      visibility: 'everywhere',
      position: 'center',
    },
    {
      label: 'Wiki',
      url: 'https://wiki.example.lan',
      visibility: 'after-sign-in',
      position: 'right',
    },
  ],
  images: { 'logo-light': served('logo-light') },
});

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

// The server: it keeps what it is sent, and answers as the API does. `refuse`
// names the calls it turns down.
let server: Branding;
let refuse: (path: string) => string | undefined;
const answer = () => {
  apiMock.route(READ, server);
  return Promise.resolve({ data: server as unknown });
};
const refused = (message: string, status = 400) =>
  Promise.reject(Object.assign(new Error(message), { problem: { status } }));

let lastUrl = 0;
beforeEach(() => {
  server = acme();
  refuse = () => undefined;
  apiMock.route(READ, server);
  for (const method of [apiMock.api.get, apiMock.api.put, apiMock.api.delete]) method.mockClear();
  apiMock.api.put.mockImplementation((path, body) => {
    const message = refuse(path);
    if (message) return refused(message);
    if (path === SETTINGS) server = { ...(body as Branding), images: server.images };
    else {
      const slot = path.slice(slotPath('').length);
      server = { ...server, images: { ...server.images, [slot]: served(slot, 'new') } };
    }
    return answer();
  });
  apiMock.api.delete.mockImplementation((path) => {
    const message = refuse(path);
    if (message) return refused(message, 404);
    const { [path.slice(slotPath('').length)]: _gone, ...images } = server.images ?? {};
    void _gone;
    server = { ...server, images };
    return answer();
  });
  // jsdom makes no address for a file.
  URL.createObjectURL = vi.fn(() => `blob:http://localhost/${++lastUrl}`);
  URL.revokeObjectURL = vi.fn();
  useToastStore.getState().dismiss();
  document.documentElement.className = '';
  signIn({ username: 'root', role: 'admin' });
});

const open = async () => {
  renderPage('/admin/appearance', <AppearancePage />, ['/admin', '/admin/appearance']);
  await screen.findByLabelText(ap.fields.name);
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const saveButton = () => button(en.app.save);
const cancelButton = () => button(en.app.cancel);
const goTo = (label: string) => userEvent.click(button(tabName(label)));
const png = (name = 'logo.png', bytes = 10, type = 'image/png') =>
  new File([new Uint8Array(bytes)], name, { type });
const preview = () => screen.getByRole('img', { name: ap.previewLabel });
const radio = (name: string) => screen.getByRole('radio', { name });
// The page drawn in the preview, which carries the variables of the draft.
const drawn = () => preview().querySelector<HTMLElement>('.theme-scope')!;
const wallpaperVar = () => drawn().style.getPropertyValue('--waas-wallpaper');
// Its label is also the one of the sign-in message, on another tab.
const announcementField = () => screen.getByPlaceholderText(ap.announcementPlaceholder);
const toast = () => useToastStore.getState().toast;
const sent = () => apiMock.api.put.mock.calls;

describe('the draft', () => {
  it('opens on what the server holds, with nothing to save', async () => {
    await open();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(en.admin.appearance);
    expect(screen.getByLabelText(ap.fields.name)).toHaveValue('Bureau ACME');
    expect(
      within(screen.getByRole('group', { name: 'Link 2' })).getByLabelText(ap.linkLabel),
    ).toHaveValue('Wiki');
    expect(saveButton()).toBeDisabled();
    expect(cancelButton()).toBeDisabled();
    expect(screen.queryByText(en.app.unsaved)).toBeNull();
    // Locked: said, not editable.
    expect(screen.getByText(ap.lockedHint)).toBeInTheDocument();
  });

  it('marks the tab of a change, and Cancel undoes it without a call', async () => {
    await open();
    const name = screen.getByLabelText(ap.fields.name);
    await userEvent.clear(name);
    await userEvent.type(name, 'Desk');
    expect(button(`${ap.tabs.identity} changed`)).toBeInTheDocument();
    expect(button(ap.tabs.colors)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(en.app.unsaved);
    // The preview shows the draft; the page keeps the saved appearance.
    expect(within(preview()).getByText('Desk')).toBeInTheDocument();

    await userEvent.click(cancelButton());
    expect(name).toHaveValue('Bureau ACME');
    expect(saveButton()).toBeDisabled();
    expect(button(ap.tabs.identity)).toBeInTheDocument();
    expect(sent()).toEqual([]);
  });

  it('saves the settings alone when no image changed, then reads the appearance again', async () => {
    await open();
    await userEvent.type(screen.getByLabelText(ap.fields.name), ' 2 ');
    await goTo(ap.tabs.login);
    await userEvent.click(screen.getByRole('radio', { name: ap.layouts.centered }));
    await userEvent.type(screen.getByLabelText(ap.fields.loginTitle), 'Hello');
    apiMock.api.get.mockClear();
    await userEvent.click(saveButton());

    await waitFor(() => expect(toast()?.message).toBe(en.toast.appearanceSaved));
    expect(sent()).toEqual([
      [
        SETTINGS,
        {
          productName: 'Bureau ACME 2',
          logoHeight: 0,
          colors: { light: {}, dark: {} },
          cornerStyle: 'default',
          login: { layout: 'centered', title: 'Hello', subtitle: '', visual: 'image' },
          wallpaper: acme().wallpaper,
          announcement: undefined,
          footerLinks: acme().footerLinks,
        },
      ],
    ]);
    expect(apiMock.api.delete).not.toHaveBeenCalled();
    // The portal's copy is read again: it wears the appearance at once.
    await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith(READ));
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByText(en.app.unsaved)).toBeNull();
    // The button turned itself off: the focus is beside it, not lost.
    expect(saveButton().parentElement?.querySelector('[role=status]')).toHaveFocus();
    await goTo(ap.tabs.identity);
    expect(screen.getByLabelText(ap.fields.name)).toHaveValue('Bureau ACME 2');
  });

  it('sends back the wallpaper and the picture it did not change', async () => {
    await open();
    await userEvent.type(screen.getByLabelText(ap.fields.name), '!');
    await userEvent.click(saveButton());

    await waitFor(() => expect(toast()?.tone).toBe('success'));
    const { productName, login, wallpaper } = sent()[0][1] as Branding;
    expect(productName).toBe('Bureau ACME!');
    expect(login).toEqual(acme().login);
    expect(wallpaper).toEqual(acme().wallpaper);
  });

  it('says why the settings were refused, and keeps the draft', async () => {
    await open();
    await userEvent.type(screen.getByLabelText(ap.fields.name), '!');
    await userEvent.upload(screen.getByLabelText(ap.logoDark), png());
    refuse = (path) => (path === SETTINGS ? 'productName: at most 64 characters' : undefined);
    await userEvent.click(saveButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'productName: at most 64 characters',
    );
    // Nothing went through: the images were not even sent.
    expect(sent()).toHaveLength(1);
    expect(toast()).toBeNull();
    expect(screen.getByLabelText(ap.fields.name)).toHaveValue('Bureau ACME!');
    expect(saveButton()).toBeEnabled();
    // The refusal was about that draft: it goes with the next change.
    await userEvent.type(screen.getByLabelText(ap.fields.name), '?');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends its changes over what another admin saved meanwhile', async () => {
    await open();
    await userEvent.type(screen.getByLabelText(ap.fields.name), '!');
    await goTo(ap.tabs.login);
    await userEvent.click(screen.getByRole('radio', { name: ap.layouts.centered }));
    // Another admin, since this page was opened.
    server = {
      ...server,
      cornerStyle: 'round',
      colors: { light: { canvas: '#fafafa' } },
      login: { ...server.login, title: 'Theirs' },
      footerLinks: [],
    };
    apiMock.route(READ, server);
    await userEvent.click(saveButton());

    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect(sent()).toEqual([
      [
        SETTINGS,
        {
          productName: 'Bureau ACME!',
          logoHeight: 0,
          colors: { light: { canvas: '#fafafa' }, dark: {} },
          cornerStyle: 'round',
          login: { layout: 'centered', title: 'Theirs', subtitle: '', visual: 'image' },
          wallpaper: acme().wallpaper,
          announcement: undefined,
          footerLinks: [],
        },
      ],
    ]);
    // The form is what the server holds now, theirs included.
    expect(screen.getByLabelText(ap.fields.loginTitle)).toHaveValue('Theirs');
    expect(saveButton()).toBeDisabled();
  });

  it('takes up what another admin saved when only an image is sent', async () => {
    await open();
    await userEvent.upload(screen.getByLabelText(ap.logoDark), png());
    server = { ...server, productName: 'Theirs' };
    await userEvent.click(saveButton());

    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect(sent().map(([path]) => path)).toEqual([slotPath('logo-dark')]);
    // Not a draft that the next save would put back over theirs.
    expect(screen.getByLabelText(ap.fields.name)).toHaveValue('Theirs');
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByText(en.app.unsaved)).toBeNull();
  });

  it('asks before the page is left with a draft', async () => {
    await open();
    await userEvent.type(screen.getByLabelText(ap.fields.name), '!');
    await browserBack();
    expect(await screen.findByRole('heading', { name: ap.leaveTitle })).toBeInTheDocument();
    expect(address()).toBe('/admin/appearance');
  });
});

describe('texts and links', () => {
  it('holds back a text the server would refuse, on its tab', async () => {
    await open();
    await goTo(ap.tabs.portal);
    await userEvent.type(announcementField(), '<b>Hi</b>');
    await goTo(ap.tabs.identity);
    await userEvent.click(saveButton());

    expect(screen.getByRole('alert')).toHaveTextContent(
      `${ap.fields.announcementText}: the characters < and >`,
    );
    expect(button(tabName(ap.tabs.portal))).toHaveAttribute('aria-current', 'true');
    expect(announcementField()).toBeInvalid();
    expect(sent()).toEqual([]);
  });

  it('sends an announcement with its tone and who sees it', async () => {
    await open();
    await goTo(ap.tabs.portal);
    await userEvent.type(announcementField(), 'Maintenance');
    await userEvent.selectOptions(screen.getByLabelText(ap.announcementLevel), ap.levels.warning);
    // In the preview at once, on the portal: it is for signed-in users.
    expect(within(preview()).getByText('Maintenance')).toHaveClass('bg-wait-bg');
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect((sent()[0][1] as Branding).announcement).toEqual({
      text: 'Maintenance',
      level: 'warning',
      visibility: 'after-sign-in',
    });
  });

  it('adds, edits and removes footer links', async () => {
    await open();
    await userEvent.click(button(ap.addLink));
    const row = within(screen.getByRole('group', { name: 'Link 3' }));
    // A new link: on the right, once signed in.
    expect(row.getByLabelText(ap.linkVisibility)).toHaveValue('after-sign-in');
    expect(row.getByLabelText(ap.linkPosition)).toHaveValue('right');
    await userEvent.type(row.getByLabelText(ap.linkLabel), 'Help');
    await userEvent.type(row.getByLabelText(ap.linkUrl), 'https://help.example.lan');
    await userEvent.selectOptions(row.getByLabelText(ap.linkVisibility), 'everywhere');
    await userEvent.click(button('Remove Legal'));
    // The row after took its place, and the focus with it.
    expect(button('Remove Wiki')).toHaveFocus();
    await userEvent.click(saveButton());

    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect((sent()[0][1] as Branding).footerLinks).toEqual([
      acme().footerLinks?.[1],
      {
        label: 'Help',
        url: 'https://help.example.lan',
        visibility: 'everywhere',
        position: 'right',
      },
    ]);
  });

  it('refuses an address that is not http(s), and one without a label', async () => {
    await open();
    const row = within(screen.getByRole('group', { name: 'Link 1' }));
    const url = row.getByLabelText(ap.linkUrl);
    await userEvent.clear(url);
    await userEvent.type(url, 'example.org/legal');
    expect(url).toBeInvalid();
    // Said by the field, not as an alert read out at each key.
    expect(url).toHaveAccessibleDescription(ap.badUrl);
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(saveButton());
    expect(screen.getByText('Link 1: the address is not accepted.')).toBeInTheDocument();
    expect(sent()).toEqual([]);

    await userEvent.clear(url);
    await userEvent.type(url, 'https://example.org');
    expect(screen.queryByText(ap.badUrl)).toBeNull();
    await userEvent.clear(row.getByLabelText(ap.linkLabel));
    expect(screen.getByRole('alert')).toHaveTextContent('Link 1: an address needs a label.');
    await userEvent.click(saveButton());
    expect(sent()).toEqual([]);
  });

  it('keeps the focus when the last link row is removed', async () => {
    await open();
    await userEvent.click(button('Remove Wiki'));
    expect(button('Remove Legal')).toHaveFocus();
    await userEvent.click(button('Remove Legal'));
    expect(button(ap.addLink)).toHaveFocus();
  });

  it('draws a link in the preview only for an address the form accepts', async () => {
    await open();
    const drawn = () => within(preview()).getByText('Legal');
    expect(drawn()).toHaveClass('underline');
    const url = within(screen.getByRole('group', { name: 'Link 1' })).getByLabelText(ap.linkUrl);
    // An address to a browser, refused by the server: the hint holds.
    await userEvent.clear(url);
    await userEvent.type(url, 'https://user@example.org');
    expect(screen.getByText(ap.badUrl)).toBeInTheDocument();
    expect(drawn()).not.toHaveClass('underline');
  });

  it('takes ten links at most, and drops the rows left empty', async () => {
    server = { ...acme(), footerLinks: [] };
    apiMock.route(READ, server);
    await open();
    for (let i = 0; i < 10; i++) await userEvent.click(button(ap.addLink));
    expect(button(ap.addLink)).toBeDisabled();
    expect(screen.getByText('10 at most.')).toBeInTheDocument();
    // Empty rows say nothing: there is nothing to save.
    expect(saveButton()).toBeDisabled();
    await userEvent.type(
      within(screen.getByRole('group', { name: 'Link 4' })).getByLabelText(ap.linkLabel),
      'Note',
    );
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect((sent()[0][1] as Branding).footerLinks).toEqual([
      { label: 'Note', url: '', visibility: 'after-sign-in', position: 'right' },
    ]);
  });
});

describe('images', () => {
  it('sends no other image once one is answered 401', async () => {
    await open();
    await userEvent.upload(screen.getByLabelText(ap.logoDark), png('dark.png'));
    await userEvent.upload(
      screen.getByLabelText(ap.pickImage),
      png('icon.ico', 10, 'image/x-icon'),
    );
    apiMock.api.put.mockImplementation(() => refused('signed out', 401));
    await userEvent.click(saveButton());
    await screen.findByText('signed out');
    expect(sent()).toHaveLength(1);
  });

  it('refuses a file too large or of another type, before any call', async () => {
    const user = userEvent.setup({ applyAccept: false });
    server = { ...acme(), wallpaper: { ...acme().wallpaper, mode: 'image' } };
    apiMock.route(READ, server);
    await open();
    await user.upload(screen.getByLabelText(ap.logoDark), png('big.png', (512 << 10) + 1));
    expect(toast()).toMatchObject({ tone: 'error', message: ap.imageSizeSmall });
    await user.upload(screen.getByLabelText(ap.logoDark), png('logo.svg', 10, 'image/svg+xml'));
    expect(toast()).toMatchObject({ tone: 'error', message: ap.imageType });
    await user.upload(screen.getByLabelText(ap.pickImage), png('icon.gif', 10, 'image/gif'));
    expect(toast()).toMatchObject({ tone: 'error', message: ap.iconType });
    await goTo(ap.tabs.portal);
    await user.upload(
      screen.getByLabelText(en.profile.themeLight),
      png('wall.jpg', (5 << 20) + 1, 'image/jpeg'),
    );
    expect(toast()).toMatchObject({ tone: 'error', message: ap.imageSizeLarge });
    expect(saveButton()).toBeDisabled();
    expect(sent()).toEqual([]);
  });

  it('shows a picked image in the preview, and sends it with the save only', async () => {
    await open();
    const file = png('dark.png');
    await userEvent.upload(screen.getByLabelText(ap.logoDark), file);
    await userEvent.upload(
      screen.getByLabelText(ap.pickImage),
      png('icon.ico', 10, 'image/x-icon'),
    );
    expect(button(`${ap.tabs.identity} changed`)).toBeInTheDocument();
    expect(sent()).toEqual([]);
    // The light theme still wears the stored logo, the dark one the picked file.
    const logo = () => preview().querySelector(':scope .panel img');
    expect(logo()).toHaveAttribute('src', served('logo-light'));
    await userEvent.click(button(ap.dark));
    expect(logo()).toHaveAttribute('src', 'blob:http://localhost/' + (lastUrl - 1));
    expect(preview().querySelector('img')).toHaveAttribute(
      'src',
      `blob:http://localhost/${lastUrl}`,
    );

    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.message).toBe(en.toast.appearanceSaved));
    // The files themselves, not JSON; the settings did not change, so they are not sent.
    expect(sent().map(([path]) => path)).toEqual([slotPath('logo-dark'), slotPath('favicon')]);
    expect(sent()[0][1]).toBe(file);
    expect(logo()).toHaveAttribute('src', served('logo-dark', 'new'));
    expect(saveButton()).toBeDisabled();
  });

  it('drops a picked image on Cancel', async () => {
    await open();
    await userEvent.upload(screen.getByLabelText(ap.logoDark), png());
    await userEvent.click(cancelButton());
    expect(screen.queryByRole('button', { name: `Remove ${ap.logoDark}` })).toBeNull();
    expect(saveButton()).toBeDisabled();
    expect(sent()).toEqual([]);
  });

  it('removes a stored image with the save, and gets it back with Cancel', async () => {
    await open();
    const remove = () => screen.queryByRole('button', { name: `Remove ${ap.logoLight}` });
    await userEvent.click(remove()!);
    expect(remove()).toBeNull();
    // The button is gone: the focus is on the slot it emptied.
    expect(screen.getByLabelText(ap.logoLight)).toHaveFocus();
    expect(apiMock.api.delete).not.toHaveBeenCalled();
    await userEvent.click(cancelButton());
    expect(remove()).not.toBeNull();

    await userEvent.click(remove()!);
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect(apiMock.api.delete.mock.calls).toEqual([[slotPath('logo-light')]]);
    expect(sent()).toEqual([]);
    expect(remove()).toBeNull();
    expect(saveButton()).toBeDisabled();
  });

  it('takes an image already gone as removed', async () => {
    await open();
    await userEvent.click(button(`Remove ${ap.logoLight}`));
    refuse = () => 'no image in this slot';
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect(saveButton()).toBeDisabled();
  });

  it('says which image did not go through, and keeps it to save again', async () => {
    await open();
    await userEvent.type(screen.getByLabelText(ap.fields.name), '!');
    await userEvent.upload(screen.getByLabelText(ap.logoDark), png('dark.png'));
    await userEvent.upload(screen.getByLabelText(ap.pickImage), png('icon.png'));
    refuse = (path) =>
      path === slotPath('logo-dark') ? 'the image must be a PNG, JPEG or WebP file' : undefined;
    await userEvent.click(saveButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The rest is saved, but not this: logo for dark backgrounds (the image must be a PNG, JPEG or WebP file).',
    );
    expect(toast()).toBeNull();
    // The name and the icon are saved, and no longer a change.
    expect(server.productName).toBe('Bureau ACME!');
    expect(server.images).toHaveProperty('favicon');
    expect(screen.getByLabelText(ap.fields.name)).toHaveValue('Bureau ACME!');
    expect(button(`Remove ${ap.logoDark}`)).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();

    // Again: the logo alone is sent.
    refuse = () => undefined;
    apiMock.api.put.mockClear();
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect(sent().map(([path]) => path)).toEqual([slotPath('logo-dark')]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names the body limit when a proxy refused an image, until the draft changes', async () => {
    await open();
    await userEvent.upload(screen.getByLabelText(ap.logoDark), png());
    // Not the API's answer: the page of a proxy, read as no problem document.
    apiMock.api.put.mockImplementationOnce(() =>
      Promise.reject(
        Object.assign(new Error('Payload Too Large'), {
          problem: { type: 'about:blank', title: 'Payload Too Large', status: 413 },
        }),
      ),
    );
    await userEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      `logo for dark backgrounds (${ap.imageBodyLimit})`,
    );
    await userEvent.click(button(`Remove ${ap.logoDark}`));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('colors and style', () => {
  it('applies a ready-made theme to the draft, and names it', async () => {
    await open();
    await goTo(ap.tabs.colors);
    expect(button(ap.presets.green)).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(button(ap.presets.violet));
    expect(screen.getByText(ap.presets.violet)).toBeInTheDocument();
    const page = preview().querySelector<HTMLElement>('.theme-scope')!;
    expect(page.style.getPropertyValue('--waas-primary')).toBe('#4a2480');
    // The document keeps the saved appearance.
    expect(document.documentElement.style.getPropertyValue('--waas-primary')).toBe('');

    await userEvent.click(button(ap.swatches.coral));
    expect(screen.getByText(ap.customColors)).toBeInTheDocument();
    expect(page.style.getPropertyValue('--waas-primary')).toBe('#ff6b3d');
    await userEvent.click(button(ap.swatches.mint));
    await userEvent.click(screen.getByRole('radio', { name: ap.cornerStyles.round }));
    expect(page.style.getPropertyValue('--waas-radius-card')).toBe('18px');

    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    const { colors, cornerStyle } = sent()[0][1] as Branding;
    expect(cornerStyle).toBe('round');
    expect(colors.light).toMatchObject({ primary: '#ff6b3d', tint: '#b5e8d5', ink: '#25212e' });
    expect(colors.dark).toEqual({ primary: '#ff6b3d', tint: '#b5e8d5' });
  });

  it('goes back to the WaaS theme on the draft only, keeping the name and the links', async () => {
    server = {
      ...acme(),
      logoHeight: 48,
      colors: { light: { primary: '#0a2a66' }, dark: { primary: '#ffd45c' } },
      cornerStyle: 'round',
      login: { layout: 'centered', title: 'Hello', subtitle: 'There', visual: 'image' },
    };
    apiMock.route(READ, server);
    await open();
    await userEvent.click(button(ap.reset));
    // Nothing is destroyed: Cancel gets everything back.
    expect(sent()).toEqual([]);
    expect(apiMock.api.delete).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: `Remove ${ap.logoLight}` })).toBeNull();
    await userEvent.click(cancelButton());
    expect(button(`Remove ${ap.logoLight}`)).toBeInTheDocument();

    await userEvent.click(button(ap.reset));
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect(sent()).toEqual([
      [
        SETTINGS,
        {
          productName: 'Bureau ACME',
          logoHeight: 0,
          colors: { light: {}, dark: {} },
          cornerStyle: 'default',
          login: { layout: 'split', title: '', subtitle: '', visual: 'desktop' },
          wallpaper: { mode: 'waas', pattern: 'plis', color: '', veil: 75 },
          announcement: undefined,
          footerLinks: acme().footerLinks,
        },
      ],
    ]);
    expect(apiMock.api.delete.mock.calls).toEqual([[slotPath('logo-light')]]);
  });

  it('sets the logo height, and gives it back to the portal', async () => {
    await open();
    expect(screen.getByText(ap.logoHeightOwn)).toBeInTheDocument();
    const slider = screen.getByRole('slider', { name: ap.logoHeight });
    expect(slider).toHaveAttribute('min', '16');
    expect(slider).toHaveAttribute('max', '96');
    fireEvent.change(slider, { target: { value: '40' } });
    expect(screen.getByText('40 px')).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    await userEvent.click(button(ap.logoHeightReset));
    expect(saveButton()).toBeDisabled();
  });
});

describe('the wallpaper', () => {
  it('shows the controls of the mode only, and the mode in the preview', async () => {
    await open();
    await goTo(ap.tabs.portal);
    expect(radio(ap.wallpaperModes.color)).toBeChecked();
    expect(screen.getByLabelText(ap.wallpaperColorOther)).toHaveValue('#ab12ef');
    expect(screen.queryByRole('slider', { name: ap.veil })).toBeNull();
    expect(wallpaperVar()).toContain('#ab12ef 45%');
    // The title sits on the wallpaper as on the page: on a surface with this one.
    const title = within(preview()).getByText(en.portal.title, { selector: 'p' });
    expect(title.parentElement).toHaveClass('wallpaper-text');
    expect(title).not.toHaveClass('panel');
    const surface = () => drawn().style.getPropertyValue('--waas-wallpaper-surface');
    expect(surface()).toBe('var(--waas-surface)');
    await userEvent.click(button(ap.dark));
    expect(wallpaperVar()).toContain('#ab12ef 22%');

    await userEvent.click(radio(ap.wallpaperModes.none));
    expect(screen.queryByLabelText(ap.wallpaperColorOther)).toBeNull();
    expect(wallpaperVar()).toBe('none');
    expect(button(`${ap.tabs.portal} changed`)).toBeInTheDocument();

    // The pattern the server holds, then another, in the secondary color.
    await userEvent.click(radio(ap.wallpaperModes.motif));
    expect(radio(ap.patterns.w)).toBeChecked();
    await userEvent.click(radio(ap.patterns.windows));
    expect(decodeURIComponent(wallpaperVar())).toContain('<rect x="18" y="22"');
    expect(drawn().style.getPropertyValue('--waas-wallpaper-size')).toBe('auto');

    await userEvent.click(radio(ap.wallpaperModes.waas));
    expect(wallpaperVar()).toBe('');
    expect(surface()).toBe('');
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    // What the other modes use is kept as it was set.
    expect((sent()[0][1] as Branding).wallpaper).toEqual({
      mode: 'waas',
      pattern: 'windows',
      color: '#ab12ef',
      veil: 80,
    });
  });

  it('offers a color with the color mode, and takes another', async () => {
    server = { ...acme(), wallpaper: { mode: 'waas', pattern: 'plis', color: '', veil: 75 } };
    apiMock.route(READ, server);
    await open();
    await goTo(ap.tabs.portal);
    await userEvent.click(radio(ap.wallpaperModes.color));
    expect(button(ap.swatches.lilac)).toHaveAttribute('aria-pressed', 'true');
    expect(wallpaperVar()).toContain('#c8bcf5 45%');
    await userEvent.click(button(ap.swatches.skyBlue));
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect((sent()[0][1] as Branding).wallpaper).toEqual({
      mode: 'color',
      pattern: 'plis',
      color: '#b9dbfa',
      veil: 75,
    });
  });

  it('holds back a color mode without a color', async () => {
    // Not what the server answers: a copy of it gone wrong.
    server = { ...acme(), wallpaper: { ...acme().wallpaper, color: '' } };
    apiMock.route(READ, server);
    await open();
    await userEvent.type(screen.getByLabelText(ap.fields.name), '!');
    await userEvent.click(saveButton());
    expect(screen.getByRole('alert')).toHaveTextContent(ap.issues.wallpaperColor);
    expect(button(tabName(ap.tabs.portal))).toHaveAttribute('aria-current', 'true');
    expect(sent()).toEqual([]);
    await userEvent.click(button(ap.swatches.mint));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lays a veil over an image of the theme, in the image mode', async () => {
    await open();
    await goTo(ap.tabs.portal);
    expect(screen.queryByLabelText(en.profile.themeLight)).toBeNull();
    await userEvent.click(radio(ap.wallpaperModes.image));
    // No image yet: the WaaS wallpaper stays.
    expect(wallpaperVar()).toBe('');
    const file = png('wall.png');
    await userEvent.upload(screen.getByLabelText(en.profile.themeLight), file);
    const slider = screen.getByRole('slider', { name: ap.veil });
    expect(slider).toHaveValue('80');
    expect(slider).toHaveAttribute('min', '60');
    expect(slider).toHaveAttribute('max', '95');
    // Any value the API takes, not only the fives.
    expect(slider).not.toHaveAttribute('step');
    fireEvent.change(slider, { target: { value: '65' } });
    expect(slider).toHaveAttribute('aria-valuetext', '65%');
    expect(wallpaperVar()).toMatch(
      /^linear-gradient\(color-mix\(in srgb, var\(--waas-canvas\) 65%, transparent\).*url\("blob:http:\/\/localhost\/\d+"\)$/,
    );
    // One image per theme: the dark one keeps the WaaS wallpaper.
    await userEvent.click(button(ap.dark));
    expect(wallpaperVar()).toBe('');

    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect(sent().map(([path]) => path)).toEqual([SETTINGS, slotPath('wallpaper-light')]);
    expect((sent()[0][1] as Branding).wallpaper).toEqual({
      ...acme().wallpaper,
      mode: 'image',
      veil: 65,
    });
    // Another mode hides the image and keeps it.
    await userEvent.click(radio(ap.wallpaperModes.none));
    await userEvent.click(button(ap.light));
    expect(wallpaperVar()).toBe('none');
    expect(apiMock.api.delete).not.toHaveBeenCalled();
  });

  it('draws the samples on the page background of the draft', async () => {
    document.documentElement.classList.add('dark');
    await open();
    await goTo(ap.tabs.colors);
    await userEvent.click(button(ap.swatches.pearl));
    await goTo(ap.tabs.portal);
    // Not the page's own, which is the dark one here.
    const canvas = (name: string) =>
      (radio(name).nextElementSibling!.firstElementChild as HTMLElement).style.getPropertyValue(
        '--waas-canvas',
      );
    expect(canvas(ap.wallpaperModes.none)).toBe('#f4f4f6');
    await userEvent.click(radio(ap.wallpaperModes.motif));
    expect(canvas(ap.patterns.plis)).toBe('#f4f4f6');
  });

  it('keeps back an image picked for a mode that was left, until the mode is back', async () => {
    server = { ...acme(), wallpaper: { ...acme().wallpaper, mode: 'image' } };
    apiMock.route(READ, server);
    await open();
    await goTo(ap.tabs.portal);
    await userEvent.upload(screen.getByLabelText(en.profile.themeLight), png('wall.png'));
    expect(saveButton()).toBeEnabled();
    await userEvent.click(radio(ap.wallpaperModes.none));
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    // The mode alone: no image goes that nothing on screen shows.
    expect(sent().map(([path]) => path)).toEqual([SETTINGS]);

    // Back before a save: the file is still there, and is the only change.
    await userEvent.click(radio(ap.wallpaperModes.image));
    await userEvent.upload(screen.getByLabelText(en.profile.themeLight), png('wall.png'));
    await userEvent.click(radio(ap.wallpaperModes.none));
    expect(saveButton()).toBeDisabled();
    expect(button(ap.tabs.portal)).toBeInTheDocument();
    await userEvent.click(radio(ap.wallpaperModes.image));
    expect(wallpaperVar()).toContain(`url("blob:http://localhost/${lastUrl}")`);
    expect(button(`${ap.tabs.portal} changed`)).toBeInTheDocument();
    apiMock.api.put.mockClear();
    await userEvent.click(saveButton());
    await waitFor(() =>
      expect(sent().map(([path]) => path)).toEqual([SETTINGS, slotPath('wallpaper-light')]),
    );
  });

  it('sets the page background of the light theme alone', async () => {
    await open();
    await goTo(ap.tabs.colors);
    expect(button(ap.swatches.white)).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(button(ap.swatches.pearl));
    expect(drawn().style.getPropertyValue('--waas-canvas')).toBe('#f4f4f6');
    await userEvent.click(button(ap.dark));
    expect(drawn().style.getPropertyValue('--waas-canvas')).toBe('');
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect((sent()[0][1] as Branding).colors).toEqual({ light: { canvas: '#f4f4f6' }, dark: {} });
    // The portal's own is no color at all.
    await userEvent.click(button(ap.swatches.white));
    await userEvent.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect((sent()[1][1] as Branding).colors).toEqual({ light: {}, dark: {} });
  });
});

describe('the sign-in picture', () => {
  const panel = () => preview().querySelector<HTMLElement>(':scope .panel')!;

  it('puts the picture on either side, or behind the form', async () => {
    await open();
    await goTo(ap.tabs.login);
    expect(radio(ap.layouts.split)).toBeChecked();
    await userEvent.click(radio(ap.layouts.left));
    expect(panel().parentElement).toHaveClass('justify-end');
    await userEvent.click(radio(ap.layouts.centered));
    expect(panel().parentElement).toHaveClass('justify-center');
    await userEvent.click(radio(ap.layouts.left));
    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    expect((sent()[0][1] as Branding).login.layout).toBe('left');
  });

  it('draws the desktops, the admin’s image or the secondary color', async () => {
    await open();
    await goTo(ap.tabs.login);
    const picture = () => panel().previousElementSibling!;
    const desktop = () => preview().querySelector('img[src="/images/desktop.svg"]');
    // Their image is chosen, and none is uploaded: the desktops stay.
    expect(radio(ap.visuals.image)).toBeChecked();
    expect(desktop()).not.toBeNull();
    await userEvent.upload(
      screen.getByLabelText(ap.visuals.image, { selector: '[type=file]' }),
      png(),
    );
    expect(picture()).toHaveAttribute('src', `blob:http://localhost/${lastUrl}`);
    expect(desktop()).toBeNull();
    expect(button(`${ap.tabs.login} changed`)).toBeInTheDocument();

    await userEvent.click(radio(ap.visuals.plain));
    expect(picture()).toHaveClass('bg-tint');
    // The image is for its mode only, and waits for it.
    expect(screen.queryByLabelText(ap.visuals.image, { selector: '[type=file]' })).toBeNull();
    expect(button(ap.tabs.login + ' changed')).toBeInTheDocument();
    await userEvent.click(radio(ap.visuals.image));
    expect(picture()).toHaveAttribute('src', `blob:http://localhost/${lastUrl}`);
    await userEvent.click(radio(ap.visuals.desktop));
    expect(desktop()).not.toBeNull();

    await userEvent.click(saveButton());
    await waitFor(() => expect(toast()?.tone).toBe('success'));
    // The picture alone: the file picked for another one is not sent.
    expect(sent().map(([path]) => path)).toEqual([SETTINGS]);
    expect((sent()[0][1] as Branding).login.visual).toBe('desktop');
  });
});

describe('the preview', () => {
  it('follows the tab to the page it is about, and each view has its visitors', async () => {
    await open();
    const shown = (text: string) => within(preview()).queryAllByText(text)[0] ?? null;
    // The sign-in page: no link reserved to signed-in users.
    expect(shown(en.login.title)).not.toBeNull();
    expect(shown('Legal')).not.toBeNull();
    expect(shown('Wiki')).toBeNull();

    await goTo(ap.tabs.portal);
    expect(shown(en.portal.title)).not.toBeNull();
    expect(shown('Wiki')).not.toBeNull();
    await goTo(ap.tabs.login);
    await userEvent.type(screen.getByLabelText(ap.fields.loginTitle), 'Welcome home');
    expect(shown('Welcome home')).not.toBeNull();
    expect(shown(en.login.title)).toBeNull();
    // Another tab leaves the view where it was put.
    await userEvent.click(button(en.portal.tabWorkspaces));
    await goTo(ap.tabs.colors);
    expect(shown(en.portal.title)).not.toBeNull();
  });

  it('has a theme of its own, whatever the page’s', async () => {
    document.documentElement.classList.add('dark');
    await open();
    const page = () => preview().querySelector('.theme-scope');
    expect(button(ap.dark)).toHaveAttribute('aria-pressed', 'true');
    expect(page()).toHaveClass('dark');
    await userEvent.click(button(ap.light));
    expect(page()).not.toHaveClass('dark');
    expect(document.documentElement).toHaveClass('dark');
    expect(preview().querySelector(':scope .panel img')).toHaveAttribute(
      'src',
      served('logo-light'),
    );
  });
});
