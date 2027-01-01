package service

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/xorhub/waas/api-server/internal/metrics"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
)

// Actor identifies who performed an audited action.
type Actor struct {
	ID       string
	Username string
	Role     string
	ClientIP string
}

// AuditService records append-only audit trail entries. Recording failures
// are logged but never fail the audited action itself.
type AuditService struct {
	repo repository.AuditRepository
}

func NewAuditService(repo repository.AuditRepository) *AuditService {
	return &AuditService{repo: repo}
}

// maxAuditActorRunes bounds the stored actor name: a sign-in records the
// name as it was submitted, which no account rule has judged.
const maxAuditActorRunes = 256

// auditActorName makes a name fit one line of the trail: what a display name
// may not contain is dropped, and the rest is cut to the bound.
func auditActorName(name string) string {
	name = strings.Map(func(r rune) rune {
		if forbiddenInDisplayName(r) {
			return -1
		}
		return r
	}, name)
	if runes := []rune(name); len(runes) > maxAuditActorRunes {
		name = string(runes[:maxAuditActorRunes])
	}
	return name
}

// Record appends one audit entry. Every entry also bumps the per-action
// metric counter — policy refusals (workspace.denied and friends) become
// alertable without a second detection path.
func (s *AuditService) Record(ctx context.Context, actor Actor, action, resourceType, resourceID, detail string) {
	metrics.AuditEvents.WithLabelValues(action).Inc()
	entry := &model.AuditLog{
		ID:            uuid.NewString(),
		OccurredAt:    time.Now().UTC(),
		ActorID:       actor.ID,
		ActorUsername: auditActorName(actor.Username),
		Action:        action,
		ResourceType:  resourceType,
		ResourceID:    resourceID,
		Detail:        detail,
		ClientIP:      actor.ClientIP,
	}
	if err := s.repo.Insert(ctx, entry); err != nil {
		slog.ErrorContext(ctx, "recording audit entry", "action", action, "error", err)
	}
}

// List returns audit entries, newest first, optionally filtered.
func (s *AuditService) List(ctx context.Context, filter repository.AuditFilter, page, pageSize int) ([]model.AuditLog, int, error) {
	return s.repo.List(ctx, filter, page, pageSize)
}
