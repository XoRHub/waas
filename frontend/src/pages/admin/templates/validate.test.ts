import { describe, expect, it } from 'vitest';
import { validateClaimSpec } from './validate';

describe('validateClaimSpec', () => {
  it('accepts an empty or well-shaped spec', () => {
    for (const spec of [
      null,
      {},
      { resources: null, storageClassName: null },
      { resources: { requests: null } },
      { resources: { requests: { storage: '10Gi' } }, storageClassName: 'fast', selector: {} },
    ]) {
      expect(validateClaimSpec(spec)).toEqual([]);
    }
  });

  it('names the field of a wrong shape', () => {
    for (const [spec, field] of [
      [{ resources: '10Gi' }, 'resources'],
      [{ resources: { requests: [] } }, 'resources.requests'],
      [{ resources: { requests: { storage: {} } } }, 'resources.requests.storage'],
      [{ storageClassName: ['fast'] }, 'storageClassName'],
    ] as const) {
      expect(validateClaimSpec(spec)[0]?.message).toContain(field);
    }
  });
});
