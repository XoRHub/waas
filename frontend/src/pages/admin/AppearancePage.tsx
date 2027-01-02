import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ButtonSwitch } from '@/components/ButtonSwitch';
import { ignoreDoubleClick } from '@/components/DialogActions';
import { FormFooter, FormStatus } from '@/components/FormPage';
import { Icon } from '@/components/Icon';
import { TabbedPanels } from '@/components/TabbedPanels';
import { useSaveBranding, useStoredBranding } from '@/hooks/useApi';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import {
  CANVAS_SWATCHES,
  canvasOf,
  formOf,
  imageIssue,
  issuesOf,
  LOGO_HEIGHT,
  PRESETS,
  PRIMARY_SWATCHES,
  presetOf,
  primaryOf,
  sentImages,
  settingsOf,
  settingsOver,
  shownImages,
  SLOT_LIMITS,
  SLOTS,
  TEXT_LIMITS,
  textAccepted,
  TINT_SWATCHES,
  tintOf,
  WAAS_THEME,
  WALLPAPER_SWATCHES,
  withCanvas,
  withoutImage,
  withPreset,
  withPrimary,
  withTint,
  withWallpaperMode,
  type AppearanceForm,
  type AppearanceIssue,
  type AppearanceTab,
  type PickedImages,
} from '@/lib/appearance';
import {
  brandingVars,
  contrastRatio,
  DEFAULT_BRANDING,
  patternImage,
  VEIL,
  WALLPAPER_MODES,
  WALLPAPER_PATTERNS,
  wallpaperColor,
  type BrandingSlot,
} from '@/lib/branding';
import { said } from '@/lib/yamlShape';
import { toastError, toastSuccess } from '@/stores/toastStore';
import type { Branding } from '@/types';
import {
  Choices,
  FooterLinksEditor,
  ImagePick,
  LINK,
  Section,
  Swatches,
  VISIBILITIES,
} from './appearance/fields';
import { AppearancePreview, type PreviewView } from './appearance/Preview';
import { AdminPanel } from './shared';
import { Field, FieldGroup } from '@/components/fields';

// What each tab edits: its dot shows a change not saved yet.
const TAB_SETTINGS: Record<AppearanceTab, (keyof AppearanceForm)[]> = {
  identity: ['productName', 'logoHeight', 'footerLinks'],
  colors: ['colors', 'cornerStyle'],
  login: ['login'],
  portal: ['wallpaper', 'announcement'],
};
const TAB_SLOTS: Record<AppearanceTab, BrandingSlot[]> = {
  identity: ['logo-light', 'logo-dark', 'favicon'],
  colors: [],
  login: ['login-visual'],
  portal: ['wallpaper-light', 'wallpaper-dark'],
};
// Where the slider stands while the portal's own height is kept: the one of
// the logo in the header.
const OWN_LOGO_HEIGHT = 32;
const CORNERS = [
  ['square', '0'],
  ['default', '6px'],
  ['round', '16px'],
] as const;
// The login page drawn small: the panel of the form, and the drawn desktop
// beside or behind it.
const LAYOUTS = [
  ['split', 'right-0 w-1/2', 'left-2'],
  ['left', 'left-0 w-1/2', 'right-2'],
  ['centered', 'inset-x-2', 'left-1/3'],
] as const;
const VISUALS = ['desktop', 'image', 'plain'] as const;
// Where an image goes: nothing of the portal's to show for it.
const HATCHED =
  'repeating-linear-gradient(45deg, var(--waas-soft) 0 7px, var(--waas-line) 7px 8px)';

/** The instance appearance, edited on a draft: nothing reaches the server,
 * so nothing shows to anyone, before the save. */
export function AppearancePage() {
  const { t } = useTranslation();
  const stored = useStoredBranding();
  return (
    <AdminPanel title={t('admin.appearance')} intro={t('admin.appearancePage.intro')}>
      {stored.data ? (
        <AppearanceEditor initial={stored.data} />
      ) : (
        <div className="mt-5">
          <FormStatus
            pending
            error={stored.isError && stored.error.message}
            notFound=""
            onRetry={() => void stored.refetch()}
          />
        </div>
      )}
    </AdminPanel>
  );
}

function AppearanceEditor({ initial }: { initial: Branding }) {
  const { t, i18n } = useTranslation();
  const tp = (key: string, params?: Record<string, string | number>) =>
    t(`admin.appearancePage.${key}`, params ?? {});
  // What the server holds: what Cancel goes back to, and what a save is
  // compared with. It only changes with the answer of a save.
  const [stored, setStored] = useState(initial);
  const [form, setForm] = useState(() => formOf(initial));
  const [picked, setPicked] = useState<PickedImages>({});
  const [tab, setTab] = useState<AppearanceTab>('identity');
  const [view, setView] = useState<PreviewView>('login');
  // The preview opens in the theme of the page, and shows the other on demand.
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  // A save was tried: what holds it back is said until it is fixed.
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<string>();
  const save = useSaveBranding();
  // What a save answered is about the draft it was sent: it goes with it.
  const set = (patch: Partial<AppearanceForm>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setFailure(undefined);
  };
  const setImages = (change: (prev: PickedImages) => PickedImages) => {
    setPicked(change);
    setFailure(undefined);
  };
  // Where the focus waits while a save turns the form and its button off.
  const message = useRef<HTMLParagraphElement>(null);

  // The addresses made for the picked files live as long as the page.
  const urls = useRef<string[]>([]);
  useEffect(() => {
    const made = urls.current;
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const megabytes = (slot: BrandingSlot) => SLOT_LIMITS[slot] >= 1 << 20;
  const pick = (slot: BrandingSlot) => (file: File) => {
    const issue = imageIssue(slot, file);
    if (issue) {
      toastError(
        new Error(
          issue === 'size'
            ? tp(megabytes(slot) ? 'imageSizeLarge' : 'imageSizeSmall')
            : tp(slot === 'favicon' ? 'iconType' : 'imageType'),
        ),
      );
      return;
    }
    const url = URL.createObjectURL(file);
    urls.current.push(url);
    setImages((prev) => ({ ...prev, [slot]: { file, url } }));
  };
  const images = shownImages(stored, picked);
  const image = (slot: BrandingSlot, label: string, tone?: string) => (
    <ImagePick
      slot={slot}
      label={label}
      tone={tone}
      src={images[slot]}
      onPick={pick(slot)}
      onRemove={() => setImages((prev) => withoutImage(stored, prev, slot))}
    />
  );

  const settings = settingsOf(form);
  const storedSettings = settingsOf(formOf(stored));
  const now: Record<string, unknown> = settings;
  const was: Record<string, unknown> = storedSettings;
  const settingsChanged = said(now) !== said(was);
  // A file picked for a mode that is no longer the chosen one is no change:
  // it waits in `picked` for the mode to come back, until the save or Cancel.
  const sending = sentImages(form, picked);
  const pickedSlots = SLOTS.filter((slot) => sending[slot] !== undefined);
  const changed = settingsChanged || pickedSlots.length > 0;
  const changedIn = (id: AppearanceTab) =>
    TAB_SETTINGS[id].some((key) => said(now[key]) !== said(was[key])) ||
    TAB_SLOTS[id].some((slot) => sending[slot] !== undefined);
  const guard = useLeaveGuard({ changed, lostOnReload: changed, title: tp('leaveTitle') });

  const issue = issuesOf(form).at(0);
  const issueText = ({ problem, field, row }: AppearanceIssue) =>
    tp(`issues.${problem}`, {
      field: row ? tp('link', { n: row }) : tp(`fields.${field ?? 'name'}`),
    });
  const error = (tried && issue && issueText(issue)) || failure;

  const cancel = () => {
    setForm(formOf(stored));
    setPicked({});
    setTried(false);
    setFailure(undefined);
  };
  // On the draft, like any other change: Cancel undoes it, Save applies it.
  const backToWaas = () => {
    set(WAAS_THEME);
    setImages((prev) => SLOTS.reduce((picks, slot) => withoutImage(stored, picks, slot), prev));
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    setFailure(undefined);
    if (issue) {
      setTab(issue.tab);
      return;
    }
    // The form and its button are off until the answer: the focus they
    // would lose stays beside them.
    message.current?.focus();
    save.mutate(
      {
        stored,
        // Over what the server holds by then: another admin's changes stay.
        settings: settingsChanged
          ? (fresh) => settingsOver(settingsOf(formOf(fresh)), storedSettings, settings)
          : undefined,
        images: pickedSlots.map((slot) => [slot, sending[slot]?.file ?? null]),
      },
      {
        onSuccess: ({ branding, failed }) => {
          setStored(branding);
          // As the server keeps them: trimmed, addresses in their canonical
          // form, and with what another admin saved meanwhile. Always: a
          // form left as it was would be a draft undoing their changes.
          setForm(formOf(branding));
          // An image that did not go through is still to be saved.
          setPicked((prev) => Object.fromEntries(failed.map(({ slot }) => [slot, prev[slot]])));
          setTried(false);
          if (failed.length === 0) {
            toastSuccess(t('toast.appearanceSaved'));
            return;
          }
          setFailure(
            tp('imagesFailed', {
              images: new Intl.ListFormat(i18n.language).format(
                failed.map(({ slot, message }) =>
                  tp('imageFailed', { name: tp(`slots.${slot}`), reason: message }),
                ),
              ),
            }),
          );
        },
        onError: (refused) => setFailure(refused.message),
      },
    );
  };

  const primary = primaryOf(form.colors);
  const preset = presetOf(form.colors);
  const onPrimary =
    brandingVars({ ...DEFAULT_BRANDING, colors: form.colors }, false)['--waas-on-primary'] ??
    '#ffffff';
  const contrast = tp('contrast', {
    ratio: new Intl.NumberFormat(i18n.language, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(contrastRatio(primary, onPrimary)),
  });
  const text = (value: string) => ({ 'aria-invalid': !textAccepted(value) || undefined });
  const tint = tintOf(form.colors);
  const wallpaper = form.wallpaper;
  const setWallpaper = (patch: Partial<typeof wallpaper>) =>
    set({ wallpaper: { ...wallpaper, ...patch } });
  // What a wallpaper choice shows: the mode drawn small in the light theme,
  // with the draft's colors, its page background included.
  const sampleCanvas = { '--waas-canvas': canvasOf(form.colors) } as CSSProperties;
  const wallpaperSamples: Record<string, string> = {
    waas: 'url("/images/wallpaper-light.svg") center / cover',
    none: 'var(--waas-canvas)',
    motif: `${patternImage(wallpaper.pattern, tint)} 0 0 / 90px`,
    color: wallpaperColor(wallpaper.color, false) ?? 'var(--waas-canvas)',
    image: HATCHED,
  };
  const veil = tp('percent', { value: wallpaper.veil });
  const announcement = form.announcement;
  const setAnnouncement = (patch: Partial<typeof announcement>) =>
    set({ announcement: { ...announcement, ...patch } });

  const tabs = [
    {
      id: 'identity',
      content: (
        <>
          <FieldGroup label={tp('logo')} hint={tp('logoHint')}>
            <div className="flex flex-wrap items-start gap-2">
              {image('logo-light', tp('logoLight'), 'bg-glass text-frame')}
              {image('logo-dark', tp('logoDark'), 'bg-frame text-glass')}
            </div>
          </FieldGroup>
          <FieldGroup label={tp('logoHeight')}>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="range"
                aria-label={tp('logoHeight')}
                className="w-44"
                min={LOGO_HEIGHT.min}
                max={LOGO_HEIGHT.max}
                value={form.logoHeight || OWN_LOGO_HEIGHT}
                aria-valuetext={
                  form.logoHeight ? tp('pixels', { value: form.logoHeight }) : tp('logoHeightOwn')
                }
                onChange={(e) => set({ logoHeight: Number(e.target.value) })}
              />
              <span className="text-sm text-ink">
                {form.logoHeight ? tp('pixels', { value: form.logoHeight }) : tp('logoHeightOwn')}
              </span>
              {form.logoHeight !== 0 && (
                <button type="button" onClick={() => set({ logoHeight: 0 })} className={LINK}>
                  {tp('logoHeightReset')}
                </button>
              )}
            </div>
          </FieldGroup>
          <Field label={tp('fields.name')} hint={tp('nameHint')}>
            <input
              className="field max-w-sm"
              maxLength={TEXT_LIMITS.productName}
              placeholder={DEFAULT_BRANDING.productName}
              value={form.productName}
              onChange={(e) => set({ productName: e.target.value })}
              {...text(form.productName)}
            />
          </Field>
          <FieldGroup label={tp('favicon')} hint={tp('faviconHint')}>
            {image('favicon', tp('pickImage'))}
          </FieldGroup>
          <Section title={tp('footer')} hint={tp('footerHint')} />
          <FooterLinksEditor
            links={form.footerLinks}
            onChange={(footerLinks) => set({ footerLinks })}
          />
          <div className="flex gap-2.5 rounded-control bg-soft px-3 py-2.5">
            <Icon name="lock" className="mt-0.5 size-4.5 text-muted" />
            <div>
              <strong className="text-ink">{t('app.byXorhub')}</strong>
              <p className="text-hint text-muted">{tp('lockedHint')}</p>
            </div>
          </div>
        </>
      ),
    },
    {
      id: 'colors',
      content: (
        <>
          <FieldGroup
            label={tp('preset')}
            hint={preset ? tp(`presets.${preset.id}`) : tp('customColors')}
          >
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  title={tp(`presets.${option.id}`)}
                  aria-label={tp(`presets.${option.id}`)}
                  aria-pressed={option === preset}
                  onClick={() => set({ colors: withPreset(form.colors, option) })}
                  className="focus-ring flex overflow-hidden rounded-control border border-line-strong p-1 aria-pressed:outline-2 aria-pressed:outline-offset-1 aria-pressed:outline-ink"
                >
                  <span className="h-6 w-4" style={{ background: option.primary }} />
                  <span className="h-6 w-4" style={{ background: option.tint }} />
                </button>
              ))}
            </div>
          </FieldGroup>
          <FieldGroup
            label={tp('primary')}
            hint={`${tp('primaryHint')} ${contrast}${
              form.colors.light['on-primary'] ? '' : ` ${tp('contrastAuto')}`
            }`}
          >
            <Swatches
              options={PRIMARY_SWATCHES.map(([id, color]) => [tp(`swatches.${id}`), color])}
              value={primary}
              onChange={(color) => set({ colors: withPrimary(form.colors, color) })}
              other={tp('primaryOther')}
            />
          </FieldGroup>
          <FieldGroup label={tp('secondary')} hint={tp('secondaryHint')}>
            <Swatches
              options={TINT_SWATCHES.map(([id, color]) => [tp(`swatches.${id}`), color])}
              value={tintOf(form.colors)}
              onChange={(color) => set({ colors: withTint(form.colors, color) })}
              other={tp('secondaryOther')}
            />
          </FieldGroup>
          <FieldGroup label={tp('canvas')} hint={tp('canvasHint')}>
            <Swatches
              options={CANVAS_SWATCHES.map(([id, color]) => [tp(`swatches.${id}`), color])}
              value={canvasOf(form.colors)}
              onChange={(color) => set({ colors: withCanvas(form.colors, color) })}
            />
          </FieldGroup>
          <FieldGroup label={tp('corners')}>
            <Choices
              value={form.cornerStyle}
              onChange={(cornerStyle) => set({ cornerStyle })}
              options={CORNERS.map(([value, radius]) => ({
                value,
                label: tp(`cornerStyles.${value}`),
                radius,
                sample: <span className="block h-8 bg-primary" />,
              }))}
            />
          </FieldGroup>
        </>
      ),
    },
    {
      id: 'login',
      content: (
        <>
          <FieldGroup label={tp('layout')}>
            <Choices
              value={form.login.layout}
              onChange={(layout) => set({ login: { ...form.login, layout } })}
              options={LAYOUTS.map(([value, desktop, panel]) => ({
                value,
                label: tp(`layouts.${value}`),
                sample: (
                  <span className="relative block h-14 bg-tint">
                    <span className={`absolute inset-y-2 bg-frame ${desktop}`} />
                    <span className={`absolute inset-y-3 w-1/3 bg-surface ${panel}`} />
                  </span>
                ),
              }))}
            />
          </FieldGroup>
          <FieldGroup label={tp('visual')} hint={tp('visualHint')}>
            <Choices
              value={form.login.visual}
              onChange={(visual) => set({ login: { ...form.login, visual } })}
              options={VISUALS.map((value) => ({
                value,
                label: tp(`visuals.${value}`),
                sample: (
                  <span
                    className="relative block h-14 bg-tint"
                    style={value === 'image' ? { background: HATCHED } : undefined}
                  >
                    {value === 'desktop' && <span className="absolute inset-2 left-1/3 bg-frame" />}
                  </span>
                ),
              }))}
            />
          </FieldGroup>
          {form.login.visual === 'image' && (
            <FieldGroup label={tp('visualImage')} hint={tp('visualImageHint')}>
              {image('login-visual', tp('visuals.image'))}
            </FieldGroup>
          )}
          <Section title={tp('texts')} hint={tp('textsHint')} />
          <Field label={tp('fields.loginTitle')}>
            <input
              className="field"
              maxLength={TEXT_LIMITS.loginTitle}
              placeholder={t('login.title')}
              value={form.login.title}
              onChange={(e) => set({ login: { ...form.login, title: e.target.value } })}
              {...text(form.login.title)}
            />
          </Field>
          <Field label={tp('fields.loginSubtitle')}>
            <input
              className="field"
              maxLength={TEXT_LIMITS.loginSubtitle}
              placeholder={t('login.description')}
              value={form.login.subtitle}
              onChange={(e) => set({ login: { ...form.login, subtitle: e.target.value } })}
              {...text(form.login.subtitle)}
            />
          </Field>
        </>
      ),
    },
    {
      id: 'portal',
      content: (
        <>
          <FieldGroup label={tp('wallpaper')} hint={tp('wallpaperHint')}>
            <Choices
              value={wallpaper.mode}
              onChange={(mode) => set({ wallpaper: withWallpaperMode(wallpaper, mode) })}
              options={WALLPAPER_MODES.map((value) => ({
                value,
                label: tp(`wallpaperModes.${value}`),
                sample: (
                  <span
                    className="block h-14"
                    style={{ ...sampleCanvas, background: wallpaperSamples[value] }}
                  />
                ),
              }))}
            />
          </FieldGroup>
          {wallpaper.mode === 'motif' && (
            <FieldGroup label={tp('pattern')} hint={tp('patternHint')}>
              <Choices
                value={wallpaper.pattern}
                onChange={(pattern) => setWallpaper({ pattern })}
                options={WALLPAPER_PATTERNS.map((value) => ({
                  value,
                  label: tp(`patterns.${value}`),
                  sample: (
                    <span
                      className="block h-14 bg-canvas"
                      style={{
                        ...sampleCanvas,
                        backgroundImage: patternImage(value, tint),
                        backgroundSize: '90px',
                      }}
                    />
                  ),
                }))}
              />
            </FieldGroup>
          )}
          {wallpaper.mode === 'color' && (
            <FieldGroup label={tp('wallpaperColor')} hint={tp('wallpaperColorHint')}>
              <Swatches
                options={WALLPAPER_SWATCHES.map(([id, color]) => [tp(`swatches.${id}`), color])}
                value={wallpaper.color}
                onChange={(color) => setWallpaper({ color: color.toLowerCase() })}
                other={tp('wallpaperColorOther')}
              />
            </FieldGroup>
          )}
          {wallpaper.mode === 'image' && (
            <>
              <FieldGroup label={tp('wallpaperImage')} hint={tp('wallpaperImageHint')}>
                <div className="flex flex-wrap items-start gap-2">
                  {image('wallpaper-light', t('profile.themeLight'))}
                  {image('wallpaper-dark', t('profile.themeDark'))}
                </div>
              </FieldGroup>
              <FieldGroup label={tp('veil')} hint={tp('veilHint')}>
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="range"
                    aria-label={tp('veil')}
                    className="w-44"
                    min={VEIL.min}
                    max={VEIL.max}
                    value={wallpaper.veil}
                    aria-valuetext={veil}
                    onChange={(e) => setWallpaper({ veil: Number(e.target.value) })}
                  />
                  <span className="text-sm text-ink">{veil}</span>
                </div>
              </FieldGroup>
            </>
          )}
          <Section title={tp('announcement')} hint={tp('announcementHint')} />
          <Field label={tp('fields.announcementText')}>
            <input
              className="field"
              maxLength={TEXT_LIMITS.announcement}
              placeholder={tp('announcementPlaceholder')}
              value={announcement.text}
              onChange={(e) => setAnnouncement({ text: e.target.value })}
              {...text(announcement.text)}
            />
          </Field>
          <Field label={tp('announcementLevel')}>
            <select
              className="field max-w-60"
              value={announcement.level}
              onChange={(e) => setAnnouncement({ level: e.target.value })}
            >
              <option value="info">{tp('levels.info')}</option>
              <option value="warning">{tp('levels.warning')}</option>
            </select>
          </Field>
          <Field label={tp('linkVisibility')}>
            <select
              className="field max-w-60"
              value={announcement.visibility}
              onChange={(e) => setAnnouncement({ visibility: e.target.value })}
            >
              {VISIBILITIES.map((visibility) => (
                <option key={visibility} value={visibility}>
                  {tp(`visibility.${visibility}`)}
                </option>
              ))}
            </select>
          </Field>
        </>
      ),
    },
  ].map((entry) => ({
    ...entry,
    label: tp(`tabs.${entry.id}`),
    changed: changedIn(entry.id as AppearanceTab),
  }));

  return (
    <>
      <form onSubmit={onSubmit} noValidate className="mt-5">
        {/* While a save is under way nothing is typed that its answer would undo. */}
        <fieldset disabled={save.isPending} className="min-w-0">
          <TabbedPanels
            tabs={tabs}
            active={tab}
            onSelect={(id) => {
              setTab(id as AppearanceTab);
              // The preview follows to the page a tab is about.
              if (id === 'login' || id === 'portal') setView(id);
            }}
            asideWide
            aside={
              <div className="space-y-2.5 xl:sticky xl:top-header-6 xl:self-start">
                <div className="flex flex-wrap gap-2">
                  <ButtonSwitch
                    label={tp('preview')}
                    options={[
                      { value: 'login', label: tp('previewLogin') },
                      { value: 'portal', label: t('portal.tabWorkspaces') },
                    ]}
                    value={view}
                    onChange={setView}
                  />
                  <ButtonSwitch
                    label={tp('previewTheme')}
                    options={[
                      { value: 'light', label: tp('light') },
                      { value: 'dark', label: tp('dark') },
                    ]}
                    value={dark ? 'dark' : 'light'}
                    onChange={(theme) => setDark(theme === 'dark')}
                  />
                </div>
                <AppearancePreview branding={{ ...form, images }} view={view} dark={dark} />
              </div>
            }
          />
        </fieldset>
        <FormFooter className="-mx-4 mt-6 -mb-6 sm:-mx-9 sm:-mb-8">
          {error ? (
            <p
              ref={message}
              tabIndex={-1}
              role="alert"
              className="mr-auto text-sm text-danger outline-none"
            >
              {error}
            </p>
          ) : (
            <p
              ref={message}
              tabIndex={-1}
              role="status"
              className="mr-auto text-sm text-muted outline-none"
            >
              {changed && t('app.unsaved')}
            </p>
          )}
          <button
            type="button"
            onClick={backToWaas}
            disabled={save.isPending}
            className="btn px-4 py-2 text-ink hover:bg-soft"
          >
            {tp('reset')}
          </button>
          <button
            type="button"
            onClick={cancel}
            disabled={!changed || save.isPending}
            className="btn-outline px-4 py-2"
          >
            {t('app.cancel')}
          </button>
          <button
            type="submit"
            onClick={ignoreDoubleClick}
            disabled={!changed || save.isPending}
            className="btn-primary px-4 py-2"
          >
            {t('app.save')}
          </button>
        </FormFooter>
      </form>
      {guard.dialog}
    </>
  );
}
