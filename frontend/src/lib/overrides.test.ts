import { describe, expect, it } from 'vitest';
import { canOverrideField, overrideRights } from './overrides';

// The template ∩ policy gate every override control greys out with —
// it must mirror the webhook: template allows AND policy does not
// restrict away; admins bypass both.
describe('canOverrideField', () => {
  it('requires the template to allow the field', () => {
    expect(canOverrideField('env', { isAdmin: false, templateAllows: [] })).toBe(false);
    expect(canOverrideField('env', { isAdmin: false })).toBe(false);
    expect(canOverrideField('env', { isAdmin: false, templateAllows: ['env'] })).toBe(true);
  });

  it('intersects with the policy allow-list when one is set', () => {
    expect(
      canOverrideField('env', {
        isAdmin: false,
        templateAllows: ['env', 'resources'],
        policyAllows: ['resources'],
      }),
    ).toBe(false);
    expect(
      canOverrideField('resources', {
        isAdmin: false,
        templateAllows: ['env', 'resources'],
        policyAllows: ['resources'],
      }),
    ).toBe(true);
  });

  it('treats an absent policy list as unrestricted', () => {
    expect(
      canOverrideField('nodeSelector', { isAdmin: false, templateAllows: ['nodeSelector'] }),
    ).toBe(true);
  });

  it('lets admins bypass both gates', () => {
    expect(canOverrideField('tolerations', { isAdmin: true })).toBe(true);
    expect(canOverrideField('tolerations', { isAdmin: true, policyAllows: [] })).toBe(true);
  });
});

// One reading of who may override what, as the webhook judges it.
describe('overrideRights', () => {
  const template = { allowedOverrides: ['env'], overridesOwner: 'marc' };
  const can = (user: Parameters<typeof overrideRights>[0], policyAllows?: string[]) =>
    ['env', 'schedule'].filter(overrideRights(user, template, policyAllows).can);

  it('gives a user what the template and the policy both open', () => {
    const zoe = { role: 'user', username: 'zoe' } as const;
    expect(can(zoe)).toEqual(['env']);
    expect(can(zoe, ['schedule'])).toEqual([]);
    expect(can(zoe, ['env', 'schedule'])).toEqual(['env']);
  });

  it('lets the owner of the template skip its list, not the one of the policy', () => {
    const marc = { role: 'user', username: 'marc' } as const;
    expect(can(marc)).toEqual(['env', 'schedule']);
    expect(can(marc, ['schedule'])).toEqual(['schedule']);
    expect(can(marc, [])).toEqual([]);
  });

  it('gives an admin everything', () => {
    expect(can({ role: 'admin', username: 'root' }, [])).toEqual(['env', 'schedule']);
  });

  it('gives nothing while the template is unknown, to an owner of none', () => {
    expect(overrideRights({ role: 'user', username: '' }, undefined, undefined).can('env')).toBe(
      false,
    );
    expect(overrideRights(null, { overridesOwner: '' }, undefined).can('env')).toBe(false);
  });
});
