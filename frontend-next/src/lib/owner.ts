type Owned = { ownerId: string; ownerUsername?: string; ownerDisplayName?: string };

export const ownerLabel = (o: Owned) => o.ownerDisplayName || o.ownerUsername || o.ownerId;

/** Where something gets destroyed: two people can share a display name. */
export const ownerFullLabel = (o: Owned) =>
  o.ownerDisplayName && o.ownerUsername && o.ownerDisplayName !== o.ownerUsername
    ? `${o.ownerDisplayName} (${o.ownerUsername})`
    : ownerLabel(o);
