// Package kasm reverse-proxies browser sessions to a workspace's KasmVNC
// web endpoint (kasmweb/* images). Unlike the guacd path — one WebSocket
// per session — the KasmVNC client is a whole web app: its HTML, assets
// and /websockify WebSocket all flow through this handler under
// /kasm/{sessionID}/…
//
// The security invariant is the guacd path's, unchanged: nothing is
// proxied before the platform connection JWT is validated, and the
// upstream HTTP Basic credentials (VNC_PW) are injected server-side —
// they never reach the browser. The first request authenticates with
// ?token=… (what the iframe URL carries); the handler answers with a
// session-scoped cookie so the page's subresource and WebSocket requests
// are authenticated too. The cookie value IS the JWT: stateless, same
// expiry, and it never goes upstream (the Cookie header is stripped).
// A desktop outlives that expiry, so the portal re-sets the cookie from a
// fresh token on a timer (/kasm/{sid}/waas/session?token=…).
//
// Upstream TLS: KasmVNC images ship `require_ssl: true` with a
// self-signed certificate, so the transport skips verification. The
// hop is pod-to-pod inside the cluster and netpol-guarded; replacing
// the self-signed cert with a cert-manager one is the pending hardening
// documented in docs/kasmvnc.md.
//
// Session end: wwt never ends a kasmvnc session itself. While a desktop
// stream is open it heartbeats the session to the api-server, from
// whichever replica holds the stream; the api-server's SessionSweeper ends
// the session once no heartbeat arrived for kasmvncsidecar.ReconnectGrace.
// No per-replica state, so any number of replicas, and restarts, are safe.
package kasm

import (
	"context"
	"crypto/tls"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/kasmvncsidecar"
	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/wwt/internal/jwks"
	"github.com/xorhub/waas/wwt/internal/metrics"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

const (
	routePrefix = "/kasm/"
	cookieName  = "waas_kasm"
	// agentPrefix is the subtree of /kasm/{sid}/ that is WaaS's own, not
	// KasmVNC's: the kasmvnc-sidecar's policy-gated file transfer and
	// audio (/kasm/{sid}/waas/files…, /waas/audio, /waas/mic — routed to
	// the same host on the sidecar's port) and the cookie refresh below.
	agentPrefix = "/waas"
	// sessionPath (/kasm/{sid}/waas/session?token=…) only re-sets the
	// session cookie from a fresh token and answers 204: the cookie IS the
	// connection JWT, and a desktop outlives its TTL — the portal refreshes
	// it on a timer so KasmVNC's own reconnect and the Files routes keep
	// authenticating. Nothing upstream is touched.
	sessionPath = "/session"
	// infoTTL bounds how long a resolved ConnectionInfo is reused. Asset
	// bursts (one page load ≈ dozens of requests) must not hammer the
	// internal API, but a paused/deleted workspace must stop resolving
	// quickly.
	infoTTL = 20 * time.Second
)

// Handler serves /kasm/{sessionID}/… by proxying to that session's
// KasmVNC endpoint.
type Handler struct {
	Issuer string
	Keys   *jwks.Client
	API    proxy.APIClient

	transport http.RoundTripper
	// heartbeatEvery is kasmvncsidecar.HeartbeatInterval; a field so tests
	// can shorten it.
	heartbeatEvery time.Duration
	// agentPort is kasmvncsidecar.Port; a field so tests can point at a fake.
	agentPort int32

	mu    sync.Mutex
	infos map[string]cachedInfo
}

type cachedInfo struct {
	info    *proxy.ConnectionInfo
	expires time.Time
}

func NewHandler(issuer string, keys *jwks.Client, api proxy.APIClient) *Handler {
	return &Handler{
		Issuer: issuer,
		Keys:   keys,
		API:    api,
		transport: &http.Transport{
			// Self-signed upstream, in-cluster hop (see package comment).
			// Plain http.Transport with a custom TLSClientConfig also
			// pins the upstream to HTTP/1.1, which the WebSocket upgrade
			// requires.
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // #nosec G402
			IdleConnTimeout: 90 * time.Second,
		},
		heartbeatEvery: kasmvncsidecar.HeartbeatInterval,
		agentPort:      kasmvncsidecar.Port,
		infos:          map[string]cachedInfo{},
	}
}

// ServeHTTP handles GET /kasm/{sessionID}/{path…}?token=….
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	sid, rest, ok := splitPath(r.URL.Path)
	if !ok {
		http.NotFound(w, r)
		return
	}
	// A NUL truncates the upstream's own percent-decoder: /Downloads%00x
	// decodes here to "/Downloads\x00x" — past isDownloadsPath's
	// exact/prefix match — but upstream reads it as "/Downloads" and
	// serves the symlinked listing anyway. Reject outright.
	if strings.ContainsRune(rest, 0) {
		http.Error(w, "invalid request path", http.StatusBadRequest)
		return
	}
	// Cross-site WebSocket hijacking, in depth beyond the SameSite=Strict
	// cookie: browsers always send Origin on a WebSocket handshake, and
	// every legitimate one here (the KasmVNC client in its same-origin
	// iframe, the portal's audio links) comes from this very host. An
	// absent Origin is a non-browser client (health probes) and passes —
	// proxyTo sets one for KasmVNC's parser.
	isUpgrade := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
	if isUpgrade && !sameOrigin(r) {
		http.Error(w, "cross-origin WebSocket refused", http.StatusForbidden)
		return
	}

	// 1. Authenticate: token query (first hit, from the iframe URL) or
	// the session-scoped cookie (every subsequent page request).
	token := r.URL.Query().Get("token")
	fromQuery := token != ""
	if token == "" {
		if c, err := r.Cookie(cookieName); err == nil {
			token = c.Value
		}
	}
	claims, err := proxy.ValidateConnectionToken(ctx, h.Keys, h.Issuer, token)
	if err != nil {
		slog.WarnContext(ctx, "rejected kasm request", "error", err, "remote", r.RemoteAddr)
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
	info, err := h.connectionInfo(r, sid)
	if err != nil {
		slog.ErrorContext(ctx, "resolving kasm session", "session", sid, "error", err)
		http.Error(w, "session cannot be connected", http.StatusConflict)
		return
	}
	// Mirror of the guard in the guacd path: each protocol family sticks
	// to its own data plane.
	if info.Protocol != "kasmvnc" {
		http.Error(w, "this session is not a kasmvnc session", http.StatusConflict)
		return
	}

	if fromQuery {
		// Scope the cookie to THIS session's subtree so concurrent
		// sessions (split view) don't clobber each other's token.
		http.SetCookie(w, &http.Cookie{
			Name:     cookieName,
			Value:    token,
			Path:     routePrefix + sid,
			Secure:   r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https",
			HttpOnly: true,
			SameSite: http.SameSiteStrictMode,
		})
	}

	// File transfer and audio go through the kasmvnc-sidecar, gated on
	// the token's policy grants — the governed path. Same host (the
	// workspace Service), the sidecar's port, the same injected Basic pair.
	// The audio WebSockets ride ReverseProxy's upgrade handling like the
	// desktop stream but are NOT desktop streams: they never heartbeat the
	// session (the heartbeat below is skipped).
	if agentPath, ok := strings.CutPrefix(rest, agentPrefix); ok && (agentPath == "" || agentPath[0] == '/') {
		agentPath = path.Clean("/" + agentPath)
		if agentPath == sessionPath {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if status, msg := agentRouteStatus(claims, r.Method, agentPath); status != 0 {
			http.Error(w, msg, status)
			return
		}
		target := &url.URL{Scheme: "http", Host: net.JoinHostPort(info.Hostname, strconv.Itoa(int(h.agentPort)))}
		// 503 rather than 502: the sidecar is optional (operator.kasmvncSidecar
		// off, or a workspace started before it was enabled).
		h.proxyTo(target, info, sid, agentPath, http.StatusServiceUnavailable, "the kasmvnc-sidecar is unavailable for this session").ServeHTTP(w, r)
		return
	}

	// KasmVNC's downloads API (/api/downloads) lists — and serves — files
	// from the session's downloads directory, and the kasmweb images
	// expose the same directory a second way: www/Downloads/Downloads is
	// a symlink to ~/Downloads, which the built-in HTTP server lists and
	// serves (verified on kasmweb 1.19.0). Both are the session→browser
	// file egress the guacd path gates behind TierPlatform for
	// enable-sftp/enable-drive ("until the file-transfer feature ships
	// with its own policy gate", operator/pkg/params/params.go). They
	// stay blocked outright even with a download grant: the governed
	// route is the sidecar above (one auditable surface, no symlinked
	// directory listings). The rest of the kasmvnc /api surface stays
	// open by design: a WaaS kasmvnc session is single-user and
	// self-owned (kasm_user holds the owner role), with no third party to
	// protect the user from — see docs/kasmvnc.md.
	if isDownloadsPath(rest) {
		http.Error(w, "file transfer is not enabled for this session", http.StatusForbidden)
		return
	}

	// 3. Proxy. httputil.ReverseProxy relays WebSocket upgrades natively
	// and only returns once the tunnel closes.
	if isUpgrade {
		// The upgraded request only returns once the tunnel closes: its
		// whole lifetime is the desktop stream, heartbeated until then.
		// Asset requests don't count.
		metrics.ActiveTunnels.WithLabelValues(metrics.ProtocolKasm).Inc()
		slog.InfoContext(ctx, "kasm stream opened", "session", sid, "workspace", claims.WorkspaceID)
		hbCtx, stopHeartbeat := context.WithCancel(ctx)
		hbDone := make(chan struct{})
		go func() {
			defer close(hbDone)
			h.heartbeat(hbCtx, sid)
		}()
		// ServeHTTP can panic without unwinding past this point (e.g.
		// http.ErrAbortHandler, which net/http recovers silently): defer
		// so neither the gauge nor the heartbeat leaks. Joining the
		// goroutine (its in-flight call is ctx-bound) guarantees no beat
		// lands after the stream closed.
		defer func() {
			stopHeartbeat()
			<-hbDone
			slog.InfoContext(ctx, "kasm stream closed", "session", sid, "workspace", claims.WorkspaceID)
			metrics.ActiveTunnels.WithLabelValues(metrics.ProtocolKasm).Dec()
		}()
	}
	target := &url.URL{Scheme: "https", Host: net.JoinHostPort(info.Hostname, strconv.Itoa(int(info.Port)))}
	h.proxyTo(target, info, sid, rest, http.StatusBadGateway, "desktop unreachable").ServeHTTP(w, r)
}

// agentRouteStatus gates a kasmvnc-sidecar route on the connection token's
// grants: 0 = allowed, otherwise the status and message to answer. Fail
// closed — an unknown route is 404 whatever the grant, the file list
// needs either direction, download and upload their own, playback and
// microphone their own, and each route has exactly one method (so a POST
// can never ride a download grant into the upload route).
func agentRouteStatus(claims *auth.ConnectionClaims, method, p string) (int, string) {
	var allowed bool
	var want, denied string
	files, audio := claims.FileTransfer, claims.Audio
	switch p {
	case kasmvncsidecar.PathList:
		allowed, want, denied = files.Upload || files.Download, http.MethodGet, "file transfer"
	case kasmvncsidecar.PathDownload:
		allowed, want, denied = files.Download, http.MethodGet, "file transfer"
	case kasmvncsidecar.PathUpload:
		allowed, want, denied = files.Upload, http.MethodPost, "file transfer"
	case kasmvncsidecar.PathAudio:
		allowed, want, denied = audio.Playback, http.MethodGet, "audio"
	case kasmvncsidecar.PathMic:
		allowed, want, denied = audio.Microphone, http.MethodGet, "the microphone"
	default:
		return http.StatusNotFound, "not found"
	}
	if !allowed {
		return http.StatusForbidden, denied + " is not enabled for this session"
	}
	if method != want {
		return http.StatusMethodNotAllowed, "method not allowed"
	}
	return 0, ""
}

// heartbeat stamps the session live now and every heartbeatEvery until
// ctx ends (the stream closed). Several streams of one session (multi-
// monitor screen.html windows, a reconnect on another replica) simply
// refresh the same timestamp.
func (h *Handler) heartbeat(ctx context.Context, sid string) {
	t := time.NewTicker(h.heartbeatEvery)
	defer t.Stop()
	for ctx.Err() == nil {
		h.API.Heartbeat(ctx, sid)
		select {
		case <-ctx.Done():
		case <-t.C:
		}
	}
}

// proxyTo relays one request to target (KasmVNC itself, or the kasmvnc-sidecar
// container on the same host) with the session's Basic pair injected;
// unreachableStatus/unreachableMsg is what the browser sees when the
// upstream does not answer.
func (h *Handler) proxyTo(target *url.URL, info *proxy.ConnectionInfo, sid, rest string, unreachableStatus int, unreachableMsg string) *httputil.ReverseProxy {
	username := info.Username
	if username == "" {
		// The API fills it; this is the same image-profile default, read
		// from the same table, should an older API omit it.
		p, _ := protocol.Lookup(info.Protocol)
		username = p.DefaultUser
	}
	return &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.URL.Path = rest
			pr.Out.Host = target.Host
			// The platform cookie/token must never reach the workspace
			// container; upstream auth is the injected Basic pair.
			pr.Out.Header.Del("Cookie")
			q := pr.Out.URL.Query()
			q.Del("token")
			pr.Out.URL.RawQuery = q.Encode()
			pr.Out.SetBasicAuth(username, info.Password)
			// KasmVNC's WebSocket handshake parser requires an Origin
			// header (browsers always send one, health probes don't).
			if pr.Out.Header.Get("Origin") == "" {
				pr.Out.Header.Set("Origin", target.Scheme+"://"+target.Host)
			}
		},
		Transport: h.transport,
		// The desktop stream is latency-sensitive: flush every write.
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			slog.Error("kasm upstream error", "session", sid, "upstream", target.Host, "error", err)
			http.Error(w, unreachableMsg, unreachableStatus)
		},
	}
}

func (h *Handler) connectionInfo(r *http.Request, sid string) (*proxy.ConnectionInfo, error) {
	h.mu.Lock()
	if c, ok := h.infos[sid]; ok && time.Now().Before(c.expires) {
		h.mu.Unlock()
		return c.info, nil
	}
	h.mu.Unlock()

	info, err := h.API.ConnectionInfo(r.Context(), sid)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	h.mu.Lock()
	// Evict expired entries on write: they hold the desktop Basic password,
	// and nothing else removes them.
	for k, c := range h.infos {
		if now.After(c.expires) {
			delete(h.infos, k)
		}
	}
	h.infos[sid] = cachedInfo{info: info, expires: now.Add(infoTTL)}
	h.mu.Unlock()
	return info, nil
}

// isDownloadsPath reports whether an upstream path targets the session's
// downloads folder: KasmVNC's downloads API (/api/downloads) or the
// kasmweb images' www/Downloads symlink (/Downloads), with any subpath.
// The path arrives already URL-decoded from splitPath (leading slash
// guaranteed); it is normalized and lowercased before matching so
// case, trailing-slash, dot, and double-slash variants can't slip a
// request past the block.
func isDownloadsPath(p string) bool {
	clean := strings.ToLower(path.Clean(p))
	for _, prefix := range []string{"/api/downloads", "/downloads"} {
		if clean == prefix || strings.HasPrefix(clean, prefix+"/") {
			return true
		}
	}
	return false
}

// sameOrigin reports whether the request's Origin, when present, names
// the host it was sent to (an opaque "null" origin never does).
func sameOrigin(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	u, err := url.Parse(o)
	return err == nil && u.Host != "" && strings.EqualFold(u.Host, r.Host)
}

// splitPath extracts the session ID and the upstream path from
// /kasm/{sid}/{rest…}. A bare /kasm/{sid} (no trailing slash) maps to
// the client's index page.
func splitPath(p string) (sid, rest string, ok bool) {
	if !strings.HasPrefix(p, routePrefix) {
		return "", "", false
	}
	p = strings.TrimPrefix(p, routePrefix)
	sid, rest, _ = strings.Cut(p, "/")
	if sid == "" {
		return "", "", false
	}
	return sid, "/" + rest, true
}
