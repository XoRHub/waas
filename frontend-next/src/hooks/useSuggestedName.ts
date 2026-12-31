import { useState } from 'react';
import { slugify } from '@/lib/k8sName';

type Named = { name?: string; displayName?: string };

/**
 * On creation, the identifier follows the display name, until the admin
 * types one. Returns the edit to apply for the one made.
 */
export function useSuggestedName(input: Required<Named>, isNew: boolean) {
  const [typed, setTyped] = useState(false);
  return <T extends Named>(patch: T): T => {
    if (patch.name !== undefined) setTyped(true);
    // A name that is not the suggestion was written elsewhere (the YAML).
    else if (
      isNew &&
      !typed &&
      patch.displayName !== undefined &&
      input.name === slugify(input.displayName)
    )
      return { ...patch, name: slugify(patch.displayName) };
    return patch;
  };
}
