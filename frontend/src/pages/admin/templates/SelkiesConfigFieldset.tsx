import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { stringify } from 'yaml';
import { TabbedPanels } from '@/components/TabbedPanels';
import { parseYaml, YamlEditor, type YamlIssue } from '@/components/YamlEditor';
import type { SelkiesSettingOption } from '@/hooks/useApi';
import { fieldSm } from './fields';

const canonicalName = (name: string) =>
  name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).replaceAll('-', '_');

function numberValid(option: SelkiesSettingOption, value: string, integral: boolean) {
  if (!value.trim() || (integral && !/^[+-]?\d+$/.test(value))) return false;
  const number = Number(value);
  return (
    Number.isFinite(number) &&
    (!integral || Number.isSafeInteger(number)) &&
    (option.min === undefined || number >= option.min) &&
    (option.max === undefined || number <= option.max)
  );
}

function validValue(option: SelkiesSettingOption, value: unknown): boolean {
  const scalar = (item: unknown) => ['string', 'number', 'boolean'].includes(typeof item);
  if (Array.isArray(value)) {
    if (!['enum', 'list'].includes(option.kind) || !value.every(scalar)) return false;
    value = value.join(',');
  }
  if (!scalar(value)) return false;
  const raw = String(value).trim();
  if (raw.length > 1024 || /[\u0000-\u001f\u007f]/.test(String(value))) return false;
  switch (option.kind) {
    case 'bool':
      return /^(true|false)(\|locked)?$/i.test(raw);
    case 'int':
    case 'float':
      return numberValid(option, raw, option.kind === 'int');
    case 'enum':
    case 'list': {
      const items = raw.split(',').map((item) => item.trim().toLowerCase());
      if (['display_mode', 'ui_unfocused_image'].includes(option.name) && items.length !== 1)
        return false;
      if (items.every((item) => option.allowed?.some((choice) => choice.toLowerCase() === item)))
        return true;
      return (
        items.length === 1 &&
        option.min !== undefined &&
        option.max !== undefined &&
        numberValid(option, raw, false)
      );
    }
    case 'range': {
      const parts = raw.split(',').map((part) => part.trim());
      if (parts.length > 2) return false;
      let initial: number | undefined;
      let span: [number, number] | undefined;
      for (const part of parts) {
        const ends = part.split('-');
        if (ends.length > 2 || !ends.every((end) => numberValid(option, end, true))) return false;
        if (ends.length === 1) {
          if (initial !== undefined) return false;
          initial = Number(ends[0]);
        } else {
          if (span || Number(ends[0]) > Number(ends[1])) return false;
          span = [Number(ends[0]), Number(ends[1])];
        }
      }
      return !span || initial === undefined || (initial >= span[0] && initial <= span[1]);
    }
    case 'str':
      return !!raw;
    default:
      return false;
  }
}

export function validateSelkiesConfig(
  value: unknown,
  options: SelkiesSettingOption[],
): YamlIssue[] {
  if (value === undefined || value === null) return [];
  if (typeof value !== 'object' || Array.isArray(value))
    return [{ line: 0, message: 'Expected a YAML mapping' }];
  if (!options.length) return [{ line: 0, message: 'Selkies settings metadata is unavailable' }];
  const byName = new Map(options.map((option) => [option.name, option]));
  const seen = new Map<string, unknown>();
  const issues: YamlIssue[] = [];
  for (const [key, val] of Object.entries(value)) {
    const name = canonicalName(key);
    const option = byName.get(name);
    let message: string | undefined;
    if (seen.has(name)) message = 'Duplicate setting';
    else if (!option) message = 'Unknown setting';
    else if (!option.editable) message = option.reason ?? 'Managed by WaaS';
    else if (!validValue(option, val)) message = 'Invalid setting value';
    if (message) issues.push({ line: 0, message: `${key}: ${message}` });
    seen.set(name, val);
  }
  if (
    (seen.has('manual_width') || seen.has('manual_height')) &&
    seen.get('display_mode') !== 'fixed'
  ) {
    issues.push({ line: 0, message: 'manual_width and manual_height require display_mode: fixed' });
  }
  if (
    seen.has('video_min_qp') &&
    seen.has('video_max_qp') &&
    Number(seen.get('video_max_qp')) !== 0 &&
    Number(seen.get('video_min_qp')) > Number(seen.get('video_max_qp'))
  ) {
    issues.push({ line: 0, message: 'video_min_qp exceeds video_max_qp' });
  }
  return issues;
}

export function SelkiesConfigFieldset({
  value,
  onChange,
  options,
  supported,
  error,
}: {
  value: string;
  onChange: (text: string) => void;
  options: SelkiesSettingOption[];
  supported: boolean;
  error?: string;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const validate = (val: unknown) => validateSelkiesConfig(val, options);
  const parsed = useMemo(() => parseYaml(value), [value]);
  const tree =
    parsed.issues.length === 0 &&
    (parsed.value == null || (typeof parsed.value === 'object' && !Array.isArray(parsed.value)))
      ? ((parsed.value ?? {}) as Record<string, unknown>)
      : null;
  const current = new Map(
    Object.entries(tree ?? {}).map(([key, val]) => [canonicalName(key), val]),
  );
  const update = (name: string, text: string) => {
    if (!tree) return;
    const next = Object.fromEntries(
      Object.entries(tree).filter(([key]) => canonicalName(key) !== name),
    );
    if (text !== '') next[name] = text;
    onChange(Object.keys(next).length ? stringify(next) : '');
  };
  const control = (option: SelkiesSettingOption) => {
    const selected = current.get(option.name);
    const text =
      selected === undefined ? '' : Array.isArray(selected) ? selected.join(',') : String(selected);
    const inherited = option.initial ?? option.default;
    const editable = supported && option.editable;
    const choices =
      option.kind === 'bool'
        ? ['true', 'false', 'true|locked', 'false|locked']
        : option.name === 'display_mode'
          ? (option.allowed ?? [])
          : undefined;
    return (
      <label
        key={option.name}
        className="block rounded-md border border-slate-200 p-2 dark:border-slate-700"
      >
        <span className="block text-xs font-medium text-slate-700 dark:text-slate-200">
          {option.name}
        </span>
        {editable && choices ? (
          <select
            className={fieldSm}
            value={text}
            onChange={(e) => update(option.name, e.target.value)}
          >
            <option value="">{t('admin.templatesPage.selkiesInherit')}</option>
            {choices.map((choice) => (
              <option key={choice}>{choice}</option>
            ))}
          </select>
        ) : editable ? (
          <input
            className={fieldSm}
            value={text}
            placeholder={t('admin.templatesPage.selkiesInherit')}
            onChange={(e) => update(option.name, e.target.value)}
          />
        ) : (
          <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">
            {option.reason ?? t('admin.templatesPage.selkiesConfigUnsupported')}
          </span>
        )}
        <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">
          {inherited !== undefined &&
            inherited !== '' &&
            `${t('admin.templatesPage.selkiesUpstreamDefault')} ${inherited}. `}
          {option.allowed?.join(', ')}
          {option.min !== undefined && ` min ${option.min}`}
          {option.max !== undefined && ` max ${option.max}`}
          {option.profile && ` · ${option.profile}`}
        </span>
      </label>
    );
  };
  const fixFirst = (
    <p className="text-sm text-amber-700 dark:text-amber-300">
      {t('admin.templatesPage.kasmvncFixYaml')}
    </p>
  );
  return (
    <fieldset className="mt-3 space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <legend className="px-1 text-sm font-medium">{t('admin.templatesPage.selkiesConfig')}</legend>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        {t('admin.templatesPage.selkiesConfigHint')}
      </p>
      {!supported && (
        <p className="text-sm text-amber-700 dark:text-amber-300">
          {t('admin.templatesPage.selkiesConfigUnsupported')}
        </p>
      )}
      {!options.length && (
        <p className="text-sm">{t('admin.templatesPage.selkiesConfigUnavailable')}</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <TabbedPanels
        tabs={[
          {
            id: 'selkies-essentials',
            label: t('admin.templatesPage.kasmvncTabEssentials'),
            content: tree ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {options.filter((o) => o.essential).map(control)}
              </div>
            ) : (
              fixFirst
            ),
          },
          {
            id: 'selkies-advanced',
            label: t('admin.templatesPage.kasmvncTabAdvanced'),
            content: tree ? (
              <div className="space-y-2">
                <input
                  aria-label={t('admin.templatesPage.selkiesSearch')}
                  className={fieldSm}
                  placeholder={t('admin.templatesPage.selkiesSearch')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <div className="grid max-h-96 gap-2 overflow-y-auto sm:grid-cols-2">
                  {options.filter((o) => o.name.includes(search.toLowerCase())).map(control)}
                </div>
              </div>
            ) : (
              fixFirst
            ),
          },
          {
            id: 'selkies-yaml',
            label: t('admin.templatesPage.kasmvncTabYaml'),
            content: (
              <YamlEditor
                value={value}
                onChange={onChange}
                rows={10}
                validate={validate}
                readOnly={!supported}
                placeholder={'display_mode: dual\nvideo_crf: "18,5-50"\nframerate: "60,15-60"'}
              />
            ),
          },
        ]}
      />
      <div className="flex justify-end">
        <button
          type="button"
          className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-50 dark:border-slate-600"
          disabled={!value}
          onClick={() => onChange('')}
        >
          {t('admin.templatesPage.kasmvncResetAll')}
        </button>
      </div>
    </fieldset>
  );
}
