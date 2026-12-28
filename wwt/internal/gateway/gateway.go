// Package gateway is the common front of the annex protocols — the ones
// whose client is a whole web app reverse-proxied under
// {prefix}{sessionID}/… (KasmVNC, Selkies), unlike the guacd path's single
// WebSocket. The Mux does once, for every registered Annex, what none of
// them may get wrong: authenticate the request, pin it to its session and
// resolve that session. The annex only ever sees a request that passed.
//
// The security invariant is the guacd path's, unchanged: nothing reaches
// an annex before the platform connection JWT is validated. The first
// request authenticates with ?token=… (what the iframe URL carries); the
// mux answers with a session-scoped cookie so the page's subresource and
// WebSocket requests are authenticated too. The cookie value IS the JWT:
// stateless, same expiry. A desktop outlives that expiry, so the portal
// re-sets the cookie from a fresh token on a timer.
package gateway

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/wwt/internal/jwks"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

const (
	// cookieName is the gateway's session cookie, shared by every annex:
	// the cookie's Path (the annex's prefix + session) already keeps
	// protocols and sessions apart.
	cookieName = "waas_annex"
	// infoTTL bounds how long a resolved ConnectionInfo is reused. Asset
	// bursts (one page load ≈ dozens of requests) must not hammer the
	// internal API, but a paused/deleted workspace must stop resolving
	// quickly.
	infoTTL = 20 * time.Second
	// SessionPath, below every annex session ({prefix}{sessionID}/waas/session?token=…),
	// is the mux's own: it only re-sets the session cookie and answers 204.
	SessionPath = "/waas/session"
)

// Annex is one annex protocol's data plane behind the Mux.
type Annex interface {
	// Protocol is the protocol name the annex serves.
	Protocol() string
	// Prefix is where the annex is mounted: it serves {Prefix}{sessionID}/…
	Prefix() string
	// Authorize is the annex's own gate on an authenticated, resolved
	// session: 0 = allowed, otherwise the status and message to answer.
	Authorize(claims *auth.ConnectionClaims, info *proxy.ConnectionInfo) (status int, msg string)
	// ServeHTTP serves an authorized request; rest is the path below the
	// session, leading slash guaranteed and NUL-free.
	ServeHTTP(w http.ResponseWriter, r *http.Request, claims *auth.ConnectionClaims, info *proxy.ConnectionInfo, sid, rest string)
}

// PortalOnly is an Annex whose routes only the portal's own pages call
// (fetch, links, sockets): the mux refuses its requests a browser marks
// as coming from another page, the session route included. A GET the
// user started themselves (Sec-Fetch-Site: none: a pasted or bookmarked
// download link, a download manager) still passes: no page sees its
// answer. The desktop clients' annexes cannot be portal-only: their
// pages are loaded by navigation.
type PortalOnly interface{ PortalOnly() }

// Mux serves {prefix}{sessionID}/… for each registered Annex.
type Mux struct {
	issuer  string
	keys    *jwks.Client
	api     proxy.APIClient
	annexes []Annex
	// portal and desktops are the two hostnames of a split deployment
	// (WithHosts); both empty, everything is served on one.
	portal, desktops string

	mu    sync.Mutex
	infos map[string]cachedInfo
}

type cachedInfo struct {
	info    *proxy.ConnectionInfo
	expires time.Time
}

func NewMux(issuer string, keys *jwks.Client, api proxy.APIClient, annexes ...Annex) *Mux {
	return &Mux{issuer: issuer, keys: keys, api: api, annexes: annexes, infos: map[string]cachedInfo{}}
}

// WithHosts gives the desktops a hostname of their own: the Framed
// annexes (pages a desktop serves) answer there and nowhere else, so that
// such a page is on another origin than the portal and its API. Both are
// bare hostnames, on whatever port the browser used; portal is the one
// the portal is reached at.
func (m *Mux) WithHosts(portal, desktops string) *Mux {
	m.portal, m.desktops = portal, desktops
	return m
}

// Guard keeps the two hostnames apart, in front of every route of wwt:
// the desktops' host serves the Framed annexes and nothing else (no /ws,
// no waas-agent route), and the portal's refuses them. Without the
// second half a desktop's page would keep a way onto the portal's
// origin: its own URL there.
func (m *Mux) Guard(next http.Handler) http.Handler {
	if m.desktops == "" {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		annex, _, _, _ := m.route(r.URL.Path)
		if _, framed := annex.(Framed); framed != m.onDesktops(r) {
			http.Error(w, "not served on this hostname", http.StatusNotFound)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// onDesktops reports whether the request came in on the desktops' host,
// whatever the port.
func (m *Mux) onDesktops(r *http.Request) bool {
	name := r.Host
	if h, _, err := net.SplitHostPort(name); err == nil {
		name = h
	}
	return strings.EqualFold(name, m.desktops)
}

// portalOrigin is the portal's origin as the browser that sent r to the
// desktops' host knows it: the two names are one site behind one ingress,
// so the same scheme and the same port.
func (m *Mux) portalOrigin(r *http.Request) string {
	host := m.portal
	if _, port, err := net.SplitHostPort(r.Host); err == nil {
		host = net.JoinHostPort(host, port)
	}
	if auth.IsHTTPS(r) {
		return "https://" + host
	}
	return "http://" + host
}

type portalKey struct{}

// Register mounts the mux on every annex's prefix.
func (m *Mux) Register(mux *http.ServeMux) {
	for _, a := range m.annexes {
		mux.Handle(a.Prefix(), m)
	}
}

// ServeHTTP handles {prefix}{sessionID}/{path…}?token=….
func (m *Mux) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	annex, sid, rest, ok := m.route(r.URL.Path)
	if !ok {
		http.NotFound(w, r)
		return
	}
	// A NUL truncates an upstream's own percent-decoder: /Downloads%00x
	// decodes here to "/Downloads\x00x" — past an annex's exact/prefix path
	// match — but KasmVNC reads it as "/Downloads" and serves it anyway.
	// Reject outright.
	if strings.ContainsRune(rest, 0) {
		http.Error(w, "invalid request path", http.StatusBadRequest)
		return
	}
	// A service worker registered from a desktop's page would answer for
	// the session's whole subtree, the wrapper page included, and outlive
	// the session. No client needs one (KasmVNC 1.5.1, Selkies): the
	// browser names the fetch of a worker's script, which is refused.
	if r.Header.Get("Service-Worker") == "script" {
		http.Error(w, "service workers are not allowed here", http.StatusForbidden)
		return
	}
	// Cross-site WebSocket hijacking, in depth beyond the SameSite=Strict
	// cookie: browsers always send Origin on a WebSocket handshake, and
	// every legitimate one here (the annex client, framed by the wrapper
	// page of its own origin, the portal's own sockets) comes from the
	// very host it is sent to. An
	// absent Origin is a non-browser client (health probes) and passes.
	if IsWebSocketUpgrade(r) && !auth.OriginIsHost(r) {
		http.Error(w, "cross-origin WebSocket refused", http.StatusForbidden)
		return
	}
	// The cookie is SameSite=Strict, which a sibling subdomain (same site)
	// still gets attached. A WebSocket handshake is left to the Origin
	// check above, stricter and sent by every browser.
	userGET := r.Method == http.MethodGet && r.Header.Get("Sec-Fetch-Site") == "none"
	if _, only := annex.(PortalOnly); only && !IsWebSocketUpgrade(r) && !userGET && !auth.SameOriginRequest(r) {
		http.Error(w, "cross-origin request refused", http.StatusForbidden)
		return
	}

	// Two hostnames: the portal is another origin than this request's.
	// Its cookie refresh is the one cross-origin call answered, to that
	// exact origin, and a client's page may be framed under it.
	portal := ""
	if _, framed := annex.(Framed); framed && m.desktops != "" {
		portal = m.portalOrigin(r)
		if path.Clean(rest) == SessionPath {
			w.Header().Add("Vary", "Origin")
			if r.Header.Get("Origin") == portal {
				w.Header().Set("Access-Control-Allow-Origin", portal)
				w.Header().Set("Access-Control-Allow-Credentials", "true")
			}
		}
		r = r.WithContext(context.WithValue(ctx, portalKey{}, portal))
	}

	// 1. Authenticate: token query (first hit, the portal's cookie
	// request) or the session-scoped cookie (every page request).
	token := r.URL.Query().Get("token")
	fromQuery := token != ""
	if token == "" {
		if c, err := r.Cookie(cookieName); err == nil {
			token = c.Value
		}
	}
	claims, err := proxy.ValidateConnectionToken(ctx, m.keys, m.issuer, token)
	if err != nil {
		slog.WarnContext(ctx, "rejected annex request", "protocol", annex.Protocol(), "error", err, "remote", r.RemoteAddr)
		http.Error(w, "invalid connection token", http.StatusUnauthorized)
		return
	}
	// The token is minted for ONE session: a valid token for session A
	// must not reach session B's desktop.
	if claims.SessionID != sid {
		http.Error(w, "token does not match this session", http.StatusForbidden)
		return
	}

	// 2. Resolve the session (short cache: one page load is dozens of
	// asset requests).
	info, err := m.connectionInfo(ctx, sid)
	if err != nil {
		slog.ErrorContext(ctx, "resolving annex session", "protocol", annex.Protocol(), "session", sid, "error", err)
		http.Error(w, "session cannot be connected", http.StatusConflict)
		return
	}
	if status, msg := annex.Authorize(claims, info); status != 0 {
		http.Error(w, msg, status)
		return
	}

	if fromQuery {
		// Scope the cookie to THIS session's subtree so concurrent
		// sessions (split view) don't clobber each other's token.
		http.SetCookie(w, &http.Cookie{
			Name:     cookieName,
			Value:    token,
			Path:     annex.Prefix() + sid,
			Secure:   auth.IsHTTPS(r),
			HttpOnly: true,
			SameSite: http.SameSiteStrictMode,
		})
	}
	// The cookie refresh: the cookie above IS the connection JWT, and a
	// desktop outlives its TTL, so the portal re-sets it from a fresh token
	// on a timer and the annex client's own reconnects keep
	// authenticating. Nothing upstream is touched.
	if path.Clean(rest) == SessionPath {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if f, ok := annex.(Framed); ok && path.Clean(rest) == FramePath {
		serveFrame(w, r, annex, f, sid, portal)
		return
	}
	annex.ServeHTTP(w, r, claims, info, sid, rest)
}

// route finds the annex mounted on the path and splits what follows its
// prefix into the session ID and the annex's own path. A bare
// {prefix}{sid} (no trailing slash) maps to the client's index page.
func (m *Mux) route(p string) (annex Annex, sid, rest string, ok bool) {
	for _, a := range m.annexes {
		if after, found := strings.CutPrefix(p, a.Prefix()); found {
			sid, rest, _ = strings.Cut(after, "/")
			return a, sid, "/" + rest, sid != ""
		}
	}
	return nil, "", "", false
}

func (m *Mux) connectionInfo(ctx context.Context, sid string) (*proxy.ConnectionInfo, error) {
	m.mu.Lock()
	if c, ok := m.infos[sid]; ok && time.Now().Before(c.expires) {
		m.mu.Unlock()
		return c.info, nil
	}
	m.mu.Unlock()

	info, err := m.api.ConnectionInfo(ctx, sid)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	m.mu.Lock()
	// Evict expired entries on write: they hold the desktop Basic password,
	// and nothing else removes them.
	for k, c := range m.infos {
		if now.After(c.expires) {
			delete(m.infos, k)
		}
	}
	m.infos[sid] = cachedInfo{info: info, expires: now.Add(infoTTL)}
	m.mu.Unlock()
	return info, nil
}

// IsWebSocketUpgrade reports whether the request asks for a WebSocket: the
// mux origin-checks those, and an annex tells its streams from its assets.
func IsWebSocketUpgrade(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}
