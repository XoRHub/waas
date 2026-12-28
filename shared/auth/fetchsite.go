package auth

import (
	"net/http"
	"net/url"
	"strings"
)

// SameOriginRequest is the CSRF guard on a cookie transport: a browser's
// request passes only from the origin it is sent to. Sec-Fetch-Site must
// be "same-origin"; "same-site" is not enough, the desktops' own hostname
// (the chart's desktops.host) is a sibling of the portal's.
//
// Without that header (not a browser, or a plain-http origin: browsers
// only send it from https or localhost) the Origin header, when present,
// must name the host the request was sent to.
func SameOriginRequest(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "same-origin":
		return true
	case "": // not a browser, or plain http
		return OriginIsHost(r)
	default: // same-site, cross-site, none
		return false
	}
}

// OriginIsHost reports whether the request's Origin, when present, names
// the host it was sent to (an opaque "null" origin never does). An absent
// Origin passes: a non-browser client, or a same-origin GET.
func OriginIsHost(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	u, err := url.Parse(o)
	return err == nil && u.Host != "" && strings.EqualFold(u.Host, r.Host)
}

// IsHTTPS reports whether the request reached the platform over TLS. The
// ingress terminates it, so the connection to this process is plain http
// and the forwarded header is the only truth available.
//
// The header is a comma-separated list when more than one proxy is in the
// path, client hop first: only the first value counts, and the session
// cookie's Secure attribute depends on it. The value is case-insensitive
// per RFC 9110.
func IsHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	proto, _, _ := strings.Cut(r.Header.Get("X-Forwarded-Proto"), ",")
	return strings.EqualFold(strings.TrimSpace(proto), "https")
}
