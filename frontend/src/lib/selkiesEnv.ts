/**
 * Value syntax of the Selkies container env (linuxserver.io / docs.selkies.io):
 *  - bool: `true` / `false`, `|locked` pins it client-side;
 *  - enum: comma-separated, first item is the default, one item locks;
 *  - range: `60` initial, `8-120` limits, `60,8-120` both, `60-60` locks;
 *  - flag: a plain image switch (`DISABLE_SUDO=true`), no lock;
 *  - text: verbatim.
 * Empty text means "image default" and is the caller's business (the env
 * var is absent). A text these helpers cannot read parses to null: the UI
 * keeps it raw rather than rewrite it.
 */
export type SettingKind = 'bool' | 'enum' | 'range' | 'flag' | 'text';

export interface SettingValue {
  /** Empty = no explicit value (only limits, for a range). */
  value: string;
  locked: boolean;
  /** Range limits, kept as read so editing the value never drops them. */
  min?: string;
  max?: string;
}

// `60` | `8-120` | `60,8-120`; a value is only taken when followed by a
// comma and limits, or by the end.
const RANGE = /^(?:(\d+)(?:,(?=\d)|$))?(?:(\d+)-(\d+))?$/;

export function parseSetting(
  kind: SettingKind,
  text: string,
  options: string[] = [],
): SettingValue | null {
  if (text === '') return { value: '', locked: false };
  switch (kind) {
    case 'text':
      return { value: text, locked: false };
    case 'flag':
      return text === 'true' ? { value: text, locked: false } : null;
    case 'bool': {
      const [value, lock, ...rest] = text.split('|');
      const ok = (value === 'true' || value === 'false') && rest.length === 0;
      return ok && (lock === undefined || lock === 'locked')
        ? { value, locked: lock === 'locked' }
        : null;
    }
    case 'enum': {
      const items = text.split(',');
      if (!items.every((i) => options.includes(i))) return null;
      if (items.length === 1) return { value: items[0], locked: true };
      // A partial or reordered-with-duplicates list is a choice the
      // control cannot express.
      return items.length === options.length && new Set(items).size === items.length
        ? { value: items[0], locked: false }
        : null;
    }
    case 'range': {
      const m = RANGE.exec(text);
      if (!m) return null;
      const [, v, min, max] = m;
      const locked = min !== undefined && min === max;
      // A value differing from a degenerate span (`30,60-60`) has no reading.
      if (locked && v !== undefined && v !== min) return null;
      return { value: v ?? (locked ? min : ''), locked, min, max };
    }
  }
}

export function formatSetting(kind: SettingKind, v: SettingValue, options: string[] = []): string {
  if (v.value === '' && !(kind === 'range' && v.min && v.max && !v.locked)) return '';
  switch (kind) {
    case 'bool':
      return v.value + (v.locked ? '|locked' : '');
    case 'enum':
      return v.locked ? v.value : [v.value, ...options.filter((o) => o !== v.value)].join(',');
    case 'range': {
      if (v.locked) return `${v.value}-${v.value}`;
      return [v.value, v.min && v.max ? `${v.min}-${v.max}` : ''].filter(Boolean).join(',');
    }
    default:
      return v.value;
  }
}
