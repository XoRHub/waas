import { describe, expect, it } from 'vitest';
import { overrideDraft } from '@/lib/overrideDraft';
import { buildCreateInput } from './buildCreateInput';

const build = (rights: string[], keepTemplateSizing = false, env: { name: string }[] = []) =>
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
    draft: overrideDraft({
      env,
      schedule: { timezone: 'UTC' },
      labels: { team: 'blue' },
      annotations: { note: 'x' },
    }),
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

  // Entered while the right was held, and lost since.
  it('leaves out the environment without its right', () => {
    const env = [{ name: 'A', value: '1' }];
    expect(build([], false, env).input.overrides).toBeUndefined();
    expect(build(['env'], false, env).input.overrides).toEqual({ env });
  });

  it('sends the sizing with the right, unless the template sizing is kept', () => {
    expect(build(['resources']).input.resources).toEqual({ cpu: '1', memory: '1Gi' });
    expect(build(['resources'], true).input.resources).toBeUndefined();
  });

  it('keeps only the allowed connection params', () => {
    expect(build([]).cleanedByProto).toEqual({ vnc: { 'color-depth': '16' } });
  });
});
