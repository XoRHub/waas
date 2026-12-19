package service

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/repository"
)

func TestCoordinatorFencesFailedAndAmbiguousWrites(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "coordinator.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx := context.Background()
	claims := repository.NewSelkiesClaims(db)
	s := NewSelkiesCoordinator(claims)
	now := time.Now()
	s.now = func() time.Time { return now }
	claim := repository.SelkiesClaim{WorkspaceID: "workspace", PodUID: "pod-a", ProcessID: "process-a", SessionID: "a", ExpiresAt: now.Add(time.Minute)}

	if token, err := s.Register(ctx, claim, "viewer-a", func(context.Context, string) error { return errors.New("timeout") }); token != "" || !errors.Is(err, errSelkiesUncertain) {
		t.Fatal("an ambiguous upstream result must not produce a viewer grant")
	}
	next := claim
	next.SessionID = "b"
	if _, err := s.Register(ctx, next, "viewer-b", func(context.Context, string) error {
		t.Fatal("the old pod might still receive its timed-out request")
		return nil
	}); !errors.Is(err, errSelkiesControllerBusy) {
		t.Fatal("failed write did not retain the workspace reservation")
	}
	if cleared, err := claims.ForgetGonePod(ctx, claim.WorkspaceID, claim.PodUID); !cleared || err != nil {
		t.Fatalf("retire deleted pod: %v", err)
	}
	next.PodUID = "pod-b"
	token, err := s.Register(ctx, next, "viewer-b", func(_ context.Context, token string) error {
		if active, _ := claims.Active(ctx, next, now); active || token == "" {
			t.Fatal("grant visible before the upstream write succeeds")
		}
		return nil
	})
	if err != nil || token == "" {
		t.Fatalf("register: %v", err)
	}
	if err := s.Revoke(ctx, next, func(_ context.Context, token string) error {
		if active, _ := claims.Active(ctx, next, now); active || token != "" {
			t.Fatal("revocation must close gateway authorization before sending an empty table")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
