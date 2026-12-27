package jwks

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xorhub/waas/shared/auth"
)

// jwksServer serves the given signer's JWKS document and counts hits;
// failing switches it to a 500 without dropping the previously served
// keys (the stale-cache scenario).
type jwksServer struct {
	*httptest.Server
	hits    atomic.Int64
	failing atomic.Bool
	signer  *auth.Signer
	block   chan struct{} // when set, requests hang until it is closed
}

func newJWKSServer(t *testing.T) *jwksServer {
	t.Helper()
	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatalf("GenerateSigner: %v", err)
	}
	s := &jwksServer{signer: signer}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		s.hits.Add(1)
		if s.block != nil {
			<-s.block
		}
		if s.failing.Load() {
			http.Error(w, "boom", http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(s.signer.JWKS())
	}))
	t.Cleanup(s.Close)
	return s
}

func TestKeyFetchesAndCaches(t *testing.T) {
	srv := newJWKSServer(t)
	c := NewClient(srv.URL)

	key, err := c.Key(context.Background(), srv.signer.KeyID())
	if err != nil {
		t.Fatalf("Key: %v", err)
	}
	if key.N.Cmp(srv.signer.Public().N) != 0 {
		t.Fatal("returned key does not match the published one")
	}
	// Within the TTL the cached key is served without a new request.
	if _, err := c.Key(context.Background(), srv.signer.KeyID()); err != nil {
		t.Fatalf("Key (cached): %v", err)
	}
	if got := srv.hits.Load(); got != 1 {
		t.Fatalf("expected 1 fetch, the second call must hit the cache; got %d", got)
	}
}

func TestKeyRefreshesOnUnknownKid(t *testing.T) {
	srv := newJWKSServer(t)
	c := NewClient(srv.URL)

	if _, err := c.Key(context.Background(), srv.signer.KeyID()); err != nil {
		t.Fatalf("Key: %v", err)
	}

	// Key rotation: the server now publishes a new key; asking for its
	// kid must trigger a refresh even though the cache is fresh.
	rotated, err := auth.GenerateSigner()
	if err != nil {
		t.Fatalf("GenerateSigner: %v", err)
	}
	srv.signer = rotated
	c.attempted = time.Now().Add(-retryDelay)
	key, err := c.Key(context.Background(), rotated.KeyID())
	if err != nil {
		t.Fatalf("Key after rotation: %v", err)
	}
	if key.N.Cmp(rotated.Public().N) != 0 {
		t.Fatal("rotation did not surface the new key")
	}
	if got := srv.hits.Load(); got != 2 {
		t.Fatalf("expected exactly 2 fetches, got %d", got)
	}
}

// A refresh failure must serve the stale key rather than dropping live
// connections on a blip — deliberate behaviour, easy to lose in a
// refactor.
func TestKeyServesStaleOnRefreshFailure(t *testing.T) {
	srv := newJWKSServer(t)
	c := NewClient(srv.URL)

	kid := srv.signer.KeyID()
	if _, err := c.Key(context.Background(), kid); err != nil {
		t.Fatalf("Key: %v", err)
	}

	srv.failing.Store(true)
	c.mu.Lock()
	c.fetched = time.Now().Add(-2 * cacheTTL) // expire the cache
	c.mu.Unlock()
	c.attempted = time.Now().Add(-retryDelay)

	key, err := c.Key(context.Background(), kid)
	if err != nil {
		t.Fatalf("expected the stale key on refresh failure, got error: %v", err)
	}
	if key.N.Cmp(srv.signer.Public().N) != 0 {
		t.Fatal("stale key does not match")
	}

	// Same failure with an EMPTY cache: nothing to fall back to, the
	// error must propagate.
	empty := NewClient(srv.URL)
	if _, err := empty.Key(context.Background(), kid); err == nil {
		t.Fatal("expected an error with a failing server and an empty cache")
	}
}

func TestKeyUnknownKidInDocument(t *testing.T) {
	srv := newJWKSServer(t)
	c := NewClient(srv.URL)

	if _, err := c.Key(context.Background(), "no-such-kid"); err == nil {
		t.Fatal("expected an error for a kid absent from the JWKS document")
	}
}

func TestKeyUnknownKidFloodDoesNotRefetch(t *testing.T) {
	for _, failing := range []bool{false, true} {
		srv := newJWKSServer(t)
		srv.failing.Store(failing)
		c := NewClient(srv.URL)

		for range 20 {
			if _, err := c.Key(context.Background(), "junk"); err == nil {
				t.Fatal("expected an unknown kid to be refused")
			}
		}
		if got := srv.hits.Load(); got != 1 {
			t.Fatalf("failing=%v: expected 1 fetch within retryDelay, got %d", failing, got)
		}
		c.attempted = time.Now().Add(-retryDelay)
		_, _ = c.Key(context.Background(), "junk")
		if got := srv.hits.Load(); got != 2 {
			t.Fatalf("failing=%v: expected a retry after retryDelay, got %d fetches", failing, got)
		}
	}
}

func TestKeyCachedNotBlockedByInFlightFetch(t *testing.T) {
	srv := newJWKSServer(t)
	c := NewClient(srv.URL)
	kid := srv.signer.KeyID()
	if _, err := c.Key(context.Background(), kid); err != nil {
		t.Fatalf("Key: %v", err)
	}

	srv.block = make(chan struct{})
	c.attempted = time.Now().Add(-retryDelay)
	fetching := make(chan struct{})
	go func() {
		defer close(fetching)
		_, _ = c.Key(context.Background(), "junk")
	}()
	defer func() { close(srv.block); <-fetching }()
	deadline := time.Now().Add(2 * time.Second)
	for srv.hits.Load() < 2 {
		if time.Now().After(deadline) {
			t.Fatal("the refresh never reached the server")
		}
		time.Sleep(time.Millisecond)
	}

	// Both a fresh and an expired cached key are served meanwhile.
	for _, age := range []time.Duration{0, 2 * cacheTTL} {
		c.mu.Lock()
		c.fetched = time.Now().Add(-age)
		c.mu.Unlock()
		done := make(chan error, 1)
		go func() {
			_, err := c.Key(context.Background(), kid)
			done <- err
		}()
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("Key (age %s): %v", age, err)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("cached key (age %s) blocked behind the in-flight fetch", age)
		}
	}
}

// A client hanging up must not fail the shared fetch and start the delay.
func TestKeyFetchIgnoresCallerCancellation(t *testing.T) {
	srv := newJWKSServer(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := NewClient(srv.URL).Key(ctx, srv.signer.KeyID()); err != nil {
		t.Fatalf("Key: %v", err)
	}
}
