package gateway

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"time"

	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/wwt/internal/metrics"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

// What every annex does the same way behind the Mux: relay a request to
// the session's desktop with the upstream credentials injected, and keep
// the session alive while a desktop stream is open. name is the annex's
// name in the logs ("kasm", "selkies").

// Upstream relays one request to target, at the path rest, with the
// session's HTTP Basic pair injected: the upstream credentials never
// reach the browser. unreachableStatus/unreachableMsg is what the browser
// sees when the upstream does not answer.
func Upstream(name string, transport http.RoundTripper, target *url.URL, info *proxy.ConnectionInfo, sid, rest string, unreachableStatus int, unreachableMsg string) *httputil.ReverseProxy {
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
		},
		// Annex content is same-origin with the portal on one hostname: a
		// desktop must not widen a service worker's scope past its session
		// path, nor raise the browser's Basic prompt on the portal's origin, nor set a
		// cookie there: it would be shared by every session, and never
		// comes back to the desktop anyway (Cookie is stripped above).
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Del("Set-Cookie")
			resp.Header.Del("Service-Worker-Allowed")
			resp.Header.Del("WWW-Authenticate")
			if portal, _ := resp.Request.Context().Value(portalKey{}).(string); portal != "" {
				frameAncestors(resp.Header, portal)
			}
			return nil
		},
		Transport: transport,
		// The desktop stream is latency-sensitive: flush every write.
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			// An annex capped the request body (http.MaxBytesReader) and
			// the browser sent more: its fault, not the upstream's.
			if tooBig := (*http.MaxBytesError)(nil); errors.As(err, &tooBig) {
				http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
				return
			}
			slog.Error(name+" upstream error", "session", sid, "upstream", target.Host, "error", err)
			http.Error(w, unreachableMsg, unreachableStatus)
		},
	}
}

var ancestorsDirective = regexp.MustCompile(`(?i)(^|[;,]\s*)frame-ancestors[^;,]*`)

// frameAncestors lets the portal frame a desktop's page through the
// wrapper page once the two are on different origins. A framing rule
// names every ancestor, and the client's own ('self' on Selkies, an
// X-Frame-Options) only knows its origin: it is replaced by the wrapper's
// origin and the portal's, and set where the client had none.
func frameAncestors(h http.Header, portal string) {
	allowed := "frame-ancestors 'self' " + portal
	h.Del("X-Frame-Options")
	found := false
	policies := h.Values("Content-Security-Policy")
	for i, policy := range policies {
		if ancestorsDirective.MatchString(policy) {
			policies[i] = ancestorsDirective.ReplaceAllString(policy, "${1}"+allowed)
			found = true
		}
	}
	if !found {
		h.Add("Content-Security-Policy", allowed)
	}
}

// ServeStream runs serve, an upgraded request that only returns once its
// tunnel closes, as a desktop stream: counted in the tunnel gauge under
// the protocol's label, and heartbeated to the api-server now and every
// `every` until it returns. wwt never ends an annex session itself: the
// api-server's SessionSweeper does, once no heartbeat arrived for the
// reconnect grace. Several streams of one session (multi-monitor windows,
// a reconnect on another replica) simply refresh the same timestamp.
func ServeStream(ctx context.Context, api proxy.APIClient, every time.Duration, name, protocol, sid, workspaceID string, serve func()) {
	metrics.ActiveTunnels.WithLabelValues(protocol).Inc()
	slog.InfoContext(ctx, name+" stream opened", "session", sid, "workspace", workspaceID)
	hbCtx, stopHeartbeat := context.WithCancel(ctx)
	hbDone := make(chan struct{})
	go func() {
		defer close(hbDone)
		t := time.NewTicker(every)
		defer t.Stop()
		for hbCtx.Err() == nil {
			api.Heartbeat(hbCtx, sid)
			select {
			case <-hbCtx.Done():
			case <-t.C:
			}
		}
	}()
	// serve can panic without unwinding past this point (e.g.
	// http.ErrAbortHandler, which net/http recovers silently): defer so
	// neither the gauge nor the heartbeat leaks. Joining the goroutine (its
	// in-flight call is ctx-bound) guarantees no beat lands after the
	// stream closed.
	defer func() {
		stopHeartbeat()
		<-hbDone
		slog.InfoContext(ctx, name+" stream closed", "session", sid, "workspace", workspaceID)
		metrics.ActiveTunnels.WithLabelValues(protocol).Dec()
	}()
	serve()
}
