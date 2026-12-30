-- Instance appearance. branding_settings holds at most one row: the
-- settings document as JSON. Uploaded images live apart so that reading
-- the settings never loads them.
CREATE TABLE branding_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    settings TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE branding_images (
    slot TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    data BYTEA NOT NULL,
    etag TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
