import { describe, expect, it } from 'vitest';
import { buildCreateInput } from './buildCreateInput';

const build = (rights: string[], keepTemplateSizing = false) =>
  buildCreateInput({
    templateRef: 'xfce',
    displayName: '',
    homeVolumeName: '',
    paused: false,
    protocols: [{ name: 'vnc', port: 5901 }],
    meta: undefined,
    defaultProtocol: 'vnc',
    effectiveProtocol: 'vnc',
    protoParamsByProto: { vnc: { 'color-depth': '16', cursor: 'local' } },
    settingsDraft: {},
    envRows: [],
    schedule: { timezone: 'UTC' },
    labels: { team: 'blue' },
    annotations: { note: 'x' },
    cpu: 1000,
    memory: 1024 ** 3,
    keepTemplateSizing,
    canOverride: (field) => rights.includes(field),
    paramsAllowList: () => ['color-depth'],
    settingsAllowList: () => [],
  });

describe('buildCreateInput', () => {
  it('leaves out the schedule and the metadata without their rights', () => {
    expect(build([]).input.overrides).toBeUndefined();
  });

  it('sends each only with its own right', () => {
    expect(build(['schedule']).input.overrides).toEqual({ schedule: { timezone: 'UTC' } });
    expect(build(['metadata']).input.overrides).toEqual({
      labels: { team: 'blue' },
      annotations: { note: 'x' },
    });
  });

  it('sends the sizing with the right, unless the template sizing is kept', () => {
    expect(build(['resources']).input.resources).toEqual({ cpu: '1', memory: '1Gi' });
    expect(build(['resources'], true).input.resources).toBeUndefined();
  });

  it('keeps only the allowed connection params', () => {
    expect(build([]).cleanedByProto).toEqual({ vnc: { 'color-depth': '16' } });
  });
});
