import type { QueryClient } from '@tanstack/react-query';

// What a page remembers of how it was left, for the way back to it. Held with
// what was read, which goes with the account.

const keyOf = (name: string) => ['kept', name];

export const kept = <T>(client: QueryClient, name: string) => client.getQueryData<T>(keyOf(name));

export function keep(client: QueryClient, name: string, value: unknown) {
  client.setQueryDefaults(keyOf(name), { gcTime: Infinity });
  client.setQueryData(keyOf(name), value);
}
