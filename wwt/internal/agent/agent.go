// Package agent relays browser requests to a session's waas-agent, the
// sidecar of the desktop pod: policy-gated file transfer and, next to a
// kasmvnc desktop, audio. Every request is gated on the connection
// token's grants before anything is dialed — the governed path.
//
// Two mounts share this one gate: the kasmvnc annex serves the agent
// under its own session prefix (/p/kasmvnc/{sid}/waas/…, files and
// audio), and the Annex here serves the file routes alone under
// /p/agent/{sid}/waas/… for the vnc sessions (guacd), whose data
// plane is the single /ws WebSocket and whose sound guacd carries.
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

// CutPath returns the agent route a session path names (rest, below the
// session), cleaned; false when the path is not in the agent's subtree.
func CutPath(rest string) (string, bool) {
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

// Serve gates one agent route (CutPath's result) on the token's grants
// and relays it. name is the caller's name in the logs. The audio
// WebSockets ride ReverseProxy's upgrade handling; they are not desktop
// streams and never heartbeat the session.
func (p Proxy) Serve(w http.ResponseWriter, r *http.Request, claims *auth.ConnectionClaims, info *proxy.ConnectionInfo, name, sid, agentPath string) {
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
	up := gateway.Upstream(name, p.Transport, target, info, sid, agentPath, http.StatusServiceUnavailable, "the waas-agent is unavailable for this session")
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

// Annex serves /p/agent/{sessionID}/waas/files… behind the gateway mux:
// the file routes of a guacd session's desktop sidecar.
type Annex struct {
	Proxy
}

var _ gateway.Annex = (*Annex)(nil)

func NewAnnex() *Annex { return &Annex{NewProxy()} }

func (h *Annex) Protocol() string { return annexName }

func (h *Annex) Prefix() string { return routePrefix }

// Authorize: a guacd session whose desktop the api-server marked as
// served by the waas-agent, and nothing else. The mark is only ever set
// for a pod of this cluster whose template runs the agent and that
// carries the sidecar, so wwt never sends the session password to port
// 4800 of a remote machine, nor of a desktop without the sidecar; the
// annex protocols keep their own data plane.
func (h *Annex) Authorize(_ *auth.ConnectionClaims, info *proxy.ConnectionInfo) (int, string) {
	if p, _ := protocol.Lookup(info.Protocol); p.Class != protocol.ClassGuacd || !info.Agent {
		return http.StatusConflict, "this session has no waas-agent file transfer"
	}
	return 0, ""
}

// ServeHTTP serves the authenticated, authorized remainder of
// /p/agent/{sessionID}/{rest…}: the file routes only, whatever the
// token's audio grant (guacd carries the sound of these sessions, and
// their sidecar serves none).
func (h *Annex) ServeHTTP(w http.ResponseWriter, r *http.Request, claims *auth.ConnectionClaims, info *proxy.ConnectionInfo, sid, rest string) {
	agentPath, ok := CutPath(rest)
	switch agentPath {
	case waasagent.PathList, waasagent.PathDownload, waasagent.PathUpload:
	default:
		ok = false
	}
	if !ok {
		http.NotFound(w, r)
		return
	}
	h.Serve(w, r, claims, info, annexName, sid, agentPath)
}
