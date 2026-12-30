import type { TemplateInput } from '@/hooks/useApi';
import { setIn, type Tree } from './tree';

/**
 * The template's homeVolume with one nested key set, or removed when the
 * value is undefined (see setIn for what an edit keeps and drops: the
 * block holds claim fields the form has no control for, like accessModes,
 * volumeName or selector).
 */
export function setHomeVolumeKey(
  homeVolume: TemplateInput['homeVolume'],
  path: string[],
  value: unknown,
): TemplateInput['homeVolume'] {
  return setIn(homeVolume as Tree | undefined, path, value);
}
