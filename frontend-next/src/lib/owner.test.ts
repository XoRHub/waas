import { describe, expect, it } from 'vitest';
import { ownerFullLabel } from './owner';

describe('ownerFullLabel', () => {
  it('leads with the username, whatever the display name claims', () => {
    const owner = { ownerId: 'u1', ownerUsername: 'mallory' };
    expect(ownerFullLabel({ ...owner, ownerDisplayName: 'Alice Martin (alice)' })).toBe(
      'mallory (Alice Martin (alice))',
    );
  });
});
