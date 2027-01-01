// Package middleware provides the HTTP middlewares of the API server.
// The JWT middleware guards every /api/v1 route except login — there are no
// bypass routes.
package middleware

import (
	"context"
	"crypto/subtle"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"strings"

	chimiddleware "github.com/go-chi/chi/v5/middleware"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/api-server/internal/service"
	"github.com/xorhub/waas/shared/auth"
)

type contextKey int

const (
	claimsKey contextKey = iota
	usernameKey
)

// UserSource is the middleware's window on user state: the single by-ID
// read Auth/StreamAuth performs after cryptographic validation.
// Deliberately one method — not the whole repository — so tests double it
// with a func.
type UserSource interface {
	FindByID(ctx context.Context, id string) (*model.User, error)
}

// Auth validates the access token on every request and stores the claims
// in the request context. Two transports, in this order:
//
//   - the Authorization header — every non-browser client, unchanged;
//   - the session cookie — browsers, which must not hold a credential
//     JavaScript can read.
//
// Query-string credentials are never accepted here: they end up in proxy
// access logs, browser history and Referer headers. The SSE stream, which
// cannot set headers, has its own middleware (StreamAuth) with its own
// token audience.
func Auth(signer *auth.Signer, issuer string, users UserSource) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token, fromCookie := accessToken(r)
			if token == "" {
				apierror.Write(w, apierror.Unauthorized("missing bearer token"))
				return
			}
			// The origin check applies to the cookie transport only: the
			// browser attaches a cookie by itself, never the header.
			// A request carries one session cookie: two are refused, and
			// neither is expired.
			if fromCookie && len(sessionCookies(r)) > 1 {
				apierror.Write(w, apierror.Unauthorized("more than one session cookie"))
				return
			}
			if fromCookie && !auth.SameOriginRequest(r) {
				// Written directly, NOT through denySession: a refused
				// request must not touch the user's cookie.
				apierror.Write(w, apierror.Unauthorized("cross-site request rejected"))
				return
			}
			claims, err := auth.VerifyAccessToken(token, issuer, signer.Public())
			if err != nil {
				denySession(w, r, fromCookie, apierror.Unauthorized("invalid or expired token"))
				return
			}
			// A request is answered only for the account the page that sent
			// it shows. Written directly, NOT through denySession: the
			// session is valid and its cookie stays.
			if shown := r.Header.Get(UserHeader); shown != "" && shown != claims.Subject {
				apierror.Write(w, apierror.Unauthorized("request sent for another account"))
				return
			}
			username, err := vetBearer(r.Context(), users, claims)
			if err != nil {
				denySession(w, r, fromCookie, err)
				return
			}
			next.ServeHTTP(w, r.WithContext(withBearer(r.Context(), claims, username)))
		})
	}
}

// UserHeader carries the id of the account the portal shows: browser tabs
// share one session cookie, so a page can show another account than the
// one the cookie is for. Optional: a client that shows no account (or
// holds its own token) leaves it out.
const UserHeader = "X-Waas-User"

// accessToken pulls the token from the header first, then the cookie, and
// reports which one answered.
func accessToken(r *http.Request) (token string, fromCookie bool) {
	if header, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok && header != "" {
		return header, false
	}
	if cs := sessionCookies(r); len(cs) > 0 && cs[0].Value != "" {
		return cs[0].Value, true
	}
	return "", false
}

// SameOrigin applies the cookie transport's CSRF guard
// (auth.SameOriginRequest) to the routes that MINT the session cookie:
// only the portal's own pages may sign a browser in. SameSite does not
// cover it (it governs whether a cookie is SENT, not SET); Auth guards the
// routes that consume the cookie.
//
// The "header absent" branch keeps non-browser clients working: they read
// the token from the JSON body and never rely on the cookie. The OIDC
// callback also mints the cookie but must NOT be gated — it arrives as a
// cross-site navigation from the IdP, and the one-shot state cookie is
// what authenticates it.
func SameOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !auth.SameOriginRequest(r) {
			apierror.Write(w, apierror.Forbidden("cross-site request rejected"))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// denySession writes an authentication failure, expiring the session
// cookie when that cookie is what just failed. Without this a browser
// whose token expired or was revoked keeps sending a dead credential on
// every request until its Expires date — including the logout call meant
// to get rid of it, which never reaches its handler because this
// middleware rejects it first. Only 401 clears: a 503 means the server
// could not tell, and throwing the cookie away over a database hiccup
// would sign the fleet out.
func denySession(w http.ResponseWriter, r *http.Request, fromCookie bool, err error) {
	if fromCookie && apierror.IsUnauthorized(err) {
		ClearSessionCookie(w, r)
	}
	apierror.Write(w, err)
}

// withBearer stores what Actor reads back: the verified claims and the
// account's name.
func withBearer(ctx context.Context, claims *auth.AccessClaims, username string) context.Context {
	return context.WithValue(context.WithValue(ctx, claimsKey, claims), usernameKey, username)
}

// vetBearer re-checks the token bearer against CURRENT user state — this
// is what makes deactivation, demotion and logout effective immediately
// instead of at token expiry (security audit 2026-07-20, finding #2). One
// primary-key read per request, deliberately uncached: a cache would
// reopen the revocation window this exists to close. Returns the bearer's
// username when it may pass, and the problem to answer with otherwise —
// the caller writes it, since only the caller knows which transport
// carried the token and therefore whether a cookie needs expiring.
func vetBearer(ctx context.Context, users UserSource, claims *auth.AccessClaims) (string, error) {
	user, err := users.FindByID(ctx, claims.Subject)
	switch {
	case errors.Is(err, repository.ErrUserNotFound):
		return "", apierror.Unauthorized("account no longer exists")
	case err != nil:
		// NOT a 401: the frontend drops its auth state on every 401, so a
		// database hiccup must read as a server failure, never as a
		// revocation — or an outage logs out the whole fleet.
		slog.ErrorContext(ctx, "auth user lookup failed", "user", claims.Subject, "error", err)
		return "", apierror.Unavailable("user state is temporarily unavailable")
	case !user.Active:
		return "", apierror.Unauthorized("account is disabled")
	case user.Role != claims.Role:
		// A role that diverged from the claims rejects instead of silently
		// serving the database role: honoring the token with a substituted
		// role would split the request between two sources of truth.
		// Re-login mints claims matching the new role.
		return "", apierror.Unauthorized("role has changed — sign in again")
	case revoked(user, claims):
		return "", apierror.Unauthorized("token has been revoked")
	}
	return user.Username, nil
}

// revoked reports whether the token was issued before the user's validity
// bound. The JWT iat is second-truncated (RFC 7519 NumericDate) while the
// bound keeps sub-second precision: comparing the truncated iat against
// the precise bound errs toward revocation, so a logout within the same
// second as the login still kills the token instead of leaving it alive
// until the next second boundary. A bound with a missing iat fails closed.
//
// Known flip side, accepted: a token minted in the SAME second as a
// revocation is rejected too, so signing back in immediately after a
// logout yields a token that 401s on its first call and bounces the user
// to the login page — a retry a second later works. At second
// granularity "issued just before" and "issued just after" are
// indistinguishable, so the tie has to fall one way; it falls toward
// revocation, because the opposite would let the token you just walked
// away from live out its remaining hours. Closing the gap for real would
// mean setting jwt.TimePrecision below a second, a package-global that
// would also reshape connection tokens and everything reading the JWKS —
// too much blast radius for a one-second window that heals itself.
func revoked(user *model.User, claims *auth.AccessClaims) bool {
	if user.TokensValidAfter == nil {
		return false
	}
	return claims.IssuedAt == nil || claims.IssuedAt.Before(*user.TokensValidAfter)
}

// StreamAuth authenticates the SSE stream ONLY. EventSource cannot set
// headers, so the short-lived waas-stream token travels as the access_token
// query parameter — a deliberate second auth path with its own audience,
// sealed off in both directions: an API bearer in the query string and a
// stream token in an Authorization header are both rejected. The claims
// land in the context in the same shape, so Actor works unchanged.
func StreamAuth(signer *auth.Signer, issuer string, users UserSource) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token := r.URL.Query().Get("access_token")
			if token == "" {
				apierror.Write(w, apierror.Unauthorized("missing stream token"))
				return
			}
			claims, err := auth.VerifyStreamToken(token, issuer, signer.Public())
			if err != nil {
				apierror.Write(w, apierror.Unauthorized("invalid or expired stream token"))
				return
			}
			// Same state re-check as Auth: an unexpired stream token must
			// not open a NEW stream after revocation. A stream already
			// open is never re-vetted — documented limitation.
			username, err := vetBearer(r.Context(), users, claims)
			if err != nil {
				// No cookie on this path — the stream token travels in the
				// query string — so nothing to expire.
				apierror.Write(w, err)
				return
			}
			next.ServeHTTP(w, r.WithContext(withBearer(r.Context(), claims, username)))
		})
	}
}

// RequireAdmin rejects non-admin callers. Must run after Auth.
func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, ok := r.Context().Value(claimsKey).(*auth.AccessClaims)
		if !ok || claims.Role != auth.RoleAdmin {
			apierror.Write(w, apierror.Forbidden("admin role required"))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// Actor extracts the authenticated actor from the request. The username is
// not carried in the token: it is the one of the account Auth/StreamAuth
// loaded.
func Actor(r *http.Request) service.Actor {
	actor := service.Actor{ClientIP: chimiddleware.GetClientIP(r.Context())}
	if claims, ok := r.Context().Value(claimsKey).(*auth.AccessClaims); ok {
		actor.ID = claims.Subject
		actor.Role = string(claims.Role)
		actor.Username, _ = r.Context().Value(usernameKey).(string)
	}
	return actor
}

// Internal authenticates service-to-service calls (WebSocket proxy) with a
// shared token, compared in constant time.
func Internal(token string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got := r.Header.Get("X-Internal-Token")
			if token == "" || subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
				apierror.Write(w, apierror.Unauthorized("invalid internal token"))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// CORS applies a permissive-for-listed-origins policy; only used in dev
// where the Vite server runs on another port.
func CORS(allowedOrigins []string) func(http.Handler) http.Handler {
	allowed := map[string]bool{}
	for _, origin := range allowedOrigins {
		allowed[strings.TrimSpace(origin)] = true
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" && allowed[origin] {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
				// Non-safelisted response headers are hidden from JS on a
				// cross-origin answer. The portal never gets here — it
				// fetches relative paths, and its SameSite=Strict cookie
				// would not travel cross-site anyway — but a browser client
				// served from another origin would otherwise lose the
				// session-ended announcement silently, which is worse than
				// not having it.
				w.Header().Set("Access-Control-Expose-Headers", SessionEndedHeader)
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// MaxBodyBytes caps a request body. One route takes more, the upload of a
// branding image: otherwise the largest legitimate payload is a template
// or policy document, itself bounded by what the Kubernetes API stores,
// and file transfers go through wwt.
const MaxBodyBytes = 1 << 20

// brandingImageUpload is the route MaxBody lets a larger body through on.
const brandingImageUpload = "/api/v1/admin" + service.BrandingImagePath

// MaxBody bounds every request body, authenticated or not. The handler's
// decode turns the resulting read error into a 413. An image upload gets
// the largest slot's limit here, and its own slot's in the service.
func MaxBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		limit := int64(MaxBodyBytes)
		if r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, brandingImageUpload) {
			limit = service.BrandingImageMaxBytes
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		next.ServeHTTP(w, r)
	})
}

// NotOnHost refuses every request sent to host, the hostname of the
// desktops' own pages (config.DesktopsHost): the API is not served there,
// whatever a proxy in front routes. Empty host: nothing is refused.
func NotOnHost(host string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if host == "" {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			name := r.Host
			if h, _, err := net.SplitHostPort(name); err == nil {
				name = h
			}
			if strings.EqualFold(name, host) {
				apierror.Write(w, apierror.NotFound("not served on this hostname"))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
