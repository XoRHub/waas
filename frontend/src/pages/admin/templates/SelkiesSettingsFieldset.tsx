import { useTranslation } from 'react-i18next';
import { BoolField } from '@/components/ParamField';
import { TabbedPanels } from '@/components/TabbedPanels';
import { formatSetting, parseSetting, type SettingKind, type SettingValue } from '@/lib/selkiesEnv';
import type { TemplateEnvVar } from '@/types';
import { fieldSm, Row } from './fields';

interface Setting {
  name: string;
  kind: SettingKind;
  /** The container's own default, shown on the "image default" choice. */
  default?: string;
  /** enum: the choices, in the image's order. */
  options?: string[];
  /** text: a number input (min/max are its bounds). */
  numeric?: boolean;
  /** range / numeric text: input bounds. */
  min?: number;
  max?: number;
}

const bools = (names: string[]): Setting[] =>
  names.map((name) => ({ name, kind: 'bool', default: 'true' }));

/**
 * The ONLY Selkies knowledge WaaS keeps here: which image env the
 * everyday controls write. One line per setting; the label is
 * admin.templatesPage.selkies.settings.<name>. Never list a name the
 * operator owns (selkiescfg.ManagedEnv: clipboard, files, audio, sharing…):
 * the webhook refuses them and the fieldset must never write one.
 */
const GROUPS: { id: string; settings: Setting[] }[] = [
  {
    id: 'encoding',
    settings: [
      {
        name: 'SELKIES_ENCODER',
        kind: 'enum',
        default: 'h264enc',
        options: ['h264enc', 'h265enc', 'vp8enc', 'vp9enc', 'av1enc', 'jpeg'],
      },
      { name: 'SELKIES_FRAMERATE', kind: 'range', default: '60', min: 8, max: 240 },
      { name: 'SELKIES_RATE_CONTROL_MODE', kind: 'enum', default: 'crf', options: ['crf', 'cbr'] },
      { name: 'SELKIES_VIDEO_CRF', kind: 'range', default: '25', min: 5, max: 50 },
      { name: 'SELKIES_VIDEO_BITRATE', kind: 'range', default: '8000', min: 100, max: 1000000 },
    ],
  },
  {
    id: 'display',
    settings: [
      { name: 'SELKIES_ENABLE_RESIZE', kind: 'bool', default: 'true' },
      { name: 'SELKIES_MANUAL_WIDTH', kind: 'text', numeric: true, min: 0, max: 16384 },
      { name: 'SELKIES_MANUAL_HEIGHT', kind: 'text', numeric: true, min: 0, max: 16384 },
      {
        name: 'SELKIES_SCALING_DPI',
        kind: 'enum',
        default: '96',
        options: ['96', '120', '144', '168', '192', '216', '240', '264', '288'],
      },
    ],
  },
  {
    id: 'ui',
    settings: [
      {
        name: 'SELKIES_UI_LAYOUT',
        kind: 'enum',
        default: 'default',
        options: ['default', 'wish', 'edge'],
      },
      { name: 'TITLE', kind: 'text', default: 'Selkies' },
      ...bools(
        [
          'VIDEO_SETTINGS',
          'SCREEN_SETTINGS',
          'STATS',
          'SHORTCUTS',
          'APPS',
          'GAMEPADS',
          'WEBCAM',
          'FULLSCREEN',
        ].map((s) => `SELKIES_UI_SIDEBAR_SHOW_${s}`),
      ),
    ],
  },
  {
    id: 'image',
    settings: [
      { name: 'LC_ALL', kind: 'text' },
      { name: 'TZ', kind: 'text' },
      { name: 'NO_DECOR', kind: 'flag' },
      { name: 'NO_FULL', kind: 'flag' },
    ],
  },
  {
    id: 'hardening',
    settings: ['HARDEN_DESKTOP', 'DISABLE_SUDO', 'DISABLE_TERMINALS', 'DISABLE_OPEN_TOOLS'].map(
      (name) => ({
        name,
        kind: 'flag' as const,
      }),
    ),
  },
];

/** Every env name the fieldset can write (tests guard it against the operator's). */
export const SELKIES_SETTING_NAMES = GROUPS.flatMap((g) => g.settings.map((s) => s.name));

const HARDENING_DOC =
  'https://github.com/XoRHub/waas/blob/main/docs/selkies.md#hardening-admins-responsibility';

/**
 * Template-level env of a selkies desktop, as controls. The template's
 * `env` stays the single source of truth (what the CR stores): a control
 * reads and writes the entry of its name, entries it does not know are
 * untouched, and EnvFieldset keeps listing them all. A Secret-backed
 * entry or a value this syntax helper cannot read is left alone.
 */
export function SelkiesSettingsFieldset({
  env,
  onChange,
}: {
  env: TemplateEnvVar[] | undefined;
  onChange: (env: TemplateEnvVar[]) => void;
}) {
  const { t } = useTranslation();
  const vars = env ?? [];
  const tr = (key: string) => t(`admin.templatesPage.selkies.${key}`);

  const write = (name: string, text: string) => {
    const at = vars.findIndex((e) => e.name === name);
    if (text === '') return onChange(vars.filter((e) => e.name !== name));
    const next = { name, value: text };
    onChange(at < 0 ? [...vars, next] : vars.map((e, i) => (i === at ? next : e)));
  };

  const control = (s: Setting) => {
    const entry = vars.find((e) => e.name === s.name);
    const secret = !!entry?.valueFrom;
    const text = entry?.value ?? '';
    const label = tr(`settings.${s.name}`);
    const parsed = parseSetting(s.kind, text, s.options);
    const defaultLabel = s.default
      ? t('admin.templatesPage.kasmvncImageDefaultValue', { value: s.default })
      : t('admin.templatesPage.kasmvncImageDefault');
    // Only the Selkies server's own variables understand `|locked`
    // and the range syntax; plain image switches do not.
    const lockable = s.kind !== 'flag' && s.kind !== 'text';
    const edit = (patch: Partial<SettingValue>) =>
      parsed && write(s.name, formatSetting(s.kind, { ...parsed, ...patch }, s.options));

    let input;
    if (secret) {
      input = null;
    } else if (!parsed) {
      input = (
        <input
          className={fieldSm}
          value={text}
          aria-label={label}
          onChange={(e) => write(s.name, e.target.value)}
        />
      );
    } else if (s.kind === 'bool') {
      input = (
        <BoolField
          defaultValue={s.default}
          value={parsed.value}
          onChange={(value) => edit({ value })}
        />
      );
    } else if (s.kind === 'flag') {
      input = (
        <label className="mt-0.5 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={parsed.value === 'true'}
            onChange={(e) => edit({ value: e.target.checked ? 'true' : '' })}
          />
          {tr('enabled')}
        </label>
      );
    } else if (s.kind === 'enum') {
      input = (
        <select
          className={fieldSm}
          aria-label={label}
          value={parsed.value}
          onChange={(e) => edit({ value: e.target.value })}
        >
          <option value="">{defaultLabel}</option>
          {s.options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    } else {
      input = (
        <input
          className={fieldSm}
          aria-label={label}
          type={s.kind === 'range' || s.numeric ? 'number' : 'text'}
          min={s.min}
          max={s.max}
          placeholder={s.default}
          value={parsed.value}
          onChange={(e) => edit({ value: e.target.value })}
        />
      );
    }
    return (
      <Row key={s.name} label={label} hint={s.name}>
        {input}
        {secret && (
          <span className="mt-0.5 block text-xs text-amber-600 dark:text-amber-400">
            {tr('secretBacked')}
          </span>
        )}
        {!secret && !parsed && (
          <span className="mt-0.5 block text-xs text-amber-600 dark:text-amber-400">
            {tr('rawKept')}
          </span>
        )}
        {parsed && lockable && parsed.value !== '' && (
          <label className="mt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <input
              type="checkbox"
              checked={parsed.locked}
              // Lock writes `v-v`, unlock of `v-v` writes `v`; the env holds no
              // history, so limits replaced by a lock are not restored. Other
              // limits (`60,8-120`) survive an unlock.
              onChange={(e) =>
                edit({
                  locked: e.target.checked,
                  ...(parsed.min === parsed.max && { min: undefined, max: undefined }),
                })
              }
            />
            {tr('lock')}
          </label>
        )}
      </Row>
    );
  };

  return (
    <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-200">
        {tr('legend')}
      </legend>
      <p className="text-xs text-slate-400 dark:text-slate-500">{tr('hint')}</p>
      <TabbedPanels
        variant="inline"
        tabs={GROUPS.map(({ id, settings }) => ({
          id: `selkies-${id}`,
          label: tr(`groups.${id}`),
          content: (
            <div className="space-y-3">
              {id === 'hardening' && (
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  {tr('hardeningHint')}{' '}
                  <a
                    href={HARDENING_DOC}
                    target="_blank"
                    rel="noreferrer"
                    className="text-blue-600 underline dark:text-blue-400"
                  >
                    {tr('hardeningDocLink')}
                  </a>
                </p>
              )}
              {settings.map(control)}
            </div>
          ),
        }))}
      />
      <Row label={tr('managed')}>
        <span className="mt-0.5 block rounded-md border border-dashed border-slate-300 px-3 py-1.5 text-xs text-slate-500 dark:border-slate-600 dark:text-slate-400">
          <span aria-hidden="true">🔒</span> {tr('managedHint')}
        </span>
      </Row>
    </fieldset>
  );
}
