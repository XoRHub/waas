package middleware

import (
	"net/http"
	"time"

	"github.com/xorhub/waas/shared/auth"
)

// The session cookie has exactly one owner: this file. Name, path and
// attributes are read by Auth and written by the auth handler, and a
// cookie set with attributes that do not match the ones it is cleared
// with is a cookie the browser keeps — so both sides go through here
// rather than each spelling them out.

// The session cookie is the browser transport for the access token: the
// same waas-api JWT the Authorization header carries, kept out of
// JavaScript's reach (security audit 2026-07-20, finding #13).
//
// Over https it is `__Host-waas_session`: with that prefix a browser only
// stores the cookie when this very host set it, over https, Secure, on
// Path=/ and without Domain, so no other hostname of the site can set
// it. And that name is the only one read over https. Path=/ sends it to
// wwt's routes too: wwt never relays a Cookie header to a desktop.
//
// Browsers refuse the prefix over plain http: there the cookie keeps its
// bare name, scoped to the API.
func newSessionCookie(r *http.Request) *http.Cookie {
	c := HostBoundCookie(r, "waas_session", "/api")
	c.SameSite = http.SameSiteStrictMode
	return c
}

// HostBoundCookie is the name and scope of a cookie only the portal's
// own hostname may set, for the scheme of r: `__Host-`+name on Path=/,
// Secure, over https; name on plainPath over plain http. The same
// request scheme gives the same cookie, so it serves to set, to read
// (its Name) and to clear alike. The OIDC state cookie shares it: a
// state another hostname could plant signs a browser into someone
// else's account.
func HostBoundCookie(r *http.Request, name, plainPath string) *http.Cookie {
	c := &http.Cookie{Name: name, Path: plainPath, HttpOnly: true}
	if auth.IsHTTPS(r) {
		c.Name, c.Path, c.Secure = "__Host-"+name, "/", true
	}
	return c
}

// sessionCookies returns the session cookies of a request: the ones that
// bear the name of its scheme, and no other.
func sessionCookies(r *http.Request) []*http.Cookie {
	return r.CookiesNamed(newSessionCookie(r).Name)
}

// SetSessionCookie writes the session cookie for a freshly authenticated
// browser. SameSite=Strict is affordable here even though it normally
// breaks cold external links: the SPA document is static and served
// without auth, and every authenticated call is a same-site XHR that
// carries the cookie anyway.
func SetSessionCookie(w http.ResponseWriter, r *http.Request, token string, expiresAt time.Time) {
	c := newSessionCookie(r)
	c.Value, c.Expires = token, expiresAt
	http.SetCookie(w, c)
}

// ClearSessionCookie expires the cookie. Attributes must match the ones
// used when setting it, or the browser keeps the original.
func ClearSessionCookie(w http.ResponseWriter, r *http.Request) {
	c := newSessionCookie(r)
	c.MaxAge = -1
	http.SetCookie(w, c)
}

// SessionEndedHeader tells the SPA that the response it is reading ended
// the caller's own session, and why. A browser cannot see this any other
// way: the credential is an HttpOnly cookie, and `Set-Cookie` is a
// forbidden response header for JavaScript — so an endpoint that revokes
// its own caller has to say so out of band, or the UI keeps rendering a
// session that no longer exists until the next request happens to 401.
//
// Values are the frontend's SignedOutReason vocabulary; the SPA ignores
// anything it does not know.
const SessionEndedHeader = "X-Waas-Session-Ended"

// Session-ending reasons carried by SessionEndedHeader.
const (
	// SessionEndedPasswordChanged: the caller changed their own password.
	SessionEndedPasswordChanged = "password-changed"
	// SessionEndedRightsChanged: the caller demoted, deactivated or reset
	// the password of their own account through the admin API.
	SessionEndedRightsChanged = "rights-changed"
)

// EndSession closes the caller's browser session in the response being
// written: it expires the cookie and names the reason. THE single way to
// do it — a handler that only cleared the cookie would leave the SPA
// unable to tell why, and one that only set the header would leave a dead
// credential in the jar.
//
// It does not revoke anything: the caller has already done that (the
// revocation is what makes this necessary), and this cannot be inferred
// from the response body.
func EndSession(w http.ResponseWriter, r *http.Request, reason string) {
	ClearSessionCookie(w, r)
	w.Header().Set(SessionEndedHeader, reason)
}
