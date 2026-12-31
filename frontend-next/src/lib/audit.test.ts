import { describe, expect, it } from 'vitest';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { AUDIT_GROUPS, detailName, systemActor } from './audit';

const sources = import.meta.glob<string>(
  ['../../../api-server/internal/**/*.go', '!**/*_test.go'],
  { query: '?raw', import: 'default', eager: true },
);

/** The codes one Go file records. A call this cannot read fails the test. */
function recorded(path: string, source: string): string[] {
  const calls = [
    ...source.matchAll(/audit\.Record\(ctx,\s*(?:actor|Actor\{[^}]*\}),\s*(?:"([^"]+)"|(\w+))/g),
  ];
  expect(calls.length, path).toBe(source.split('audit.Record(').length - 1);
  return calls.flatMap(([, code, variable]) => {
    if (code) return [code];
    const given = [...source.matchAll(new RegExp(`\\b${variable} :?= "([^"]+)"`, 'g'))];
    expect(given.length, `${path}: ${variable}`).toBeGreaterThan(0);
    return given.map((match) => match[1]!);
  });
}

describe('audit labels', () => {
  const codes = Object.entries(sources).flatMap(([path, source]) => recorded(path, source));
  const labelled = AUDIT_GROUPS.flatMap((g) => g.actions);

  it('names every code the api-server records, and no other', () => {
    expect(codes.length).toBeGreaterThan(40);
    expect([...new Set(codes)].sort()).toEqual([...labelled].sort());
  });

  it('has the same ones in both languages', () => {
    const keys = (tree: object): string[] =>
      Object.entries(tree).flatMap(([key, value]) =>
        typeof value === 'string' ? [key] : keys(value as object).map((sub) => `${key}.${sub}`),
      );
    expect(keys(fr.audit)).toEqual(keys(en.audit));
  });

  it('knows every name the api-server signs as itself', () => {
    const names = Object.values(sources).flatMap((source) =>
      [...source.matchAll(/Actor\{Username: "([^"]+)"\}/g)].map((match) => match[1]!),
    );
    expect(names.length).toBeGreaterThan(0);
    for (const actorUsername of names) {
      expect(systemActor({ actorUsername } as never), actorUsername).toBeDefined();
    }
  });
});

it('takes a typed name for the portal only without account nor address', () => {
  const entry = { actorUsername: 'idle-sweeper' };
  expect(systemActor(entry as never)).toBe('idleSweeper');
  expect(systemActor({ ...entry, clientIp: '10.0.0.1' } as never)).toBeUndefined();
  expect(systemActor({ ...entry, actorId: 'u1' } as never)).toBeUndefined();
});

it.each([
  ['workspace', 'name=dev-1 env=A securityContext', 'dev-1'],
  ['session', 'workspace=dev-1 protocol=vnc', 'dev-1'],
  ['session', 'remoteWorkspace=Build server target=h:22 protocol=ssh', 'Build server'],
  ['remote_workspace', 'name=Build server mac=aa:bb', 'Build server'],
  ['remote_workspace', 'name=Build server', 'Build server'],
  ['user', 'username=bob sessions=1 remoteWorkspaces=0', 'bob'],
  ['user', 'provider=oidc', undefined],
])('reads the name of a %s from "%s"', (resourceType, detail, name) => {
  expect(detailName({ resourceType, detail } as never)).toBe(name);
});
