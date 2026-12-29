import { describe, expect, it } from 'vitest';
import { profileWithParams, remoteParamsInput } from './sessionParams';
import type { RemoteWorkspace } from '@/types';

describe('remoteParamsInput', () => {
  it('writes the params of the live endpoint only, and none when empty', () => {
    const input = remoteParamsInput(
      { name: 'box', hostname: 'h' } as RemoteWorkspace,
      [
        { name: 'vnc', params: { a: '1' } },
        { name: 'rdp', params: { b: '2' } },
      ],
      'vnc',
      {},
    );
    expect(input.protocols?.map((p) => p.params)).toEqual([undefined, { b: '2' }]);
  });
});

describe('profileWithParams', () => {
  it('files the old params under the preferred protocol and names the live one', () => {
    expect(profileWithParams({ params: { a: '1' } }, 'rdp', 'vnc', { b: '2' })).toEqual({
      protocol: 'rdp',
      params: { b: '2' },
      paramsByProtocol: { vnc: { a: '1' }, rdp: { b: '2' } },
    });
  });
});
