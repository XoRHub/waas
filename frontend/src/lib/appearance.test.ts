import { describe, expect, it } from 'vitest';
import tokens from '@/tokens.css?raw';
import service from '../../../api-server/internal/service/branding_service.go?raw';
import { DEFAULT_BRANDING, VEIL, WALLPAPER_MODES, WALLPAPER_PATTERNS } from './branding';
import {
  CANVAS_SWATCHES,
  canvasOf,
  formOf,
  imageIssue,
  issuesOf,
  LOGO_HEIGHT,
  MAX_LINKS,
  NEW_LINK,
  presetOf,
  PRESETS,
  sentImages,
  settingsOf,
  settingsOver,
  shownImages,
  SLOT_LIMITS,
  TEXT_LIMITS,
  textAccepted,
  urlAccepted,
  WALLPAPER_SWATCHES,
  withCanvas,
  withoutImage,
  withPreset,
  withPrimary,
  withTint,
  withWallpaperMode,
  type PickedImages,
} from './appearance';

const form = (overrides: Partial<ReturnType<typeof formOf>> = {}) => ({
  ...formOf(DEFAULT_BRANDING),
  ...overrides,
});
const link = (label: string, url = '') => ({ ...NEW_LINK, label, url });

describe('images', () => {
  it.each([
    ['logo-light', 'image/png', 512 << 10, undefined],
    ['logo-light', 'image/png', (512 << 10) + 1, 'size'],
    ['logo-dark', 'image/webp', 10, undefined],
    ['logo-light', 'image/svg+xml', 10, 'type'],
    ['logo-light', 'image/x-icon', 10, 'type'],
    ['favicon', 'image/x-icon', 10, undefined],
    ['favicon', 'image/vnd.microsoft.icon', 10, undefined],
    ['favicon', 'image/jpeg', (512 << 10) + 1, 'size'],
    ['wallpaper-light', 'image/jpeg', 5 << 20, undefined],
    ['wallpaper-dark', 'image/jpeg', (5 << 20) + 1, 'size'],
    ['wallpaper-dark', 'image/gif', 10, 'type'],
  ] as const)('%s takes %s of %i bytes: %s', (slot, type, size, issue) => {
    expect(imageIssue(slot, { type, size })).toBe(issue);
  });

  // Read in the api-server's branding service: a limit changed there fails here.
  const constant = (name: string) => {
    const [, value, shift] = new RegExp(`\\b${name}\\s*=\\s*(\\d+)(?: << (\\d+))?`).exec(service)!;
    return Number(value) << Number(shift ?? 0);
  };

  it('has the size limits of the server', () => {
    const slots = /brandingSlots = map\[string\]int\{([^}]+)\}/.exec(service)![1];
    const limits = Object.fromEntries(
      [...slots.matchAll(/"([\w-]+)":\s+(\w+),/g)].map(([, slot, name]) => [slot, constant(name)]),
    );
    expect(Object.keys(limits)).toHaveLength(6);
    expect(SLOT_LIMITS).toEqual(limits);
  });

  it('has the text, link and logo limits of the server', () => {
    const texts = Object.fromEntries(
      [...service.matchAll(/brandingText\([^,]*"\.?([\w.]+)", [\w.]+, (\d+)\)/g)].map(
        ([, field, max]) => [field, Number(max)],
      ),
    );
    expect(texts).toEqual({
      productName: TEXT_LIMITS.productName,
      'login.title': TEXT_LIMITS.loginTitle,
      'login.subtitle': TEXT_LIMITS.loginSubtitle,
      'announcement.text': TEXT_LIMITS.announcement,
      label: TEXT_LIMITS.linkLabel,
    });
    expect(constant('brandingMaxLinks')).toBe(MAX_LINKS);
    const [, min, max] = /LogoHeight < (\d+) \|\| in\.LogoHeight > (\d+)/.exec(service)!;
    expect({ min: Number(min), max: Number(max) }).toEqual(LOGO_HEIGHT);
  });

  it('has the wallpaper modes, patterns and veil of the server', () => {
    const values = (field: string) =>
      [
        ...new RegExp(`brandingOneOf\\("${field}", [\\w.]+, ""((?:, "\\w+")+)\\)`)
          .exec(service)![1]
          .matchAll(/"(\w+)"/g),
      ].map(([, value]) => value);
    expect(WALLPAPER_MODES).toEqual(values('wallpaper.mode'));
    expect(WALLPAPER_PATTERNS).toEqual(values('wallpaper.pattern'));
    const [, min, max] = /Veil < (\d+) \|\| w\.Veil > (\d+)/.exec(service)!;
    expect(VEIL).toEqual({
      min: Number(min),
      max: Number(max),
      own: constant('brandingDefaultVeil'),
    });
    expect(DEFAULT_BRANDING.wallpaper.veil).toBe(VEIL.own);
  });

  const stored = {
    ...DEFAULT_BRANDING,
    images: { 'logo-light': '/api/v1/branding/images/logo-light?v=1' },
  };
  const pick = (url: string) => ({ file: new File(['x'], 'x.png'), url });

  it('shows a pick over what is stored, and nothing where one is removed', () => {
    expect(shownImages(stored, {})).toEqual(stored.images);
    const picked: PickedImages = { 'logo-light': null, favicon: pick('blob:x/1') };
    expect(shownImages(stored, picked)).toEqual({ favicon: 'blob:x/1' });
  });

  it('removes a stored image by asking for it, a picked one by dropping it', () => {
    expect(withoutImage(stored, { 'logo-light': pick('blob:x/1') }, 'logo-light')).toEqual({
      'logo-light': null,
    });
    expect(withoutImage(stored, { favicon: pick('blob:x/2') }, 'favicon')).toEqual({});
  });
});

describe('the images a save sends', () => {
  const file = { file: new File([], 'a.png'), url: 'blob:http://localhost/1' };
  const picked: PickedImages = {
    'logo-dark': file,
    'wallpaper-light': file,
    'wallpaper-dark': null,
    'login-visual': file,
  };
  const { login, wallpaper } = DEFAULT_BRANDING;

  it('keeps back a file picked for a mode that is not the chosen one', () => {
    // A removal goes whatever the mode, and so does what has no mode.
    expect(sentImages({ login, wallpaper }, picked)).toEqual({
      'logo-dark': file,
      'wallpaper-dark': null,
    });
    expect(
      sentImages({ login: { ...login, visual: 'image' }, wallpaper }, { 'login-visual': null }),
    ).toEqual({ 'login-visual': null });
  });

  it('sends it once its mode is chosen', () => {
    expect(
      sentImages(
        { login: { ...login, visual: 'image' }, wallpaper: { ...wallpaper, mode: 'image' } },
        picked,
      ),
    ).toEqual(picked);
  });
});

describe('what the server would refuse', () => {
  it.each([
    ['', true],
    ['  https://support.example.lan/a?b=c  ', true],
    ['http://intranet:8080', true],
    ['HTTPS://example.org', true],
    ['example.org', false],
    ['//example.org', false],
    ['/relative', false],
    ['http:example.org', false],
    ['http://', false],
    ['http://:80/x', false],
    ['javascript:alert(1)', false],
    ['mailto:help@example.lan', false],
    ['https://user:pass@example.org', false],
    ['https://@example.org', false],
    ['https://example.org/a b', false],
    ['https://example.org/"x"', false],
    ['https://example.org/<x>', false],
    [`https://example.org/${'a'.repeat(2048)}`, false],
    // 2048 bytes as the server counts them, not characters.
    [`https://example.org/${'a'.repeat(2028)}`, true],
    [`https://example.org/${'é'.repeat(1015)}`, false],
    // A percent sign that starts no escape: refused but in the query.
    ['https://example.org/a%41', true],
    ['https://example.org/a%zz', false],
    ['https://example.org/a%2', false],
    ['https://example.org/#top%', false],
    ['https://example.org/?q=100%', true],
    ['https://exa%41mple.org/', false],
    ['https://example.org/a\u0001b', false],
  ])('address %j: %j', (url, accepted) => {
    expect(urlAccepted(url)).toBe(accepted);
  });

  it.each([
    ['Bureau ACME', true],
    ['  spaces around  \n', true],
    ['👩‍💻 team', true],
    ['<b>bold</b>', false],
    ['a > b', false],
    ['two\nlines', false],
    ['zero\u200bwidth', false],
    ['over\u202eride', false],
  ])('text %j: %j', (value, accepted) => {
    expect(textAccepted(value)).toBe(accepted);
  });

  it('asks for the color of a wallpaper that paints one, and offers one with the mode', () => {
    const { wallpaper } = form();
    expect(issuesOf(form({ wallpaper: { ...wallpaper, mode: 'color' } }))).toEqual([
      { tab: 'portal', problem: 'wallpaperColor' },
    ]);
    // Another mode does without, as the server does.
    expect(issuesOf(form({ wallpaper: { ...wallpaper, mode: 'motif', color: '' } }))).toEqual([]);

    const colored = withWallpaperMode(wallpaper, 'color');
    expect(colored).toEqual({ ...wallpaper, mode: 'color', color: WALLPAPER_SWATCHES[0][1] });
    expect(issuesOf(form({ wallpaper: colored }))).toEqual([]);
    // A color already chosen comes back with the mode.
    const kept = withWallpaperMode({ ...wallpaper, color: '#123456' }, 'color');
    expect(kept.color).toBe('#123456');
    expect(withWallpaperMode(kept, 'none')).toEqual({ ...kept, mode: 'none' });
  });

  it('names what holds a save back, and where', () => {
    expect(issuesOf(form())).toEqual([]);
    expect(
      issuesOf(
        form({
          productName: 'A<B',
          login: { layout: 'split', title: 'ok', subtitle: 'x\u200by', visual: 'desktop' },
          announcement: { text: '<hr>', level: 'info', visibility: 'everywhere' },
          footerLinks: [
            link('Legal', 'https://example.org'),
            link('', 'https://x.org'),
            link('Help', 'x.org'),
          ],
        }),
      ),
    ).toEqual([
      { tab: 'identity', problem: 'characters', field: 'name' },
      { tab: 'identity', problem: 'linkLabel', row: 2 },
      { tab: 'identity', problem: 'linkUrl', row: 3 },
      { tab: 'login', problem: 'characters', field: 'loginSubtitle' },
      { tab: 'portal', problem: 'characters', field: 'announcementText' },
    ]);
  });
});

describe('what a save sends', () => {
  it('trims the texts, and leaves out empty rows and an empty announcement', () => {
    const sent = settingsOf(
      form({
        productName: ' ACME ',
        login: { layout: 'centered', title: ' Hello ', subtitle: '', visual: 'desktop' },
        announcement: { text: '   ', level: 'warning', visibility: 'everywhere' },
        footerLinks: [link(' Legal ', ' https://example.org '), link('  ', ''), link('Note')],
      }),
    );
    expect(sent.productName).toBe('ACME');
    expect(sent.login).toEqual({
      layout: 'centered',
      title: 'Hello',
      subtitle: '',
      visual: 'desktop',
    });
    expect(sent.announcement).toBeUndefined();
    expect(sent.footerLinks).toEqual([link('Legal', 'https://example.org'), link('Note')]);
  });

  it('keeps an announcement that says something, as it is set', () => {
    const announcement = { text: 'Maintenance', level: 'warning', visibility: 'before-sign-in' };
    expect(settingsOf(form({ announcement })).announcement).toEqual(announcement);
  });

  it('gives a new announcement to signed-in users', () => {
    expect(formOf(DEFAULT_BRANDING).announcement).toEqual({
      text: '',
      level: 'info',
      visibility: 'after-sign-in',
    });
  });
});

describe('what a save sends over what another admin saved', () => {
  const settings = (overrides: Parameters<typeof form>[0] = {}) => settingsOf(form(overrides));
  const login = { layout: 'split', title: 'Hello', subtitle: '', visual: 'desktop' };
  const colors = { light: { primary: '#4a2480', ink: '#22123d' }, dark: { surface: '#202020' } };
  const was = settings({ login, colors });

  it('sends only what this admin changed, and keeps the rest as the server has it', () => {
    const fresh = settings({
      login,
      colors,
      productName: 'Theirs',
      cornerStyle: 'round',
      footerLinks: [link('Theirs')],
    });
    const now = settings({ login, colors, cornerStyle: 'square', logoHeight: 40 });
    expect(settingsOver(fresh, was, now)).toEqual({
      ...fresh,
      cornerStyle: 'square',
      logoHeight: 40,
    });
    // Nothing of theirs: the draft goes as it is.
    expect(settingsOver(was, was, now)).toEqual(now);
  });

  it('merges the sign-in page and the wallpaper field by field, and the colors token by token', () => {
    const fresh = settings({
      login: { ...login, title: 'Theirs' },
      wallpaper: { ...was.wallpaper, color: '#123456' },
      colors: { light: { ...colors.light, canvas: '#fafafa' }, dark: { primary: '#ffd54a' } },
    });
    const now = settings({
      login: { ...login, layout: 'centered' },
      wallpaper: { ...was.wallpaper, mode: 'motif' },
      // A token changed, one removed.
      colors: { light: { primary: '#ff6b3d' }, dark: colors.dark },
    });
    const sent = settingsOver(fresh, was, now);
    expect(sent.login).toEqual({
      layout: 'centered',
      title: 'Theirs',
      subtitle: '',
      visual: 'desktop',
    });
    expect(sent.wallpaper).toEqual({ ...was.wallpaper, mode: 'motif', color: '#123456' });
    expect(sent.colors).toEqual({
      light: { primary: '#ff6b3d', canvas: '#fafafa' },
      dark: { primary: '#ffd54a' },
    });
  });

  it('removes the announcement this admin emptied, and keeps theirs otherwise', () => {
    const announcement = { text: 'Maintenance', level: 'info', visibility: 'everywhere' };
    const fresh = settings({ login, colors, announcement });
    expect(settingsOver(fresh, was, was).announcement).toEqual(announcement);
    expect(settingsOver(fresh, fresh, was).announcement).toBeUndefined();
  });
});

describe('colors', () => {
  const none = { light: {}, dark: {} };

  it('has the portal’s own colors as its first ready-made theme', () => {
    const [light, dark] = tokens.split('.dark:where(:root)');
    const value = (css: string, token: string) =>
      new RegExp(`--waas-${token}: (#[0-9a-f]{6});`).exec(css)?.[1];
    const own = PRESETS[0];
    expect(value(light, 'primary')).toBe(own.primary);
    expect(value(dark, 'primary')).toBe(own.darkPrimary);
    expect(value(light, 'tint')).toBe(own.tint);
    for (const [token, color] of Object.entries(own.text)) {
      expect(value(light, token)).toBe(color);
    }
    expect(presetOf(none)).toBe(own);
  });

  it('stores a ready-made theme as the tokens of both themes', () => {
    const violet = PRESETS[1];
    const colors = withPreset(none, violet);
    expect(colors).toEqual({
      light: { primary: '#4a2480', tint: '#e7dff6', ...violet.text },
      dark: { primary: '#ffd54a', tint: '#e7dff6' },
    });
    expect(presetOf(colors)).toBe(violet);
    // A dark color of another origin: no longer that theme.
    expect(presetOf({ ...colors, dark: { ...colors.dark, primary: '#123456' } })).toBeUndefined();
    expect(presetOf({ ...colors, dark: { ...colors.dark, tint: '#123456' } })).toBeUndefined();
    expect(presetOf({ light: {}, dark: { primary: '#123456' } })).toBeUndefined();
    // Back to the portal's own: no color at all.
    expect(withPreset(colors, PRESETS[0])).toEqual(none);
  });

  it('uses another primary color in both themes, with neutral text colors', () => {
    const colors = withPrimary(withPreset(none, PRESETS[1]), '#FF6B3D');
    expect(colors.light.primary).toBe('#ff6b3d');
    expect(colors.dark.primary).toBe('#ff6b3d');
    expect(colors.light.ink).toBe('#25212e');
    expect(colors.light.tint).toBe('#e7dff6');
    expect(presetOf(colors)).toBeUndefined();
  });

  it('keeps a text color set through the API, and replaces its own', () => {
    const stored = {
      light: { ...PRESETS[1].text, ink: '#000000', surface: '#fefefe' },
      dark: {},
    };
    const coral = withPrimary(stored, '#ff6b3d').light;
    expect(coral).toMatchObject({ ink: '#000000', surface: '#fefefe' });
    // The rest was the violet theme's: it follows to the neutral set.
    expect(coral).toMatchObject({ focus: '#25212e', muted: '#625d6e', soft: '#f5f3f8' });
    // To a ready-made theme, and back to the portal's own, all the same.
    expect(withPreset(stored, PRESETS[2]).light).toMatchObject({
      ...PRESETS[2].text,
      ink: '#000000',
    });
    expect(withPreset(stored, PRESETS[0]).light).toEqual({ ink: '#000000', surface: '#fefefe' });
  });

  it('leaves the text on a color it changes to the portal, and the other tokens alone', () => {
    const stored = {
      light: { 'on-primary': '#ffee00', 'on-tint': '#000000', canvas: '#fafafa' },
      dark: { 'on-primary': '#101010', surface: '#202020' },
    };
    const primary = withPrimary(stored, '#3d6bff');
    expect(primary.light['on-primary']).toBeUndefined();
    expect(primary.dark['on-primary']).toBeUndefined();
    expect(primary.light['on-tint']).toBe('#000000');
    expect(primary.light.canvas).toBe('#fafafa');
    expect(primary.dark.surface).toBe('#202020');
    const tint = withTint(stored, '#c8bcf5');
    expect(tint.light['on-tint']).toBeUndefined();
    expect(tint.light['on-primary']).toBe('#ffee00');
    expect(tint.dark.tint).toBe('#c8bcf5');
  });
});

describe('the page background', () => {
  it('is the canvas color of the light theme, and the portal’s own is no color', () => {
    const colors = { light: { primary: '#ff6b3d' }, dark: { canvas: '#101010' } };
    expect(canvasOf(colors)).toBe(CANVAS_SWATCHES[0][1]);
    const pale = withCanvas(colors, '#F4F4F6');
    expect(pale).toEqual({
      light: { primary: '#ff6b3d', canvas: '#f4f4f6' },
      // The dark theme keeps its own.
      dark: { canvas: '#101010' },
    });
    expect(canvasOf(pale)).toBe('#f4f4f6');
    expect(withCanvas(pale, CANVAS_SWATCHES[0][1])).toEqual(colors);
  });

  it('offers the canvas of tokens.css first', () => {
    expect(/--waas-canvas: (#[0-9a-f]{6});/.exec(tokens)?.[1]).toBe(CANVAS_SWATCHES[0][1]);
  });
});
