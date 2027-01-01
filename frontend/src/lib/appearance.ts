import { brandingImage, DEFAULT_BRANDING, wallpaperColor, type BrandingSlot } from '@/lib/branding';
import { said } from '@/lib/yamlShape';
import type { Branding, BrandingLink } from '@/types';

// What the appearance screen edits, and what the API takes of it: the
// limits below are the api-server's own (its branding service), checked
// here first so that a save is not sent to be refused.

const SMALL_IMAGE = 512 << 10;
/** Every image slot with its size limit in bytes. */
export const SLOT_LIMITS: Record<BrandingSlot, number> = {
  'logo-light': SMALL_IMAGE,
  'logo-dark': SMALL_IMAGE,
  favicon: SMALL_IMAGE,
  'wallpaper-light': 5 << 20,
  'wallpaper-dark': 5 << 20,
  'login-visual': 5 << 20,
};
export const SLOTS = Object.keys(SLOT_LIMITS) as BrandingSlot[];
export const MAX_LINKS = 10;
/** In characters, as the server counts them. An input's `maxLength` counts
 * UTF-16 units instead: it stops a text of emoji short of these. */
export const TEXT_LIMITS = {
  productName: 64,
  loginTitle: 120,
  loginSubtitle: 300,
  announcement: 500,
  linkLabel: 60,
};
/** In pixels; 0 keeps the portal's own. */
export const LOGO_HEIGHT = { min: 16, max: 96 };

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
// Both names browsers give an .ico file.
const ICON_TYPES = ['image/x-icon', 'image/vnd.microsoft.icon'];
/** The file types a slot takes. The server reads the type from the bytes:
 * a file under a borrowed extension passes here and is refused there. */
export const slotTypes = (slot: BrandingSlot) =>
  slot === 'favicon' ? [...IMAGE_TYPES, ...ICON_TYPES] : IMAGE_TYPES;

/** Why a picked file cannot go in a slot, undefined when it can. */
export function imageIssue(slot: BrandingSlot, file: Pick<File, 'type' | 'size'>) {
  if (!slotTypes(slot).includes(file.type)) return 'type';
  return file.size > SLOT_LIMITS[slot] ? 'size' : undefined;
}

type Colors = { light: Record<string, string>; dark: Record<string, string> };

/** The settings as the form holds them: every piece is there, an
 * announcement without text being none. */
export interface AppearanceForm {
  productName: string;
  logoHeight: number;
  colors: Colors;
  cornerStyle: string;
  login: Branding['login'];
  wallpaper: Branding['wallpaper'];
  announcement: NonNullable<Branding['announcement']>;
  footerLinks: BrandingLink[];
}

export const formOf = (branding: Branding): AppearanceForm => ({
  productName: branding.productName,
  logoHeight: branding.logoHeight,
  colors: { light: { ...branding.colors.light }, dark: { ...branding.colors.dark } },
  cornerStyle: branding.cornerStyle,
  login: { ...branding.login },
  wallpaper: { ...branding.wallpaper },
  // Where the design shows it: on the portal, once signed in.
  announcement: branding.announcement ?? { text: '', level: 'info', visibility: 'after-sign-in' },
  footerLinks: branding.footerLinks ?? [],
});

/** What a save sends: texts trimmed as the server trims them, without the
 * link rows left empty nor an announcement that says nothing. */
export const settingsOf = (form: AppearanceForm) => ({
  ...form,
  productName: form.productName.trim(),
  login: {
    ...form.login,
    title: form.login.title.trim(),
    subtitle: form.login.subtitle.trim(),
  },
  announcement: form.announcement.text.trim()
    ? { ...form.announcement, text: form.announcement.text.trim() }
    : undefined,
  footerLinks: form.footerLinks
    .map((link) => ({ ...link, label: link.label.trim(), url: link.url.trim() }))
    .filter((link) => link.label || link.url),
});

type Settings = ReturnType<typeof settingsOf>;
// The server's values, but for the keys this admin changed (set or removed).
function over<T extends object>(fresh: T, was: T, now: T): T {
  const [out, before, after] = [{ ...fresh }, was, now] as object[] as Record<string, unknown>[];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (said(before[key]) === said(after[key])) continue;
    if (key in after) out[key] = after[key];
    else delete out[key];
  }
  return out as T;
}

/** What a save sends when the server may hold more than this draft started
 * from (`was`): what it holds now (`fresh`) with only what the admin changed
 * (`now`), key by key, and within the colors, the sign-in page and the
 * wallpaper token by token and field by field. The links and the announcement go as a whole. */
export const settingsOver = (fresh: Settings, was: Settings, now: Settings): Settings => ({
  ...over(fresh, was, now),
  login: over(fresh.login, was.login, now.login),
  wallpaper: over(fresh.wallpaper, was.wallpaper, now.wallpaper),
  colors: {
    light: over(fresh.colors.light, was.colors.light, now.colors.light),
    dark: over(fresh.colors.dark, was.colors.dark, now.colors.dark),
  },
});

/** What "back to the WaaS theme" puts back; the name, the links and the
 * announcement are content, not theme, and stay. */
export const WAAS_THEME: Pick<
  AppearanceForm,
  'logoHeight' | 'colors' | 'cornerStyle' | 'login' | 'wallpaper'
> = {
  logoHeight: DEFAULT_BRANDING.logoHeight,
  colors: { light: {}, dark: {} },
  cornerStyle: DEFAULT_BRANDING.cornerStyle,
  login: DEFAULT_BRANDING.login,
  wallpaper: DEFAULT_BRANDING.wallpaper,
};

/** A new footer row: on the right, for signed-in users. */
export const NEW_LINK: BrandingLink = {
  label: '',
  url: '',
  visibility: 'after-sign-in',
  position: 'right',
};

// What the server refuses in a text: control characters, the angle brackets
// of markup, and the invisible format characters but the zero-width joiner
// of emoji sequences.
const REFUSED_IN_TEXT = /[<>\p{Cc}\u2028\u2029]|(?!\u200d)\p{Cf}/u;
export const textAccepted = (value: string) => !REFUSED_IN_TEXT.test(value.trim());

/** Whether the server takes this address of a link: empty (the label shows
 * alone), or an absolute http(s) one with a host and no credentials, quotes,
 * angle brackets or spaces. */
export function urlAccepted(value: string) {
  const url = value.trim();
  if (url === '') return true;
  // As Go's url.Parse has it: 2048 bytes, no control character, and a
  // percent sign starts an escape everywhere but in the query, which it
  // does not read. It takes none in a host.
  if (new TextEncoder().encode(url).length > 2048 || /[\s\p{Cc}"'`<>]/u.test(url)) return false;
  if (/%(?![0-9a-f]{2})/i.test(url.replace(/\?[^#]*/, ''))) return false;
  const authority = /^https?:\/\/([^/?#]*)/i.exec(url)?.[1] ?? '';
  if (/[@%]/.test(authority) || authority.replace(/:\d*$/, '') === '') return false;
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

export type AppearanceTab = 'identity' | 'colors' | 'login' | 'portal';
/** What keeps the settings from being saved: where, and which message. */
export interface AppearanceIssue {
  tab: AppearanceTab;
  problem: 'characters' | 'linkLabel' | 'linkUrl' | 'wallpaperColor';
  /** The field of a text, the row (from 1) of a link. */
  field?: 'name' | 'loginTitle' | 'loginSubtitle' | 'announcementText' | 'linkLabel';
  row?: number;
}

export function issuesOf(form: AppearanceForm): AppearanceIssue[] {
  const text = (tab: AppearanceTab, field: AppearanceIssue['field'], value: string) =>
    textAccepted(value) ? [] : [{ tab, problem: 'characters' as const, field }];
  return [
    ...text('identity', 'name', form.productName),
    ...form.footerLinks.flatMap((link, i): AppearanceIssue[] => [
      ...text('identity', 'linkLabel', link.label).map((issue) => ({ ...issue, row: i + 1 })),
      ...(link.url.trim() && !link.label.trim()
        ? [{ tab: 'identity' as const, problem: 'linkLabel' as const, row: i + 1 }]
        : []),
      ...(urlAccepted(link.url)
        ? []
        : [{ tab: 'identity' as const, problem: 'linkUrl' as const, row: i + 1 }]),
    ]),
    ...text('login', 'loginTitle', form.login.title),
    ...text('login', 'loginSubtitle', form.login.subtitle),
    // The server asks for the color of the mode that paints one.
    ...(form.wallpaper.mode === 'color' && !wallpaperColor(form.wallpaper.color, false)
      ? [{ tab: 'portal' as const, problem: 'wallpaperColor' as const }]
      : []),
    ...text('portal', 'announcementText', form.announcement.text),
  ];
}

// Images. Nothing is sent before the save: a picked file waits here with an
// address of its own for the preview, null stands for a removal.
export type PickedImages = Partial<Record<BrandingSlot, { file: File; url: string } | null>>;

/** The image each slot shows with these picks on what the server holds. */
export function shownImages(stored: Branding, picked: PickedImages) {
  const images: Record<string, string> = {};
  for (const slot of SLOTS) {
    const pick = picked[slot];
    const url = pick === undefined ? brandingImage(stored, slot) : pick?.url;
    if (url) images[slot] = url;
  }
  return images;
}

/** The picks with this slot emptied: a removal to send when the server
 * holds an image there, nothing to send otherwise. */
export function withoutImage(
  stored: Branding,
  picked: PickedImages,
  slot: BrandingSlot,
): PickedImages {
  const { [slot]: _dropped, ...rest } = picked;
  void _dropped;
  return brandingImage(stored, slot) ? { ...rest, [slot]: null } : rest;
}

/** The picks a save sends. A file picked for the wallpaper or the sign-in
 * picture waits while another mode is chosen: nothing shows it there. A
 * removal is sent whatever the mode. */
export function sentImages(
  form: Pick<AppearanceForm, 'login' | 'wallpaper'>,
  picked: PickedImages,
): PickedImages {
  const shown = (slot: string) =>
    slot === 'login-visual'
      ? form.login.visual === 'image'
      : !slot.startsWith('wallpaper-') || form.wallpaper.mode === 'image';
  return Object.fromEntries(Object.entries(picked).filter(([slot, pick]) => !pick || shown(slot)));
}

// Colors. The design asks for two of them and derives the rest: the primary
// color, with its variant for the dark theme and the text colors that go
// with it when it is the one of a ready-made theme, and the secondary one.
// They are stored as the API's tokens of each theme.

/** The ready-made themes: the first is the portal's own (tokens.css). */
export const PRESETS = (
  [
    [
      'green',
      '#1d6b4a',
      '#8fe3b8',
      '#d6f0dd',
      '#12301f',
      '#55645b',
      '#e0e7e2',
      '#84938a',
      '#f2f6f3',
    ],
    [
      'violet',
      '#4a2480',
      '#ffd54a',
      '#e7dff6',
      '#22123d',
      '#5f5870',
      '#e7e3ee',
      '#8f879f',
      '#f5f3f9',
    ],
    [
      'aubergine',
      '#5e2163',
      '#f7c657',
      '#fdefc9',
      '#2a1030',
      '#665869',
      '#ece5e9',
      '#97879a',
      '#f8f5f6',
    ],
    [
      'lavender',
      '#6a48be',
      '#f2e24b',
      '#e0d8fa',
      '#291b52',
      '#5f5870',
      '#e7e3ee',
      '#8f879f',
      '#f5f3f9',
    ],
    [
      'yellow',
      '#ffcb2e',
      '#ffd54a',
      '#ede7fa',
      '#2b1650',
      '#5f5870',
      '#e7e3ee',
      '#8f879f',
      '#f5f3f9',
    ],
    [
      'orange',
      '#4b2481',
      '#ffa25c',
      '#e7dff6',
      '#22123d',
      '#5f5870',
      '#e7e3ee',
      '#8f879f',
      '#f5f3f9',
    ],
    [
      'plum',
      '#7a2560',
      '#ffb98a',
      '#ffe3cf',
      '#30112a',
      '#6a5665',
      '#ede3e8',
      '#9c8595',
      '#f9f4f6',
    ],
    [
      'brightOrange',
      '#ff8a2b',
      '#ff9a4d',
      '#ede7fa',
      '#2b1650',
      '#5f5870',
      '#e7e3ee',
      '#8f879f',
      '#f5f3f9',
    ],
    ['fir', '#0e5a3c', '#ffd54a', '#fff0b8', '#0c2a1f', '#55645b', '#e0e7e2', '#84938a', '#f2f6f3'],
    [
      'olive',
      '#525e17',
      '#e3e04a',
      '#f1f0b4',
      '#23280e',
      '#5f634c',
      '#e6e7da',
      '#8e927a',
      '#f6f6ee',
    ],
  ] as const
).map(([id, primary, darkPrimary, tint, ink, muted, line, lineStrong, soft]) => ({
  id,
  primary,
  darkPrimary,
  tint,
  // The text colors of the light theme that go with the primary.
  text: { ink, focus: ink, muted, line, 'line-strong': lineStrong, soft },
}));
// The text colors beside a primary color that is of no ready-made theme.
const NEUTRAL_TEXT = {
  ink: '#25212e',
  focus: '#25212e',
  muted: '#625d6e',
  line: '#e7e4ec',
  'line-strong': '#918b9e',
  soft: '#f5f3f8',
};
// Every set of text colors this screen writes: a token holding another
// value was set through the API, and is not this screen's to replace.
const WRITTEN_TEXT: Record<string, string>[] = [
  ...PRESETS.map((preset) => preset.text),
  NEUTRAL_TEXT,
];

/** Suggested colors, by name. */
export const PRIMARY_SWATCHES = [
  ['coral', '#ff6b3d'],
  ['brightGreen', '#7ed957'],
  ['turquoise', '#22c3b5'],
  ['brightBlue', '#3d6bff'],
  ['pink', '#ff5c9a'],
] as const;
export const TINT_SWATCHES = [
  ['lilac', '#c8bcf5'],
  ['mint', '#b5e8d5'],
  ['softYellow', '#ffe08a'],
  ['peach', '#ffcdb8'],
  ['prune', '#4a3f6b'],
] as const;

/** The page backgrounds of the light theme: pale ones only, so that the
 * text on them stays readable. The first is the portal's own. */
export const CANVAS_SWATCHES = [
  ['white', '#ffffff'],
  ['pearl', '#f4f4f6'],
  ['paleLilac', '#f6f3fd'],
  ['paleMint', '#f0f8f4'],
  ['palePeach', '#fdf4f0'],
] as const;
/** The colors offered for the wallpaper: the pale secondary ones. */
export const WALLPAPER_SWATCHES = [...TINT_SWATCHES.slice(0, 4), ['skyBlue', '#b9dbfa']] as const;

/** The wallpaper in another mode. The color mode needs a color: without one
 * yet, the first offered. */
export const withWallpaperMode = (
  wallpaper: AppearanceForm['wallpaper'],
  mode: string,
): AppearanceForm['wallpaper'] => ({
  ...wallpaper,
  mode,
  color:
    mode === 'color' && !wallpaperColor(wallpaper.color, false)
      ? WALLPAPER_SWATCHES[0][1]
      : wallpaper.color,
});

const OWN = PRESETS[0];
const OWN_COLORS: Colors = {
  light: { primary: OWN.primary, tint: OWN.tint, canvas: CANVAS_SWATCHES[0][1], ...OWN.text },
  dark: { primary: OWN.darkPrimary, tint: OWN.tint },
};
// A token set to the portal's own value says nothing: left out, the portal's
// own theme is stored as no color at all.
const slim = (colors: Colors): Colors => {
  const said = (theme: 'light' | 'dark') =>
    Object.fromEntries(
      Object.entries(colors[theme]).filter(([token, value]) => OWN_COLORS[theme][token] !== value),
    );
  return { light: said('light'), dark: said('dark') };
};
const without = (colors: Record<string, string>, token: string) =>
  Object.fromEntries(Object.entries(colors).filter(([name]) => name !== token));

export const primaryOf = (colors: Colors) => colors.light.primary ?? OWN.primary;
export const tintOf = (colors: Colors) => colors.light.tint ?? OWN.tint;
export const canvasOf = (colors: Colors) => colors.light.canvas ?? OWN_COLORS.light.canvas;
/** The ready-made theme these colors are, undefined for custom ones. */
export const presetOf = (colors: Colors) =>
  PRESETS.find(
    (preset) =>
      preset.primary === primaryOf(colors) &&
      preset.tint === tintOf(colors) &&
      preset.darkPrimary === (colors.dark.primary ?? OWN.darkPrimary) &&
      preset.tint === (colors.dark.tint ?? OWN.tint),
  );

/** The colors with another primary one, in both themes. The text on it is
 * left to the portal, which derives one that reads. The text colors follow,
 * but for those set to a value that is not of this screen. */
export function withPrimary(colors: Colors, value: string): Colors {
  const primary = value.toLowerCase();
  const preset = PRESETS.find((candidate) => candidate.primary === primary);
  const text: Record<string, string> = preset?.text ?? NEUTRAL_TEXT;
  const custom = Object.fromEntries(
    Object.entries(colors.light).filter(
      ([token, color]) => token in text && !WRITTEN_TEXT.some((set) => set[token] === color),
    ),
  );
  return slim({
    light: { ...without(colors.light, 'on-primary'), primary, ...text, ...custom },
    dark: { ...without(colors.dark, 'on-primary'), primary: preset?.darkPrimary ?? primary },
  });
}

/** The colors with another secondary one, the same in both themes. */
export function withTint(colors: Colors, value: string): Colors {
  const tint = value.toLowerCase();
  return slim({
    light: { ...without(colors.light, 'on-tint'), tint },
    dark: { ...without(colors.dark, 'on-tint'), tint },
  });
}

/** The colors with another page background, in the light theme: the dark
 * one keeps its own, which no pale color can be. */
export const withCanvas = (colors: Colors, value: string): Colors =>
  slim({ ...colors, light: { ...colors.light, canvas: value.toLowerCase() } });

export const withPreset = (colors: Colors, preset: (typeof PRESETS)[number]) =>
  withTint(withPrimary(colors, preset.primary), preset.tint);
