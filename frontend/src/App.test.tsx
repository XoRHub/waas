// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createApiMock } from '@/test/apiMock';
import { unlocked } from '@/test/page';
import { signIn } from '@/test/render';
import { applyTheme } from '@/lib/theme';
import { useAuthStore } from '@/stores/authStore';
import { App } from './App';

const VERSION = '/api/v1/meta/version';
const apiMock = createApiMock({
  '/api/v1/auth/providers': { local: true, oidc: { enabled: false } },
  [VERSION]: { version: '0.9.0' },
});
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));
// jsdom has none; the layouts restore the scroll of their pages.
window.scrollTo = () => {};
// Each test seeds the session itself; jsdom has no EventSource.
vi.mock('@/hooks/useSessionBoot', () => ({ useSessionBoot: () => {} }));
vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} }));
vi.mock('@/pages/ConnectPage', () => ({ ConnectPage: () => 'session' }));
vi.mock('@/pages/SplitViewPage', () => ({ SplitViewPage: () => 'session' }));

const go = (path: string) =>
  act(() => {
    window.history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
function open(path: string) {
  render(<App />);
  go(path);
}

it('shows the footer but never asks for the version on the login page', async () => {
  open('/login');
  await screen.findByLabelText('Username');
  expect(screen.getByRole('contentinfo')).toHaveTextContent('WaaS by XoRHub');
  expect(apiMock.api.get).not.toHaveBeenCalledWith(VERSION);
});

it.each(['/', '/admin'])('shows the version and the footer on %s', async (path) => {
  signIn({ username: 'root', role: 'admin' });
  open(path);
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
  expect(screen.getByRole('contentinfo')).toBeInTheDocument();
});

it.each([
  ['admin', 1],
  ['user', 0],
] as const)('shows the Administration header tab to a %s: %i', async (role, count) => {
  signIn({ username: 'root', role });
  open('/');
  await screen.findByRole('button', { name: 'Volumes' });
  expect(screen.queryAllByRole('button', { name: 'Administration' })).toHaveLength(count);
});

it.each([
  ['/admin/templates', 'Templates'],
  ['/admin/templates/new', 'New template'],
  // A template's own page, titled by its name until it is read.
  ['/admin/templates/dev-tools', 'dev-tools'],
  ['/admin/images', 'Images'],
  ['/admin/policies', 'Policies'],
  ['/admin/users', 'Users'],
  ['/admin/audit', 'Audit trail'],
  ['/admin/appearance', 'Appearance'],
])('titles the admin page %s', async (path, name) => {
  signIn({ username: 'root', role: 'admin' });
  open(path);
  expect(await screen.findByRole('heading', { level: 1, name })).toBeInTheDocument();
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
});

it.each(['/admin/templates/new', '/admin/templates/dev-tools'])(
  'keeps %s from a user who is no admin',
  async (path) => {
    signIn({ username: 'alice' });
    open(path);
    await screen.findByRole('button', { name: 'Volumes' });
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByRole('heading', { name: 'New template' })).toBeNull();
  },
);

it.each([
  ['/workspaces/new', 'New workspace'],
  ['/workspaces/w1/settings', 'Settings'],
  ['/workspaces/w1/events', 'Events'],
  ['/remote/new', 'Add a machine'],
  ['/remote/r1/edit', 'Edit the machine'],
  ['/profile', 'My profile'],
])('opens the page %s', async (path, name) => {
  signIn({ username: 'alice' });
  open(path);
  expect(await screen.findByRole('heading', { level: 1, name })).toBeInTheDocument();
  expect(screen.getByRole('contentinfo')).toBeInTheDocument();
});

it.each(['/workspaces/w1/connect', '/remote/r1/connect', '/view'])(
  'leaves the session page %s without a footer',
  async (path) => {
    signIn({ username: 'alice' });
    open(path);
    expect(await screen.findByText('session')).toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).toBeNull();
  },
);

it('sends the former Governance page to Images', async () => {
  signIn({ username: 'root', role: 'admin' });
  open('/admin/governance');
  expect(await screen.findByRole('heading', { level: 1, name: 'Images' })).toBeInTheDocument();
  expect(window.location.pathname).toBe('/admin/images');
});

it('looks as the product does when the appearance cannot be read', async () => {
  signIn({ username: 'alice' });
  open('/');
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
  await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/branding'));
  expect(document.title).toBe('WaaS');
  expect(document.documentElement.style.getPropertyValue('--waas-primary')).toBe('');
  expect(document.querySelector('header img')).toHaveAttribute('src', '/logos/waas-light.svg');
});

// One query client for the tab: what it read for an account leaves with it.
it('shows the next account nothing read for the previous one', async () => {
  apiMock.route('/api/v1/users?page_size=200', []);
  signIn({ username: 'alice', role: 'admin' });
  open('/');
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
  go('/admin/users');
  await userEvent.type(await screen.findByRole('searchbox'), 'ali');

  // The account is dropped, and another signs in: its version is not read yet.
  act(() => useAuthStore.getState().clearLocal('rejected'));
  await screen.findByLabelText('Username');
  const routed = apiMock.api.get.getMockImplementation()!;
  apiMock.api.get.mockImplementation((path) =>
    path === VERSION ? new Promise(() => {}) : routed(path),
  );
  act(() => signIn({ username: 'lea', id: 'u2', role: 'admin' }));
  go('/');
  await screen.findByRole('button', { name: 'Volumes' });
  expect(screen.queryByText('v0.9.0')).toBeNull();
  go('/admin/users');
  expect(await screen.findByRole('searchbox')).toHaveValue('');
  go('/');
  await screen.findByRole('button', { name: 'Volumes' });

  // Another account in place of the one shown: the pages read again.
  apiMock.api.get.mockImplementation(routed);
  apiMock.api.get.mockClear();
  act(() => signIn({ username: 'marc', id: 'u3' }));
  await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith(VERSION));
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
});

describe('moving around', () => {
  const routed = apiMock.api.get.getMockImplementation()!;
  const kasm = {
    name: 'kasm',
    displayName: 'Kasm catalog',
    registry: 'docker.io/kasmweb',
    protocols: ['kasmvnc'],
    enabled: true,
    catalogSource: { from: { url: 'https://kasm.example/list.json' } },
    catalog: { lastSyncTime: '2026-07-01T10:00:00Z' },
    discovered: [{ image: 'docker.io/kasmweb/terminal:1', displayName: 'Terminal' }],
  };
  // data-slide on <main> as the browser takes each picture: of the page left,
  // then of the next one.
  let slides: unknown[][] = [];
  let end = Promise.resolve();
  const main = () => screen.getByRole('main');
  // Nor is a form about to start over: a click meanwhile would be lost.
  const settled = async () => {
    await waitFor(() => expect(main()).not.toHaveAttribute('data-slide'));
    await unlocked();
  };
  const at = (name: string) => screen.findByRole('heading', { level: 1, name });
  const click = async (role: 'link' | 'button' | 'menuitem', name: string | RegExp) =>
    userEvent.click(await screen.findByRole(role, { name }));
  const search = () => screen.findByRole('searchbox');
  const alicePage = () => screen.findByRole('button', { name: 'Delete the account' });
  const aliceForm = () => screen.findByRole('button', { name: 'Cancel' });
  const scroll = (y: number) => {
    vi.stubGlobal('scrollY', y);
    window.dispatchEvent(new Event('scroll'));
  };
  const toPortal = async () => {
    // One per width of the header.
    await userEvent.click(screen.getAllByRole('button', { name: 'My workspaces' })[0]);
    await screen.findByRole('button', { name: 'New workspace' });
  };
  const forward = ['forward', 'forward'];
  const back = ['back', 'back'];

  beforeEach(async () => {
    slides = [];
    end = Promise.resolve();
    const media = { matches: false, addEventListener() {}, removeEventListener() {} };
    vi.stubGlobal('matchMedia', () => media);
    vi.stubGlobal('scrollTo', (_x: number, y: number) => vi.stubGlobal('scrollY', y));
    vi.stubGlobal('scrollY', 0);
    document.startViewTransition = ((update: () => Promise<void>) => {
      // None on the way in from the login page.
      const element = screen.queryByRole('main');
      const before = element?.dataset.slide;
      // Its height is held from the next page on, never on the one being left.
      expect(element?.dataset.slideIn).toBeUndefined();
      const done = Promise.resolve()
        .then(update)
        .then(() => {
          // Unmounted in between, the browser would cut the movement.
          if (before) expect(main()).toBe(element);
          expect(element?.dataset.slideIn).toBe(before && before !== 'none' ? '' : undefined);
          slides.push([before, element?.dataset.slide]);
        });
      return { ready: done, finished: done.then(() => end), skipTransition() {} };
    }) as never;
    const alice = { id: 'u-alice', username: 'alice', role: 'user', active: true };
    const bob = { ...alice, id: 'u-bob', username: 'bob' };
    apiMock.route('/api/v1/users?page_size=200', [alice, bob]);
    apiMock.route('/api/v1/users/u-alice', alice);
    signIn({ username: 'root', role: 'admin' });
    open('/admin/users');
    await search();
    await settled();
    slides = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    // What was searched and scrolled leaves with the account.
    act(() => useAuthStore.getState().clearLocal('no-session'));
    vi.unstubAllGlobals();
    delete (document as { startViewTransition?: unknown }).startViewTransition;
  });

  it('slides to an account and its form, and back, to the list as it was left', async () => {
    await userEvent.type(await search(), 'ali');
    scroll(420);
    await click('link', 'Open the page of alice');
    expect(await at('alice')).toHaveFocus();
    await settled();
    await click('link', 'Edit');
    await aliceForm();
    await settled();
    await click('button', 'Cancel');
    await alicePage();
    await settled();
    await click('button', 'Users');
    expect(await search()).toHaveValue('ali');
    expect(window.scrollY).toBe(420);
    await settled();
    expect(slides).toEqual([forward, forward, back, back]);

    // By the history, not by the address: back to the account, forward to the list.
    slides = [];
    act(() => window.history.back());
    await alicePage();
    await settled();
    act(() => window.history.forward());
    expect(await search()).toHaveValue('ali');
    await settled();
    expect(slides).toEqual([back, forward]);
  });

  it('slides the way the browser moves among pages opened before this layout', async () => {
    await click('link', 'Open the page of alice');
    await alicePage();
    await settled();
    await click('button', 'Users');
    await search();
    await settled();
    await toPortal();
    act(() => window.history.go(-2));
    await alicePage();
    await settled();

    slides = [];
    act(() => window.history.forward());
    await search();
    await settled();
    expect(slides).toEqual([forward]);
  });

  it.each([
    ['/', '/api/v1/workspaces', 'box', () => go('/view')],
    ['/admin/users', '/api/v1/users?page_size=200', 'bob', toPortal],
    ['/admin/images', '/api/v1/admin/images', 'Kasm catalog', toPortal],
    ['/admin/policies', '/api/v1/admin/policies', 'devs', toPortal],
  ])('finds %s as it was left from outside, long after', async (path, read, text, leave) => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    apiMock.route('/api/v1/admin/images', [kasm]);
    apiMock.route('/api/v1/admin/policies', [{ name: 'devs', priority: 100 }]);
    apiMock.route('/api/v1/workspaces', [{ id: 'w1', name: 'box', protocols: [] }]);
    go(path);
    await screen.findAllByText(text);
    scroll(420);
    await leave();
    scroll(0);
    // Past the time an unused read is kept by default. The next one never answers.
    act(() => void vi.advanceTimersByTime(6 * 60_000));
    apiMock.api.get.mockImplementation((url) =>
      url === read ? new Promise(() => {}) : routed(url),
    );
    let rows = 0;
    vi.stubGlobal('scrollTo', (_x: number, y: number) => {
      if (y === 420) rows = screen.queryAllByText(text).length;
      vi.stubGlobal('scrollY', y);
    });
    act(() => window.history.back());
    await waitFor(() => expect(window.scrollY).toBe(420));
    expect(rows).toBeGreaterThan(0);
  });

  it('slides from a catalog to a template, and back to the image it listed', async () => {
    apiMock.route('/api/v1/admin/images', [kasm]);
    go('/admin/images');
    await at('Images');
    await settled();
    slides = [];
    await click('link', 'Edit Kasm catalog');
    await at('Kasm catalog');
    await settled();
    const box = () => screen.getByRole('table').parentElement!;
    box().scrollTop = 300;
    fireEvent.scroll(box());
    await click('link', 'Create a template from Terminal');
    await at('New template');
    await settled();
    act(() => window.history.back());
    await at('Kasm catalog');
    await settled();
    expect(box().scrollTop).toBe(300);
    await click('button', 'Cancel');
    await at('Images');
    await settled();
    expect(slides).toEqual([forward, forward, back, back]);
  });

  it('slides to a template and back', async () => {
    const tpl = { id: 't1', name: 'dev', displayName: 'Dev', os: 'linux', image: 'img:1' };
    apiMock.route('/api/v1/workspace-templates', [tpl]);
    go('/admin/templates');
    await at('Templates');
    await settled();
    slides = [];
    await click('link', 'Edit Dev');
    await at('Dev');
    await settled();
    await click('button', 'Cancel');
    await at('Templates');
    await settled();
    expect(slides).toEqual([forward, back]);
  });

  it('does not slide between sections, even when the browser comes back', async () => {
    await click('link', 'Open the page of alice');
    await alicePage();
    await settled();
    // The account has been slid from: the router replays one on any way back to it.
    await click('link', 'Edit');
    await aliceForm();
    await settled();
    act(() => window.history.back());
    await alicePage();
    await settled();

    slides = [];
    await click('link', 'Policies');
    await at('Policies');
    expect(slides).toEqual([]);
    act(() => window.history.back());
    await alicePage();
    await settled();
    expect(slides).toEqual([['none', 'none']]);
  });

  describe('the portal', () => {
    const box = { name: 'box', phase: 'Running', protocols: [] };
    const openPortal = async () => {
      apiMock.route('/api/v1/workspaces', [
        { ...box, id: 'w1' },
        { ...box, id: 'w2', name: 'filed' },
      ]);
      const preferences = { openWorkspaceInNewTab: false, workspaceFolders: { w2: 'API' } };
      act(() => signIn({ username: 'root', role: 'admin', preferences }));
      go('/');
      await click('button', /^API/);
      await settled();
      slides = [];
    };
    const folder = () => screen.findByRole('button', { name: /^API/ });

    it('slides to the settings of a workspace and back, to the list as it was left', async () => {
      await openPortal();
      scroll(420);
      await click('button', 'Actions for box');
      await click('menuitem', 'Settings');
      expect(await at('Settings of “box”')).toHaveFocus();
      await settled();
      await userEvent.click(within(main()).getByRole('button', { name: 'My workspaces' }));
      expect(await folder()).toHaveAttribute('aria-expanded', 'false');
      expect(window.scrollY).toBe(420);
      await settled();
      act(() => window.history.back());
      await at('Settings of “box”');
      await settled();
      expect(slides).toEqual([forward, back, back]);
      // A tab from a page of the portal is a move, which Back undoes.
      await click('button', 'Volumes');
      await at('Retained volumes');
      act(() => window.history.back());
      await at('Settings of “box”');
    });

    // Unmounted on the way, the icon would cut the movement.
    it.each([
      ['/api/v1/workspaces', 'box', 'Settings'],
      ['/api/v1/remote-workspaces', 'nas', 'Edit'],
    ])('turns a card into the icon of its page while %s is read', async (path, name, item) => {
      apiMock.route('/api/v1/me/quota', { features: { remoteWorkspaces: true } });
      apiMock.route('/api/v1/remote-workspaces', [
        { id: 'r1', name: 'nas', hostname: 'nas.lan', protocol: 'ssh', port: 22 },
      ]);
      await openPortal();
      if (name === 'nas') await click('button', 'Remote machines');
      await screen.findByRole('button', { name: `Actions for ${name}` });
      let finish = () => {};
      end = new Promise((resolve) => (finish = resolve));
      let read = () => {};
      const held = new Promise<void>((resolve) => (read = resolve));
      apiMock.api.get.mockImplementation((url) =>
        url === path ? held.then(() => routed(url)) : routed(url),
      );
      const moving = () =>
        [...main().querySelectorAll<HTMLElement>('[style]')].filter(
          (el) => el.style.viewTransitionName,
        );
      await click('button', `Actions for ${name}`);
      await click('menuitem', item);
      await screen.findByText('Loading…');
      const icon = moving();
      expect(icon).toHaveLength(1);
      read();
      await screen.findByRole('button', { name: 'Save' });
      expect(moving()).toEqual(icon);
      finish();
      await settled();
      expect(moving()).toEqual([]);
    });

    it('leaves the way to a session and to the profile as it is', async () => {
      await openPortal();
      scroll(420);
      await click('button', /^Open/);
      await screen.findByText('session');
      act(() => window.history.back());
      await folder();
      expect(window.scrollY).toBe(420);
      await click('button', /root$/);
      await click('menuitem', 'My profile');
      await at('My profile');
      await click('button', 'Back to portal');
      await folder();
      expect(slides).toEqual(Array(3).fill([undefined, undefined]));
    });

    it('scrolls each tab on its own, in one history entry', async () => {
      await openPortal();
      const entries = window.history.length;
      scroll(420);
      await click('button', 'Volumes');
      await at('Retained volumes');
      expect(window.scrollY).toBe(0);
      scroll(120);
      await toPortal();
      expect(window.scrollY).toBe(420);
      await click('button', 'Volumes');
      await at('Retained volumes');
      expect(window.scrollY).toBe(120);
      expect(window.history.length).toBe(entries);
      expect(slides).toEqual([]);
    });
  });

  it('names nothing when the leave is refused, and slides once accepted', async () => {
    await click('link', 'Edit alice');
    await userEvent.click(await screen.findByRole('switch'));
    await settled();
    slides = [];
    await click('button', 'Cancel');
    await screen.findByRole('dialog');
    await userEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(main()).not.toHaveAttribute('data-slide');
    expect(slides).toEqual([]);

    await click('button', 'Cancel');
    await click('button', 'Leave the page');
    await search();
    await settled();
    expect(slides).toEqual([['back', 'back']]);
  });

  it('keeps the name and the height until the transition ends, and no longer', async () => {
    let finish = () => {};
    end = new Promise((resolve) => (finish = resolve));
    await click('link', 'Open the page of alice');
    await alicePage();
    expect(main()).toHaveAttribute('data-slide', 'forward');
    expect(main().style.minHeight).not.toBe('');
    finish();
    await settled();
    expect(main()).not.toHaveAttribute('data-slide-in');
    expect(main().style.minHeight).toBe('');
  });

  it('lets the height go before a section opened mid-slide finds its scroll', async () => {
    let finish = () => {};
    end = new Promise((resolve) => (finish = resolve));
    await click('link', 'Open the page of alice');
    await alicePage();
    expect(main()).toHaveAttribute('data-slide-in');
    let held: boolean | undefined;
    vi.stubGlobal('scrollTo', () => (held = main().hasAttribute('data-slide-in')));
    await click('link', 'Policies');
    await at('Policies');
    expect(held).toBe(false);
    finish();
    await settled();
  });

  it('opens at once where the browser has no transition', async () => {
    delete (document as { startViewTransition?: unknown }).startViewTransition;
    await click('link', 'Open the page of alice');
    expect(await at('alice')).toHaveFocus();
    expect(main()).not.toHaveAttribute('data-slide');
    expect(slides).toEqual([]);
  });
});

// Last: the app's query client keeps this appearance for whatever follows.
it('wears the appearance the admin set, and the product\u2019s own again without it', async () => {
  const logo = '/api/v1/branding/images/logo-light?v=0a1b';
  apiMock.route('/api/v1/branding', {
    productName: 'Bureau ACME',
    logoHeight: 40,
    colors: { light: { primary: '#0a2a66' }, dark: { primary: '#ffd45c' } },
    cornerStyle: 'round',
    login: { layout: 'split', title: '', subtitle: '' },
    images: { 'logo-light': logo },
  });
  signIn({ username: 'alice' });
  open('/');

  // Under a logo that is not the product's, the version says whose it is.
  expect(await screen.findByText('WaaS v0.9.0')).toBeInTheDocument();
  const root = document.documentElement;
  expect(document.title).toBe('Bureau ACME');
  expect(root.style.getPropertyValue('--waas-primary')).toBe('#0a2a66');
  expect(root.style.getPropertyValue('--waas-on-primary')).toBe('#ffffff');
  expect(root.style.getPropertyValue('--waas-radius-card')).toBe('18px');
  const logos = [...document.querySelectorAll('header img')];
  expect(logos.map((img) => img.getAttribute('src'))).toEqual([logo, logo]);
  expect(logos[0]).toHaveStyle({ height: '40px' });
  expect(screen.getByRole('contentinfo')).toHaveTextContent('WaaS by XoRHub');
  expect(screen.getByRole('contentinfo').querySelector('img')).toHaveAttribute(
    'src',
    '/logos/xorhub-waas-light.svg',
  );

  // The other theme has its own colors.
  act(() => applyTheme('dark'));
  await waitFor(() => expect(root.style.getPropertyValue('--waas-primary')).toBe('#ffd45c'));
  act(() => applyTheme('light'));

  // Signed out: the public read fails here, the last appearance stays.
  act(() => useAuthStore.getState().clearLocal('no-session'));
  await screen.findByLabelText('Username');
  expect(document.title).toBe('Bureau ACME');

  localStorage.removeItem('waas-branding');
});
