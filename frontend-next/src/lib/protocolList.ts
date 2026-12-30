// Edits on a protocol list: a non-empty list keeps exactly one default.
type Entry = { name: string; default?: boolean };

export function addProtocolEntry<T extends Entry>(list: T[], entry: T): T[] {
  return [...list, { ...entry, default: list.length === 0 }];
}

export function removeProtocolEntry<T extends Entry>(list: T[], name: string): T[] {
  const next = list.filter((p) => p.name !== name);
  if (next.length > 0 && !next.some((p) => p.default)) next[0] = { ...next[0], default: true };
  return next;
}

export function makeDefaultProtocol<T extends Entry>(list: T[], name: string): T[] {
  return list.map((p) => ({ ...p, default: p.name === name }));
}
