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
  light: {
    primary: '#1d6b4a',
    'on-primary': '#ffffff',
    tint: '#d6f0dd',
    surface: '#ffffff',
    ink: '#12301f',
  },
  dark: {
    primary: '#8fe3b8',
    'on-primary': '#25212e',
    tint: '#d6f0dd',
    surface: '#2a2633',
    ink: '#f7f5fa',
  },
};
// Derived, never set by the admin: the primary color as text on a surface,
// and the knob of a switch that is on.
const PRIMARY_INK = '--waas-primary-ink';
const SWITCH_KNOB = '--waas-switch-knob';

// What .app-background paints over the page background, and how it is laid
// when not as one picture covering the screen (index.css).
export const WALLPAPER = '--waas-wallpaper';
export const WALLPAPER_SIZE = '--waas-wallpaper-size';
export const WALLPAPER_POSITION = '--waas-wallpaper-position';
// The surface under the text that sits on the wallpaper with no card of its
// own (.wallpaper-text, index.css): the portal's own wallpaper carries that
// text, another may not.
const WALLPAPER_SURFACE = '--waas-wallpaper-surface';
const MANAGED = [
  ...COLOR_TOKENS.map((token) => `--waas-${token}`),
  PRIMARY_INK,
  SWITCH_KNOB,
  ...RADIUS_TOKENS.map((token) => `--waas-radius-${token}`),
  WALLPAPER,
  WALLPAPER_SIZE,
  WALLPAPER_POSITION,
  WALLPAPER_SURFACE,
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

// The patterns of the "motif" wallpaper: the size of one, and its drawing
// in a color. The first covers the screen, the others repeat.
const PATTERNS: Record<string, [width: number, height: number, draw: (color: string) => string]> = {
  plis: [
    320,
    320,
    (c) =>
      `<path d="M0 0H190L70 170L0 110Z" fill="${c}" opacity=".55"/><path d="M320 60V320H150Z" fill="${c}" opacity=".35"/><path d="M70 170L190 0H320V60L150 320H0V260Z" fill="${c}" opacity=".18"/>`,
  ],
  w: [
    180,
    96,
    (c) =>
      `<path d="M10 14L42 82L75 30L108 82L140 14M100 -34L132 34L165 -18M55 110L75 78L100 124" fill="none" stroke="${c}" stroke-width="9" opacity=".5"/>`,
  ],
  windows: [
    260,
    200,
    (c) =>
      `<g fill="none" stroke="${c}" stroke-width="4" opacity=".75"><rect x="18" y="22" width="104" height="70" rx="6"/><path d="M18 40H122"/><rect x="150" y="98" width="92" height="76" rx="6"/><path d="M150 116H242"/></g>`,
  ],
};
export const WALLPAPER_PATTERNS = Object.keys(PATTERNS);
export const WALLPAPER_MODES = ['waas', 'none', 'motif', 'color', 'image'];
/** In percent, as the API takes it. */
export const VEIL = { min: 60, max: 95, own: 75 };

/** A pattern as a CSS image, drawn in a color at an opacity. A pattern this
 * version does not know is the first, a color that is not #rrggbb draws
 * nothing: both end up in an address. */
export function patternImage(pattern: string, color: string, opacity = 1) {
  const [width, height, draw] = Object.hasOwn(PATTERNS, pattern)
    ? PATTERNS[pattern]
    : PATTERNS.plis;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><g opacity="${Number(opacity) || 0}">${COLOR.test(color) ? draw(color) : ''}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

// A plain color as a background image, which is what a layer has to be.
const layer = (color: string) => `linear-gradient(${color}, ${color})`;
const CANVAS = 'var(--waas-canvas)';

/** The wallpaper color as the pages show it: mixed with the page
 * background, fainter in the dark theme. Undefined when not #rrggbb. */
export function wallpaperColor(color: string, dark: boolean) {
  return COLOR.test(color)
    ? `color-mix(in srgb, ${color} ${dark ? 22 : 45}%, ${CANVAS})`
    : undefined;
}

// What the wallpaper mode puts over the page background. Nothing is the
// portal's own wallpaper: the mode says so, or lacks what it needs (a color,
// an image for this theme), or is not known to this version.
function wallpaperVars(branding: Branding, dark: boolean, tint: string): Record<string, string> {
  const { mode, pattern, color, veil } = branding.wallpaper;
  if (mode === 'none') return { [WALLPAPER]: 'none' };
  if (mode === 'color') {
    const mixed = wallpaperColor(color, dark);
    return mixed ? { [WALLPAPER]: layer(mixed) } : {};
  }
  if (mode === 'motif') {
    const image = { [WALLPAPER]: patternImage(pattern, tint, dark ? 0.22 : 0.8) };
    return Object.hasOwn(PATTERNS, pattern) && pattern !== 'plis'
      ? { ...image, [WALLPAPER_SIZE]: 'auto', [WALLPAPER_POSITION]: '0 0' }
      : image;
  }
  // An uploaded wallpaper shows in this mode only, under a veil of the page
  // background that keeps the text on it readable.
  const image = mode === 'image' && brandingImage(branding, `wallpaper-${dark ? 'dark' : 'light'}`);
  if (!image) return {};
  const percent = Number.isInteger(veil) && veil >= VEIL.min && veil <= VEIL.max ? veil : VEIL.own;
  return {
    [WALLPAPER]: `${layer(`color-mix(in srgb, ${CANVAS} ${percent}%, transparent)`)}, url("${image}")`,
  };
}

/** The --waas-* variables the appearance overrides in one theme. Text on
 * the primary and tint colors is derived from them unless it is set too.
 * Where the primary color does not read on the surface, text in it takes
 * the ink color (4.5 to 1), and the knob of a switch that is on the text
 * color of the primary (3 to 1). The wallpaper is the one of the mode, the
 * pattern drawn in the tint color; any but the portal's own puts a surface
 * under the text that sits on it. */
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
  const wallpaper = wallpaperVars(branding, dark, color('tint'));
  if (WALLPAPER in wallpaper) wallpaper[WALLPAPER_SURFACE] = 'var(--waas-surface)';
  return { ...vars, ...wallpaper };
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
