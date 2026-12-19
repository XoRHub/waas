CREATE TABLE selkies_controller_claims (
    workspace_id TEXT PRIMARY KEY,
    pod_uid TEXT NOT NULL,
    process_id TEXT NOT NULL,
    auth_epoch BIGINT NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('writing', 'active', 'revoking')),
    expires_at_ms BIGINT NOT NULL,
    bootstrap_hash TEXT NOT NULL DEFAULT '',
    bootstrap_used_ms BIGINT,
    bootstrap_expiry_ms BIGINT NOT NULL DEFAULT 0
);
