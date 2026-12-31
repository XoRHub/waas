// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Branding } from '@/types';
import tokens from '@/tokens.css?raw';
import {
  applyBranding,
  applyBrandingStyle,
  brandingImage,
  brandingLogoHeight,
  brandingLogos,
  brandingVars,
  contrastRatio,
  DEFAULT_BRANDING,
  footerLinks,
  linkHref,
  normalizeBranding,
  readableOn,
  storeBranding,
  storedBranding,
  visibleTo,
} from './branding';

const branding = (overrides: Partial<Branding>): Branding => ({
  ...DEFAULT_BRANDING,
  ...overrides,
});
const image = (slot: string) => `/api/v1/branding/images/${slot}?v=0123abcd`;

// The page's own icons, as index.html declares them: read once, on the first
// application.
document.head.innerHTML =
  '<link rel="icon" href="/logos/waas-favicon.ico"><link rel="icon" type="image/svg+xml" href="/logos/waas-favicon.svg">';
const icons = () =>
  [...document.head.querySelectorAll('link[rel="icon"]')].map((icon) => icon.getAttribute('href'));

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
});

describe('text on a colored surface', () => {
  it('measures the contrast as WCAG does', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21);
    expect(contrastRatio('#1d6b4a', '#1d6b4a')).toBe(1);
    expect(contrastRatio('#1d6b4a', '#ffffff')).toBeCloseTo(6.45, 2);
  });

  it.each([
    ['#d6f0dd', '#25212e'],
    ['#f7b500', '#25212e'],
    ['#1d6b4a', '#ffffff'],
    ['#000000', '#ffffff'],
    // Neither reads at 4.5 to 1 on this one.
    ['#7a7a80', '#000000'],
  ])('on %s is %s', (surface, text) => {
    expect(readableOn(surface)).toBe(text);
    expect(contrastRatio(surface, text)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('variables', () => {
  it('overrides nothing without an appearance', () => {
    expect(brandingVars(DEFAULT_BRANDING, false)).toEqual({});
    expect(brandingVars(DEFAULT_BRANDING, true)).toEqual({});
  });

  it('takes the colors of the theme and derives the text on them', () => {
    const colors = { light: { primary: '#0a2a66', tint: '#fff3c4' }, dark: { primary: '#ffd45c' } };
    expect(brandingVars(branding({ colors }), false)).toEqual({
      '--waas-primary': '#0a2a66',
      '--waas-on-primary': '#ffffff',
      '--waas-tint': '#fff3c4',
      '--waas-on-tint': '#25212e',
    });
    expect(brandingVars(branding({ colors }), true)).toEqual({
      '--waas-primary': '#ffd45c',
      '--waas-on-primary': '#25212e',
    });
  });

  it('keeps the text color the admin set', () => {
    const colors = { light: { primary: '#0a2a66', 'on-primary': '#ffee00' } };
    expect(brandingVars(branding({ colors }), false)['--waas-on-primary']).toBe('#ffee00');
  });

  it('leaves out what is not a known token with a #rrggbb color', () => {
    const light = {
      primary: 'red;background:url(//evil)',
      surface: '#fff',
      ink: 'rgb(0 0 0)',
      danger: '#ff0000',
      'ok-bg': '#ff0000',
      muted: 12 as unknown as string,
      line: '#ABCDEF',
    };
    expect(brandingVars(branding({ colors: { light } }), false)).toEqual({
      '--waas-line': '#ABCDEF',
    });
  });

  // Text in the primary color and the knob of a switch, on the surface.
  it.each([
    // The portal's own, in each theme: nothing to derive.
    [{}, false, undefined, undefined],
    [{}, true, undefined, undefined],
    [{ primary: '#0a2a66' }, false, undefined, undefined],
    // Reads as a shape (3 to 1), not as text (4.5 to 1).
    [{ primary: '#7a7a80' }, false, '#12301f', undefined],
    [{ primary: '#ffd45c' }, false, '#12301f', '#25212e'],
    [{ primary: '#ffd45c', ink: '#101010', 'on-primary': '#000000' }, false, '#101010', '#000000'],
    [{ primary: '#ffd45c' }, true, undefined, undefined],
    [{ primary: '#0a2a66' }, true, '#f7f5fa', '#ffffff'],
    // The surface alone can hide the portal's own primary.
    [{ surface: '#1d6b4a' }, false, '#12301f', '#ffffff'],
  ])('keeps the primary readable: %j, dark: %j', (colors, dark, ink, knob) => {
    const vars = brandingVars(branding({ colors: { [dark ? 'dark' : 'light']: colors } }), dark);
    expect(vars['--waas-primary-ink']).toBe(ink);
    expect(vars['--waas-switch-knob']).toBe(knob);
  });

  it('measures against the colors tokens.css gives each theme', () => {
    const [light, dark] = tokens.split('.dark:where(:root)');
    const value = (css: string, token: string) =>
      new RegExp(`--waas-${token}: (#[0-9a-f]{6});`).exec(css)?.[1] ?? '';
    // A primary set to the theme's surface, then a surface set to its
    // primary: neither reads, and the theme's own ink and text color serve.
    for (const [css, isDark] of [
      [light, false],
      [dark, true],
    ] as const) {
      const surface = value(css, 'surface');
      const vars = brandingVars(
        branding({ colors: { [isDark ? 'dark' : 'light']: { primary: surface } } }),
        isDark,
      );
      expect(vars['--waas-primary-ink']).toBe(value(css, 'ink'));
      const own = brandingVars(
        branding({ colors: { [isDark ? 'dark' : 'light']: { surface: value(css, 'primary') } } }),
        isDark,
      );
      expect(own['--waas-switch-knob']).toBe(value(css, 'on-primary'));
    }
  });

  it.each([
    ['square', '1px', '2px'],
    ['round', '22px', '18px'],
  ])('shapes the corners: %s', (cornerStyle, button, card) => {
    const vars = brandingVars(branding({ cornerStyle }), false);
    expect(vars['--waas-radius-button']).toBe(button);
    expect(vars['--waas-radius-card']).toBe(card);
  });

  it.each(['default', '', 'toString', 'pointy'])('keeps the corners with %j', (cornerStyle) => {
    expect(brandingVars(branding({ cornerStyle }), false)).toEqual({});
  });

  it('shows the wallpaper of the theme, the portal’s own without one', () => {
    const images = { 'wallpaper-light': image('wallpaper-light') };
    expect(brandingVars(branding({ images }), false)).toEqual({
      '--waas-wallpaper': `url("${image('wallpaper-light')}")`,
    });
    expect(brandingVars(branding({ images }), true)).toEqual({});
  });

  it('applies to an element, and takes back what the previous one set', () => {
    const element = document.createElement('div');
    element.style.setProperty('--waas-ok', '#00ff00');
    const before = branding({
      colors: { dark: { surface: '#101010' } },
      cornerStyle: 'round',
      images: { 'wallpaper-dark': image('wallpaper-dark') },
    });
    applyBrandingStyle(element, before, true);
    expect(element.style.getPropertyValue('--waas-surface')).toBe('#101010');
    expect(element.style.getPropertyValue('--waas-radius-chip')).toBe('22px');
    expect(element.style.getPropertyValue('--waas-wallpaper')).toContain('wallpaper-dark');

    applyBrandingStyle(element, before, false);
    expect(element.style.getPropertyValue('--waas-surface')).toBe('');
    expect(element.style.getPropertyValue('--waas-wallpaper')).toBe('');
    expect(element.style.getPropertyValue('--waas-radius-chip')).toBe('22px');

    applyBrandingStyle(element, DEFAULT_BRANDING, false);
    expect(element.style.getPropertyValue('--waas-radius-chip')).toBe('');
    // Not ours: left alone.
    expect(element.style.getPropertyValue('--waas-ok')).toBe('#00ff00');
  });
});

describe('images', () => {
  it.each([
    'https://evil.example/logo.png',
    '//evil.example/logo.png',
    'javascript:alert(1)',
    '/api/v1/branding/images/logo-light?v=1");background:url("//evil',
    '/api/v1/branding/images/../../auth/logout?v=1',
    42 as unknown as string,
  ])('refuses %j', (url) => {
    expect(
      brandingImage(branding({ images: { 'logo-light': url } }), 'logo-light'),
    ).toBeUndefined();
  });

  it('shows a file picked on the appearance screen, by the address the page made for it', () => {
    const picked = 'blob:http://localhost:5173/0a1b2c3d-4e5f';
    expect(brandingImage(branding({ images: { favicon: picked } }), 'favicon')).toBe(picked);
    const onIpv6 = 'blob:http://[::1]:5173/0a1b2c3d-4e5f';
    expect(brandingImage(branding({ images: { favicon: onIpv6 } }), 'favicon')).toBe(onIpv6);
    expect(
      brandingImage(
        branding({ images: { favicon: 'blob:x");background:url("//evil' } }),
        'favicon',
      ),
    ).toBeUndefined();
  });

  it('uses the light logo on dark surfaces when it is the only one', () => {
    const light = image('logo-light');
    const dark = image('logo-dark');
    expect(brandingLogos(DEFAULT_BRANDING)).toEqual({ light: undefined, dark: undefined });
    expect(brandingLogos(branding({ images: { 'logo-light': light } }))).toEqual({
      light,
      dark: light,
    });
    expect(brandingLogos(branding({ images: { 'logo-dark': dark } }))).toEqual({
      light: undefined,
      dark,
    });
  });

  it.each([
    [0, undefined],
    [15, undefined],
    [16, 16],
    [96, 96],
    [97, undefined],
    [40.5, undefined],
    ['40' as unknown as number, undefined],
  ])('reads a logo height of %j as %j', (logoHeight, height) => {
    expect(brandingLogoHeight(branding({ logoHeight }))).toBe(height);
  });
});

describe('document', () => {
  it('sets the variables of the current theme, the title and the icon, and resets them', () => {
    const custom = branding({
      productName: 'Bureau ACME',
      colors: { light: { primary: '#0a2a66' }, dark: { primary: '#ffd45c' } },
      images: { favicon: image('favicon') },
    });
    const root = document.documentElement;

    applyBranding(custom);
    expect(root.style.getPropertyValue('--waas-primary')).toBe('#0a2a66');
    expect(document.title).toBe('Bureau ACME');
    expect(icons()).toEqual([image('favicon')]);

    root.classList.add('dark');
    applyBranding(custom);
    expect(root.style.getPropertyValue('--waas-primary')).toBe('#ffd45c');
    expect(root.style.getPropertyValue('--waas-on-primary')).toBe('#25212e');
    expect(icons()).toEqual([image('favicon')]);

    applyBranding(DEFAULT_BRANDING);
    expect(root.style.getPropertyValue('--waas-primary')).toBe('');
    expect(root.style.getPropertyValue('--waas-on-primary')).toBe('');
    expect(document.title).toBe('WaaS');
    expect(icons()).toEqual(['/logos/waas-favicon.ico', '/logos/waas-favicon.svg']);
  });

  it('keeps the product’s name without one', () => {
    applyBranding(branding({ productName: '' }));
    expect(document.title).toBe('WaaS');
  });
});

describe('announcement and links', () => {
  it.each([
    ['everywhere', true, true],
    ['before-sign-in', true, false],
    ['after-sign-in', false, true],
    ['', false, false],
    ['admins-only', false, false],
  ])('%j shows to a visitor: %j, signed in: %j', (visibility, visitor, signedIn) => {
    expect(visibleTo(visibility, false)).toBe(visitor);
    expect(visibleTo(visibility, true)).toBe(signedIn);
  });

  it('sorts the links by side and by visitor', () => {
    const link = (label: string, visibility: string, position: string) => ({
      label,
      url: '',
      visibility,
      position,
    });
    const custom = branding({
      footerLinks: [
        link('Legal', 'everywhere', 'center'),
        link('Help', 'after-sign-in', 'right'),
        link('Request access', 'before-sign-in', 'right'),
        link('Elsewhere', 'everywhere', 'left'),
        link('', 'everywhere', 'center'),
      ],
    });
    const labels = (signedIn: boolean, position: 'center' | 'right') =>
      footerLinks(custom, signedIn, position).map((l) => l.label);
    expect(labels(false, 'center')).toEqual(['Legal', 'Elsewhere']);
    expect(labels(false, 'right')).toEqual(['Request access']);
    expect(labels(true, 'right')).toEqual(['Help']);
    expect(footerLinks(DEFAULT_BRANDING, true, 'center')).toEqual([]);
  });

  it.each([
    ['https://support.example.lan/a?b=c', true],
    ['http://intranet', true],
    ['', false],
    ['javascript:alert(1)', false],
    ['data:text/html,x', false],
    ['/relative', false],
    ['mailto:help@example.lan', false],
  ])('links to %j: %j', (url, linked) => {
    const link = { label: 'Help', url, visibility: 'everywhere', position: 'center' };
    expect(linkHref(link)).toBe(linked ? url : undefined);
  });
});

describe('local copy', () => {
  it('is the portal’s own until one is stored', () => {
    expect(storedBranding()).toBe(DEFAULT_BRANDING);
  });

  it('gives back what was stored, as the same object, without what is reserved', () => {
    storeBranding(
      branding({
        productName: 'Bureau ACME',
        announcement: { text: 'Maintenance', level: 'info', visibility: 'after-sign-in' },
        footerLinks: [{ label: 'Wiki', url: '', visibility: 'after-sign-in', position: 'center' }],
      }),
    );
    expect(storedBranding()).toEqual(branding({ productName: 'Bureau ACME' }));
    expect(storedBranding()).toBe(storedBranding());
    expect(localStorage.getItem('waas-branding')).not.toContain('Maintenance');
  });

  it.each(['{', '"text"', '[1]', 'null'])('ignores a damaged copy: %s', (raw) => {
    localStorage.setItem('waas-branding', raw);
    expect(storedBranding()).toEqual(DEFAULT_BRANDING);
  });

  it.each([
    '{"login":null}',
    '{"login":{"title":{},"subtitle":3,"layout":[]}}',
    '{"productName":{},"logoHeight":"40","colors":"red","cornerStyle":7,"images":[1]}',
    '{"announcement":"hello","footerLinks":{"label":"x"}}',
  ])('gives each damaged piece of a copy its own value back: %s', (raw) => {
    localStorage.setItem('waas-branding', raw);
    expect(storedBranding()).toEqual(DEFAULT_BRANDING);
  });

  it('keeps the pieces that have their shape, of the server’s answer as well', () => {
    expect(
      normalizeBranding({
        productName: 'Bureau ACME',
        login: { layout: 'centered', title: 'Hello', subtitle: null },
        announcement: { text: {}, level: 'warning' },
        footerLinks: [null, 'x', { label: 'Wiki', url: 7, position: 'right' }],
        images: { favicon: 'x' },
      }),
    ).toEqual(
      branding({
        productName: 'Bureau ACME',
        login: { layout: 'centered', title: 'Hello', subtitle: '', visual: 'desktop' },
        announcement: { text: '', level: 'warning', visibility: '' },
        footerLinks: [
          { label: '', url: '', visibility: '', position: '' },
          { label: '', url: '', visibility: '', position: '' },
          { label: 'Wiki', url: '', visibility: '', position: 'right' },
        ],
        images: { favicon: 'x' },
      }),
    );
  });
});
