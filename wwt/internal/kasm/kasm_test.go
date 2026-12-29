package kasm

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/cookiejar"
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
	if f.info == nil {
		return nil, fmt.Errorf("no such session")
	}
	return f.info, nil
}

func (f *fakeAPI) EndSession(context.Context, string) { f.ended.Add(1) }

func (f *fakeAPI) Heartbeat(context.Context, string) { f.beats.Add(1) }

// newFakeKasmVNC mimics the kasmweb images' endpoint: HTTPS with a
// self-signed cert, HTTP Basic before anything else, an Origin-requiring
// /websockify that speaks one binary frame, static files elsewhere. It
// also asserts what must NEVER reach the workspace container: the
// platform cookie and the token query parameter.
func newFakeKasmVNC(t *testing.T) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	upgrader := websocket.Upgrader{
		Subprotocols: []string{"binary"},
		CheckOrigin:  func(*http.Request) bool { return true },
	}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if u, p, ok := r.BasicAuth(); !ok || u != "kasm_user" || p != "vnc-pw-1" {
			w.Header().Set("WWW-Authenticate", `Basic realm="Websockify"`)
			http.Error(w, "401", http.StatusUnauthorized)
			return
		}
		if r.Header.Get("Cookie") != "" {
			t.Errorf("platform cookie leaked upstream: %q", r.Header.Get("Cookie"))
		}
		if r.URL.Query().Get("token") != "" {
			t.Error("token query parameter leaked upstream")
		}
		w.Header().Add("Set-Cookie", "kasm_own=abc; Path=/")
		if r.URL.Path == "/websockify" {
			// KasmVNC's parse_handshake rejects Origin-less upgrades.
			if r.Header.Get("Origin") == "" {
				http.Error(w, "404", http.StatusNotFound)
				return
			}
			ws, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer ws.Close()
			_ = ws.WriteMessage(websocket.BinaryMessage, []byte("RFB 003.008\n"))
			for { // echo until the client goes away
				mt, msg, err := ws.ReadMessage()
				if err != nil {
					return
				}
				if err := ws.WriteMessage(mt, msg); err != nil {
					return
				}
			}
		}
		fmt.Fprintf(w, "KASM_PAGE %s", r.URL.Path)
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

func newTestHandler(t *testing.T, api proxy.APIClient) (*Handler, *auth.Signer) {
	t.Helper()
	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatalf("generating signer: %v", err)
	}
	jwksServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(signer.JWKS())
	}))
	t.Cleanup(jwksServer.Close)
	return NewHandler("waas-test", jwks.NewClient(jwksServer.URL), api), signer
}

func kasmInfo(t *testing.T, upstream *httptest.Server) *proxy.ConnectionInfo {
	t.Helper()
	u, _ := url.Parse(upstream.URL)
	port, _ := strconv.Atoi(u.Port())
	return &proxy.ConnectionInfo{
		Protocol: "kasmvnc",
		Hostname: u.Hostname(),
		Port:     int32(port),
		Password: "vnc-pw-1",
	}
}

func connectionToken(t *testing.T, signer *auth.Signer, sid string) string {
	t.Helper()
	token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "u1", sid, "ws1", auth.ClipboardGrant{}, auth.FileTransferGrant{}, auth.AudioGrant{}, time.Minute))
	if err != nil {
		t.Fatalf("signing: %v", err)
	}
	return token
}

func TestRejectsBadTokens(t *testing.T) {
	upstream, hits := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	// No token at all.
	resp, err := http.Get(server.URL + "/p/kasmvnc/sess-1/vnc.html")
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}

	// Valid token, WRONG session: must not cross over.
	token := connectionToken(t, signer, "sess-1")
	resp, err = http.Get(server.URL + "/p/kasmvnc/sess-2/vnc.html?token=" + token)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for session mismatch, got %d", resp.StatusCode)
	}

	if hits.Load() != 0 {
		t.Fatalf("upstream must never be touched on auth failure; got %d hits", hits.Load())
	}
}

func TestServesPageWithScopedCookieAndInjectedBasic(t *testing.T) {
	upstream, _ := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	token := connectionToken(t, signer, "sess-1")
	resp, err := http.Get(server.URL + "/p/kasmvnc/sess-1/vnc.html?token=" + token)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	body := readAll(t, resp)
	if resp.StatusCode != http.StatusOK || body != "KASM_PAGE /vnc.html" {
		t.Fatalf("expected proxied page, got %d %q", resp.StatusCode, body)
	}

	var cookie *http.Cookie
	for _, c := range resp.Cookies() {
		if c.Name == cookieName {
			cookie = c
		}
	}
	if cookie == nil {
		t.Fatal("expected the session cookie to be set on the token request")
	}
	// A cookie the desktop sets would land on an origin every session
	// shares: only the gateway's own reaches the browser.
	if len(resp.Cookies()) != 1 {
		t.Fatalf("only the gateway's session-scoped cookie may be set, got %+v", resp.Cookies())
	}
	if cookie.Path != "/p/kasmvnc/sess-1" {
		t.Fatalf("cookie must be scoped to the session subtree, got path %q", cookie.Path)
	}

	// Subresource request: cookie only, no token — must still be proxied.
	req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/kasmvnc/sess-1/assets/app.js", nil)
	req.AddCookie(cookie)
	// The portal's own cookie comes along on one hostname: the fake
	// KasmVNC fails the test if any cookie reaches it.
	req.AddCookie(&http.Cookie{Name: "__Host-waas_session", Value: "portal-session"})
	resp2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET with cookie: %v", err)
	}
	body2 := readAll(t, resp2)
	if resp2.StatusCode != http.StatusOK || body2 != "KASM_PAGE /assets/app.js" {
		t.Fatalf("expected proxied asset via cookie auth, got %d %q", resp2.StatusCode, body2)
	}
}

func TestRejectsNonKasmSessions(t *testing.T) {
	upstream, hits := newFakeKasmVNC(t)
	info := kasmInfo(t, upstream)
	info.Protocol = "vnc" // a guacd session must stay on the guacd path
	handler, signer := newTestHandler(t, &fakeAPI{info: info})
	server := httptest.NewServer(handler)
	defer server.Close()

	token := connectionToken(t, signer, "sess-1")
	resp, err := http.Get(server.URL + "/p/kasmvnc/sess-1/vnc.html?token=" + token)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 for a non-kasmvnc session, got %d", resp.StatusCode)
	}
	if hits.Load() != 0 {
		t.Fatalf("upstream must not be touched for wrong-protocol sessions; got %d hits", hits.Load())
	}
}

func TestBlocksDownloadsPaths(t *testing.T) {
	upstream, hits := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	token := connectionToken(t, signer, "sess-1")
	// Prime the session cookie the way the iframe's first hit does.
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar}
	resp, err := client.Get(server.URL + "/p/kasmvnc/sess-1/vnc.html?token=" + token)
	if err != nil {
		t.Fatalf("priming GET: %v", err)
	}
	resp.Body.Close()
	priming := hits.Load()

	// Every shape of the downloads path — listing, subdirectory, and the
	// normalization tricks (case, trailing slash, dot, double slash,
	// embedded NUL) — must be refused, and the workspace container must
	// never be reached.
	cases := []struct {
		path string
		want int
	}{
		{"/api/downloads", http.StatusForbidden},
		{"/api/downloads/", http.StatusForbidden},
		{"/api/downloads?path=sub", http.StatusForbidden},
		{"/api/downloads/secret.txt", http.StatusForbidden},
		{"/API/Downloads", http.StatusForbidden},
		{"/api/./downloads", http.StatusForbidden},
		{"/api//downloads", http.StatusForbidden},
		// The kasmweb images' www/Downloads/Downloads → ~/Downloads symlink.
		{"/Downloads", http.StatusForbidden},
		{"/Downloads/", http.StatusForbidden},
		{"/Downloads/Downloads/secret.txt", http.StatusForbidden},
		{"/downloads/downloads/", http.StatusForbidden},
		{"/./Downloads//Downloads", http.StatusForbidden},
		// An embedded NUL truncates the upstream's own percent-decoder
		// past isDownloadsPath's exact/prefix match ("/Downloads\x00x" is
		// neither "/downloads" nor "/downloads/..."); rejected outright.
		{"/Downloads%00x", http.StatusBadRequest},
	}
	for _, tc := range cases {
		req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/kasmvnc/sess-1"+tc.path, nil)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("GET %s: %v", tc.path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != tc.want {
			t.Errorf("expected %d for %q, got %d", tc.want, tc.path, resp.StatusCode)
		}
	}
	if hits.Load() != priming {
		t.Fatalf("downloads API must never reach upstream; %d extra hits", hits.Load()-priming)
	}

	// A sibling /api endpoint must still proxy: the block is scoped to
	// downloads, not the whole API surface.
	req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/kasmvnc/sess-1/api/get_screenshot", nil)
	resp, err = client.Do(req)
	if err != nil {
		t.Fatalf("GET get_screenshot: %v", err)
	}
	body := readAll(t, resp)
	if resp.StatusCode != http.StatusOK || body != "KASM_PAGE /api/get_screenshot" {
		t.Fatalf("expected sibling /api endpoint to proxy, got %d %q", resp.StatusCode, body)
	}
}

func TestWebsocketPassthroughHeartbeatsWhileOpen(t *testing.T) {
	upstream, _ := newFakeKasmVNC(t)
	api := &fakeAPI{info: kasmInfo(t, upstream)}
	handler, signer := newTestHandler(t, api)
	handler.heartbeatEvery = 5 * time.Millisecond
	server := httptest.NewServer(handler)
	defer server.Close()
	gauge := metrics.ActiveTunnels.WithLabelValues(metrics.ProtocolKasm)
	base := testutil.ToFloat64(gauge)

	token := connectionToken(t, signer, "sess-1")
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/p/kasmvnc/sess-1/websockify?token=" + token
	dialer := websocket.Dialer{
		Subprotocols:    []string{"binary"},
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
	}
	// Browsers always send an Origin on WebSocket requests.
	ws, _, err := dialer.Dial(wsURL, http.Header{"Origin": []string{server.URL}})
	if err != nil {
		t.Fatalf("dialing through the proxy: %v", err)
	}

	_, msg, err := ws.ReadMessage()
	if err != nil {
		t.Fatalf("reading banner: %v", err)
	}
	if string(msg) != "RFB 003.008\n" {
		t.Fatalf("expected the KasmVNC banner through the proxy, got %q", msg)
	}
	// Round-trip one frame to prove the browser→desktop direction too.
	if err := ws.WriteMessage(websocket.BinaryMessage, []byte("ping-1")); err != nil {
		t.Fatalf("writing: %v", err)
	}
	if _, msg, err = ws.ReadMessage(); err != nil || string(msg) != "ping-1" {
		t.Fatalf("expected echo, got %q err=%v", msg, err)
	}

	// Live stream: an immediate heartbeat, then one per interval.
	waitFor(t, "heartbeats while the stream is open", func() bool { return api.beats.Load() >= 3 })

	// Closed stream: the heartbeats stop, and wwt never ends a kasmvnc
	// session itself — the api-server's sweeper does, once they stop.
	ws.Close()
	// The gauge drops only after the heartbeat goroutine is joined: no beat
	// can land past this point.
	waitFor(t, "the stream to close", func() bool { return testutil.ToFloat64(gauge) == base })
	n := api.beats.Load()
	time.Sleep(50 * time.Millisecond)
	if got := api.beats.Load(); got != n {
		t.Fatalf("heartbeats must stop once the stream closes: %d then %d", n, got)
	}
	if got := api.ended.Load(); got != 0 {
		t.Fatalf("wwt must not end a kasmvnc session, got %d EndSession", got)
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

func readAll(t *testing.T, resp *http.Response) string {
	t.Helper()
	defer resp.Body.Close()
	var sb strings.Builder
	buf := make([]byte, 4096)
	for {
		n, err := resp.Body.Read(buf)
		sb.Write(buf[:n])
		if err != nil {
			return sb.String()
		}
	}
}

// The cookie IS the connection JWT: once it expires, every page/asset/WS
// request must be rejected without touching the upstream.
func TestExpiredCookieIsRejected(t *testing.T) {
	upstream, hits := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	expired, err := signer.Sign(auth.NewConnectionClaims("waas-test", "u1", "sess-1", "ws1", auth.ClipboardGrant{}, auth.FileTransferGrant{}, auth.AudioGrant{}, -time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/kasmvnc/sess-1/assets/app.js", nil)
	req.AddCookie(&http.Cookie{Name: cookieName, Value: expired})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for an expired cookie, got %d", resp.StatusCode)
	}
	if hits.Load() != 0 {
		t.Fatalf("upstream must not be touched with an expired cookie; got %d hits", hits.Load())
	}
}

// Reconnection path: the frontend opens a new iframe with a FRESH query
// token while the browser still holds the stale cookie — the query must
// win and re-set the cookie.
func TestFreshQueryTokenBeatsExpiredCookie(t *testing.T) {
	upstream, _ := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	expired, err := signer.Sign(auth.NewConnectionClaims("waas-test", "u1", "sess-1", "ws1", auth.ClipboardGrant{}, auth.FileTransferGrant{}, auth.AudioGrant{}, -time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	fresh := connectionToken(t, signer, "sess-1")

	req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/kasmvnc/sess-1/vnc.html?token="+fresh, nil)
	req.AddCookie(&http.Cookie{Name: cookieName, Value: expired})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body := readAll(t, resp)
	if resp.StatusCode != http.StatusOK || body != "KASM_PAGE /vnc.html" {
		t.Fatalf("fresh query token must win over the stale cookie, got %d %q", resp.StatusCode, body)
	}
	refreshed := ""
	for _, c := range resp.Cookies() {
		if c.Name == cookieName {
			refreshed = c.Value
		}
	}
	if refreshed != fresh {
		t.Fatal("the session cookie must be re-set from the fresh token")
	}
}

// A WebSocket upgrade whose Origin is another site (or opaque) is refused
// before anything upstream; a same-origin one and an Origin-less one
// (health probes) go through.
func TestCrossOriginUpgradeRefused(t *testing.T) {
	upstream, kasmHits := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	token := connectionToken(t, signer, "sess-1")
	dialer := websocket.Dialer{Subprotocols: []string{"binary"}}
	const p = "/websockify"
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/p/kasmvnc/sess-1" + p + "?token=" + token
	for _, origin := range []string{"https://evil.example", "null", "http://127.0.0.1.evil.example"} {
		before := kasmHits.Load()
		_, resp, err := dialer.Dial(wsURL, http.Header{"Origin": []string{origin}})
		if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
			t.Errorf("%s from %s: expected 403, got err=%v resp=%v", p, origin, err, resp)
		}
		if kasmHits.Load() != before {
			t.Errorf("%s from %s: a cross-origin upgrade must reach nothing upstream", p, origin)
		}
	}
	for _, h := range []http.Header{{"Origin": []string{server.URL}}, nil} {
		ws, _, err := dialer.Dial(wsURL, h)
		if err != nil {
			t.Fatalf("%s with Origin %v: %v", p, h, err)
		}
		ws.Close()
	}
}

// A download grant lifts nothing on KasmVNC's own egress routes: the
// governed path is the sidecar, /api/downloads and /Downloads stay 403.
func TestDownloadsPathsStayBlockedWithGrant(t *testing.T) {
	upstream, hits := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "u1", "sess-1", "ws1", auth.ClipboardGrant{}, auth.FileTransferGrant{Upload: true, Download: true}, auth.AudioGrant{}, time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"/api/downloads", "/Downloads/Downloads/secret.txt"} {
		req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/kasmvnc/sess-1"+p, nil)
		req.AddCookie(&http.Cookie{Name: cookieName, Value: token})
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("expected 403 for %s even with a full grant, got %d", p, resp.StatusCode)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("downloads paths must never reach upstream; got %d hits", hits.Load())
	}
}

// The cookie refresh: a fresh query token re-sets the session cookie and
// answers 204 without touching KasmVNC; a bad or
// mismatched token is refused exactly like any kasm request.
func TestSessionRouteRefreshesTheCookie(t *testing.T) {
	upstream, kasmHits := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	expired, err := signer.Sign(auth.NewConnectionClaims("waas-test", "u1", "sess-1", "ws1", auth.ClipboardGrant{}, auth.FileTransferGrant{}, auth.AudioGrant{}, -time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	fresh := connectionToken(t, signer, "sess-1")
	req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/kasmvnc/sess-1/waas/session?token="+fresh, nil)
	req.AddCookie(&http.Cookie{Name: cookieName, Value: expired})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", resp.StatusCode)
	}
	var cookie *http.Cookie
	for _, c := range resp.Cookies() {
		if c.Name == cookieName {
			cookie = c
		}
	}
	if cookie == nil || cookie.Value != fresh || cookie.Path != "/p/kasmvnc/sess-1" || !cookie.HttpOnly {
		t.Fatalf("expected the scoped session cookie re-set from the fresh token, got %+v", cookie)
	}
	if kasmHits.Load() != 0 {
		t.Fatalf("the refresh must touch nothing upstream; kasm=%d", kasmHits.Load())
	}

	for _, tc := range []struct {
		token string
		want  int
	}{
		{expired, http.StatusUnauthorized},
		{"garbage", http.StatusUnauthorized},
		{connectionToken(t, signer, "sess-2"), http.StatusForbidden},
	} {
		resp, err := http.Get(server.URL + "/p/kasmvnc/sess-1/waas/session?token=" + tc.token)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != tc.want {
			t.Errorf("expected %d, got %d", tc.want, resp.StatusCode)
		}
		if len(resp.Cookies()) != 0 {
			t.Error("a refused token must not set a cookie")
		}
	}
}

// The wrapper page the portal embeds is WaaS's own: the desktop is never
// asked for it, and the page frames this session's vnc.html with the
// client's settings.
func TestWrapperPageIsNotTheDesktops(t *testing.T) {
	upstream, hits := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	resp, err := http.Get(server.URL + "/p/kasmvnc/sess-1/waas/frame?autoconnect=1&token=" + connectionToken(t, signer, "sess-1"))
	if err != nil {
		t.Fatal(err)
	}
	body := readAll(t, resp)
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, ` src="/p/kasmvnc/sess-1/vnc.html?autoconnect=1" data-ready="#noVNC_container"`) {
		t.Fatalf("got %d %q", resp.StatusCode, body)
	}
	if hits.Load() != 0 {
		t.Fatalf("the wrapper page must not reach the desktop; got %d hits", hits.Load())
	}
}

// The waas-agent's routes moved to /p/agent: under the kasmvnc session
// they are a 404 whatever the token grants, answered here — neither the
// sidecar (nothing relays to it from this annex any more) nor the
// desktop is reached.
func TestFormerAgentRoutesAreGone(t *testing.T) {
	upstream, hits := newFakeKasmVNC(t)
	handler, signer := newTestHandler(t, &fakeAPI{info: kasmInfo(t, upstream)})
	server := httptest.NewServer(handler)
	defer server.Close()

	token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "u1", "sess-1", "ws1", auth.ClipboardGrant{},
		auth.FileTransferGrant{Upload: true, Download: true}, auth.AudioGrant{Playback: true, Microphone: true}, time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/waas/files"},
		{http.MethodGet, "/waas/files/download?path=a.txt"},
		{http.MethodPost, "/waas/files/upload"},
		{http.MethodGet, "/waas/audio"},
		{http.MethodGet, "/waas/mic"},
		{http.MethodGet, "/waas"},
		{http.MethodGet, "/waas/"},
		{http.MethodGet, "/waas/anything"},
		{http.MethodGet, "//waas/./files"},
	} {
		req, _ := http.NewRequest(tc.method, server.URL+"/p/kasmvnc/sess-1"+tc.path, nil)
		req.AddCookie(&http.Cookie{Name: cookieName, Value: token})
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("%s %s: expected 404, got %d", tc.method, tc.path, resp.StatusCode)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("a former agent route must not reach the desktop; got %d hits", hits.Load())
	}
	// A sibling path that merely starts with the prefix letters is KasmVNC's.
	req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/kasmvnc/sess-1/waasx.js", nil)
	req.AddCookie(&http.Cookie{Name: cookieName, Value: token})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if body := readAll(t, resp); resp.StatusCode != http.StatusOK || body != "KASM_PAGE /waasx.js" {
		t.Fatalf("expected the KasmVNC page for /waasx.js, got %d %q", resp.StatusCode, body)
	}
}
