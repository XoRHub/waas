package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/xorhub/waas/api-server/internal/database"
)

// SelkiesClaims fences complete upstream token-table writes using the existing
// platform database. One row per workspace is a durable exclusive claim, not a
// lease: a timeout is not proof that the upstream request stopped running.
type SelkiesClaims struct {
	db *database.DB
}

type SelkiesClaim struct {
	WorkspaceID, PodUID, ProcessID, SessionID string
	AuthEpoch                                 int64
	ExpiresAt                                 time.Time
}

func NewSelkiesClaims(db *database.DB) *SelkiesClaims {
	return &SelkiesClaims{db: db}
}

func (c SelkiesClaim) valid() bool {
	return c.WorkspaceID != "" && c.PodUID != "" && c.ProcessID != "" && c.SessionID != "" && !c.ExpiresAt.IsZero()
}

// Claim reserves the only controller slot. The caller must not send a table
// update until the reservation has been committed and the exact Pod UID is
// authenticated independently of the workspace Service.
func (r *SelkiesClaims) Claim(ctx context.Context, c SelkiesClaim, now time.Time) (bool, error) {
	if !c.valid() || !now.Before(c.ExpiresAt) {
		return false, fmt.Errorf("invalid Selkies controller claim")
	}
	return r.change(ctx, `INSERT INTO selkies_controller_claims
		(workspace_id,pod_uid,process_id,session_id,auth_epoch,state,expires_at_ms) VALUES (?,?,?,?,?,'writing',?)
		ON CONFLICT DO NOTHING`, c.WorkspaceID, c.PodUID, c.ProcessID, c.SessionID, c.AuthEpoch, c.ExpiresAt.UnixMilli())
}

// Activate is called only after confirmed upstream registration. A failed
// write must leave the reservation intact until the generation is retired.
func (r *SelkiesClaims) Activate(ctx context.Context, c SelkiesClaim, now time.Time) (bool, error) {
	return r.change(ctx, `UPDATE selkies_controller_claims SET state='active'
		WHERE workspace_id=? AND pod_uid=? AND process_id=? AND session_id=? AND state='writing' AND expires_at_ms>?`,
		c.WorkspaceID, c.PodUID, c.ProcessID, c.SessionID, now.UnixMilli())
}

func (r *SelkiesClaims) Active(ctx context.Context, c SelkiesClaim, now time.Time) (bool, error) {
	var present int
	err := r.db.QueryRowContext(ctx, r.db.Rebind(`SELECT 1 FROM selkies_controller_claims
		WHERE workspace_id=? AND pod_uid=? AND process_id=? AND session_id=? AND state='active' AND expires_at_ms>?`),
		c.WorkspaceID, c.PodUID, c.ProcessID, c.SessionID, now.UnixMilli()).Scan(&present)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return present == 1, err
}

// BeginRevocation makes Active false before a single writer is permitted to
// send the empty table. An unconfirmed revoke also fences the generation.
func (r *SelkiesClaims) BeginRevocation(ctx context.Context, c SelkiesClaim) (bool, error) {
	return r.change(ctx, `UPDATE selkies_controller_claims SET state='revoking'
		WHERE workspace_id=? AND pod_uid=? AND process_id=? AND session_id=? AND state='active'`,
		c.WorkspaceID, c.PodUID, c.ProcessID, c.SessionID)
}

// CompleteRevocation permits a new controller only after the old streamer's
// empty table was confirmed. On a timeout, do not call this method.
func (r *SelkiesClaims) CompleteRevocation(ctx context.Context, c SelkiesClaim) (bool, error) {
	return r.change(ctx, `DELETE FROM selkies_controller_claims
		WHERE workspace_id=? AND pod_uid=? AND process_id=? AND session_id=? AND state='revoking'`,
		c.WorkspaceID, c.PodUID, c.ProcessID, c.SessionID)
}

// ForgetGonePod is valid only after the caller has verified from Kubernetes
// that this exact generation is gone. It is not a timeout or retry mechanism.
func (r *SelkiesClaims) ForgetGonePod(ctx context.Context, workspaceID, gonePodUID string) (bool, error) {
	if workspaceID == "" || gonePodUID == "" {
		return false, fmt.Errorf("verified workspace and deleted pod are required")
	}
	return r.change(ctx, `DELETE FROM selkies_controller_claims WHERE workspace_id=? AND pod_uid=?`,
		workspaceID, gonePodUID)
}

// SaveBootstrap binds a short-lived hashed one-time grant to an already
// registered controller. Never rotate it while the same claim is live.
func (r *SelkiesClaims) SaveBootstrap(ctx context.Context, c SelkiesClaim, digest string, now, expires time.Time) (bool, error) {
	if len(digest) != 64 || !now.Before(expires) || expires.After(now.Add(time.Minute)) {
		return false, fmt.Errorf("invalid Selkies bootstrap binding")
	}
	return r.change(ctx, `UPDATE selkies_controller_claims
		SET bootstrap_hash=?,bootstrap_expiry_ms=?
		WHERE workspace_id=? AND pod_uid=? AND process_id=? AND session_id=? AND state='active'
		AND bootstrap_hash='' AND expires_at_ms>=?`, digest, expires.UnixMilli(),
		c.WorkspaceID, c.PodUID, c.ProcessID, c.SessionID, expires.UnixMilli())
}

// ConsumeBootstrap is an atomic, cross-replica replay gate. The caller still
// verifies the host, applies authentication and derives short-lived credentials.
func (r *SelkiesClaims) ConsumeBootstrap(ctx context.Context, c SelkiesClaim, digest string, now time.Time) (bool, error) {
	if len(digest) != 64 {
		return false, fmt.Errorf("invalid Selkies bootstrap digest")
	}
	ms := now.UnixMilli()
	return r.change(ctx, `UPDATE selkies_controller_claims SET bootstrap_used_ms=?
		WHERE workspace_id=? AND pod_uid=? AND process_id=? AND session_id=? AND state='active'
		AND bootstrap_hash=? AND bootstrap_used_ms IS NULL AND expires_at_ms>? AND bootstrap_expiry_ms>?`,
		ms, c.WorkspaceID, c.PodUID, c.ProcessID, c.SessionID, digest, ms, ms)
}

// ForWorkspace returns the current fencing row, independent of session expiry.
func (r *SelkiesClaims) ForWorkspace(ctx context.Context, workspaceID string) (SelkiesClaim, bool, error) {
	var c SelkiesClaim
	var ms int64
	err := r.db.QueryRowContext(ctx, r.db.Rebind(`SELECT workspace_id,pod_uid,process_id,session_id,auth_epoch,expires_at_ms FROM selkies_controller_claims WHERE workspace_id=?`), workspaceID).
		Scan(&c.WorkspaceID, &c.PodUID, &c.ProcessID, &c.SessionID, &c.AuthEpoch, &ms)
	if errors.Is(err, sql.ErrNoRows) {
		return c, false, nil
	}
	c.ExpiresAt = time.UnixMilli(ms)
	return c, err == nil, err
}

func (r *SelkiesClaims) change(ctx context.Context, query string, args ...any) (bool, error) {
	result, err := r.db.ExecContext(ctx, r.db.Rebind(query), args...)
	if err != nil {
		return false, err
	}
	rows, err := result.RowsAffected()
	return rows == 1, err
}

// ActiveClaims lists only committed controllers. Never sweep a pending or
// ambiguous write: that generation stays fenced until its Pod is gone.
func (r *SelkiesClaims) ActiveClaims(ctx context.Context) ([]SelkiesClaim, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT workspace_id,pod_uid,process_id,session_id,auth_epoch,expires_at_ms
 FROM selkies_controller_claims WHERE state='active'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SelkiesClaim
	for rows.Next() {
		var c SelkiesClaim
		var ms int64
		if err := rows.Scan(&c.WorkspaceID, &c.PodUID, &c.ProcessID, &c.SessionID, &c.AuthEpoch, &ms); err != nil {
			return nil, err
		}
		c.ExpiresAt = time.UnixMilli(ms)
		out = append(out, c)
	}
	return out, rows.Err()
}
