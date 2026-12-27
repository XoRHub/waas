// Package selkies reverse-proxies browser sessions to a workspace's
// Selkies web endpoint (the linuxserver.io Selkies images). Like KasmVNC,
// the Selkies client is a whole web app: its HTML, assets, API and
// WebSocket all flow through this handler under /p/selkies/{sessionID}/…
//
// It is an annex of the gateway mux (internal/gateway), which
// authenticates every request, pins it to its session and resolves that
// session before anything here runs. Selkies applies the clipboard, file
// and audio rights itself, from the settings the operator stamps on the
// desktop (the workspace owner's policy), so nothing is filtered here:
// the whole location is relayed.
//
// Subpath: the session prefix is stripped and Selkies runs at its root
// (the operator refuses SUBFOLDER in templates). The session ID is only
// known at connect time, long after the pod was built, so the server
// cannot be told a per-session prefix; it does not need one, because the
// Selkies client reads its prefix from the URL it was loaded from.
//
// Upstream: plain HTTP (the images' CUSTOM_PORT, 3000), pod-to-pod inside
// the cluster and netpol-guarded; wwt terminates TLS.
package selkies

import (
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"time"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/waasagent"
	"github.com/xorhub/waas/wwt/internal/gateway"
	"github.com/xorhub/waas/wwt/internal/metrics"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

const (
	protocolName = "selkies"
	routePrefix  = "/p/selkies/"
)

// Annex serves /p/selkies/{sessionID}/… behind the gateway mux by proxying
// to that session's Selkies endpoint.
type Annex struct {
	API proxy.APIClient

	transport http.RoundTripper
	// heartbeatEvery is the annex session-liveness interval the api-server
	// agrees on (waasagent.HeartbeatInterval); a field so tests can
	// shorten it.
	heartbeatEvery time.Duration
}

var (
	_ gateway.Annex  = (*Annex)(nil)
	_ gateway.Framed = (*Annex)(nil)
)

func NewAnnex(api proxy.APIClient) *Annex {
	return &Annex{
		API:            api,
		transport:      &http.Transport{IdleConnTimeout: 90 * time.Second},
		heartbeatEvery: waasagent.HeartbeatInterval,
	}
}

func (h *Annex) Protocol() string { return protocolName }

func (h *Annex) Prefix() string { return routePrefix }

// ClientPage: the client is the index, and reports nothing by which to
// tell it from an error page but the scripts it runs.
func (h *Annex) ClientPage() (page, marker string) { return "", "script" }

// Authorize: each protocol family sticks to its own data plane.
func (h *Annex) Authorize(_ *auth.ConnectionClaims, info *proxy.ConnectionInfo) (int, string) {
	if info.Protocol != protocolName {
		return http.StatusConflict, "this session is not a selkies session"
	}
	return 0, ""
}

// ServeHTTP serves the authenticated, authorized remainder of
// /p/selkies/{sessionID}/{rest…}.
func (h *Annex) ServeHTTP(w http.ResponseWriter, r *http.Request, claims *auth.ConnectionClaims, info *proxy.ConnectionInfo, sid, rest string) {
	target := &url.URL{Scheme: "http", Host: net.JoinHostPort(info.Hostname, strconv.Itoa(int(info.Port)))}
	p := gateway.Upstream(protocolName, h.transport, target, info, sid, rest, http.StatusBadGateway, "desktop unreachable")
	rewrite := p.Rewrite
	p.Rewrite = func(pr *httputil.ProxyRequest) {
		rewrite(pr)
		// The linuxserver.io images default SELKIES_ALLOWED_ORIGINS to *,
		// so this only matters to a template that narrows it: Selkies
		// then holds its WebSocket and uploads to a same-origin rule
		// (Origin against Host) and must see the host the browser talks
		// to.
		pr.Out.Host = pr.In.Host
	}
	// A cookie Selkies sets (its own session cookies, Path=/) would land
	// on the portal's origin, shared by every session, and never comes
	// back to it anyway: the Cookie header is stripped on the way in.
	modify := p.ModifyResponse
	p.ModifyResponse = func(resp *http.Response) error {
		resp.Header.Del("Set-Cookie")
		return modify(resp)
	}
	if gateway.IsWebSocketUpgrade(r) {
		gateway.ServeStream(r.Context(), h.API, h.heartbeatEvery, protocolName, metrics.ProtocolSelkies, sid, claims.WorkspaceID, func() { p.ServeHTTP(w, r) })
		return
	}
	p.ServeHTTP(w, r)
}
