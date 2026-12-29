import { describe, expect, it } from 'vitest';
import { protocolMeta } from '@/test/protocolMeta';
import { archPatch, protocolFill, relevantHints, workloadMapping } from './prefill';

const names = (hints: { name: string }[]) => hints.map((h) => h.name);

describe('relevantHints', () => {
  const hints = [
    { name: 'A', protocols: ['vnc'], requires: ['B', 'MISSING'] },
    { name: 'B', protocols: ['rdp'], requires: ['C'] },
    { name: 'C', protocols: ['rdp'], requires: ['A'] },
    { name: 'D', protocols: ['rdp'] },
    { name: 'E' },
  ];

  it('closes over requires, transitively and through cycles, once each', () => {
    expect(names(relevantHints(hints, ['vnc']))).toEqual(['A', 'E', 'B', 'C']);
  });

  it('keeps every hint without a target protocol', () => {
    expect(names(relevantHints(hints, []))).toEqual(['A', 'B', 'C', 'D', 'E']);
  });
});

describe('protocolFill', () => {
  it('keeps the shareable protocols of a mixed list, the first one default', () => {
    expect(protocolFill(['kasmvnc', 'vnc', 'rdp'], ['vnc', 'kasmvnc'], protocolMeta)).toEqual([
      { name: 'vnc', port: 5901, default: true },
    ]);
  });

  it('adds nothing without the registry', () => {
    expect(protocolFill(['vnc'], ['vnc'], undefined)).toBeUndefined();
  });
});

describe('workload prefills', () => {
  it('never rewrites a text that is not a mapping', () => {
    expect(workloadMapping('- a')).toBeUndefined();
    expect(workloadMapping('a: [')).toBeUndefined();
    expect(archPatch('- a', ['amd64'])).toBeUndefined();
  });

  it('empties the text when the stale arch label was all it held', () => {
    expect(archPatch('nodeSelector:\n  kubernetes.io/arch: amd64\n', [])).toBe('');
  });
});
