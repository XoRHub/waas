import { describe, expect, it } from 'vitest';
import { setHomeVolumeKey } from './homeVolume';

const SIZE = ['volumeClaimTemplate', 'spec', 'resources', 'requests', 'storage'];

describe('setHomeVolumeKey', () => {
  it('creates the path to a key set on an absent block', () => {
    expect(setHomeVolumeKey(undefined, SIZE, '20Gi')).toEqual({
      volumeClaimTemplate: { spec: { resources: { requests: { storage: '20Gi' } } } },
    });
  });

  it('keeps every other key, at every level, and the input untouched', () => {
    const stored = {
      mountPath: '/data',
      volumeClaimTemplate: {
        metadata: { labels: { team: 'blue' } },
        spec: {
          accessModes: ['ReadWriteMany'],
          volumeName: 'pv-42',
          selector: {},
          resources: { requests: { storage: '10Gi' }, limits: { storage: '50Gi' } },
        },
      },
    };
    const snapshot = structuredClone(stored);

    expect(setHomeVolumeKey(stored, SIZE, '20Gi')).toEqual({
      ...snapshot,
      volumeClaimTemplate: {
        ...snapshot.volumeClaimTemplate,
        spec: {
          ...snapshot.volumeClaimTemplate.spec,
          resources: { requests: { storage: '20Gi' }, limits: { storage: '50Gi' } },
        },
      },
    });
    expect(stored).toEqual(snapshot);
  });

  it('an unset key leaves with the containers it empties, never a persisted {}', () => {
    const sized = setHomeVolumeKey(undefined, SIZE, '20Gi');
    expect(setHomeVolumeKey(sized, SIZE, undefined)).toBeUndefined();
    expect(setHomeVolumeKey({ mountPath: '/data' }, ['mountPath'], undefined)).toBeUndefined();
    expect(setHomeVolumeKey(undefined, SIZE, undefined)).toBeUndefined();
  });

  it('an unset key only takes the containers on its own path', () => {
    const stored = {
      volumeClaimTemplate: { spec: { selector: {}, resources: { requests: { storage: '20Gi' } } } },
    };
    expect(setHomeVolumeKey(stored, SIZE, undefined)).toEqual({
      volumeClaimTemplate: { spec: { selector: {} } },
    });
  });
});
