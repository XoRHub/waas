package selkies

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/wwt/internal/gateway"
	"github.com/xorhub/waas/wwt/internal/jwks"
	"github.com/xorhub/waas/wwt/internal/metrics"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

type fakeAPI struct {
	info  *proxy.ConnectionInfo
	ended atomic.Int32
	beats atomic.Int32
}

func (f *fakeAPI) ConnectionInfo(context.Context, string) (*proxy.ConnectionInfo, error) {
	return f.info, nil
}

func (f *fakeAPI) EndSession(context.Context, string) { f.ended.Add(1) }

func (f *fakeAPI) Heartbeat(context.Context, string) { f.beats.Add(1) }

// newFakeSelkies mimics a linuxserver.io Selkies container with PASSWORD
// set and no SUBFOLDER: plain HTTP, HTTP Basic (abc) before anything else,
// every route at the root, a cookie of its own on each answer, and its
// WebSocket at /api/websockets. It asserts what must never reach the
// workspace container: the platform cookie and the token query parameter.
func newFakeSelkies(t *testing.T) (*httptest.Server, *atomic.Int32, *atomic.Value) {
	t.Helper()
	var hits atomic.Int32
	var basic atomic.Value // the last "user:password" received
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		u, p, ok := r.BasicAuth()
		basic.Store(u + ":" + p)
		w.Header().Set("Service-Worker-Allowed", "/")
		if !ok || u != "abc" || p != "selkies-pw" {
			w.Header().Set("WWW-Authenticate", `Basic realm="selkies"`)
			http.Error(w, "401", http.StatusUnauthorized)
			return
		}
		if r.Header.Get("Cookie") != "" {
			t.Errorf("platform cookie leaked upstream: %q", r.Header.Get("Cookie"))
		}
		if r.URL.Query().Get("token") != "" {
			t.Error("token query parameter leaked upstream")
		}
		w.Header().Add("Set-Cookie", "selkies_socket=abc; Path=/; HttpOnly")
		if r.URL.Path == "/api/websockets" {
			ws, err := upgrader.Upgrade(w, r, w.Header())
			if err != nil {
				return
			}
			defer ws.Close()
			for { // echo until the client goes away
				mt, msg, err := ws.ReadMessage()
				if err != nil || ws.WriteMessage(mt, msg) != nil {
					return
				}
			}
		}
		fmt.Fprintf(w, "SELKIES %s %s?%s host=%s", r.Method, r.URL.Path, r.URL.RawQuery, r.Host)
	}))
	t.Cleanup(srv.Close)
	return srv, &hits, &basic
}

type fixture struct {
	server *httptest.Server
	annex  *Annex
	api    *fakeAPI
	signer *auth.Signer
	hits   *atomic.Int32
	basic  *atomic.Value
}

// newFixture drives the annex through the real gateway mux, as cmd/main.go
// wires it. info, when nil, is a selkies session on a fake Selkies.
func newFixture(t *testing.T, info *proxy.ConnectionInfo) *fixture {
	t.Helper()
	upstream, hits, basic := newFakeSelkies(t)
	if info == nil {
		u, _ := url.Parse(upstream.URL)
		port, _ := strconv.Atoi(u.Port())
		info = &proxy.ConnectionInfo{Protocol: "selkies", Hostname: u.Hostname(), Port: int32(port), Password: "selkies-pw"}
	}
	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatalf("generating signer: %v", err)
	}
	jwksServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(signer.JWKS())
	}))
	t.Cleanup(jwksServer.Close)
	f := &fixture{api: &fakeAPI{info: info}, signer: signer, hits: hits, basic: basic}
	f.annex = NewAnnex(f.api)
	mux := http.NewServeMux()
	gateway.NewMux("waas-test", jwks.NewClient(jwksServer.URL), f.api, f.annex).Register(mux)
	f.server = httptest.NewServer(mux)
	t.Cleanup(f.server.Close)
	return f
}

func (f *fixture) token(t *testing.T) string {
	t.Helper()
	token, err := f.signer.Sign(auth.NewConnectionClaims("waas-test", "u1", "sess-1", "ws1", auth.ClipboardGrant{}, auth.FileTransferGrant{}, auth.AudioGrant{}, time.Minute))
	if err != nil {
		t.Fatalf("signing: %v", err)
	}
	return token
}

func (f *fixture) get(t *testing.T, target string) (*http.Response, string) {
	t.Helper()
	resp, err := http.Get(f.server.URL + target)
	if err != nil {
		t.Fatalf("GET %s: %v", target, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp, string(body)
}

// The session prefix is stripped: Selkies runs at its root (no SUBFOLDER)
// and its client reads the prefix from its own URL. The Basic pair is
// injected, the browser's Host is kept (what a Selkies with a strict
// SELKIES_ALLOWED_ORIGINS matches the Origin of its WebSocket and uploads
// against), and neither a cookie Selkies sets nor a service worker scope
// reaches the browser: both would land on the portal's origin, shared by
// every session.
func TestProxiesTheClientAtTheUpstreamRoot(t *testing.T) {
	f := newFixture(t, nil)
	host := strings.TrimPrefix(f.server.URL, "http://")
	for target, want := range map[string]string{
		"/p/selkies/sess-1/":                    "SELKIES GET /? host=" + host,
		"/p/selkies/sess-1/api/files/a%20b?x=1": "SELKIES GET /api/files/a b?x=1 host=" + host,
	} {
		sep := "?"
		if strings.Contains(target, "?") {
			sep = "&"
		}
		resp, body := f.get(t, target+sep+"token="+f.token(t))
		if resp.StatusCode != http.StatusOK || body != want {
			t.Errorf("%s: got %d %q, want %q", target, resp.StatusCode, body, want)
		}
		cookies := resp.Cookies()
		if len(cookies) != 1 || cookies[0].Name != "waas_annex" || cookies[0].Path != "/p/selkies/sess-1" {
			t.Errorf("%s: only the gateway's session-scoped cookie may be set, got %+v", target, cookies)
		}
		if got := resp.Header.Get("Service-Worker-Allowed"); got != "" {
			t.Errorf("%s: Service-Worker-Allowed %q reached the browser", target, got)
		}
	}
}

// The wrapper page the portal embeds is WaaS's own: Selkies, which answers
// every path, is never asked for it, and the page frames the client's
// index of this session.
func TestWrapperPageIsNotTheDesktops(t *testing.T) {
	f := newFixture(t, nil)
	resp, body := f.get(t, "/p/selkies/sess-1/waas/frame?token="+f.token(t))
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, ` src="/p/selkies/sess-1/" data-ready="script"`) {
		t.Fatalf("got %d %q", resp.StatusCode, body)
	}
	if f.hits.Load() != 0 {
		t.Fatalf("the wrapper page must not reach the desktop; got %d hits", f.hits.Load())
	}
}

// The image profile's user (CUSTOM_USER) replaces the registry default.
func TestInjectsTheResolvedUsername(t *testing.T) {
	f := newFixture(t, nil)
	f.api.info.Username = "someone"
	resp, _ := f.get(t, "/p/selkies/sess-1/?token="+f.token(t))
	if got := f.basic.Load(); got != "someone:selkies-pw" {
		t.Fatalf("the upstream got the Basic pair %q, want someone:selkies-pw", got)
	}
	// The fake refuses that user: its Basic challenge must not raise the
	// browser's prompt on the portal's origin.
	if resp.StatusCode != http.StatusUnauthorized || resp.Header.Get("WWW-Authenticate") != "" {
		t.Fatalf("got %d, WWW-Authenticate %q", resp.StatusCode, resp.Header.Get("WWW-Authenticate"))
	}
}

func TestRejectsSessionsOfAnotherProtocol(t *testing.T) {
	f := newFixture(t, &proxy.ConnectionInfo{Protocol: "kasmvnc", Hostname: "desk", Port: 6901})
	resp, body := f.get(t, "/p/selkies/sess-1/?token="+f.token(t))
	if resp.StatusCode != http.StatusConflict || body != "this session is not a selkies session\n" || f.hits.Load() != 0 {
		t.Fatalf("got %d %q, %d upstream hits", resp.StatusCode, body, f.hits.Load())
	}
}

func TestUnreachableDesktopIs502(t *testing.T) {
	f := newFixture(t, &proxy.ConnectionInfo{Protocol: "selkies", Hostname: "127.0.0.1", Port: 1})
	if resp, body := f.get(t, "/p/selkies/sess-1/?token="+f.token(t)); resp.StatusCode != http.StatusBadGateway || body != "desktop unreachable\n" {
		t.Fatalf("got %d %q", resp.StatusCode, body)
	}
}

// The WebSocket is the desktop stream: relayed, counted, and heartbeated
// to the api-server for as long as it is open. wwt never ends the session
// itself (the api-server's sweeper does, once the heartbeats stop).
func TestWebsocketPassthroughHeartbeatsWhileOpen(t *testing.T) {
	f := newFixture(t, nil)
	f.annex.heartbeatEvery = 5 * time.Millisecond
	gauge := metrics.ActiveTunnels.WithLabelValues(metrics.ProtocolSelkies)
	base := testutil.ToFloat64(gauge)

	wsURL := "ws" + strings.TrimPrefix(f.server.URL, "http") + "/p/selkies/sess-1/api/websockets?token=" + f.token(t)
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{f.server.URL}})
	if err != nil {
		t.Fatalf("dialing through the proxy: %v", err)
	}
	if err := ws.WriteMessage(websocket.BinaryMessage, []byte("ping-1")); err != nil {
		t.Fatalf("writing: %v", err)
	}
	if _, msg, err := ws.ReadMessage(); err != nil || string(msg) != "ping-1" {
		t.Fatalf("expected echo, got %q err=%v", msg, err)
	}
	waitFor(t, "heartbeats while the stream is open", func() bool { return f.api.beats.Load() >= 3 })
	if got := testutil.ToFloat64(gauge); got != base+1 {
		t.Fatalf("ActiveTunnels{selkies} while connected = %v, want %v", got, base+1)
	}

	ws.Close()
	waitFor(t, "the stream to close", func() bool { return testutil.ToFloat64(gauge) == base })
	n := f.api.beats.Load()
	time.Sleep(50 * time.Millisecond)
	if got := f.api.beats.Load(); got != n || f.api.ended.Load() != 0 {
		t.Fatalf("after the close: beats %d then %d, %d EndSession", n, got, f.api.ended.Load())
	}
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}
