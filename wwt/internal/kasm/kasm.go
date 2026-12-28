// Package kasm reverse-proxies browser sessions to a workspace's KasmVNC
// web endpoint (kasmweb/* images). Unlike the guacd path — one WebSocket
// per session — the KasmVNC client is a whole web app: its HTML, assets
// and /websockify WebSocket all flow through this handler under
// /p/kasmvnc/{sessionID}/…
//
// It is an annex of the gateway mux (internal/gateway), which
// authenticates every request, pins it to its session and resolves that
// session before anything here runs. What stays here is KasmVNC's own:
// the upstream HTTP Basic credentials (VNC_PW) are injected server-side —
// they never reach the browser — and the platform cookie/token never goes
// upstream (the Cookie header is stripped). A desktop outlives the token's
// expiry, so the portal re-sets the gateway's session cookie from a fresh
// token on a timer (/p/kasmvnc/{sid}/waas/session?token=…, answered by the
// gateway mux).
//
// Upstream TLS: KasmVNC images ship `require_ssl: true` with a
// self-signed certificate, so the transport skips verification. The
// hop is pod-to-pod inside the cluster, behind the namespace
// NetworkPolicy.
//
// Session end: wwt never ends a kasmvnc session itself. While a desktop
// stream is open it heartbeats the session to the api-server, from
// whichever replica holds the stream; the api-server's SessionSweeper ends
// the session once no heartbeat arrived for waasagent.ReconnectGrace.
// No per-replica state, so any number of replicas, and restarts, are safe.
package kasm

import (
	"crypto/tls"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/waasagent"
	"github.com/xorhub/waas/wwt/internal/gateway"
	"github.com/xorhub/waas/wwt/internal/metrics"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

const (
	protocolName = "kasmvnc"
	// logName names the annex in the log lines operators already know
	// ("kasm stream opened", docs/kasmvnc.md).
	logName     = "kasm"
	routePrefix = "/p/kasmvnc/"
)

// Annex serves /p/kasmvnc/{sessionID}/… behind the gateway mux by proxying to
// that session's KasmVNC endpoint.
type Annex struct {
	API proxy.APIClient

	transport http.RoundTripper
	// heartbeatEvery is waasagent.HeartbeatInterval; a field so tests
	// can shorten it.
	heartbeatEvery time.Duration
}

var (
	_ gateway.Annex  = (*Annex)(nil)
	_ gateway.Framed = (*Annex)(nil)
)

func NewAnnex(api proxy.APIClient) *Annex {
	transport := &http.Transport{
		// Self-signed upstream, in-cluster hop (see package comment).
		// Plain http.Transport with a custom TLSClientConfig also
		// pins the upstream to HTTP/1.1, which the WebSocket upgrade
		// requires.
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // #nosec G402
		IdleConnTimeout: 90 * time.Second,
	}
	return &Annex{
		API:            api,
		transport:      transport,
		heartbeatEvery: waasagent.HeartbeatInterval,
	}
}

func (h *Annex) Protocol() string { return protocolName }

func (h *Annex) Prefix() string { return routePrefix }

// ClientPage: the client's page, and the container only it has.
func (h *Annex) ClientPage() (page, marker string) { return "vnc.html", "#noVNC_container" }

// Authorize mirrors the guard in the guacd path: each protocol family
// sticks to its own data plane.
func (h *Annex) Authorize(_ *auth.ConnectionClaims, info *proxy.ConnectionInfo) (int, string) {
	if info.Protocol != protocolName {
		return http.StatusConflict, "this session is not a kasmvnc session"
	}
	return 0, ""
}

// ServeHTTP serves the authenticated, authorized remainder of
// GET /p/kasmvnc/{sessionID}/{rest…}.
func (h *Annex) ServeHTTP(w http.ResponseWriter, r *http.Request, claims *auth.ConnectionClaims, info *proxy.ConnectionInfo, sid, rest string) {
	ctx := r.Context()

	// /waas is the platform's own subtree, never the desktop's: only the
	// mux's cookie refresh and wrapper page live there. The waas-agent's
	// routes moved to /p/agent/{sid}/waas/…, and a portal still asking for
	// them here must get a plain 404, not whatever the desktop serves under
	// that name.
	if p := path.Clean(rest); p == "/waas" || strings.HasPrefix(p, "/waas/") {
		http.NotFound(w, r)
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
	// route is the waas-agent's (one auditable surface, no symlinked
	// directory listings). The rest of the kasmvnc /api surface stays
	// open by design: a WaaS kasmvnc session is single-user and
	// self-owned (kasm_user holds the owner role), with no third party to
	// protect the user from — see docs/kasmvnc-internals.md § Threat model.
	if isDownloadsPath(rest) {
		http.Error(w, "file transfer is not enabled for this session", http.StatusForbidden)
		return
	}

	// Proxy. httputil.ReverseProxy relays WebSocket upgrades natively and
	// only returns once the tunnel closes.
	target := &url.URL{Scheme: "https", Host: net.JoinHostPort(info.Hostname, strconv.Itoa(int(info.Port)))}
	serve := func() {
		h.proxyTo(target, info, sid, rest, http.StatusBadGateway, "desktop unreachable").ServeHTTP(w, r)
	}
	if gateway.IsWebSocketUpgrade(r) {
		// The upgraded request's whole lifetime is the desktop stream,
		// heartbeated until it closes. Asset requests don't count.
		gateway.ServeStream(ctx, h.API, h.heartbeatEvery, logName, metrics.ProtocolKasm, sid, claims.WorkspaceID, serve)
		return
	}
	serve()
}

// proxyTo relays one request to KasmVNC with the session's Basic pair
// injected (gateway.Upstream).
func (h *Annex) proxyTo(target *url.URL, info *proxy.ConnectionInfo, sid, rest string, unreachableStatus int, unreachableMsg string) *httputil.ReverseProxy {
	p := gateway.Upstream(logName, h.transport, target, info, sid, rest, unreachableStatus, unreachableMsg)
	rewrite := p.Rewrite
	p.Rewrite = func(pr *httputil.ProxyRequest) {
		rewrite(pr)
		// KasmVNC's WebSocket handshake parser requires an Origin
		// header (browsers always send one, health probes don't).
		if pr.Out.Header.Get("Origin") == "" {
			pr.Out.Header.Set("Origin", target.Scheme+"://"+target.Host)
		}
	}
	return p
}

// isDownloadsPath reports whether an upstream path targets the session's
// downloads folder: KasmVNC's downloads API (/api/downloads) or the
// kasmweb images' www/Downloads symlink (/Downloads), with any subpath.
// The path arrives already URL-decoded from the gateway mux (leading slash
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
