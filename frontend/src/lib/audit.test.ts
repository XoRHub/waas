import { describe, expect, it } from 'vitest';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { AUDIT_GROUPS, detailName, systemActor } from './audit';

const sources = import.meta.glob<string>(
  ['../../../api-server/internal/**/*.go', '!**/*_test.go'],
  { query: '?raw', import: 'default', eager: true },
);

/** The action codes and resource types one Go file records, under any
 * receiver. A call this cannot read fails the test. */
function recorded(path: string, source: string) {
  const calls = [
    ...source.matchAll(
      /\.Record\(ctx,\s*(?:actor|Actor\{[^}]*\}),\s*(?:"([^"]+)"|(\w+)),\s*"([^"]+)"/g,
    ),
  ];
  expect(calls.length, path).toBe(source.split('.Record(ctx,').length - 1);
  return calls.flatMap(([, code, variable, resource]) => {
    if (code) return [{ code, resource: resource! }];
    const given = [...source.matchAll(new RegExp(`\\b${variable} :?= "([^"]+)"`, 'g'))];
    expect(given.length, `${path}: ${variable}`).toBeGreaterThan(0);
    return given.map((match) => ({ code: match[1]!, resource: resource! }));
  });
}

describe('audit labels', () => {
  const calls = Object.entries(sources).flatMap(([path, source]) => recorded(path, source));
  const codes = calls.map((call) => call.code);
  const labelled = AUDIT_GROUPS.flatMap((g) => g.actions);

  it('names every code the api-server records, and no other', () => {
    expect(codes.length).toBeGreaterThan(40);
    expect([...new Set(codes)].sort()).toEqual([...labelled].sort());
  });

  it('names every resource type it records, and no other', () => {
    const types = new Set(calls.map((call) => call.resource));
    expect([...types].sort()).toEqual(Object.keys(en.audit.resource).sort());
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
      const known = labelled.some((action) => systemActor({ actorUsername, action } as never));
      expect(known, actorUsername).toBe(true);
    }
  });
});

it('takes a typed name for the portal only without account nor address, on its own actions', () => {
  const entry = { actorUsername: 'idle-sweeper', action: 'workspace.auto_paused' };
  expect(systemActor(entry as never)).toBe('idleSweeper');
  expect(systemActor({ ...entry, clientIp: '10.0.0.1' } as never)).toBeUndefined();
  expect(systemActor({ ...entry, actorId: 'u1' } as never)).toBeUndefined();
  expect(systemActor({ ...entry, action: 'user.login_failed' } as never)).toBeUndefined();
});

it.each([
  ['workspace.created', 'name=dev-1 resources=cpu=2', 'dev-1'],
  ['session.started', 'workspace=dev-1 protocol=vnc', 'dev-1'],
  ['session.started', 'remoteWorkspace=Build server target=h:22 protocol=ssh', 'Build server'],
  ['session.stream_ended', 'workspace=Build server protocol=ssh', 'Build server'],
  ['session.orphan_ended', 'workspace=Build server kind=remote', 'Build server'],
  ['session.stream_ended', 'workspace="Build \\"2\\" server" protocol=ssh', 'Build "2" server'],
  ['session.orphan_ended', 'workspace="dev-1" kind=workspace', 'dev-1'],
  ['remote_workspace.woke', 'name=Build server mac=aa:bb', 'Build server'],
  ['remote_workspace.woke', 'name="Build \\"2\\" server" mac=aa:bb', 'Build "2" server'],
  ['session.started', 'remoteWorkspace="Build server" target=h:22 protocol=ssh', 'Build server'],
  ['remote_workspace.deleted', 'name="old\\x00name"', '"old\\x00name"'],
  ['remote_workspace.deleted', 'name=Build mac=server', 'Build mac=server'],
  ['remote_workspace.created', 'name=a target=b target=h:22 protocol=ssh', 'a target=b'],
  ['remote_workspace.deleted', 'name=two\nlines', 'two\nlines'],
  ['remote_workspace.created', 'name=a target=b', undefined],
  ['user.created', 'username=Bob Martin groups=dev ops', 'Bob Martin'],
  ['user.created', 'username=a groups=b groups=c', undefined],
  [
    'user.provisioned_oidc',
    'username=Bob Martin link claim x="y" matched no account',
    'Bob Martin',
  ],
  ['user.deleted', 'username=Bob Martin sessions=1 remoteWorkspaces=0', 'Bob Martin'],
  ['user.logged_in', 'provider=oidc', undefined],
])('reads the name in %s from "%s"', (action, detail, name) => {
  const resourceType = action.startsWith('workspace.') ? 'workspace' : 'other';
  expect(detailName({ action, resourceType, detail } as never)).toBe(name);
});
