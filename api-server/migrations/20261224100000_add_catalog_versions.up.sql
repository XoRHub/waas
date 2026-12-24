-- A catalog entry can publish several versions of one image
-- (`versions[]` in the manifest): the sync worker writes one row per
-- version, and these columns carry what differs between them — release
-- channel (stable/edge), the raw `waas` compatibility range, the
-- deprecation flag, the release date — plus default_image, the group
-- identity: the entry's default image reference, written on EVERY row
-- of that entry (the default row is the one whose image equals it).
-- Display hints for the pickers only, never read by enforcement or the
-- operator. NULL = unknown / not part of a versions group (every row
-- synced before this migration, and every entry published without
-- `versions`): default_image NULL is what tells the UI not to group the
-- row. Only deprecated is always written by a sync (false outside a
-- group); its NULLs are pre-migration rows.
ALTER TABLE catalog_entries ADD COLUMN channel TEXT;
ALTER TABLE catalog_entries ADD COLUMN waas_range TEXT;
ALTER TABLE catalog_entries ADD COLUMN deprecated BOOLEAN;
ALTER TABLE catalog_entries ADD COLUMN released_at TEXT;
ALTER TABLE catalog_entries ADD COLUMN default_image TEXT;
