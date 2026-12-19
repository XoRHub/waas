// Package selkies is the server-side token-table client for a managed streamer.
package selkies

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"
)

const tokenBytes = 32

// NewToken makes a transport-safe opaque credential. Neither this credential
// nor the separate master credential belongs in logs or in gateway JWT claims.
func NewToken() (string, error) {
	var token [tokenBytes]byte
	if _, err := rand.Read(token[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(token[:]), nil
}

func validToken(s string) bool {
	b, err := base64.RawURLEncoding.Strict().DecodeString(s)
	return err == nil && len(b) == tokenBytes
}

type tableEntry struct {
	Role string `json:"role"`
	Slot *int   `json:"slot"`
}

// WriteController replaces the entire upstream table with either one
// controller or the empty set if session is omitted. Callers must serialize
// writes across replicas for a single pod generation. Any error leaves the
// upstream state unknown; no browser grant can be issued on error.
// The dedicated transport must verify the resolved pod's TLS identity, without
// a proxy or alternate DNS resolution.
func WriteController(ctx context.Context, transport http.RoundTripper, origin *url.URL, master, session string) error {
	if origin == nil || origin.Scheme != "https" || origin.Hostname() == "" || origin.User != nil ||
		(origin.Path != "" && origin.Path != "/") || origin.RawPath != "" || origin.RawQuery != "" ||
		origin.ForceQuery || origin.Fragment != "" || origin.Opaque != "" {
		return errors.New("invalid trusted selkies HTTPS origin")
	}
	if !validToken(master) || (session != "" && (!validToken(session) || master == session)) {
		return errors.New("invalid selkies token configuration")
	}
	if transport == nil {
		return errors.New("selkies requires a dedicated TLS transport")
	}
	table := make(map[string]tableEntry)
	if session != "" {
		table[session] = tableEntry{Role: "controller"}
	}
	body, err := json.Marshal(table)
	if err != nil {
		return errors.New("could not encode selkies token table")
	}

	target := *origin
	target.Path = "/api/tokens"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), bytes.NewReader(body))
	if err != nil {
		return errors.New("could not form selkies token-table request")
	}
	req.Header.Set("Authorization", "Bearer "+master)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{
		Transport: transport,
		Timeout:   3 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("selkies token-table request failed")
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("selkies token-table update refused (HTTP %d)", resp.StatusCode)
	}
	return nil
}
