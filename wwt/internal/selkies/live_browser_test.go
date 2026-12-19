package selkies

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xorhub/waas/shared/selkies"
)

// TestLiveEmbeddedSelkies exercises the actual WWT handler and unmodified
// Selkies 2.3.0 browser client on a disposable, loopback-only lab. The
// production API's exact-Pod join is exercised separately: this fixture
// cannot stand in for live Kubernetes/CNI checks. Opt in with an already
// running, TLS-enabled Secure Mode lab streamer on 127.0.0.1:8080.
const browserLabHost = testSID + ".stream.portal.localhost"

func TestLiveEmbeddedSelkies(t *testing.T) {
	dir := os.Getenv("WAAS_SELKIES_BROWSER_LAB")
	if dir == "" {
		t.Skip("requires disposable Secure Mode lab and Playwright")
	}
	cert, err := os.ReadFile(filepath.Join(dir, "streamer.crt"))
	if err != nil {
		t.Fatal(err)
	}
	master, err := os.ReadFile(filepath.Join(dir, "master-token"))
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(cert) {
		t.Fatal("invalid fixture certificate")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}
	origin, _ := url.Parse("https://127.0.0.1:8080")
	viewerToken, err := selkies.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	grant, err := selkies.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	cookie, err := selkies.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := selkies.WriteController(t.Context(), transport, origin, strings.TrimSpace(string(master)), viewerToken); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = selkies.WriteController(context.Background(), transport, origin, strings.TrimSpace(string(master)), "")
	})
	auth := &browserLabAuthority{
		data:   Grant{PodUID: "local-lab", Origin: origin, Transport: transport, ExpiresAt: time.Now().Add(4 * time.Minute)},
		cookie: cookie, grant: grant, viewerToken: viewerToken,
	}
	auth.active.Store(true)
	viewer, err := New(auth, "https://stream.portal.localhost", "https://portal.localhost")
	if err != nil {
		t.Fatal(err)
	}
	viewer.recheck = 50 * time.Millisecond
	mux := http.NewServeMux()
	mux.Handle("POST /selkies/", viewer.Bootstrap(auth))
	mux.Handle("/selkies/", viewer)
	mux.HandleFunc("POST /lab-revoke", func(w http.ResponseWriter, r *http.Request) {
		auth.active.Store(false)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "portal.localhost" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-src https://*.stream.portal.localhost; form-action 'self' https://*.stream.portal.localhost")
		// The form mirrors DesktopPane; no credential occurs in a request
		// URL and this lab HTML is served only to the fixture's test browser.
		fmt.Fprintf(w, `<!doctype html><title>Lab portal</title><form method="POST" target="viewer" action="https://%s/selkies/%s/bootstrap"><input type="hidden" name="grant" value="%s"><button>Open Selkies</button></form><iframe name="viewer" title="Selkies desktop" sandbox="allow-scripts allow-same-origin" allow="fullscreen" width="1280" height="720"></iframe>`, browserLabHost, testSID, grant)
	})
	ln, err := net.Listen("tcp", "127.0.0.1:18443")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	done := make(chan error, 1)
	go func() { done <- srv.ServeTLS(ln, filepath.Join(dir, "browser.crt"), filepath.Join(dir, "browser.key")) }()
	defer srv.Close()
	cmd := exec.CommandContext(t.Context(), "node", "testdata/live-browser.cjs")
	out, err := cmd.CombinedOutput()
	t.Log(string(out))
	if err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		t.Fatalf("viewer stopped: %v", err)
	default:
	}
}

type browserLabAuthority struct {
	data                       Grant
	cookie, grant, viewerToken string
	active, used               atomic.Bool
}

func (a *browserLabAuthority) Authorize(r *http.Request, sid string) (Grant, error) {
	token, err := r.Cookie(GatewayCookie)
	if err != nil || token.Value != a.cookie || sid != testSID || !a.active.Load() {
		return Grant{}, fmt.Errorf("unauthorized")
	}
	return a.data, nil
}
func (a *browserLabAuthority) Consume(_ context.Context, sid, host, token string) (ViewerBootstrap, error) {
	if sid != testSID || host != browserLabHost || token != a.grant || !a.used.CompareAndSwap(false, true) {
		return ViewerBootstrap{}, fmt.Errorf("unauthorized")
	}
	return ViewerBootstrap{GatewayCredential: a.cookie, ViewerToken: a.viewerToken, ExpiresAt: a.data.ExpiresAt}, nil
}
func (a *browserLabAuthority) Current(_ context.Context, sid, process string, _ *http.Request) (bool, error) {
	return sid == testSID && process == a.data.PodUID && a.active.Load(), nil
}
