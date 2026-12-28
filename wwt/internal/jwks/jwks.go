// Package jwks fetches and caches the API server's public signing keys so
// the proxy can validate connection tokens without sharing any secret.
package jwks

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"sync"
	"time"
)

// Client caches the key set and refreshes it when an unknown key ID shows
// up (key rotation) or the cache expires.
type Client struct {
	url        string
	httpClient *http.Client

	// fetchMu serialises fetches and is held across HTTP; mu is not.
	fetchMu   sync.Mutex
	attempted time.Time // end of the last fetch attempt, guarded by fetchMu
	lastErr   error     // its outcome, guarded by fetchMu

	mu      sync.Mutex // guards keys and fetched
	keys    map[string]*rsa.PublicKey
	fetched time.Time
}

const (
	cacheTTL = 5 * time.Minute
	// At most one fetch per retryDelay, whatever kid is asked for (it is
	// read before the signature is checked). A key rotated within this delay of the
	// last attempt is refused until it elapses, and so is every uncached kid
	// after a failed fetch, the very first one at startup included.
	retryDelay = 10 * time.Second
)

func NewClient(url string) *Client {
	return &Client{
		url:        url,
		httpClient: &http.Client{Timeout: 10 * time.Second},
		keys:       map[string]*rsa.PublicKey{},
	}
}

// Key returns the RSA public key for the given key ID.
func (c *Client) Key(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	key, fresh := c.cached(kid)
	if fresh {
		return key, nil
	}
	if !c.fetchMu.TryLock() {
		// A known key never waits behind someone else's fetch.
		if key != nil {
			return key, nil
		}
		c.fetchMu.Lock()
	}
	defer c.fetchMu.Unlock()

	// The fetch we may have waited for can have settled it: it just set
	// attempted, so no second one follows.
	if time.Since(c.attempted) >= retryDelay {
		// One caller hanging up must not fail the fetch everyone relies on;
		// the HTTP client timeout still bounds it.
		c.lastErr = c.refresh(context.WithoutCancel(ctx))
		c.attempted = time.Now()
	}
	// Serve a stale key rather than dropping connections on a blip.
	if key, _ = c.cached(kid); key != nil {
		return key, nil
	}
	if c.lastErr != nil {
		return nil, c.lastErr
	}
	return nil, fmt.Errorf("no key with id %q in JWKS", kid)
}

// cached returns the key if known, and whether it is within the TTL.
func (c *Client) cached(kid string) (*rsa.PublicKey, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	key := c.keys[kid]
	return key, key != nil && time.Since(c.fetched) < cacheTTL
}

func (c *Client) refresh(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.url, nil)
	if err != nil {
		return fmt.Errorf("building JWKS request: %w", err)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("fetching JWKS: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("fetching JWKS: unexpected status %d", resp.StatusCode)
	}

	var doc struct {
		Keys []struct {
			Kty string `json:"kty"`
			Kid string `json:"kid"`
			N   string `json:"n"`
			E   string `json:"e"`
		} `json:"keys"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&doc); err != nil {
		return fmt.Errorf("decoding JWKS: %w", err)
	}

	keys := map[string]*rsa.PublicKey{}
	for _, k := range doc.Keys {
		if k.Kty != "RSA" {
			continue
		}
		n, err := base64.RawURLEncoding.DecodeString(k.N)
		if err != nil {
			return fmt.Errorf("decoding JWKS modulus: %w", err)
		}
		e, err := base64.RawURLEncoding.DecodeString(k.E)
		if err != nil {
			return fmt.Errorf("decoding JWKS exponent: %w", err)
		}
		keys[k.Kid] = &rsa.PublicKey{
			N: new(big.Int).SetBytes(n),
			E: int(new(big.Int).SetBytes(e).Int64()),
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.keys = keys
	c.fetched = time.Now()
	return nil
}
