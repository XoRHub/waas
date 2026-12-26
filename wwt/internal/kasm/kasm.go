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
	// agentPrefix is the subtree of /p/kasmvnc/{sid}/ that is WaaS's own, not
	// KasmVNC's: the waas-agent's policy-gated file transfer and
	// audio (/p/kasmvnc/{sid}/waas/files…, /waas/audio, /waas/mic — routed to
	// the same host on the sidecar's port). The cookie refresh
	// (/waas/session) never gets here: the gateway mux answers it.
	agentPrefix = "/waas"
)

// Annex serves /p/kasmvnc/{sessionID}/… behind the gateway mux by proxying to
// that session's KasmVNC endpoint.
type Annex struct {
	API proxy.APIClient

	transport http.RoundTripper
	// heartbeatEvery is waasagent.HeartbeatInterval; a field so tests
	// can shorten it.
	heartbeatEvery time.Duration
	// agentPort is waasagent.Port; a field so tests can point at a fake.
	agentPort int32
}

var _ gateway.Annex = (*Annex)(nil)

func NewAnnex(api proxy.APIClient) *Annex {
	return &Annex{
		API: api,
		transport: &http.Transport{
			// Self-signed upstream, in-cluster hop (see package comment).
			// Plain http.Transport with a custom TLSClientConfig also
			// pins the upstream to HTTP/1.1, which the WebSocket upgrade
			// requires.
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // #nosec G402
			IdleConnTimeout: 90 * time.Second,
		},
		heartbeatEvery: waasagent.HeartbeatInterval,
		agentPort:      waasagent.Port,
	}
}

func (h *Annex) Protocol() string { return protocolName }

func (h *Annex) Prefix() string { return routePrefix }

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

	// File transfer and audio go through the waas-agent, gated on
	// the token's policy grants — the governed path. Same host (the
	// workspace Service), the sidecar's port, the same injected Basic pair.
	// The audio WebSockets ride ReverseProxy's upgrade handling like the
	// desktop stream but are NOT desktop streams: they never heartbeat the
	// session (the heartbeat below is skipped).
	if agentPath, ok := strings.CutPrefix(rest, agentPrefix); ok && (agentPath == "" || agentPath[0] == '/') {
		agentPath = path.Clean("/" + agentPath)
		if status, msg := agentRouteStatus(claims, r.Method, agentPath); status != 0 {
			http.Error(w, msg, status)
			return
		}
		// The policy's cap on one upload request, on top of the agent's
		// own (the template's): refused up front on a declared length,
		// cut off mid-stream on a chunked body (gateway.Upstream answers
		// 413 on that read error).
		if limit := claims.FileTransfer.MaxUploadBytes; limit > 0 && agentPath == waasagent.PathUpload {
			if r.ContentLength > limit {
				http.Error(w, "upload exceeds the policy's size limit", http.StatusRequestEntityTooLarge)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, limit)
		}
		target := &url.URL{Scheme: "http", Host: net.JoinHostPort(info.Hostname, strconv.Itoa(int(h.agentPort)))}
		// 503 rather than 502: the sidecar is optional (the template's
		// agent.enabled, or a workspace started before it was enabled).
		h.proxyTo(target, info, sid, agentPath, http.StatusServiceUnavailable, "the waas-agent is unavailable for this session").ServeHTTP(w, r)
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

// agentRouteStatus gates a waas-agent route on the connection token's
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
	case waasagent.PathList:
		allowed, want, denied = files.Upload || files.Download, http.MethodGet, "file transfer"
	case waasagent.PathDownload:
		allowed, want, denied = files.Download, http.MethodGet, "file transfer"
	case waasagent.PathUpload:
		allowed, want, denied = files.Upload, http.MethodPost, "file transfer"
	case waasagent.PathAudio:
		allowed, want, denied = audio.Playback, http.MethodGet, "audio"
	case waasagent.PathMic:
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

// proxyTo relays one request to target (KasmVNC itself, or the waas-agent
// container on the same host) with the session's Basic pair injected
// (gateway.Upstream).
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
