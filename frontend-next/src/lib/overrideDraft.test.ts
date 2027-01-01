import { describe, expect, it } from 'vitest';
import { changedOverrides, overrideDraft, overrideValues, setOverrides } from './overrideDraft';

const all = () => true;
const stored = {
  env: [{ name: 'A', value: '1' }],
  nodeSelector: { zone: 'a' },
  tolerations: [{ key: 'gpu', effect: 'NoSchedule' }],
  labels: { team: 'blue' },
  annotations: { note: 'x' },
  schedule: { timezone: 'UTC' },
};

describe('overrideValues', () => {
  it('gives back what a draft was made from', () => {
    expect(overrideValues(overrideDraft(stored), all)).toEqual(stored);
  });

  it('leaves out the fields of a right not held', () => {
    const can = (field: string) => field === 'metadata' || field === 'tolerations';
    expect(overrideValues(overrideDraft(stored), can)).toEqual({
      tolerations: stored.tolerations,
      labels: stored.labels,
      annotations: stored.annotations,
    });
  });
});

describe('setOverrides', () => {
  it('keeps nothing of an empty draft: no empty schedule, no empty list', () => {
    expect(setOverrides(overrideValues(overrideDraft(), all))).toEqual({});
  });

  it('keeps what holds something', () => {
    const draft = { ...overrideDraft(), labels: { team: 'blue' } };
    expect(setOverrides(overrideValues(draft, all))).toEqual({ labels: { team: 'blue' } });
  });
});

describe('changedOverrides', () => {
  const values = (change: object) => overrideValues({ ...overrideDraft(stored), ...change }, all);

  it('is empty while nothing differs, an operator spelled out or not', () => {
    const spelled = [{ ...stored.tolerations[0], operator: 'Equal' }];
    expect(changedOverrides(values({ tolerations: spelled }), stored)).toEqual({});
  });

  it('holds the changed fields alone, and an emptied one as empty', () => {
    expect(changedOverrides(values({ schedule: undefined, labels: {} }), stored)).toEqual({
      schedule: {},
      labels: {},
    });
  });
});
