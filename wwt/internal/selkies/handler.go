// Package selkies serves the narrow viewer surface of a managed Selkies pod.
package selkies

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/xorhub/waas/shared/selkies"
	"github.com/xorhub/waas/wwt/internal/metrics"
)

var (
	sessionName = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	assetName   = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9._/-]*$`)
	subprotocol = regexp.MustCompile(`^selkies\.token\.[A-Za-z0-9_-]{1,128}$`)
)

type Grant struct {
	PodUID    string
	Origin    *url.URL
	Transport http.RoundTripper
	ExpiresAt time.Time
}

// Authority uses the gateway credential to resolve an exact session and pod;
// it must not accept a session ID as authorization or return user-chosen hosts.
// Current uses the committed, uncached authority for open stream revocation.
type Authority interface {
	Authorize(*http.Request, string) (Grant, error)
	Current(context.Context, string, string, *http.Request) (bool, error)
}

type Handler struct {
	authority     Authority
	streamingZone string
	portalOrigin  string
	recheck       time.Duration
}

func New(authority Authority, streamingOrigin, portalOrigin string) (*Handler, error) {
	zone, err := selkies.ViewerOrigins(streamingOrigin, portalOrigin)
	if err != nil {
		return nil, err
	}
	if authority == nil {
		return nil, fmt.Errorf("the Selkies authority is required")
	}
	return &Handler{authority: authority, streamingZone: zone, portalOrigin: portalOrigin, recheck: time.Second}, nil
}

func originOK(u *url.URL) bool {
	return u != nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Path == "" &&
		u.RawPath == "" && u.RawQuery == "" && u.Fragment == "" && !u.ForceQuery && u.Opaque == ""
}

func viewerPath(r *http.Request) (sid, rest string, ok bool) {
	// No percent escapes, repeated slash, path traversal, or alternate
	// encoded path before proxying. The only query is the upstream page's
	// own client controls; keep those disabled at this gateway.
	p, found := strings.CutPrefix(r.URL.EscapedPath(), "/selkies/")
	if !found || r.URL.RawPath != "" || strings.Contains(p, "%") || r.URL.RawQuery != "" || r.URL.ForceQuery {
		return "", "", false
	}
	sid, rest, found = strings.Cut(p, "/")
	if !found || !sessionName.MatchString(sid) {
		return "", "", false
	}
	rest = "/" + rest
	if rest != "/" && (path.Clean(rest) != rest || strings.Contains(rest, "\\")) {
		return "", "", false
	}
	return sid, rest, true
}

func isViewerAsset(p string) bool {
	switch p {
	case "/", "/index.html", "/selkies-core.js", "/manifest.json", "/icon.png", "/icon-512.png", "/favicon.ico",
		"/api/status":
		return true
	}
	if !strings.HasPrefix(p, "/assets/") && !strings.HasPrefix(p, "/fonts/") {
		return false
	}
	if !assetName.MatchString(strings.TrimPrefix(p, "/")) {
		return false
	}
	switch path.Ext(p) {
	case ".js", ".css", ".woff2", ".woff", ".ttf", ".png", ".svg", ".ogg", ".mp3", ".wasm", ".webp":
		return true
	}
	return false
}

func socketProtocols(h http.Header) (string, bool) {
	parts := strings.Split(strings.Join(h.Values("Sec-WebSocket-Protocol"), ","), ",")
	if len(parts) != 2 || strings.TrimSpace(parts[0]) != "selkies" || !subprotocol.MatchString(strings.TrimSpace(parts[1])) {
		return "", false
	}
	return "selkies, " + strings.TrimSpace(parts[1]), true
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	sid, rest, ok := viewerPath(r)
	if !ok || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		http.NotFound(w, r)
		return
	}
	sessionHost := sid + "." + h.streamingZone
	if !strings.EqualFold(r.Host, sessionHost) {
		http.Error(w, "untrusted stream host", http.StatusForbidden)
		return
	}
	socket := rest == "/api/websockets"
	var protocols string
	if socket {
		if r.Method != http.MethodGet || !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
			r.Header.Get("Origin") != "https://"+sessionHost {
			http.Error(w, "untrusted stream origin", http.StatusForbidden)
			return
		}
		if protocols, ok = socketProtocols(r.Header); !ok {
			http.Error(w, "invalid stream authorization", http.StatusUnauthorized)
			return
		}
	} else if !isViewerAsset(rest) || r.Header.Get("Upgrade") != "" {
		http.NotFound(w, r)
		return
	}
	grant, err := h.authority.Authorize(r, sid)
	if err != nil || grant.PodUID == "" || !originOK(grant.Origin) || grant.Transport == nil ||
		!time.Now().Before(grant.ExpiresAt) {
		metrics.SelkiesGateway.WithLabelValues("denied").Inc()
		if err != nil {
			metrics.SelkiesGateway.WithLabelValues(authorityOutcome("authorize_", err)).Inc()
		} else {
			metrics.SelkiesGateway.WithLabelValues("authorize_invalid_grant").Inc()
		}
		http.Error(w, "stream authorization unavailable", http.StatusUnauthorized)
		return
	}
	ctx, cancel := context.WithDeadline(r.Context(), grant.ExpiresAt)
	defer cancel()
	if socket {
		go h.watch(ctx, cancel, sid, grant.PodUID, r)
	}
	upgraded := false
	defer func() {
		if upgraded {
			metrics.ActiveTunnels.WithLabelValues(metrics.ProtocolSelkies).Dec()
		}
	}()
	p := httputil.ReverseProxy{
		Transport: grant.Transport,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(grant.Origin)
			pr.Out.URL.Path, pr.Out.URL.RawPath, pr.Out.URL.RawQuery = rest, "", ""
			pr.Out.Host = grant.Origin.Host
			for _, name := range []string{"Authorization", "Selkies-Authorization", "Cookie", "Origin", "Referer",
				"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "Sec-WebSocket-Protocol"} {
				pr.Out.Header.Del(name)
			}
			if socket {
				pr.Out.Header.Set("Origin", grant.Origin.String())
				pr.Out.Header.Set("Sec-WebSocket-Protocol", protocols)
			}
		},
		ModifyResponse: func(r *http.Response) error {
			if socket && r.StatusCode == http.StatusSwitchingProtocols {
				upgraded = true
				metrics.ActiveTunnels.WithLabelValues(metrics.ProtocolSelkies).Inc()
			}
			if r.StatusCode >= 300 && r.StatusCode < 400 {
				return fmt.Errorf("the Selkies redirects are disabled")
			}
			r.Header.Del("Set-Cookie")
			r.Header.Set("Cache-Control", "private, no-store")
			r.Header.Set("Content-Security-Policy", "frame-ancestors "+h.portalOrigin)
			r.Header.Set("Referrer-Policy", "no-referrer")
			r.Header.Set("X-Content-Type-Options", "nosniff")
			r.Header.Set("Permissions-Policy", "clipboard-read=(), clipboard-write=(), camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), payment=()")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			metrics.SelkiesGateway.WithLabelValues("upstream_error").Inc()
			http.Error(w, "stream unavailable", http.StatusBadGateway)
		},
	}
	p.ServeHTTP(w, r.WithContext(ctx))
}

func (h *Handler) watch(ctx context.Context, cancel context.CancelFunc, sid, pod string, r *http.Request) {
	ticker := time.NewTicker(h.recheck)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			query, done := context.WithTimeout(ctx, h.recheck)
			active, err := h.authority.Current(query, sid, pod, r)
			queryErr := query.Err()
			done()
			if queryErr != nil || err != nil || !active {
				metrics.SelkiesGateway.WithLabelValues("revoked_or_unavailable").Inc()
				if outcome := recheckOutcome(ctx.Err(), queryErr, err); outcome != "" {
					metrics.SelkiesGateway.WithLabelValues(outcome).Inc()
				}
				cancel()
				return
			}
		}
	}
}

// Keep the fail-closed deadline and the existing aggregate counter. Bounded
// labels distinguish a stalled authority from an inactive grant without
// exposing session identifiers, credentials, or raw upstream errors.
func recheckOutcome(parentErr, queryErr, authorityErr error) string {
	switch {
	case parentErr != nil:
		return ""
	case queryErr == context.DeadlineExceeded:
		return "recheck_deadline"
	case authorityErr != nil:
		if outcome := authorityOutcome("recheck_", authorityErr); outcome != "recheck_other" {
			return outcome
		}
		return "recheck_authority_error"
	default:
		return "recheck_inactive"
	}
}
