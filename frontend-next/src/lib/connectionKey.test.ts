import { expect, it } from 'vitest';
import { connectionKey } from './connectionKey';

const params = { 'enable-audio': 'true' };

it('changes with anything a workspace entry holds, paramsByProtocol included', () => {
  const base = connectionKey({ params }, 'workspace');

  expect(connectionKey({ params }, 'workspace')).toBe(base);
  expect(connectionKey({ params, paramsByProtocol: { vnc: params } }, 'workspace')).not.toBe(base);
  expect(connectionKey({ params, protocol: 'rdp' }, 'workspace')).not.toBe(base);
  expect(connectionKey({ params: {} }, 'workspace')).not.toBe(base);
});

it('follows only the protocol choice of a remote machine', () => {
  const base = connectionKey({ protocol: 'rdp' }, 'remote');

  expect(
    connectionKey({ protocol: 'rdp', params, paramsByProtocol: { rdp: params } }, 'remote'),
  ).toBe(base);
  expect(connectionKey({ protocol: 'vnc' }, 'remote')).not.toBe(base);
  expect(connectionKey({ params }, 'remote')).toBe(connectionKey(undefined, 'remote'));
});

it('follows the explicit connection alone when one is given', () => {
  const connection = { protocol: 'ssh' };

  expect(connectionKey({ protocol: 'rdp', params }, 'workspace', connection)).toBe(
    connectionKey(undefined, 'workspace', connection),
  );
});
