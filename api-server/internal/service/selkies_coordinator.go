package service

import (
	"context"
	"errors"
	"time"

	"github.com/xorhub/waas/api-server/internal/repository"
)

var (
	errSelkiesControllerBusy = errors.New("the Selkies controller is already reserved")
	errSelkiesUncertain      = errors.New("the Selkies token table could not be confirmed; generation remains fenced")
)

// SelkiesCoordinator orders database reservations and non-transactional upstream
// writes. The endpoint must be bound to the exact authorized Pod UID and TLS
// identity, never just the workspace's mutable Service address.
type SelkiesCoordinator struct {
	claims *repository.SelkiesClaims
	now    func() time.Time
}

func NewSelkiesCoordinator(claims *repository.SelkiesClaims) *SelkiesCoordinator {
	return &SelkiesCoordinator{claims: claims, now: time.Now}
}

// SetController writes the whole token table for one pod generation. An empty
// token revokes every entry. The callback never receives the browser's JWT.
type SetController func(context.Context, string) error

// Register returns a browser token only after both authorities agree. RBAC,
// policy, and workspace state must be validated before the caller invokes this.
func (s *SelkiesCoordinator) Register(ctx context.Context, claim repository.SelkiesClaim, token string, write SetController) (string, error) {
	if write == nil || token == "" {
		return "", errSelkiesUncertain
	}
	reserved, err := s.claims.Claim(ctx, claim, s.now())
	if err != nil {
		return "", errSelkiesUncertain
	}
	if !reserved {
		return "", errSelkiesControllerBusy
	}
	if err := write(ctx, token); err != nil {
		// Do not retry or release: a timed out table write may arrive late.
		return "", errSelkiesUncertain
	}
	activated, err := s.claims.Activate(ctx, claim, s.now())
	if err != nil || !activated {
		return "", errSelkiesUncertain
	}
	return token, nil
}

// Revoke first makes the gateway's Active query false. It releases the
// workspace slot only after the empty upstream table is acknowledged.
func (s *SelkiesCoordinator) Revoke(ctx context.Context, claim repository.SelkiesClaim, write SetController) error {
	permitted, err := s.claims.BeginRevocation(ctx, claim)
	if err != nil || !permitted || write == nil {
		return errSelkiesUncertain
	}
	if err := write(ctx, ""); err != nil {
		return errSelkiesUncertain
	}
	released, err := s.claims.CompleteRevocation(ctx, claim)
	if err != nil || !released {
		return errSelkiesUncertain
	}
	return nil
}
