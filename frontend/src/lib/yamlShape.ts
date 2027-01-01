import i18n from '@/i18n';
import type { YamlIssue } from '@/components/YamlEditor';

// An object typed whole as YAML is the payload its form saves, read back in
// the browser. The server drops a key it does not know without a word: the
// check below keeps a typo from being saved as "nothing".

/** A scalar (`!`: must be there, a text not empty), anything, a list, or the
 * keys of a mapping (`$map`: what its other keys hold, none without it). */
export type Shape =
  | 'string'
  | 'string!'
  | 'number'
  | 'number!'
  | 'boolean'
  | 'any'
  | readonly [Shape]
  | { readonly [key: string]: Shape };
export type Keys = { readonly [key: string]: Shape };

const say = (key: string, params: Record<string, string>): YamlIssue => ({
  line: 0,
  message: i18n.t(`admin.editor.${key}`, params),
});
/** A key that must be there is not, where the shape cannot say so. */
export const requiredIssue = (field: string) => say('required', { field });
const wrong = (field: string, type: string) =>
  say('wrongType', { field, type: i18n.t(`admin.editor.types.${type}`) });
export const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const at = (field: string, key: string) => (field ? `${field}.${key}` : key);
/** What a key of a mapping holds: undefined for one it does not know. */
const shapeOf = (keys: Keys, key: string): Shape | undefined =>
  key !== '$map' && Object.hasOwn(keys, key) ? keys[key] : keys.$map;

// An empty value (`key:`) reads as the key left out; an empty list item has
// no such reading, it would be sent as null.
function check(value: unknown, shape: Shape, field: string): YamlIssue[] {
  if (value == null || shape === 'any') return [];
  if (typeof shape === 'string') {
    const type = shape.replace('!', '');
    if (typeof value !== type || (type === 'number' && !Number.isFinite(value))) {
      return [wrong(field, type)];
    }
    return shape === 'string!' && value === '' ? [say('required', { field })] : [];
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return [wrong(field, 'list')];
    return value.flatMap((item: unknown, i) =>
      item == null
        ? [say('emptyItem', { field: `${field}[${i}]` })]
        : check(item, (shape as readonly [Shape])[0], `${field}[${i}]`),
    );
  }
  if (!isMapping(value)) return [wrong(field, 'mapping')];
  const keys = shape as Keys;
  return [
    ...Object.entries(keys)
      .filter(([key, s]) => typeof s === 'string' && s.endsWith('!') && value[key] == null)
      .map(([key]) => say('required', { field: at(field, key) })),
    ...Object.entries(value).flatMap(([key, v]) => {
      const s = shapeOf(keys, key);
      return s ? check(v, s, at(field, key)) : [say('unknownKey', { field: at(field, key) })];
    }),
  ];
}

/** A checked value without its keys left empty, as far as the shape goes:
 * sent as null, they would say something else than the form shows. */
export function prune(value: unknown, shape: Shape | undefined): unknown {
  if (shape === undefined || typeof shape === 'string') return value;
  if (Array.isArray(shape)) {
    return (value as unknown[]).map((item) => prune(item, (shape as readonly [Shape])[0]));
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v != null)
      .map(([key, v]) => [key, prune(v, shapeOf(shape as Keys, key))]),
  );
}

// `<<` merges nothing here: it would be saved as a key of that name.
const merges = (value: unknown, field: string): YamlIssue[] =>
  Array.isArray(value)
    ? value.flatMap((item, i) => merges(item, `${field}[${i}]`))
    : isMapping(value)
      ? Object.entries(value).flatMap(([key, v]) =>
          key === '<<' ? [say('mergeKey', { field: at(field, key) })] : merges(v, at(field, key)),
        )
      : [];

/** What keeps a mapping from being the object of these keys: a key the form
 * would not know, a value of another type, an empty list item. */
export const shapeIssues = (value: Record<string, unknown>, keys: Keys): YamlIssue[] => [
  ...merges(value, ''),
  ...check(value, keys, ''),
];

/** An issue as one line, with where it is when the text says so. */
export const issueLine = (issue?: YamlIssue) =>
  i18n.t('admin.editor.fix', {
    issue: issue ? `${issue.line > 0 ? `L${issue.line}: ` : ''}${issue.message}` : '',
  });

/**
 * An object without what says nothing: here an empty text, list or mapping
 * is the key left out, for the server too. The fields of a form and the
 * keys of the scaffold are left empty that way.
 */
export function clean<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clean) as T;
  if (!isMapping(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, v]) => [key, clean(v)] as const)
      .filter(
        ([, v]) =>
          v != null &&
          v !== '' &&
          !(Array.isArray(v) && v.length === 0) &&
          !(isMapping(v) && Object.keys(v).length === 0),
      ),
  ) as T;
}

/** The keys of the server's scaffold, without its examples. `bare`: nor its
 * numbers and booleans, where one left out says something else. */
export const blank = (value: unknown, bare = false): unknown =>
  Array.isArray(value)
    ? []
    : isMapping(value)
      ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, blank(v, bare)]))
      : typeof value === 'string'
        ? ''
        : bare
          ? null
          : value;

/** `over` with the keys of `base` it leaves out: an object shown on the
 * scaffold shows every field. Lists and scalars are `over`'s, whole. */
export function deepMerge(base: unknown, over: unknown): unknown {
  if (!isMapping(base) || !isMapping(over)) return over === undefined ? base : over;
  const out: Record<string, unknown> = { ...base };
  for (const [key, v] of Object.entries(over)) {
    out[key] = key in base ? deepMerge(base[key], v) : v;
  }
  return out;
}

/** What an object says, whatever the order of its keys. */
export const said = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) =>
    isMapping(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v,
  );
