package selkies

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	dto "github.com/prometheus/client_model/go"
	"github.com/xorhub/waas/wwt/internal/metrics"
)

func TestViewerAuthorizationMetricsPreserveGenericDenial(t *testing.T) {
	validCookie := GatewayCookie + "=" + strings.Repeat("A", 43)
	for _, tc := range []struct {
		name, cookie, body, result string
		status, calls              int
	}{
		{"missing cookie", "", "", "cookie_missing_or_ambiguous", 0, 0},
		{"duplicate cookie", validCookie + "; " + validCookie, "", "cookie_missing_or_ambiguous", 0, 0},
		{"invalid cookie", GatewayCookie + "=too-short", "", "invalid_credential", 0, 0},
		{"authority denied", validCookie, "do not leak", "authority_denied", 403, 1},
		{"authority unavailable", validCookie, "do not leak", "authority_unexpected_status", 503, 1},
		{"unreadable reply", validCookie, "do not leak", "authority_invalid_response", 200, 1},
		{"invalid endpoint", validCookie, `{"data":{}}`, "endpoint_invalid", 200, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer server.Close()
			api, err := NewAPI(server.URL, "internal-test-token")
			if err != nil {
				t.Fatal(err)
			}
			transport := api.client.Transport
			calls := 0
			api.client.Transport = authTestTransport(func(req *http.Request) (*http.Response, error) {
				calls++
				return transport.RoundTrip(req)
			})
			h, err := New(api, "https://stream.example.test", "https://portal.example.test")
			if err != nil {
				t.Fatal(err)
			}
			got := func(result string) float64 {
				t.Helper()
				var m dto.Metric
				if err := metrics.SelkiesGateway.WithLabelValues(result).Write(&m); err != nil {
					t.Fatal(err)
				}
				return m.GetCounter().GetValue()
			}
			reason := "authorize_" + tc.result
			before, denied := got(reason), got("denied")
			r := httptest.NewRequest(http.MethodGet, "https://"+testHost+"/selkies/"+testSID+"/", nil)
			r.Header.Set("Cookie", tc.cookie)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != http.StatusUnauthorized || w.Body.String() != "stream authorization unavailable\n" {
				t.Fatalf("unexpected viewer reply: %d %q", w.Code, w.Body.String())
			}
			if calls != tc.calls || got(reason) != before+1 || got("denied") != denied+1 {
				t.Fatalf("wrong authority calls or counter deltas: %d, %v, %v", calls, got(reason)-before, got("denied")-denied)
			}
		})
	}
}

type authTestTransport func(*http.Request) (*http.Response, error)

func (f authTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
