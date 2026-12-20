-- Last heartbeat from wwt while a kasmvnc desktop stream is live, on any
-- replica. The session sweeper ends an open session whose heartbeat is
-- older than the reconnect grace (shared/kasmvncsidecar.ReconnectGrace).
-- NULL (guacd sessions, and kasmvnc ones before their first stream)
-- is never swept on this ground.
ALTER TABLE sessions ADD COLUMN last_seen_at TIMESTAMPTZ;
