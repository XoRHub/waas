import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { validateClaimSpec, HOME_MOUNT_PATH_PATTERN } from './validate';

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

  it('names a resource other than storage', () => {
    for (const list of ['requests', 'limits']) {
      const message = validateClaimSpec({ resources: { [list]: { torage: '10Gi' } } })[0]?.message;
      expect(message).toContain(`resources.${list}`);
      expect(message).toContain('torage');
    }
  });

  it('reports a non-mapping resource list once', () => {
    for (const list of ['requests', 'limits']) {
      for (const value of ['10Gi', ['10Gi']]) {
        expect(validateClaimSpec({ resources: { [list]: value } })).toEqual([
          {
            line: 0,
            message: i18n.t('admin.templatesPage.homeClaimSpecFieldMustBeMapping', {
              field: `resources.${list}`,
            }),
          },
        ]);
      }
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

describe('HOME_MOUNT_PATH_PATTERN', () => {
  // HTML `pattern` is compiled with the `v` flag, like the browser does.
  const re = new RegExp('^(?:' + HOME_MOUNT_PATH_PATTERN + ')$', 'v');
  it.each(['/ab', '/data', '//a'])('accepts %s', (p) => {
    expect(re.test(p)).toBe(true);
  });
  it.each(['/', '/a', '/data/', 'data'])('rejects %s', (p) => {
    expect(re.test(p)).toBe(false);
  });
});
