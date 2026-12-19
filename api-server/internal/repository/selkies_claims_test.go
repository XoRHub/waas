package repository

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/xorhub/waas/api-server/internal/database"
)

func TestSelkiesOneControllerAndAmbiguousWrites(t *testing.T) {
	forEachBackend(t, testSelkiesOneController)
}

func testSelkiesOneController(t *testing.T, db *database.DB) {
	ctx := context.Background()
	now := time.Now()
	claims := NewSelkiesClaims(db)
	winners := make(chan SelkiesClaim, 12)
	var wg sync.WaitGroup
	for i := range 12 {
		wg.Go(func() {
			c := SelkiesClaim{"desk", "pod-uid", "process-a", fmt.Sprintf("session-%d", i), 0, now.Add(time.Minute)}
			if ok, err := NewSelkiesClaims(db).Claim(ctx, c, now); err != nil {
				t.Error(err)
			} else if ok {
				winners <- c
			}
		})
	}
	wg.Wait()
	close(winners)
	if len(winners) != 1 {
		t.Fatalf("want exactly one writer; got %d", len(winners))
	}
	c := <-winners
	assert := func(want bool, fn func() (bool, error)) {
		t.Helper()
		got, err := fn()
		if err != nil || got != want {
			t.Fatalf("got (%v, %v), want %v", got, err, want)
		}
	}
	other := SelkiesClaim{"desk", "pod-uid", "process-a", "another-session", 0, now.Add(2 * time.Minute)}
	assert(false, func() (bool, error) { return claims.Active(ctx, c, now) })
	assert(false, func() (bool, error) { return claims.Claim(ctx, other, now.Add(90*time.Second)) })
	assert(false, func() (bool, error) { return claims.CompleteRevocation(ctx, c) })
	assert(true, func() (bool, error) { return claims.Activate(ctx, c, now) })
	assert(true, func() (bool, error) { return claims.Active(ctx, c, now) })
	assert(false, func() (bool, error) { return claims.Active(ctx, c, now.Add(time.Minute)) })
	assert(true, func() (bool, error) { return claims.BeginRevocation(ctx, c) })
	assert(false, func() (bool, error) { return claims.Active(ctx, c, now) })
	assert(false, func() (bool, error) { return claims.BeginRevocation(ctx, c) })
	assert(false, func() (bool, error) { return claims.Claim(ctx, other, now) })
	assert(false, func() (bool, error) { return claims.CompleteRevocation(ctx, other) })
	assert(true, func() (bool, error) { return claims.CompleteRevocation(ctx, c) })
	assert(true, func() (bool, error) { return claims.Claim(ctx, other, now) })
	assert(false, func() (bool, error) { return claims.ForgetGonePod(ctx, "desk", "old-pod-uid") })
	assert(true, func() (bool, error) { return claims.ForgetGonePod(ctx, "desk", "pod-uid") })
}

func TestSelkiesBootstrapConsumedOnlyOnce(t *testing.T) {
	forEachBackend(t, testSelkiesBootstrapConsumed)
}

func testSelkiesBootstrapConsumed(t *testing.T, db *database.DB) {
	ctx := context.Background()
	now := time.Now()
	r := NewSelkiesClaims(db)
	c := SelkiesClaim{"desk", "current-pod", "process-a", "sess", 0, now.Add(time.Minute)}
	hash := strings.Repeat("a", 64)
	must := func(ok bool, err error) {
		t.Helper()
		if !ok || err != nil {
			t.Fatalf("want successful write: %v", err)
		}
	}
	must(r.Claim(ctx, c, now))
	must(r.Activate(ctx, c, now))
	must(r.SaveBootstrap(ctx, c, hash, now, now.Add(30*time.Second)))
	for _, bad := range []struct {
		claim SelkiesClaim
		hash  string
		now   time.Time
	}{
		{SelkiesClaim{"desk", "another-pod", "process-a", "sess", 0, c.ExpiresAt}, hash, now},
		{SelkiesClaim{"desk", "current-pod", "process-b", "sess", 0, c.ExpiresAt}, hash, now},
		{c, strings.Repeat("b", 64), now},
		{c, hash, now.Add(30 * time.Second)},
	} {
		if ok, err := NewSelkiesClaims(db).ConsumeBootstrap(ctx, bad.claim, bad.hash, bad.now); ok || err != nil {
			t.Fatalf("wrong generation, digest, or expiry accepted: %v", err)
		}
	}
	var wg sync.WaitGroup
	winners := make(chan struct{}, 10)
	for range 10 {
		wg.Go(func() {
			if ok, err := NewSelkiesClaims(db).ConsumeBootstrap(ctx, c, hash, now); err != nil {
				t.Error(err)
			} else if ok {
				winners <- struct{}{}
			}
		})
	}
	wg.Wait()
	if len(winners) != 1 {
		t.Fatalf("want exactly one bootstrap exchange, got %d", len(winners))
	}
}
