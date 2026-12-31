type Owned = { ownerId: string; ownerUsername?: string; ownerDisplayName?: string };

export const ownerLabel = (o: Owned) => o.ownerDisplayName || o.ownerUsername || o.ownerId;

/** Where something gets destroyed: the username leads, a display name is user-chosen. */
export const ownerFullLabel = (o: Owned) =>
  o.ownerDisplayName && o.ownerUsername && o.ownerDisplayName !== o.ownerUsername
    ? `${o.ownerUsername} (${o.ownerDisplayName})`
    : ownerLabel(o);
