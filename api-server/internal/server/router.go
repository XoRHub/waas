// Package server assembles the chi router from the injected handlers.
package server

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/httprate"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/xorhub/waas/api-server/internal/config"
	"github.com/xorhub/waas/api-server/internal/handler"
	"github.com/xorhub/waas/api-server/internal/middleware"
	"github.com/xorhub/waas/api-server/internal/service"
	"github.com/xorhub/waas/shared/auth"
)

// Handlers groups the injectable handlers the router mounts.
type Handlers struct {
	Auth             *handler.AuthHandler
	Users            *handler.UserHandler
	Templates        *handler.TemplateHandler
	Workspaces       *handler.WorkspaceHandler
	RemoteWorkspaces *handler.RemoteWorkspaceHandler
	Admin            *handler.AdminHandler
	Internal         *handler.InternalHandler
	Governance       *handler.GovernanceHandler
	Meta             *handler.MetaHandler
	Events           *handler.EventsHandler
	Branding         *handler.BrandingHandler
}

// New builds the full route tree. Every /api/v1 route except login sits
// behind the JWT middleware — no bypass routes. users feeds the
// middleware's per-request user-state check (revocation, deactivation).
func New(cfg *config.Config, signer *auth.Signer, users middleware.UserSource, h Handlers) http.Handler {
	r := chi.NewRouter()
	r.Use(chimiddleware.RequestID)
	// Trust model: every Helm deployment (Ingress or HTTPRoute, both route
	// to the same ClusterIP service — no direct pod exposure) sits behind
	// exactly one proxy hop, so trust the outermost XFF entry. WAAS_DEV is
	// never set by the chart, only by a bare `go run` on a laptop with no
	// proxy in front at all, where XFF is absent — read RemoteAddr instead.
	if cfg.DevMode {
		r.Use(chimiddleware.ClientIPFromRemoteAddr)
	} else {
		r.Use(chimiddleware.ClientIPFromXFFTrustedProxies(1))
	}
	r.Use(chimiddleware.Recoverer)
	r.Use(middleware.NotOnHost(cfg.DesktopsHost))
	r.Use(middleware.MaxBody)
	if cfg.MetricsEnabled {
		r.Use(middleware.Metrics)
	}
	if len(cfg.CORSAllowedOrigins) > 0 {
		r.Use(middleware.CORS(cfg.CORSAllowedOrigins))
	}

	// Liveness/readiness (HTTP probes only; the image has no shell).
	r.Get("/healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	r.Get("/readyz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })

	r.Get("/.well-known/jwks.json", h.Auth.JWKS)

	// Prometheus scrape endpoint, opt-in and cluster-internal only: the
	// ingress/httproute allow-lists never expose it (do not add it there).
	if cfg.MetricsEnabled {
		r.Handle("/metrics", promhttp.Handler())
	}

	r.Route("/api/v1", func(r chi.Router) {
		// Local login is the only credential-guessing surface: throttle
		// it per IP (ClientIPFromXFFTrustedProxies above resolves the
		// trusted client IP). Per-IP only — keying on the username too
		// would require buffering the body before the handler reads it,
		// and argon2id (~50ms/try) already bounds per-account throughput.
		// SameOrigin, not Auth: login has no credential to check yet, but it
		// hands out the session cookie, so it needs the same origin gate.
		r.With(middleware.SameOrigin, httprate.LimitBy(10, time.Minute, loginRateLimitKey)).
			Post("/auth/login", h.Auth.Login)
		r.Get("/auth/providers", h.Auth.Providers)
		r.Get("/auth/oidc/start", h.Auth.OIDCStart)
		r.Get("/auth/oidc/callback", h.Auth.OIDCCallback)

		// Instance appearance, as the sign-in page needs it before any
		// session: the service leaves out what is reserved to signed-in
		// users. The images are an admin's uploads; their handler sets
		// the headers that keep them inert.
		r.Get("/branding/public", h.Branding.Public)
		r.Get(service.BrandingImagePath+"{slot}", h.Branding.Image)

		// SSE change notifications (kinds only; the client re-fetches
		// through the authorized API). EventSource cannot set headers, so
		// this one route authenticates with the short-lived waas-stream
		// token in the query string (StreamAuth) — never the API bearer,
		// which StreamAuth's audience check rejects. Polling stays as the
		// fallback.
		r.With(middleware.StreamAuth(signer, cfg.JWTIssuer, users)).Get("/events", h.Events.Stream)

		r.Group(func(r chi.Router) {
			r.Use(middleware.Auth(signer, cfg.JWTIssuer, users))

			r.Get("/auth/me", h.Auth.Me)
			// Server-side logout: revokes every outstanding token of the
			// caller (global, not per device).
			r.Post("/auth/logout", h.Auth.Logout)
			// Mints the short-lived waas-stream token for GET /events —
			// the only route that authenticates via the query string.
			r.Post("/auth/stream-token", h.Auth.StreamToken)
			r.Patch("/me", h.Users.UpdateProfile)
			r.Get("/branding", h.Branding.Get)

			r.Route("/workspaces", func(r chi.Router) {
				r.Get("/", h.Workspaces.List)
				// Static path before /{id}: resolved placement preview.
				r.Get("/namespace-preview", h.Workspaces.NamespacePreview)
				r.Post("/", h.Workspaces.Create)
				r.Get("/{id}", h.Workspaces.Get)
				r.Delete("/{id}", h.Workspaces.Delete)
				r.Post("/{id}/pause", h.Workspaces.Pause)
				r.Post("/{id}/resume", h.Workspaces.Resume)
				// Runtime reconfiguration + one-shot reload of an
				// instantiated workspace (docs/adr/0001).
				r.Patch("/{id}/overrides", h.Workspaces.UpdateOverrides)
				r.Post("/{id}/reload", h.Workspaces.Reload)
				r.Post("/{id}/connect", h.Workspaces.Connect)
				// Fresh connection token for an open session (kasmvnc
				// cookie refresh); owner-only like connect.
				r.Post("/{id}/sessions/{sid}/token", h.Workspaces.SessionToken)
				// A protocol's effective config, read-only (owner-only).
				r.Get("/{id}/protocols/{protocol}/config", h.Workspaces.ProtocolConfig)
				// In-session desktop resize (exec waas-resize in the pod).
				r.Post("/{id}/resize", h.Workspaces.Resize)
				r.Get("/{id}/events", h.Workspaces.Events)
			})

			// Retained volumes: home volumes kept after workspace
			// deletion — the user's personal view and deletion.
			r.Route("/volumes", func(r chi.Router) {
				r.Get("/", h.Workspaces.ListVolumes)
				r.Delete("/{namespace}/{name}", h.Workspaces.DeleteVolume)
			})

			// Remote workspaces: user-registered machines OUTSIDE the
			// cluster, policy-gated (fail closed in the service layer).
			r.Route("/remote-workspaces", func(r chi.Router) {
				r.Get("/", h.RemoteWorkspaces.List)
				r.Post("/", h.RemoteWorkspaces.Create)
				r.Get("/{id}", h.RemoteWorkspaces.Get)
				r.Put("/{id}", h.RemoteWorkspaces.Update)
				r.Delete("/{id}", h.RemoteWorkspaces.Delete)
				r.Post("/{id}/connect", h.RemoteWorkspaces.Connect)
				r.Post("/{id}/wake", h.RemoteWorkspaces.Wake)
			})

			// Governance, user side: catalog filtered to what the
			// caller may deploy, and their applied policy/quota.
			r.Get("/catalog", h.Governance.Catalog)
			r.Get("/me/quota", h.Governance.Quota)

			// Platform metadata: the guacd parameter registry the
			// frontend derives its forms from, plus schema scaffolds for
			// the governance YAML editors.
			r.Get("/meta/version", h.Meta.Version)
			r.Get("/meta/protocols", h.Meta.Protocols)
			r.Get("/meta/placeholders", h.Meta.Placeholders)
			r.Get("/meta/override-fields", h.Meta.OverrideFields)
			r.Get("/meta/scaffold/{kind}", h.Meta.Scaffold)

			r.Route("/workspace-templates", func(r chi.Router) {
				r.Get("/", h.Templates.List)
				r.Get("/{name}", h.Templates.Get)
				r.Group(func(r chi.Router) {
					r.Use(middleware.RequireAdmin)
					r.Post("/", h.Templates.Create)
					r.Put("/{name}", h.Templates.Update)
					r.Delete("/{name}", h.Templates.Delete)
				})
			})

			r.Group(func(r chi.Router) {
				r.Use(middleware.RequireAdmin)
				r.Route("/users", func(r chi.Router) {
					r.Get("/", h.Users.List)
					r.Post("/", h.Users.Create)
					r.Get("/{id}", h.Users.Get)
					r.Patch("/{id}", h.Users.Update)
					r.Delete("/{id}", h.Users.Delete)
				})
				r.Get("/audit-logs", h.Admin.AuditList)
				r.Get("/sessions", h.Admin.SessionList)

				// Governance, admin side: catalog and policy CRUD write
				// straight to the CRDs (ArgoCD only bootstraps them).
				r.Route("/admin", func(r chi.Router) {
					r.Get("/users/{id}/effective-policy", h.Governance.AdminEffectivePolicy)
					r.Get("/images", h.Governance.AdminListImages)
					r.Post("/images/{name}", h.Governance.AdminCreateImage)
					r.Put("/images/{name}", h.Governance.AdminUpsertImage)
					r.Post("/images/{name}/enable", h.Governance.AdminToggleImage(true))
					r.Post("/images/{name}/disable", h.Governance.AdminToggleImage(false))
					r.Post("/images/{name}/sync", h.Governance.AdminSyncImage)
					r.Delete("/images/{name}", h.Governance.AdminDeleteImage)
					r.Get("/policies", h.Governance.AdminListPolicies)
					r.Put("/policies/{name}", h.Governance.AdminUpsertPolicy)
					r.Delete("/policies/{name}", h.Governance.AdminDeletePolicy)
					r.Get("/usage", h.Governance.AdminUsage)
					r.Get("/groups", h.Governance.AdminKnownGroups)
					r.Get("/remote-workspaces", h.RemoteWorkspaces.AdminList)
					// Workspaces, fleet-wide: list + delete ONLY. The
					// live-session actions (connect, pause, overrides,
					// resize…) stay strictly owner-only — deliberately no
					// admin route for them.
					r.Get("/workspaces", h.Workspaces.AdminList)
					r.Delete("/workspaces/{id}", h.Workspaces.AdminDelete)
					// Retained volumes, fleet-wide; deletion is audited.
					r.Get("/volumes", h.Workspaces.AdminListVolumes)
					r.Delete("/volumes/{namespace}/{name}", h.Workspaces.AdminDeleteVolume)
					// Instance appearance. The image upload is the one
					// body MaxBody lets grow past its usual cap.
					r.Put("/branding", h.Branding.Update)
					r.Put(service.BrandingImagePath+"{slot}", h.Branding.UploadImage)
					r.Delete(service.BrandingImagePath+"{slot}", h.Branding.DeleteImage)
				})
			})
		})
	})

	// Service-to-service API for the WebSocket proxy. Cluster-internal only.
	r.Route("/internal/v1", func(r chi.Router) {
		r.Use(middleware.Internal(cfg.InternalToken))
		r.Get("/sessions/{id}/connection", h.Internal.ConnectionInfo)
		r.Post("/sessions/{id}/end", h.Internal.EndSession)
		r.Post("/sessions/{id}/heartbeat", h.Internal.Heartbeat)
	})

	return r
}

// loginRateLimitKey keys the login throttle off the client IP resolved by
// ClientIPFromXFFTrustedProxies, canonicalized so IPv6 clients bucket by /64.
func loginRateLimitKey(r *http.Request) (string, error) {
	return httprate.CanonicalizeIP(chimiddleware.GetClientIP(r.Context())), nil
}
