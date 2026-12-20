package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"

	"github.com/xorhub/waas/api-server/internal/metrics"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/shared/kasmvncsidecar"
)

// SessionSweeper closes session rows that would otherwise stay "open"
// forever, counting as live activity in the idle sweeper and the admin
// dashboards:
//   - rows whose target no longer exists: a workspace CR deleted via
//     kubectl or ArgoCD prune never goes through WorkspaceService.Delete;
//   - kasmvnc rows whose desktop stream stopped heartbeating: wwt stamps
//     last_seen_at while a stream is live (on any replica) and never ends
//     a kasmvnc session itself, so this sweep IS the end of that session,
//     kasmvncsidecar.ReconnectGrace after the last heartbeat — robust to
//     multiple wwt replicas and wwt restarts.
//
// Like the IdleSweeper it is an internal mechanism of the api-server
// binary (a goroutine on a ticker), placed here for the same
// data-ownership reason: only the api-server may touch the database, so
// the operator's finalizer cannot do this cleanup.
type SessionSweeper struct {
	kube      client.Client
	namespace string
	sessions  repository.SessionRepository
	// remotes may be nil (deployments without the remote-workspace
	// feature): remote sessions are then left to their normal end path.
	remotes  repository.RemoteWorkspaceRepository
	audit    *AuditService
	interval time.Duration
}

// NewSessionSweeper builds the sweeper; interval <= 0 disables it.
func NewSessionSweeper(kube client.Client, namespace string, sessions repository.SessionRepository,
	remotes repository.RemoteWorkspaceRepository, audit *AuditService, interval time.Duration) *SessionSweeper {
	return &SessionSweeper{kube: kube, namespace: namespace, sessions: sessions,
		remotes: remotes, audit: audit, interval: interval}
}

// Run blocks until ctx is done, sweeping on every tick.
func (s *SessionSweeper) Run(ctx context.Context) {
	if s.interval <= 0 {
		return
	}
	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()
	slog.Info("session sweeper started", "interval", s.interval)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := s.sweep(ctx); err != nil {
				slog.Error("session sweep failed", "error", err)
			}
		}
	}
}

// sweep ends every open session whose target is gone or whose heartbeat
// went stale. Idempotent: a session already ended by a concurrent path is
// simply not matched by the conditional UPDATE.
func (s *SessionSweeper) sweep(ctx context.Context) error {
	open, err := s.sessions.ListOpen(ctx)
	if err != nil {
		return err
	}
	// The sweeper is the one place that periodically knows the whole open
	// set: refresh the gauge here rather than duplicating that knowledge.
	metrics.ActiveSessions.Set(float64(len(open)))
	// Heartbeat pass (no k8s data needed): a heartbeated (kasmvnc) session
	// whose stream stopped stamping it on every wwt replica for the whole
	// reconnect grace — its client is gone. Never-heartbeated sessions
	// (guacd, whose tunnel ends them itself) are not matched. The end is
	// conditional so a heartbeat landing after ListOpen keeps the session,
	// and stamped at the last heartbeat: duration and the idle clock reflect
	// the last proof of life, not the sweep tick.
	now := time.Now().UTC()
	cutoff := now.Add(-kasmvncsidecar.ReconnectGrace)
	remaining := open[:0]
	for _, sess := range open {
		if sess.LastSeenAt != nil && sess.LastSeenAt.Before(cutoff) {
			ended, err := s.sessions.EndIfStale(ctx, sess.ID, cutoff, *sess.LastSeenAt)
			if err != nil {
				slog.Error("ending stale session", "session", sess.ID, "error", err)
				continue
			}
			if ended {
				slog.Info("ended session (no heartbeat within the reconnect grace)",
					"session", sess.ID, "workspace", sess.WorkspaceName, "lastSeenAt", sess.LastSeenAt)
				s.audit.Record(ctx, Actor{Username: "session-sweeper"}, "session.stream_ended", "session",
					sess.ID, fmt.Sprintf("workspace=%s protocol=%s", sess.WorkspaceName, sess.Protocol))
				continue
			}
		}
		remaining = append(remaining, sess)
	}
	if len(remaining) == 0 {
		return nil
	}

	// One CR list serves the whole orphan pass. Sessions reference
	// workspaces by UID, so a same-named recreation can never be mistaken
	// for the original.
	workspaces := &waasv1alpha1.WorkspaceList{}
	if err := s.kube.List(ctx, workspaces, client.InNamespace(s.namespace)); err != nil {
		return fmt.Errorf("listing workspaces: %w", err)
	}
	live := make(map[string]bool, len(workspaces.Items))
	for i := range workspaces.Items {
		live[string(workspaces.Items[i].UID)] = true
	}

	for i := range remaining {
		sess := &remaining[i]
		orphaned := false
		switch sess.Kind {
		case model.SessionKindRemote:
			if s.remotes == nil {
				continue
			}
			if _, err := s.remotes.FindByID(ctx, sess.WorkspaceID); errors.Is(err, repository.ErrRemoteWorkspaceNotFound) {
				orphaned = true
			} else if err != nil {
				return fmt.Errorf("resolving remote workspace %s: %w", sess.WorkspaceID, err)
			}
		default:
			orphaned = !live[sess.WorkspaceID]
		}
		if !orphaned {
			continue
		}
		if err := s.sessions.End(ctx, sess.ID, now); err != nil {
			return fmt.Errorf("ending orphaned session %s: %w", sess.ID, err)
		}
		slog.Info("ended orphaned session (target deleted)",
			"session", sess.ID, "workspace", sess.WorkspaceName, "kind", sess.Kind, "startedAt", sess.StartedAt)
		s.audit.Record(ctx, Actor{Username: "session-sweeper"}, "session.orphan_ended", "session",
			sess.ID, fmt.Sprintf("workspace=%s kind=%s", sess.WorkspaceName, sess.Kind))
	}
	return nil
}
