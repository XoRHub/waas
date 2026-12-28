// Package agent relays browser requests to a session's waas-agent, the
// sidecar of the desktop pod: policy-gated file transfer and, next to a
// kasmvnc desktop, audio. Every request is gated on the connection
// token's grants before anything is dialed — the governed path.
//
// One mount, /p/agent/{sid}/waas/…, for every session the agent serves:
// the kasmvnc ones (files and audio) and the vnc ones (guacd: files
// alone, guacd carries their sound). It is the portal's own surface,
// apart from the desktop client's pages (/p/kasmvnc/…): only the
// portal's pages call it.
package agent

import (
	"net"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
	"github.com/xorhub/waas/wwt/internal/gateway"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

const (
	// pathPrefix is the subtree below a session that is the waas-agent's
	// (…/waas/files…, /waas/audio, /waas/mic). The cookie refresh
	// (/waas/session) never gets here: the gateway mux answers it.
	pathPrefix = "/waas"

	annexName   = "agent"
	routePrefix = "/p/agent/"
)

// cutPath returns the agent route a session path names (rest, below the
// session), cleaned; false when the path is not in the agent's subtree.
func cutPath(rest string) (string, bool) {
	p, ok := strings.CutPrefix(rest, pathPrefix)
	if !ok || p != "" && p[0] != '/' {
		return "", false
	}
	return path.Clean("/" + p), true
}

// Proxy relays to the sidecar of a session's desktop: same host (the
// workspace Service), the sidecar's port, the session's injected Basic
// pair. The agent checks its password alone, the desktop's session
// password: whatever answers on that port receives it, so a caller only
// relays a session whose desktop is known to run the sidecar.
type Proxy struct {
	Transport http.RoundTripper
	// Port is waasagent.Port; a field so tests can point at a fake.
	Port int32
}

// NewProxy returns the relay to the sidecars' port. The dial is bounded:
// a sidecar that is gone answers 503 at once instead of holding the
// browser for the kernel's connect timeout.
func NewProxy() Proxy {
	return Proxy{
		Transport: &http.Transport{
			DialContext:     (&net.Dialer{Timeout: 5 * time.Second}).DialContext,
			IdleConnTimeout: 90 * time.Second,
		},
		Port: waasagent.Port,
	}
}

// serve gates one agent route (cutPath's result) on the token's grants
// and relays it. The audio WebSockets ride ReverseProxy's upgrade
// handling; they are not desktop streams and never heartbeat the session.
func (p Proxy) serve(w http.ResponseWriter, r *http.Request, claims *auth.ConnectionClaims, info *proxy.ConnectionInfo, sid, agentPath string) {
	if status, msg := routeStatus(claims, r.Method, agentPath); status != 0 {
		http.Error(w, msg, status)
		return
	}
	// The policy's cap on one upload request, on top of the agent's own
	// (the template's): refused up front on a declared length, cut off
	// mid-stream on a chunked body (gateway.Upstream answers 413 on that
	// read error).
	if limit := claims.FileTransfer.MaxUploadBytes; limit > 0 && agentPath == waasagent.PathUpload {
		if r.ContentLength > limit {
			http.Error(w, "upload exceeds the policy's size limit", http.StatusRequestEntityTooLarge)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
	}
	target := &url.URL{Scheme: "http", Host: net.JoinHostPort(info.Hostname, strconv.Itoa(int(p.Port)))}
	// 503 rather than 502: the sidecar is optional (the template's agent
	// block, or a workspace started before it was enabled).
	up := gateway.Upstream(annexName, p.Transport, target, info, sid, agentPath, http.StatusServiceUnavailable, "the waas-agent is unavailable for this session")
	// The answers carry the user's files on the portal's origin: no
	// cookie may be set from there, and a file opened in the browser
	// (rather than saved, as the portal's download links do) is neither
	// sniffed into a type nor allowed to script that origin.
	modify := up.ModifyResponse
	up.ModifyResponse = func(resp *http.Response) error {
		resp.Header.Del("Set-Cookie")
		resp.Header.Set("X-Content-Type-Options", "nosniff")
		resp.Header.Set("Content-Security-Policy", "sandbox; default-src 'none'")
		return modify(resp)
	}
	up.ServeHTTP(w, r)
}

// routeStatus gates a waas-agent route on the connection token's
// grants: 0 = allowed, otherwise the status and message to answer. Fail
// closed — an unknown route is 404 whatever the grant, the file list
// needs either direction, download and upload their own, playback and
// microphone their own, and each route has exactly one method (so a POST
// can never ride a download grant into the upload route).
func routeStatus(claims *auth.ConnectionClaims, method, p string) (int, string) {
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

// Annex serves /p/agent/{sessionID}/waas/… behind the gateway mux: the
// routes of a session's desktop sidecar.
type Annex struct {
	Proxy
}

var (
	_ gateway.Annex      = (*Annex)(nil)
	_ gateway.PortalOnly = (*Annex)(nil)
)

func NewAnnex() *Annex { return &Annex{NewProxy()} }

func (h *Annex) Protocol() string { return annexName }

func (h *Annex) Prefix() string { return routePrefix }

func (h *Annex) PortalOnly() {}

// Authorize: a session of a protocol the agent serves whose desktop the
// api-server marked as served by it, and nothing else. The mark is only
// ever set for a pod of this cluster whose template runs the agent and
// that carries the sidecar, so wwt never sends the session password to
// port 4800 of a remote machine, nor of a desktop without the sidecar.
func (h *Annex) Authorize(_ *auth.ConnectionClaims, info *proxy.ConnectionInfo) (int, string) {
	if p, _ := protocol.Lookup(info.Protocol); len(p.AgentFeatures) == 0 || !info.Agent {
		return http.StatusConflict, "this session has no waas-agent"
	}
	return 0, ""
}

// ServeHTTP serves the authenticated, authorized remainder of
// /p/agent/{sessionID}/{rest…}: the routes of the features the agent has
// for the session's protocol, whatever the token grants (guacd carries
// the sound of a vnc session, whose sidecar serves none).
func (h *Annex) ServeHTTP(w http.ResponseWriter, r *http.Request, claims *auth.ConnectionClaims, info *proxy.ConnectionInfo, sid, rest string) {
	agentPath, ok := cutPath(rest)
	feature := protocol.AgentFiles
	if agentPath == waasagent.PathAudio || agentPath == waasagent.PathMic {
		feature = protocol.AgentAudio
	}
	if p, _ := protocol.Lookup(info.Protocol); !ok || !p.HasAgent(feature) {
		http.NotFound(w, r)
		return
	}
	h.serve(w, r, claims, info, sid, agentPath)
}
