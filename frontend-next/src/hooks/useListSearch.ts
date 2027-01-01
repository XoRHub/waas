import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { keep, kept } from '@/lib/kept';

/** The search of a list, found again on coming back to it. */
export function useListSearch(list: string) {
  const queryClient = useQueryClient();
  const name = `search ${list}`;
  const [search, setSearch] = useState(() => kept<string>(queryClient, name) ?? '');
  return [
    search,
    (value: string) => {
      setSearch(value);
      keep(queryClient, name, value);
    },
  ] as const;
}
