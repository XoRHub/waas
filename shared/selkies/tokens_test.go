package selkies

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func testToken(t *testing.T) string {
	t.Helper()
	v, err := NewToken()
	if err != nil || !validToken(v) {
		t.Fatalf("bad token: %v", err)
	}
	return v
}

func TestWriteControllerReplacesTable(t *testing.T) {
	master, session := testToken(t), testToken(t)
	writes := make(chan map[string]tableEntry, 2)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/tokens" ||
			r.Header.Get("Authorization") != "Bearer "+master || r.Header.Get("Content-Type") != "application/json" {
			t.Error("unexpected token-table request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var table map[string]tableEntry
		if err := json.NewDecoder(r.Body).Decode(&table); err != nil {
			t.Errorf("decode table: %v", err)
		}
		writes <- table
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	origin, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{session, ""} {
		if err := WriteController(context.Background(), upstream.Client().Transport, origin, master, token); err != nil {
			t.Fatal(err)
		}
		table := <-writes
		if token == "" {
			if len(table) != 0 {
				t.Fatal("revocation must replace the table with an empty set")
			}
		} else if entry := table[token]; len(table) != 1 || entry.Role != "controller" || entry.Slot != nil {
			t.Fatal("the complete table must contain precisely one unassigned controller")
		}
	}
}

func TestWriteControllerRefusesRedirectAndDoesNotLogSecrets(t *testing.T) {
	master, session := testToken(t), testToken(t)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/tokens" {
			t.Error("unexpected redirected request")
		}
		w.Header().Set("Location", "/elsewhere")
		w.WriteHeader(http.StatusTemporaryRedirect)
		_, _ = w.Write([]byte(master + session))
	}))
	defer upstream.Close()
	origin, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	err = WriteController(context.Background(), upstream.Client().Transport, origin, master, session)
	if err == nil || strings.Contains(err.Error(), master) || strings.Contains(err.Error(), session) {
		t.Fatal("must return a sanitized error without following the redirect")
	}
}

func TestWriteControllerRejectsInsecureOrMalformedInput(t *testing.T) {
	master, session := testToken(t), testToken(t)
	for _, raw := range []string{"http://127.0.0.1:8080", "https://example.test/other", "https://example.test?x=1", "https://user@example.test"} {
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		if err := WriteController(context.Background(), nil, u, master, session); err == nil {
			t.Errorf("expected unsupported origin to be rejected: %s", raw)
		}
	}
	origin, err := url.Parse("https://127.0.0.1:1")
	if err != nil {
		t.Fatal(err)
	}
	if err := WriteController(context.Background(), nil, origin, master, master); err == nil ||
		!strings.Contains(err.Error(), "configuration") {
		t.Fatal("same token must not be used by browser and admin")
	}
}
