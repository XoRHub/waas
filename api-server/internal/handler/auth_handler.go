package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/config"
	"github.com/xorhub/waas/api-server/internal/middleware"
	"github.com/xorhub/waas/api-server/internal/service"
	"github.com/xorhub/waas/shared/auth"
)

// AuthHandler serves login (local + optional SSO), profile and the JWKS
// document.
type AuthHandler struct {
	svc     *service.AuthService
	oidc    *service.OIDCService // nil when SSO is not configured
	oidcCfg config.OIDCConfig
	signer  *auth.Signer
}

func NewAuthHandler(svc *service.AuthService, oidcSvc *service.OIDCService, oidcCfg config.OIDCConfig, signer *auth.Signer) *AuthHandler {
	return &AuthHandler{svc: svc, oidc: oidcSvc, oidcCfg: oidcCfg, signer: signer}
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// Login handles POST /api/v1/auth/login. The response carries the very
// same access token twice — one credential, two transports: the session
// cookie a BROWSER uses, HttpOnly so an XSS can neither read nor
// exfiltrate it (security audit 2026-07-20, finding #13), and the JSON
// body every other kind of client reads it from. The cookie's name and
// attributes live in the middleware package, the side that reads and
// expires it.
func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	if h.oidcCfg.OIDCOnly {
		fail(w, r, apierror.NotFound("local login is disabled — sign in via SSO"))
		return
	}
	var req loginRequest
	if err := decode(r, &req); err != nil {
		fail(w, r, err)
		return
	}
	result, err := h.svc.Login(r.Context(), req.Username, req.Password, middleware.Actor(r).ClientIP)
	if err != nil {
		fail(w, r, err)
		return
	}
	middleware.SetSessionCookie(w, r, result.AccessToken, result.ExpiresAt)
	// The token also stays in the body: it is how a non-browser client
	// obtains one. The SPA deliberately drops it on the floor — storing it
	// is exactly what finding #13 was about.
	ok(w, result)
}

// Logout handles POST /api/v1/auth/logout (behind Auth): revokes every
// outstanding token of the caller — logout is global, not per device.
func (h *AuthHandler) Logout(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.Logout(r.Context(), middleware.Actor(r)); err != nil {
		fail(w, r, err)
		return
	}
	// Drop this browser's cookie too. The revocation above already made
	// the token worthless everywhere; this just avoids leaving a dead
	// credential sitting in the jar.
	middleware.ClearSessionCookie(w, r)
	noContent(w)
}

// Me handles GET /api/v1/auth/me.
func (h *AuthHandler) Me(w http.ResponseWriter, r *http.Request) {
	user, err := h.svc.Me(r.Context(), middleware.Actor(r).ID)
	if err != nil {
		fail(w, r, err)
		return
	}
	ok(w, user)
}

// StreamToken handles POST /api/v1/auth/stream-token (behind the normal
// header-based Auth): mints the short-lived waas-stream token the SSE
// client puts in the /events query string, since EventSource cannot set
// headers. POST on purpose — not cacheable and never in browser history.
func (h *AuthHandler) StreamToken(w http.ResponseWriter, r *http.Request) {
	result, err := h.svc.StreamToken(r.Context(), middleware.Actor(r).ID)
	if err != nil {
		fail(w, r, err)
		return
	}
	ok(w, result)
}

// Providers handles GET /api/v1/auth/providers (public): which login
// methods the login page should offer.
func (h *AuthHandler) Providers(w http.ResponseWriter, _ *http.Request) {
	type oidcInfo struct {
		Enabled  bool   `json:"enabled"`
		Name     string `json:"name,omitempty"`
		StartURL string `json:"startUrl,omitempty"`
	}
	payload := struct {
		Local bool     `json:"local"`
		OIDC  oidcInfo `json:"oidc"`
	}{Local: !h.oidcCfg.OIDCOnly}
	if h.oidc != nil {
		payload.OIDC = oidcInfo{Enabled: true, Name: h.oidcCfg.ProviderName, StartURL: "/api/v1/auth/oidc/start"}
	}
	ok(w, payload)
}

// newOIDCStateCookie is the state cookie for the scheme of r, bound to
// the portal's hostname over https like the session cookie. Lax, not
// Strict: the callback is a top-level navigation back from the IdP.
func newOIDCStateCookie(r *http.Request) *http.Cookie {
	c := middleware.HostBoundCookie(r, "waas_oidc_state", "/api/v1/auth/oidc")
	c.SameSite = http.SameSiteLaxMode
	return c
}

// packAuthCookie serializes the authorization request's browser-side
// secrets (state, PKCE verifier, nonce) into one cookie value. All three
// are base64url, so "." is a safe separator. The cookie is the only copy —
// the server stays stateless across replicas.
func packAuthCookie(req *service.AuthRequest) string {
	return req.State + "." + req.Verifier + "." + req.Nonce
}

// unpackAuthCookie splits the cookie back; ok is false on any malformed
// value (foreign cookie, older release's single-state format).
func unpackAuthCookie(value string) (state, verifier, nonce string, ok bool) {
	parts := strings.Split(value, ".")
	if len(parts) != 3 || parts[0] == "" || parts[1] == "" || parts[2] == "" {
		return "", "", "", false
	}
	return parts[0], parts[1], parts[2], true
}

// OIDCStart handles GET /api/v1/auth/oidc/start: pins the state, PKCE
// verifier and nonce in a browser cookie and redirects to the IdP.
func (h *AuthHandler) OIDCStart(w http.ResponseWriter, r *http.Request) {
	if h.oidc == nil {
		fail(w, r, apierror.NotFound("SSO login is not configured"))
		return
	}
	req, err := h.oidc.AuthURL(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	c := newOIDCStateCookie(r)
	c.Value, c.MaxAge = packAuthCookie(req), int((10 * time.Minute).Seconds())
	http.SetCookie(w, c)
	http.Redirect(w, r, req.URL, http.StatusFound)
}

// OIDCCallback handles GET /api/v1/auth/oidc/callback: verifies the state,
// completes the code exchange (PKCE verifier, nonce check) and hands the
// platform token to the SPA via the URL fragment (never sent to servers or
// logged by proxies).
func (h *AuthHandler) OIDCCallback(w http.ResponseWriter, r *http.Request) {
	if h.oidc == nil {
		fail(w, r, apierror.NotFound("SSO login is not configured"))
		return
	}
	cleared := newOIDCStateCookie(r)
	cookie, err := r.Cookie(cleared.Name)
	if err != nil {
		fail(w, r, apierror.Unauthorized("SSO state mismatch — restart the login"))
		return
	}
	state, verifier, nonce, ok := unpackAuthCookie(cookie.Value)
	if !ok || state != r.URL.Query().Get("state") {
		fail(w, r, apierror.Unauthorized("SSO state mismatch — restart the login"))
		return
	}
	// One-shot: clear the state cookie whatever happens next.
	cleared.MaxAge = -1
	http.SetCookie(w, cleared)

	if errParam := r.URL.Query().Get("error"); errParam != "" {
		h.redirectToFrontend(w, r, url.Values{"error": {errParam}})
		return
	}
	result, err := h.oidc.Callback(r.Context(), r.URL.Query().Get("code"), verifier, nonce, middleware.Actor(r).ClientIP)
	if err != nil {
		// Only Problem details are user-facing; anything else stays generic.
		msg := "SSO login failed"
		var p *apierror.Problem
		if errors.As(err, &p) {
			msg = p.Detail
		}
		h.redirectToFrontend(w, r, url.Values{"error": {msg}})
		return
	}
	// The session rides the cookie set above, never the redirect URL: a
	// fragment stays out of server logs but is still handed to JavaScript,
	// which is the exposure this closes (finding #13). The SPA learns who
	// signed in from /auth/me.
	middleware.SetSessionCookie(w, r, result.AccessToken, result.ExpiresAt)
	h.redirectToFrontend(w, r, nil)
}

// redirectToFrontend sends the browser to the SPA's /auth/callback route.
// The fragment now only ever carries an error message — never a
// credential — and stays a fragment so it reaches no server log.
func (h *AuthHandler) redirectToFrontend(w http.ResponseWriter, r *http.Request, values url.Values) {
	base := strings.TrimSuffix(h.oidcCfg.FrontendURL, "/")
	target := base + "/auth/callback"
	if len(values) > 0 {
		target += "#" + values.Encode()
	}
	http.Redirect(w, r, target, http.StatusFound)
}

// JWKS handles GET /.well-known/jwks.json — the public verification keys
// used by the WebSocket proxy (and any external validator).
func (h *AuthHandler) JWKS(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=300")
	_ = json.NewEncoder(w).Encode(h.signer.JWKS())
}
