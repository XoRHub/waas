package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/wwt/internal/jwks"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

type fakeAPI struct {
	info  *proxy.ConnectionInfo
	calls atomic.Int32
}

func (f *fakeAPI) ConnectionInfo(context.Context, string) (*proxy.ConnectionInfo, error) {
	f.calls.Add(1)
	if f.info == nil {
		return nil, fmt.Errorf("no such session")
	}
	return f.info, nil
}

func (f *fakeAPI) EndSession(context.Context, string) {}

func (f *fakeAPI) Heartbeat(context.Context, string) {}

// fakeAnnex records what the mux hands it; refuse, when set, is what its
// Authorize answers.
type fakeAnnex struct {
	protocol, prefix string
	refuse           int

	authorized, served int
	claims             *auth.ConnectionClaims
	info               *proxy.ConnectionInfo
	sid, rest          string
}

func (a *fakeAnnex) Protocol() string { return a.protocol }

func (a *fakeAnnex) Prefix() string { return a.prefix }

func (a *fakeAnnex) Authorize(*auth.ConnectionClaims, *proxy.ConnectionInfo) (int, string) {
	a.authorized++
	if a.refuse != 0 {
		return a.refuse, "refused by the annex"
	}
	return 0, ""
}

func (a *fakeAnnex) ServeHTTP(w http.ResponseWriter, _ *http.Request, claims *auth.ConnectionClaims, info *proxy.ConnectionInfo, sid, rest string) {
	a.served++
	a.claims, a.info, a.sid, a.rest = claims, info, sid, rest
	fmt.Fprint(w, "SERVED "+a.protocol)
}

type fixture struct {
	mux    *Mux
	annex  *fakeAnnex
	api    *fakeAPI
	signer *auth.Signer
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatalf("generating signer: %v", err)
	}
	jwksServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(signer.JWKS())
	}))
	t.Cleanup(jwksServer.Close)
	f := &fixture{
		annex:  &fakeAnnex{protocol: "fake", prefix: "/fake/"},
		api:    &fakeAPI{info: &proxy.ConnectionInfo{Protocol: "fake", Hostname: "desk"}},
		signer: signer,
	}
	f.mux = NewMux("waas-test", jwks.NewClient(jwksServer.URL), f.api, f.annex)
	return f
}

func (f *fixture) token(t *testing.T, sid string, ttl time.Duration) string {
	t.Helper()
	token, err := f.signer.Sign(auth.NewConnectionClaims("waas-test", "u1", sid, "ws1", auth.ClipboardGrant{}, auth.FileTransferGrant{}, auth.AudioGrant{}, ttl))
	if err != nil {
		t.Fatalf("signing: %v", err)
	}
	return token
}

func (f *fixture) do(r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	f.mux.ServeHTTP(w, r)
	return w
}

func get(target string) *http.Request { return httptest.NewRequest(http.MethodGet, target, nil) }

func withCookie(r *http.Request, token string) *http.Request {
	r.AddCookie(&http.Cookie{Name: cookieName, Value: token})
	return r
}

// expect asserts the status and the exact http.Error body ("" skips the body).
func expect(t *testing.T, w *httptest.ResponseRecorder, status int, msg string) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("expected %d, got %d (%s)", status, w.Code, strings.TrimSpace(w.Body.String()))
	}
	if msg != "" && w.Body.String() != msg+"\n" {
		t.Fatalf("expected body %q, got %q", msg, w.Body.String())
	}
}

// Everything the mux refuses on its own never reaches the annex — neither
// its Authorize nor its ServeHTTP — and never sets the session cookie.
func TestGenericRefusalsNeverReachTheAnnex(t *testing.T) {
	f := newFixture(t)
	valid := f.token(t, "sess-1", time.Minute)
	expired := f.token(t, "sess-1", -time.Minute)
	crossOrigin := get("/fake/sess-1/stream?token=" + valid)
	crossOrigin.Header.Set("Upgrade", "WebSocket")
	crossOrigin.Header.Set("Origin", "https://evil.example")
	opaqueOrigin := get("/fake/sess-1/stream?token=" + valid)
	opaqueOrigin.Header.Set("Upgrade", "websocket")
	opaqueOrigin.Header.Set("Origin", "null")

	for name, tc := range map[string]struct {
		req    *http.Request
		status int
		msg    string
	}{
		"unmatched prefix":       {get("/other/sess-1/x?token=" + valid), http.StatusNotFound, "404 page not found"},
		"prefix without session": {get("/fake/?token=" + valid), http.StatusNotFound, "404 page not found"},
		// %00 decodes to a NUL in URL.Path; refused before any token check.
		"NUL in the path":       {get("/fake/sess-1/Downloads%00x?token=" + valid), http.StatusBadRequest, "invalid request path"},
		"cross-origin upgrade":  {crossOrigin, http.StatusForbidden, "cross-origin WebSocket refused"},
		"opaque-origin upgrade": {opaqueOrigin, http.StatusForbidden, "cross-origin WebSocket refused"},
		"no token":              {get("/fake/sess-1/x"), http.StatusUnauthorized, "invalid connection token"},
		"garbage token":         {get("/fake/sess-1/x?token=garbage"), http.StatusUnauthorized, "invalid connection token"},
		"expired token":         {get("/fake/sess-1/x?token=" + expired), http.StatusUnauthorized, "invalid connection token"},
		"expired cookie":        {withCookie(get("/fake/sess-1/x"), expired), http.StatusUnauthorized, "invalid connection token"},
		// The query token wins even when it is the bad one of the two.
		"garbage query over a valid cookie": {withCookie(get("/fake/sess-1/x?token=garbage"), valid), http.StatusUnauthorized, "invalid connection token"},
		"token for another session":         {get("/fake/sess-2/x?token=" + valid), http.StatusForbidden, "token does not match this session"},
	} {
		t.Run(name, func(t *testing.T) {
			w := f.do(tc.req)
			expect(t, w, tc.status, tc.msg)
			if len(w.Result().Cookies()) != 0 {
				t.Error("a refused request must not set a cookie")
			}
		})
	}
	if f.annex.authorized != 0 || f.annex.served != 0 {
		t.Fatalf("the annex must not be reached: authorized=%d served=%d", f.annex.authorized, f.annex.served)
	}
	if f.api.calls.Load() != 0 {
		t.Fatalf("the session must not be resolved before the token is accepted; got %d calls", f.api.calls.Load())
	}
}

func TestUnresolvableSessionIs409(t *testing.T) {
	f := newFixture(t)
	f.api.info = nil
	w := f.do(get("/fake/sess-1/x?token=" + f.token(t, "sess-1", time.Minute)))
	expect(t, w, http.StatusConflict, "session cannot be connected")
	if f.annex.authorized != 0 || f.annex.served != 0 {
		t.Fatalf("the annex must not be reached: authorized=%d served=%d", f.annex.authorized, f.annex.served)
	}
}

// The annex's own refusal is answered as is, and it is never served — nor
// handed a cookie that would authenticate its subresource requests.
func TestAnnexRefusalIsNotServed(t *testing.T) {
	f := newFixture(t)
	f.annex.refuse = http.StatusConflict
	w := f.do(get("/fake/sess-1/x?token=" + f.token(t, "sess-1", time.Minute)))
	expect(t, w, http.StatusConflict, "refused by the annex")
	if f.annex.authorized != 1 || f.annex.served != 0 {
		t.Fatalf("expected Authorize alone: authorized=%d served=%d", f.annex.authorized, f.annex.served)
	}
	if len(w.Result().Cookies()) != 0 {
		t.Error("a refused request must not set a cookie")
	}
}

// A query token is the first hit: the annex is served with the resolved
// session, and the mux answers with the cookie scoped to this annex's
// prefix + session (no trailing slash).
func TestQueryTokenServesAndSetsTheScopedCookie(t *testing.T) {
	f := newFixture(t)
	token := f.token(t, "sess-1", time.Minute)
	w := f.do(get("/fake/sess-1/assets/app.js?token=" + token))
	expect(t, w, http.StatusOK, "")
	if w.Body.String() != "SERVED fake" {
		t.Fatalf("expected the annex's answer, got %q", w.Body.String())
	}
	a := f.annex
	if a.authorized != 1 || a.served != 1 || a.sid != "sess-1" || a.rest != "/assets/app.js" || a.info != f.api.info || a.claims.SessionID != "sess-1" {
		t.Fatalf("unexpected hand-off to the annex: %+v", a)
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("expected exactly the session cookie, got %v", cookies)
	}
	c := cookies[0]
	if c.Name != "waas_annex" || c.Value != token || c.Path != "/fake/sess-1" || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Secure {
		t.Fatalf("unexpected session cookie: %+v", c)
	}

	// Behind a TLS-terminating proxy the cookie is Secure.
	r := get("/fake/sess-1/?token=" + token)
	r.Header.Set("X-Forwarded-Proto", "https")
	if cookies = f.do(r).Result().Cookies(); len(cookies) != 1 || !cookies[0].Secure {
		t.Fatalf("expected a Secure cookie behind https, got %v", cookies)
	}
}

// Subresource requests authenticate with the cookie alone, and only a
// query-token hit (re-)sets it.
func TestCookieAloneServesWithoutResettingIt(t *testing.T) {
	f := newFixture(t)
	w := f.do(withCookie(get("/fake/sess-1/x"), f.token(t, "sess-1", time.Minute)))
	expect(t, w, http.StatusOK, "")
	if f.annex.served != 1 {
		t.Fatal("expected the annex to be served on cookie auth")
	}
	if len(w.Result().Cookies()) != 0 {
		t.Error("cookie auth must not re-set the cookie")
	}
}

// Reconnection: a fresh query token beats the stale cookie the browser
// still holds, and replaces it.
func TestFreshQueryTokenBeatsExpiredCookie(t *testing.T) {
	f := newFixture(t)
	fresh := f.token(t, "sess-1", time.Minute)
	w := f.do(withCookie(get("/fake/sess-1/x?token="+fresh), f.token(t, "sess-1", -time.Minute)))
	expect(t, w, http.StatusOK, "")
	if cookies := w.Result().Cookies(); len(cookies) != 1 || cookies[0].Value != fresh {
		t.Fatalf("the cookie must be re-set from the fresh token, got %v", cookies)
	}
}

// The cookie refresh of every annex: the mux re-sets the cookie from the
// fresh query token and answers itself, the annex (hence the desktop) is
// not touched; a refused token gets no cookie.
func TestSessionRouteRefreshesTheCookieWithoutTheAnnex(t *testing.T) {
	f := newFixture(t)
	fresh := f.token(t, "sess-1", time.Minute)
	for _, target := range []string{"/fake/sess-1/waas/session", "/fake/sess-1/waas//./session"} {
		w := f.do(withCookie(get(target+"?token="+fresh), f.token(t, "sess-1", -time.Minute)))
		cookies := w.Result().Cookies()
		if w.Code != http.StatusNoContent || len(cookies) != 1 || cookies[0].Value != fresh || cookies[0].Path != "/fake/sess-1" {
			t.Fatalf("%s: got %d, cookies %+v", target, w.Code, cookies)
		}
	}
	if f.annex.served != 0 {
		t.Fatalf("the refresh must not reach the annex, served %d", f.annex.served)
	}
	w := f.do(get("/fake/sess-1/waas/session?token=" + f.token(t, "sess-2", time.Minute)))
	if w.Code != http.StatusForbidden || len(w.Result().Cookies()) != 0 {
		t.Fatalf("a mismatched token: got %d, cookies %+v", w.Code, w.Result().Cookies())
	}
	f.annex.refuse = http.StatusConflict
	if w := f.do(get("/fake/sess-1/waas/session?token=" + fresh)); w.Code != http.StatusConflict || len(w.Result().Cookies()) != 0 {
		t.Fatalf("a session the annex refuses: got %d, cookies %+v", w.Code, w.Result().Cookies())
	}
}

// framedAnnex is a fakeAnnex whose client is a page of the desktop's.
type framedAnnex struct{ *fakeAnnex }

func (framedAnnex) ClientPage() (string, string) { return "client.html", "#client-root" }

// The wrapper page of a framed annex is the mux's own answer, under the
// same gate as everything else: the annex, hence the desktop, never serves
// that path. It frames the client of this session with the page's own
// query but the token, and may run nothing but the script it carries.
func TestFramePageIsServedByTheMuxNotTheAnnex(t *testing.T) {
	f := newFixture(t)
	f.mux.annexes = []Annex{framedAnnex{f.annex}}
	token := f.token(t, "sess-1", time.Minute)

	for _, target := range []string{"/fake/sess-1/waas/frame", "/fake/sess-1//waas/./frame/"} {
		w := f.do(get(target + "?path=p/x&token=" + token + "&a=%22%3E"))
		expect(t, w, http.StatusOK, "")
		body := w.Body.String()
		if !strings.Contains(body, ` src="/fake/sess-1/client.html?a=%22%3E&amp;path=p%2Fx" data-ready="#client-root"`) {
			t.Fatalf("%s: the page must frame this session's client, without the token: %s", target, body)
		}
		if strings.Contains(body, token) {
			t.Fatalf("%s: the token must not be handed to the client", target)
		}
		_, script, _ := strings.Cut(body, "<script>")
		script, _, _ = strings.Cut(script, "</script>")
		sum := sha256.Sum256([]byte(script))
		csp := w.Header().Get("Content-Security-Policy")
		for _, want := range []string{
			"default-src 'none'",
			"script-src 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "';",
			"frame-src 'self'",
			"frame-ancestors 'self'",
		} {
			if !strings.Contains(csp, want) {
				t.Errorf("%s: CSP %q lacks %q", target, csp, want)
			}
		}
		if strings.Contains(csp, "unsafe") || w.Header().Get("X-Content-Type-Options") != "nosniff" ||
			w.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Errorf("%s: unexpected headers %v", target, w.Header())
		}
		// The cookie that authenticates the client's own requests.
		if cookies := w.Result().Cookies(); len(cookies) != 1 || cookies[0].Path != "/fake/sess-1" {
			t.Errorf("%s: expected the session cookie, got %v", target, cookies)
		}
	}
	if f.annex.served != 0 {
		t.Fatalf("the wrapper page must not reach the annex, served %d", f.annex.served)
	}

	expect(t, f.do(get("/fake/sess-1/waas/frame")), http.StatusUnauthorized, "invalid connection token")
	f.annex.refuse = http.StatusConflict
	expect(t, f.do(get("/fake/sess-1/waas/frame?token="+token)), http.StatusConflict, "refused by the annex")
}

// A desktop's page must not install a service worker: it would answer for
// the session's subtree, the wrapper page included. The browser names the
// fetch of a worker's script, which never reaches the annex.
func TestServiceWorkerScriptIsRefused(t *testing.T) {
	f := newFixture(t)
	r := get("/fake/sess-1/sw.js?token=" + f.token(t, "sess-1", time.Minute))
	r.Header.Set("Service-Worker", "script")
	expect(t, f.do(r), http.StatusForbidden, "service workers are not allowed here")
	if f.annex.served != 0 {
		t.Fatalf("the worker's script must not reach the annex, served %d", f.annex.served)
	}
}

// An annex without a client page of the desktop's (the waas-agent's) has
// no wrapper page: the path is its own.
func TestFramePathBelongsToAnUnframedAnnex(t *testing.T) {
	f := newFixture(t)
	w := f.do(get("/fake/sess-1/waas/frame?token=" + f.token(t, "sess-1", time.Minute)))
	if w.Body.String() != "SERVED fake" {
		t.Fatalf("expected the annex's answer, got %q", w.Body.String())
	}
}

// A bare /{prefix}/{sid} (no trailing slash) is the annex's index page.
func TestBareSessionPathIsTheIndex(t *testing.T) {
	f := newFixture(t)
	expect(t, f.do(get("/fake/sess-1?token="+f.token(t, "sess-1", time.Minute))), http.StatusOK, "")
	if f.annex.sid != "sess-1" || f.annex.rest != "/" {
		t.Fatalf("expected sess-1 and /, got %q and %q", f.annex.sid, f.annex.rest)
	}
}

// A same-origin WebSocket upgrade (host AND port) and an Origin-less one
// (health probes) go through; a plain request is never origin-checked.
func TestSameOriginAndOriginlessUpgradesPass(t *testing.T) {
	f := newFixture(t)
	token := f.token(t, "sess-1", time.Minute)
	for name, tc := range map[string]struct {
		upgrade, origin string
		want            int
	}{
		"same origin":                  {"websocket", "http://example.com", http.StatusOK},
		"no origin":                    {"websocket", "", http.StatusOK},
		"same host, other port":        {"websocket", "http://example.com:8443", http.StatusForbidden},
		"cross-origin without upgrade": {"", "https://evil.example", http.StatusOK},
	} {
		t.Run(name, func(t *testing.T) {
			r := get("/fake/sess-1/stream?token=" + token) // Host: example.com
			if tc.upgrade != "" {
				r.Header.Set("Upgrade", tc.upgrade)
			}
			if tc.origin != "" {
				r.Header.Set("Origin", tc.origin)
			}
			expect(t, f.do(r), tc.want, "")
		})
	}
}

// One page load is dozens of requests: the session is resolved once.
func TestConnectionInfoIsCached(t *testing.T) {
	f := newFixture(t)
	token := f.token(t, "sess-1", time.Minute)
	for range 3 {
		expect(t, f.do(get("/fake/sess-1/x?token="+token)), http.StatusOK, "")
	}
	if got := f.api.calls.Load(); got != 1 {
		t.Fatalf("expected one ConnectionInfo call for a burst, got %d", got)
	}
}

// The cache holds the desktop Basic password: an expired entry is evicted
// on the next cache write, not kept for the process lifetime.
func TestConnectionInfoEvictsExpiredEntries(t *testing.T) {
	f := newFixture(t)
	f.mux.infos["stale"] = cachedInfo{info: &proxy.ConnectionInfo{}, expires: time.Now().Add(-time.Second)}

	if _, err := f.mux.connectionInfo(context.Background(), "sess-1"); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.mux.infos["stale"]; ok {
		t.Fatal("expired cache entry must be evicted")
	}
	if _, ok := f.mux.infos["sess-1"]; !ok {
		t.Fatal("fresh entry must be cached")
	}
}

// Each annex is mounted at its own prefix, on the mux and on the top-level
// ServeMux alike, and the session cookie is scoped to the prefix of the
// annex that served — not to another registered annex's.
func TestRoutesToTheAnnexOfThePrefix(t *testing.T) {
	f := newFixture(t)
	other := &fakeAnnex{protocol: "other", prefix: "/other/"}
	f.mux.annexes = append(f.mux.annexes, other)
	top := http.NewServeMux()
	f.mux.Register(top)

	token := f.token(t, "sess-1", time.Minute)
	for target, want := range map[string]struct{ body, cookiePath string }{
		"/fake/sess-1/x?token=" + token:  {"SERVED fake", "/fake/sess-1"},
		"/other/sess-1/x?token=" + token: {"SERVED other", "/other/sess-1"},
	} {
		w := httptest.NewRecorder()
		top.ServeHTTP(w, get(target))
		if w.Code != http.StatusOK || w.Body.String() != want.body {
			t.Fatalf("%s: expected %q, got %d %q", target, want.body, w.Code, w.Body.String())
		}
		if cookies := w.Result().Cookies(); len(cookies) != 1 || cookies[0].Path != want.cookiePath {
			t.Fatalf("%s: expected one cookie scoped to %q, got %v", target, want.cookiePath, cookies)
		}
	}
	if f.annex.served != 1 || other.served != 1 {
		t.Fatalf("each annex must be served once: fake=%d other=%d", f.annex.served, other.served)
	}
	w := httptest.NewRecorder()
	top.ServeHTTP(w, get("/unmounted/sess-1/x?token="+token))
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 off every prefix, got %d", w.Code)
	}
}

// Upstream is every annex's relay. The desktop only ever sees the injected
// Basic pair, whatever Authorization the client sent, and two response
// headers never reach the browser: the annex content is same-origin with
// the portal, so a desktop must neither widen a service worker's scope
// past its session path nor raise the browser's Basic prompt on the
// portal's origin.
func TestUpstreamInjectsBasicAndStripsOriginWideHeaders(t *testing.T) {
	var user, pass string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, _ = r.BasicAuth()
		w.Header().Set("Service-Worker-Allowed", "/")
		w.Header().Set("WWW-Authenticate", `Basic realm="desktop"`)
		w.Header().Set("X-Kept", "yes")
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	for protocol, want := range map[string]string{"kasmvnc": "kasm_user", "selkies": "abc"} {
		info := &proxy.ConnectionInfo{Protocol: protocol, Password: "injected-pw"}
		r := get("/x")
		r.SetBasicAuth("mallory", "guess")
		w := httptest.NewRecorder()
		Upstream("fake", http.DefaultTransport, target, info, "sess-1", "/x", http.StatusBadGateway, "unreachable").ServeHTTP(w, r)
		if user != want || pass != "injected-pw" {
			t.Errorf("%s: the upstream got %q:%q, want the injected %q:%q", protocol, user, pass, want, "injected-pw")
		}
		h := w.Result().Header
		if w.Code != http.StatusUnauthorized || h.Get("X-Kept") != "yes" {
			t.Errorf("%s: the rest of the answer must be relayed, got %d %v", protocol, w.Code, h)
		}
		if h.Get("Service-Worker-Allowed") != "" || h.Get("WWW-Authenticate") != "" {
			t.Errorf("%s: Service-Worker-Allowed and WWW-Authenticate must not reach the browser, got %v", protocol, h)
		}
	}
}

// twoHosts is the fixture with the desktops on a hostname of their own:
// a framed annex under /fake/, a portal-side one under /agent/.
func twoHosts(t *testing.T, portal, desktops string) *fixture {
	f := newFixture(t)
	f.mux.annexes = []Annex{framedAnnex{f.annex}, &fakeAnnex{protocol: "agent", prefix: "/agent/"}}
	f.mux.WithHosts(portal, desktops)
	return f
}

func onHost(r *http.Request, host string) *http.Request {
	r.Host = host
	return r
}

// With a hostname for the desktops, their pages are served there and
// nowhere else, and nothing else is served there: a desktop's page keeps
// no URL on the portal's origin, and finds none of the portal's routes on
// its own. Without one, the guard is not even in the way.
func TestGuardKeepsTheTwoHostnamesApart(t *testing.T) {
	passed := false
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { passed = true })
	for _, tc := range []struct {
		portal, desktops, host, target string
		want                           bool
	}{
		{"waas.example.com", "desktops.example.com", "waas.example.com", "/fake/sess-1/x", false},
		{"waas.example.com", "desktops.example.com", "waas.example.com:8443", "/fake/sess-1/waas/frame", false},
		{"waas.example.com", "desktops.example.com", "waas.example.com", "/fake/", false},
		{"waas.example.com", "desktops.example.com", "desktops.example.com", "/fake/sess-1/x", true},
		{"waas.example.com", "desktops.example.com", "Desktops.Example.com:8443", "/fake/sess-1/x", true},
		{"waas.example.com", "desktops.example.com", "desktops.example.com", "/agent/sess-1/waas/files", false},
		{"waas.example.com", "desktops.example.com", "desktops.example.com", "/ws", false},
		{"waas.example.com", "desktops.example.com", "desktops.example.com", "/healthz", false},
		{"waas.example.com", "desktops.example.com", "waas.example.com", "/agent/sess-1/waas/files", true},
		{"waas.example.com", "desktops.example.com", "waas.example.com", "/ws", true},
		// A probe, or anything else that is not the desktops' name.
		{"waas.example.com", "desktops.example.com", "10.42.0.7:8081", "/healthz", true},
		{"waas.example.com", "desktops.example.com", "evil.example", "/fake/sess-1/x", false},
		// One hostname: as before.
		{"", "", "waas.example.com", "/fake/sess-1/x", true},
		{"", "", "waas.example.com", "/ws", true},
	} {
		f := twoHosts(t, tc.portal, tc.desktops)
		passed = false
		w := httptest.NewRecorder()
		f.mux.Guard(next).ServeHTTP(w, onHost(get(tc.target), tc.host))
		if passed != tc.want || !passed && w.Code != http.StatusNotFound {
			t.Errorf("desktops %q, %s%s: passed=%v (%d), want %v", tc.desktops, tc.host, tc.target, passed, w.Code, tc.want)
		}
	}
}

// On the desktops' hostname the portal is another origin: the wrapper
// page is told which (scheme and port of the request, as the first proxy
// saw them) and may be framed by it alone, and the cookie
// refresh, the one route the portal fetches there, answers that exact
// origin with credentials. Nothing else gets a CORS answer.
func TestDesktopsHostNamesThePortalOrigin(t *testing.T) {
	for _, tc := range []struct {
		portal, desktops, host, proto, origin string
	}{
		{"waas.example.com", "desktops.example.com", "desktops.example.com", "https", "https://waas.example.com"},
		{"waas.127.0.0.1.nip.io", "desktops.waas.127.0.0.1.nip.io", "desktops.waas.127.0.0.1.nip.io:8080", "", "http://waas.127.0.0.1.nip.io:8080"},
		{"waas.127.0.0.1.nip.io", "desktops.waas.127.0.0.1.nip.io", "desktops.waas.127.0.0.1.nip.io:8443", "https", "https://waas.127.0.0.1.nip.io:8443"},
		{"waas.example.com", "desktops.example.com", "desktops.example.com", "https, http", "https://waas.example.com"},
	} {
		f := twoHosts(t, tc.portal, tc.desktops)
		token := f.token(t, "sess-1", time.Minute)
		do := func(target, origin string) *httptest.ResponseRecorder {
			r := onHost(get(target+"?token="+token), tc.host)
			if tc.proto != "" {
				r.Header.Set("X-Forwarded-Proto", tc.proto)
			}
			if origin != "" {
				r.Header.Set("Origin", origin)
			}
			return f.do(r)
		}

		w := do("/fake/sess-1/waas/frame", "")
		if !strings.Contains(w.Body.String(), ` data-ready="#client-root" data-portal="`+tc.origin+`">`) {
			t.Errorf("%s: the page must be told the portal's origin %s: %s", tc.host, tc.origin, w.Body)
		}
		// Delegated by name: on another origin than the portal's nothing
		// is granted by default (KasmVNC's extra displays).
		if !strings.Contains(w.Body.String(), "; window-management; keyboard-map; screen-wake-lock\"") {
			t.Errorf("%s: the client must be allowed window-management, keyboard-map and screen-wake-lock: %s", tc.host, w.Body)
		}
		if csp := w.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "; frame-ancestors "+tc.origin+";") || !strings.Contains(csp, "frame-src 'self'") {
			t.Errorf("%s: the page must be framed by %s alone, got %q", tc.host, tc.origin, csp)
		}

		w = do("/fake/sess-1/waas/session", tc.origin)
		h := w.Header()
		if w.Code != http.StatusNoContent || h.Get("Access-Control-Allow-Origin") != tc.origin ||
			h.Get("Access-Control-Allow-Credentials") != "true" || h.Get("Vary") != "Origin" || len(w.Result().Cookies()) != 1 {
			t.Errorf("%s: the portal's cookie refresh: got %d %v", tc.host, w.Code, h)
		}
		for name, w := range map[string]*httptest.ResponseRecorder{
			"another site":       do("/fake/sess-1/waas/session", "https://evil.example"),
			"the desktops' page": do("/fake/sess-1/waas/session", "https://"+tc.host),
			"an opaque origin":   do("/fake/sess-1/waas/session", "null"),
			"not the session":    do("/fake/sess-1/x", tc.origin),
			"not a framed annex": do("/agent/sess-1/waas/session", tc.origin),
			"the wrapper page":   do("/fake/sess-1/waas/frame", tc.origin),
		} {
			if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
				t.Errorf("%s, %s: no cross-origin answer expected, got %q", tc.host, name, got)
			}
		}

		// A refusal is answered to the portal too: without it the portal
		// could not read the status that tells it the session ended.
		r := onHost(get("/fake/sess-1/waas/session"), tc.host)
		r.Header.Set("X-Forwarded-Proto", tc.proto)
		r.Header.Set("Origin", tc.origin)
		if w := f.do(r); w.Code != http.StatusUnauthorized || w.Header().Get("Access-Control-Allow-Origin") != tc.origin {
			t.Errorf("%s: a refused refresh must be readable by the portal: got %d %v", tc.host, w.Code, w.Header())
		}
	}

	// One hostname: no CORS, the portal is the page's own origin.
	f := newFixture(t)
	f.mux.annexes = []Annex{framedAnnex{f.annex}}
	r := get("/fake/sess-1/waas/session?token=" + f.token(t, "sess-1", time.Minute))
	r.Header.Set("Origin", "http://example.com")
	if h := f.do(r).Header(); h.Get("Access-Control-Allow-Origin") != "" || h.Get("Vary") != "" {
		t.Errorf("one hostname: no CORS answer expected, got %v", h)
	}
	if body := f.do(get("/fake/sess-1/waas/frame?token=" + f.token(t, "sess-1", time.Minute))).Body.String(); strings.Contains(body, "data-portal") {
		t.Errorf("one hostname: the page's portal is its own origin: %s", body)
	}
}

// A client's own framing rule names every ancestor and only knows its
// origin (Selkies: frame-ancestors 'self'): with the portal on another
// one, wwt puts the portal next to it, in the client's policy or in one
// of its own, and leaves the answer alone on one hostname.
func TestUpstreamLetsThePortalFrameTheClientAcrossOrigins(t *testing.T) {
	var sent http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		for k, v := range sent {
			w.Header()[k] = v
		}
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	const portal = "https://waas.example.com"
	const allowed = "frame-ancestors 'self' " + portal
	for name, tc := range map[string]struct {
		portal string
		sent   http.Header
		want   []string
	}{
		"selkies": {portal, http.Header{"Content-Security-Policy": {"frame-ancestors 'self'"}}, []string{allowed}},
		"among other directives": {portal,
			http.Header{"Content-Security-Policy": {"default-src 'self'; Frame-Ancestors 'none' ; img-src *", "script-src 'self'"}},
			[]string{"default-src 'self'; " + allowed + "; img-src *", "script-src 'self'"}},
		"no rule, an X-Frame-Options": {portal, http.Header{"X-Frame-Options": {"SAMEORIGIN"}, "Content-Security-Policy": {"img-src *"}},
			[]string{"img-src *", allowed}},
		"one hostname": {"", http.Header{"X-Frame-Options": {"SAMEORIGIN"}, "Content-Security-Policy": {"frame-ancestors 'self'"}},
			[]string{"frame-ancestors 'self'"}},
	} {
		sent = tc.sent
		r := get("/x")
		if tc.portal != "" {
			r = r.WithContext(context.WithValue(r.Context(), portalKey{}, tc.portal))
		}
		w := httptest.NewRecorder()
		Upstream("fake", http.DefaultTransport, target, &proxy.ConnectionInfo{Protocol: "selkies"}, "sess-1", "/x", http.StatusBadGateway, "unreachable").ServeHTTP(w, r)
		h := w.Result().Header
		if got := h.Values("Content-Security-Policy"); strings.Join(got, "\n") != strings.Join(tc.want, "\n") {
			t.Errorf("%s: got policies %q, want %q", name, got, tc.want)
		}
		if got := h.Get("X-Frame-Options"); (got != "") != (tc.portal == "" && tc.sent.Get("X-Frame-Options") != "") {
			t.Errorf("%s: unexpected X-Frame-Options %q", name, got)
		}
	}
}
