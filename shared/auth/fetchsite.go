package auth

import (
	"net/http"
	"net/url"
	"strings"
)

// SameOriginRequest is the CSRF guard on a cookie transport. Fetch
// Metadata rather than a synchronized token: every current browser sends
// Sec-Fetch-Site, and the header cannot be forged from a page (it is
// forbidden to scripts). "same-origin" only: "same-site" would admit a
// sibling subdomain, the desktops' own hostname (the chart's
// desktops.host) first of all.
//
// Requests without the header are not browsers, or come from a page on a
// plain-http origin (browsers only send it from a trustworthy one: https,
// localhost). There the Origin header, which a browser sends with every
// request that is not a same-origin GET or HEAD and a page cannot forge
// either, must name the host the request was sent to. SameSite=Strict on
// the cookie only stops a cross-SITE page, not a sibling subdomain.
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
// path, client hop first — comparing the whole value would read
// "https, http" as not-https and hand out a session cookie without
// Secure on a perfectly ordinary chained-proxy deployment, leaving the
// browser free to send a bearer-equivalent credential in cleartext. The
// value is case-insensitive per RFC 9110.
func IsHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	proto, _, _ := strings.Cut(r.Header.Get("X-Forwarded-Proto"), ",")
	return strings.EqualFold(strings.TrimSpace(proto), "https")
}
