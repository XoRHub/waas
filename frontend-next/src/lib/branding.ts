import type { Branding, BrandingLink } from '@/types';

// Everything here is an administrator's input shown to every visitor: a
// value that does not have the one expected shape is left out, and the
// portal's own shows instead.

/** What the API answers when nothing is set, and what shows when it does
 * not answer at all. */
export const DEFAULT_BRANDING: Branding = {
  productName: 'WaaS',
  logoHeight: 0,
  colors: {},
  cornerStyle: 'default',
  login: { layout: 'split', title: '', subtitle: '', visual: 'desktop' },
  wallpaper: { mode: 'waas', pattern: 'plis', color: '', veil: 75 },
};

// The --waas-* variables an administrator may override, as the API lists
// them: the state colors carry meaning and stay the portal's.
const COLOR_TOKENS = [
  'primary',
  'on-primary',
  'tint',
  'on-tint',
  'accent',
  'canvas',
  'surface',
  'soft',
  'ink',
  'muted',
  'line',
  'line-strong',
  'focus',
];
const COLOR = /^#[0-9a-f]{6}$/i;

// Corner style: the radius of each kind of piece (tokens.css holds the
// default ones).
const RADIUS_TOKENS = ['chip', 'button', 'control', 'card', 'menu'];
const RADII: Record<string, Record<string, string>> = {
  square: { chip: '1px', button: '1px', control: '1px', card: '2px', menu: '2px' },
  round: { chip: '22px', button: '22px', control: '12px', card: '18px' },
};

// The portal's own colors (tokens.css) that the derived ones are measured
// against when the admin leaves them alone.
const OWN_COLORS = {
  light: { primary: '#1d6b4a', 'on-primary': '#ffffff', surface: '#ffffff', ink: '#12301f' },
  dark: { primary: '#8fe3b8', 'on-primary': '#25212e', surface: '#2a2633', ink: '#f7f5fa' },
};
// Derived, never set by the admin: the primary color as text on a surface,
// and the knob of a switch that is on.
const PRIMARY_INK = '--waas-primary-ink';
const SWITCH_KNOB = '--waas-switch-knob';

const WALLPAPER = '--waas-wallpaper';
const MANAGED = [
  ...COLOR_TOKENS.map((token) => `--waas-${token}`),
  PRIMARY_INK,
  SWITCH_KNOB,
  ...RADIUS_TOKENS.map((token) => `--waas-radius-${token}`),
  WALLPAPER,
];

function luminance(color: string) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(color.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two #rrggbb colors, from 1 to 21. */
export function contrastRatio(a: string, b: string) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

const DARK_TEXT = '#25212e';
/** The text color to put on a surface of that color: the portal's dark
 * text where it reads (4.5 to 1), white otherwise, black as a last resort. */
export function readableOn(color: string) {
  if (contrastRatio(color, DARK_TEXT) >= 4.5) return DARK_TEXT;
  return contrastRatio(color, '#ffffff') >= 4.5 ? '#ffffff' : '#000000';
}

export type BrandingSlot =
  'logo-light' | 'logo-dark' | 'favicon' | 'wallpaper-light' | 'wallpaper-dark' | 'login-visual';

// The address the API builds for an upload, and nothing else: it ends up in
// a style sheet value.
const IMAGE_URL = /^\/api\/v1\/branding\/images\/[\w-]+\?v=[\w-]+$/;
// A file picked on the appearance screen and not sent yet, for its preview:
// an address of this page's own making, which names nothing anywhere else.
// The brackets: an IPv6 origin.
const PICKED_URL = /^blob:[\w.:/[\]-]+$/;

/** The uploaded image of a slot, undefined for the portal's own. */
export function brandingImage(branding: Branding, slot: BrandingSlot) {
  const url = branding.images?.[slot];
  return typeof url === 'string' && (IMAGE_URL.test(url) || PICKED_URL.test(url)) ? url : undefined;
}

/** The uploaded logos. Without one for dark surfaces, the light one serves
 * both themes. */
export function brandingLogos(branding: Branding) {
  const light = brandingImage(branding, 'logo-light');
  return { light, dark: brandingImage(branding, 'logo-dark') ?? light };
}

/** The --waas-* variables the appearance overrides in one theme. Text on
 * the primary and tint colors is derived from them unless it is set too.
 * Where the primary color does not read on the surface, text in it takes
 * the ink color (4.5 to 1), and the knob of a switch that is on the text
 * color of the primary (3 to 1). */
export function brandingVars(branding: Branding, dark: boolean) {
  const vars: Record<string, string> = {};
  const colors = (dark ? branding.colors?.dark : branding.colors?.light) ?? {};
  for (const token of COLOR_TOKENS) {
    const value = colors[token];
    if (typeof value === 'string' && COLOR.test(value)) vars[`--waas-${token}`] = value;
  }
  for (const surface of ['primary', 'tint']) {
    const color = vars[`--waas-${surface}`];
    if (color) vars[`--waas-on-${surface}`] ??= readableOn(color);
  }
  const own = OWN_COLORS[dark ? 'dark' : 'light'];
  const color = (token: keyof typeof own) => vars[`--waas-${token}`] ?? own[token];
  const onSurface = contrastRatio(color('primary'), color('surface'));
  if (onSurface < 4.5) vars[PRIMARY_INK] = color('ink');
  if (onSurface < 3) vars[SWITCH_KNOB] = color('on-primary');
  const radii = Object.hasOwn(RADII, branding.cornerStyle) ? RADII[branding.cornerStyle] : {};
  for (const [token, radius] of Object.entries(radii)) vars[`--waas-radius-${token}`] = radius;
  const wallpaper = brandingImage(branding, dark ? 'wallpaper-dark' : 'wallpaper-light');
  if (wallpaper) vars[WALLPAPER] = `url("${wallpaper}")`;
  return vars;
}

/** Puts the appearance on an element (the page, or a preview of it), and
 * takes back whatever a previous one had set. */
export function applyBrandingStyle(element: HTMLElement, branding: Branding, dark: boolean) {
  const vars = brandingVars(branding, dark);
  for (const name of MANAGED) {
    if (name in vars) element.style.setProperty(name, vars[name]);
    else element.style.removeProperty(name);
  }
}

/** The logo height in pixels, undefined for the portal's own. */
export function brandingLogoHeight(branding: Branding) {
  const height = branding.logoHeight;
  return Number.isInteger(height) && height >= 16 && height <= 96 ? height : undefined;
}

// The page's own icons, taken out while an uploaded one shows: next to an
// SVG icon a browser would not pick it.
let defaultIcons: HTMLLinkElement[] | undefined;

function applyFavicon(url: string | undefined) {
  defaultIcons ??= [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
  const current = document.head.querySelector<HTMLLinkElement>('link[data-branding]');
  if ((current?.getAttribute('href') ?? undefined) === url) return;
  current?.remove();
  if (!url) {
    document.head.append(...defaultIcons);
    return;
  }
  defaultIcons.forEach((icon) => icon.remove());
  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.dataset.branding = '';
  icon.href = url;
  document.head.append(icon);
}

/** Applies the appearance to the document, for its current theme: the
 * variables, the tab title and its icon. */
export function applyBranding(branding: Branding) {
  const root = document.documentElement;
  applyBrandingStyle(root, branding, root.classList.contains('dark'));
  document.title = branding.productName || DEFAULT_BRANDING.productName;
  applyFavicon(brandingImage(branding, 'favicon'));
}

/** Whether an announcement or a link is for this visitor. A value this
 * version does not know shows to nobody. */
export function visibleTo(visibility: string, signedIn: boolean) {
  return (
    visibility === 'everywhere' || visibility === (signedIn ? 'after-sign-in' : 'before-sign-in')
  );
}

/** The address of a footer link, undefined when it is not plain http(s):
 * the label then shows alone. */
export function linkHref(link: BrandingLink) {
  try {
    const { protocol } = new URL(link.url);
    return protocol === 'http:' || protocol === 'https:' ? link.url : undefined;
  } catch {
    return undefined;
  }
}

/** The footer links of one side for this visitor. */
export function footerLinks(branding: Branding, signedIn: boolean, position: 'center' | 'right') {
  return (branding.footerLinks ?? []).filter(
    (link) =>
      link.label &&
      visibleTo(link.visibility, signedIn) &&
      (link.position === 'right' ? 'right' : 'center') === position,
  );
}

const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** An appearance out of whatever was read, from the server or from the
 * local copy: each piece has its expected shape or is the portal's own, so
 * that no page has to check it again. */
export function normalizeBranding(value: unknown): Branding {
  const raw = record(value) ?? {};
  const login = record(raw.login) ?? {};
  const wallpaper = record(raw.wallpaper) ?? {};
  const announcement = record(raw.announcement);
  const own = DEFAULT_BRANDING;
  return {
    productName: text(raw.productName) || own.productName,
    logoHeight: typeof raw.logoHeight === 'number' ? raw.logoHeight : own.logoHeight,
    colors: (record(raw.colors) as Branding['colors'] | undefined) ?? own.colors,
    cornerStyle: text(raw.cornerStyle, own.cornerStyle),
    login: {
      layout: text(login.layout, own.login.layout),
      title: text(login.title),
      subtitle: text(login.subtitle),
      visual: text(login.visual, own.login.visual),
    },
    wallpaper: {
      mode: text(wallpaper.mode, own.wallpaper.mode),
      pattern: text(wallpaper.pattern, own.wallpaper.pattern),
      color: text(wallpaper.color),
      veil: typeof wallpaper.veil === 'number' ? wallpaper.veil : own.wallpaper.veil,
    },
    announcement: announcement && {
      text: text(announcement.text),
      level: text(announcement.level),
      visibility: text(announcement.visibility),
    },
    footerLinks: Array.isArray(raw.footerLinks)
      ? raw.footerLinks.map(record).map((link = {}) => ({
          label: text(link.label),
          url: text(link.url),
          visibility: text(link.visibility),
          position: text(link.position),
        }))
      : undefined,
    images: record(raw.images) as Branding['images'],
  };
}

// Local copy of the last appearance read, so that a reload paints it at
// once (as the theme does) and a failed read keeps it.
const STORAGE_KEY = 'waas-branding';
let stored: { raw: string | null; branding: Branding } | undefined;

/** The last appearance read in this browser, the portal's own without one.
 * The same object until another is stored. */
export function storedBranding(): Branding {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    // No storage: the portal's own.
  }
  if (stored?.raw !== raw) {
    let branding = DEFAULT_BRANDING;
    try {
      const parsed: unknown = JSON.parse(raw ?? 'null');
      if (record(parsed)) branding = normalizeBranding(parsed);
    } catch {
      // Not ours, or damaged: the portal's own.
    }
    stored = { raw, branding };
  }
  return stored.branding;
}

/** Remembers the appearance, without the announcement and the links: some
 * are for signed-in users only, and would outlive the session here. */
export function storeBranding(branding: Branding) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...branding, announcement: undefined, footerLinks: undefined }),
    );
  } catch {
    // No storage: the next load paints the portal's own first.
  }
}
