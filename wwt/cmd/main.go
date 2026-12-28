package main

import (
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/xorhub/waas/wwt/internal/agent"
	"github.com/xorhub/waas/wwt/internal/gateway"
	"github.com/xorhub/waas/wwt/internal/jwks"
	"github.com/xorhub/waas/wwt/internal/kasm"
	"github.com/xorhub/waas/wwt/internal/proxy"
	"github.com/xorhub/waas/wwt/internal/selkies"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	slog.SetDefault(logger)

	listenAddr := envOr("WWT_LISTEN_ADDR", ":8081")
	guacdAddr := envOr("WWT_GUACD_ADDR", "waas-guacd:4822")
	apiURL := envOr("WWT_API_URL", "http://waas-api-server:8080")
	jwksURL := envOr("WWT_JWKS_URL", apiURL+"/.well-known/jwks.json")
	issuer := envOr("WWT_JWT_ISSUER", "waas")
	internalToken := os.Getenv("WWT_INTERNAL_TOKEN")
	tlsCert := os.Getenv("WWT_TLS_CERT_FILE")
	tlsKey := os.Getenv("WWT_TLS_KEY_FILE")
	// Optional second hostname, for the pages the desktops serve
	// (KasmVNC, Selkies); the portal's is then needed to name its origin.
	desktopsHost := os.Getenv("WWT_DESKTOPS_HOST")
	portalHost := os.Getenv("WWT_PORTAL_HOST")

	if internalToken == "" {
		slog.Error("WWT_INTERNAL_TOKEN is required")
		os.Exit(1)
	}

	if desktopsHost != "" && (portalHost == "" || strings.EqualFold(portalHost, desktopsHost)) {
		slog.Error("WWT_DESKTOPS_HOST needs WWT_PORTAL_HOST, another hostname")
		os.Exit(1)
	}

	keys := jwks.NewClient(jwksURL)
	apiClient := proxy.NewHTTPAPIClient(apiURL, internalToken)
	metricsEnabled := os.Getenv("WWT_METRICS_ENABLED") == "true"

	srv := &http.Server{
		Addr:              listenAddr,
		Handler:           newMux(issuer, keys, apiClient, guacdAddr, metricsEnabled, portalHost, desktopsHost),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		slog.Error("wwt cannot listen", "addr", listenAddr, "error", err)
		os.Exit(1)
	}
	slog.Info("wwt listening", "addr", listenAddr, "guacd", guacdAddr, "tls", tlsCert != "", "metrics", metricsEnabled, "desktopsHost", desktopsHost)
	err = serve(srv, ln, tlsCert, tlsKey)
	slog.Error("wwt exited", "error", err)
	os.Exit(1)
}

// newMux is wwt's whole route table. Split from main so a test exercises
// the real wiring. desktopsHost, when set, is the only hostname the
// desktops' own pages are served on, and they are all it serves.
func newMux(issuer string, keys *jwks.Client, api proxy.APIClient, guacdAddr string, metricsEnabled bool, portalHost, desktopsHost string) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/ws", proxy.NewHandler(issuer, keys, api, guacdAddr))
	// KasmVNC and Selkies sessions: the whole client web app (assets +
	// WebSocket) is reverse-proxied under /p/<protocol>/{sessionID}/ — see
	// internal/kasm and internal/selkies, mounted behind the mux every
	// annex protocol shares (internal/gateway).
	// A vnc session only has the /ws WebSocket: the file routes of its
	// desktop's waas-agent are served under /p/agent/{sessionID}/ behind
	// the same mux (internal/agent).
	annexes := gateway.NewMux(issuer, keys, api, kasm.NewAnnex(api), selkies.NewAnnex(api), agent.NewAnnex()).
		WithHosts(portalHost, desktopsHost)
	annexes.Register(mux)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	// Prometheus scrape endpoint, opt-in and cluster-internal only: the
	// ingress/httproute allow-lists never expose it (do not add it there).
	if metricsEnabled {
		mux.Handle("/metrics", promhttp.Handler())
	}
	return annexes.Guard(mux)
}

// serve runs the server on ln, with TLS when BOTH cert and key are set
// (an unreadable pair fails loudly instead of silently serving plain
// HTTP). Split from main so the branch is testable.
func serve(srv *http.Server, ln net.Listener, certFile, keyFile string) error {
	if certFile != "" && keyFile != "" {
		return srv.ServeTLS(ln, certFile, keyFile)
	}
	return srv.Serve(ln)
}

// envOr is knowingly duplicated with api-server's config (6 lines across
// a Go module boundary — a shared package would cost more than the copy).
func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
