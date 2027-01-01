import { fold } from './fuzzy';

/** A DNS-1123 label out of a display name, empty when nothing of it fits. */
export const slugify = (text: string) =>
  fold(text)
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 63)
    .replace(/-$/, '');

// DNS-1123 label. `-` is escaped: HTML `pattern` compiles with the `v` flag,
// where an unescaped `-` in a class is invalid and the check is silently skipped.
export const K8S_NAME_PATTERN = '[a-z0-9]([\\-a-z0-9]*[a-z0-9])?';
