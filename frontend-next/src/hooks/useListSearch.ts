import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/** The search of a list, found again on coming back to it. Kept with what was
 * read, which goes with the account. */
export function useListSearch(list: string) {
  const queryClient = useQueryClient();
  const queryKey = ['list-search', list];
  const [search, setSearch] = useState(() => queryClient.getQueryData<string>(queryKey) ?? '');
  return [
    search,
    (value: string) => {
      setSearch(value);
      queryClient.setQueryDefaults(queryKey, { gcTime: Infinity });
      queryClient.setQueryData(queryKey, value);
    },
  ] as const;
}
