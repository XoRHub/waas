package auth

import "net/http"

// SameOriginRequest is the CSRF guard on a cookie transport. Fetch
// Metadata rather than a synchronized token: every current browser sends
// Sec-Fetch-Site, and the header cannot be forged from a page (it is
// forbidden to scripts). Requests without it are not browsers, or come
// from a page on a plain-http origin (browsers only send the header from
// a trustworthy one: https, localhost); either way SameSite=Strict on
// the cookie is the backstop that stops it from being attached
// cross-site in the first place. "same-origin" only: the
// platform is served from one origin, so "same-site" would needlessly
// admit a sibling subdomain.
func SameOriginRequest(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin": // absent: not a browser, or plain http
		return true
	default: // same-site, cross-site, none
		return false
	}
}
