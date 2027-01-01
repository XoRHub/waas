package server

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/xorhub/waas/api-server/internal/config"
)

// routeRights is who may call each route the router mounts:
//
//	public    no credential asked
//	stream    the short-lived stream token, in the query string only
//	user      any signed-in account
//	admin     an administrator
//	internal  the service-to-service token
//
// A method of * is every method (a route mounted with Handle).
//
// A route missing here fails the test: a new route is classified when it
// is added, not by whichever group it happened to land in.
const routeRights = `
public   GET    /healthz
public   GET    /readyz
public   *      /metrics
public   GET    /.well-known/jwks.json
public   POST   /api/v1/auth/login
public   GET    /api/v1/auth/providers
public   GET    /api/v1/auth/oidc/start
public   GET    /api/v1/auth/oidc/callback
public   GET    /api/v1/branding/public
public   GET    /api/v1/branding/images/{slot}
stream   GET    /api/v1/events
user     GET    /api/v1/auth/me
user     POST   /api/v1/auth/logout
user     POST   /api/v1/auth/stream-token
user     PATCH  /api/v1/me
user     GET    /api/v1/branding
user     GET    /api/v1/me/quota
user     GET    /api/v1/catalog
user     GET    /api/v1/meta/version
user     GET    /api/v1/meta/protocols
user     GET    /api/v1/meta/placeholders
user     GET    /api/v1/meta/override-fields
user     GET    /api/v1/meta/scaffold/{kind}
user     GET    /api/v1/workspaces
user     POST   /api/v1/workspaces
user     GET    /api/v1/workspaces/namespace-preview
user     GET    /api/v1/workspaces/{id}
user     DELETE /api/v1/workspaces/{id}
user     POST   /api/v1/workspaces/{id}/pause
user     POST   /api/v1/workspaces/{id}/resume
user     PATCH  /api/v1/workspaces/{id}/overrides
user     POST   /api/v1/workspaces/{id}/reload
user     POST   /api/v1/workspaces/{id}/connect
user     POST   /api/v1/workspaces/{id}/sessions/{sid}/token
user     GET    /api/v1/workspaces/{id}/protocols/{protocol}/config
user     POST   /api/v1/workspaces/{id}/resize
user     GET    /api/v1/workspaces/{id}/events
user     GET    /api/v1/volumes
user     DELETE /api/v1/volumes/{namespace}/{name}
user     GET    /api/v1/remote-workspaces
user     POST   /api/v1/remote-workspaces
user     GET    /api/v1/remote-workspaces/{id}
user     PUT    /api/v1/remote-workspaces/{id}
user     DELETE /api/v1/remote-workspaces/{id}
user     POST   /api/v1/remote-workspaces/{id}/connect
user     POST   /api/v1/remote-workspaces/{id}/wake
user     GET    /api/v1/workspace-templates
user     GET    /api/v1/workspace-templates/{name}
admin    POST   /api/v1/workspace-templates
admin    PUT    /api/v1/workspace-templates/{name}
admin    DELETE /api/v1/workspace-templates/{name}
admin    GET    /api/v1/users
admin    POST   /api/v1/users
admin    GET    /api/v1/users/{id}
admin    PATCH  /api/v1/users/{id}
admin    DELETE /api/v1/users/{id}
admin    GET    /api/v1/audit-logs
admin    GET    /api/v1/sessions
admin    GET    /api/v1/admin/users/{id}/effective-policy
admin    GET    /api/v1/admin/images
admin    POST   /api/v1/admin/images/{name}
admin    PUT    /api/v1/admin/images/{name}
admin    POST   /api/v1/admin/images/{name}/enable
admin    POST   /api/v1/admin/images/{name}/disable
admin    POST   /api/v1/admin/images/{name}/sync
admin    DELETE /api/v1/admin/images/{name}
admin    GET    /api/v1/admin/policies
admin    PUT    /api/v1/admin/policies/{name}
admin    DELETE /api/v1/admin/policies/{name}
admin    GET    /api/v1/admin/usage
admin    GET    /api/v1/admin/groups
admin    GET    /api/v1/admin/remote-workspaces
admin    GET    /api/v1/admin/workspaces
admin    DELETE /api/v1/admin/workspaces/{id}
admin    GET    /api/v1/admin/volumes
admin    DELETE /api/v1/admin/volumes/{namespace}/{name}
admin    PUT    /api/v1/admin/branding
admin    PUT    /api/v1/admin/branding/images/{slot}
admin    DELETE /api/v1/admin/branding/images/{slot}
internal GET    /internal/v1/sessions/{id}/connection
internal POST   /internal/v1/sessions/{id}/end
internal POST   /internal/v1/sessions/{id}/heartbeat
`

var routeParam = regexp.MustCompile(`\{[^}]+\}`)

func TestEveryRouteAsksForItsRights(t *testing.T) {
	h, _, _ := newTestServerWithConfig(t, func(cfg *config.Config) { cfg.MetricsEnabled = true })
	adminToken := login(t, h)
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/users", adminToken, map[string]any{
		"username": "marc", "password": "marc-password",
	}); rec.Code != http.StatusCreated {
		t.Fatalf("creating user: %d %s", rec.Code, rec.Body)
	}
	// Remote workspaces are a policy grant: without it a plain user's 403
	// there would say nothing about the route's guard.
	if rec := doJSON(t, h, http.MethodPut, "/api/v1/admin/policies/everyone", adminToken, map[string]any{
		"remoteWorkspaces": true,
	}); rec.Code != http.StatusOK {
		t.Fatalf("granting remote workspaces: %d %s", rec.Code, rec.Body)
	}
	userToken := loginAs(t, h, "marc", "marc-password")

	rights := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(routeRights), "\n") {
		f := strings.Fields(line)
		rights[f[1]+" "+f[2]] = f[0]
	}

	// call sends one request with no body: only the status of the
	// credential check is read, whatever the handler answers after it.
	call := func(method, path, bearer, internalToken string) int {
		req := httptest.NewRequest(method, routeParam.ReplaceAllString(path, "x"), nil)
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		if internalToken != "" {
			req.Header.Set("X-Internal-Token", internalToken)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	refused := func(code int) bool { return code == http.StatusUnauthorized || code == http.StatusForbidden }

	mounted := map[string]bool{}
	err := chi.Walk(h.(chi.Routes), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if len(route) > 1 {
			route = strings.TrimSuffix(route, "/")
		}
		key := method + " " + route
		if rights[key] == "" {
			key = "* " + route
		}
		mounted[key] = true
		t.Run(method+" "+route, func(t *testing.T) {
			anonymous := call(method, route, "", "")
			switch rights[key] {
			case "":
				t.Fatalf("route %s %s is not classified in routeRights", method, route)
			case "public":
				if refused(anonymous) {
					t.Fatalf("a public route refused an anonymous call: %d", anonymous)
				}
			case "stream":
				if anonymous != http.StatusUnauthorized {
					t.Fatalf("no credential: got %d, want 401", anonymous)
				}
				// The API bearer is not a stream credential.
				if code := call(method, route, adminToken, ""); code != http.StatusUnauthorized {
					t.Fatalf("API bearer: got %d, want 401", code)
				}
			case "user":
				if anonymous != http.StatusUnauthorized {
					t.Fatalf("no credential: got %d, want 401", anonymous)
				}
				if code := call(method, route, "", "internal-secret"); code != http.StatusUnauthorized {
					t.Fatalf("internal token alone: got %d, want 401", code)
				}
				// Logout revokes the token the rest of the walk uses.
				if key == "POST /api/v1/auth/logout" {
					return
				}
				code := call(method, route, userToken, "")
				if code == http.StatusUnauthorized {
					t.Fatalf("a signed-in user was not recognized: %d", code)
				}
				// A 403 the administrator gets too is the handler's own
				// answer to the placeholder request, not a role check.
				if code == http.StatusForbidden && call(method, route, adminToken, "") != http.StatusForbidden {
					t.Fatalf("a signed-in user was refused what an administrator is not: %d", code)
				}
			case "admin":
				if anonymous != http.StatusUnauthorized {
					t.Fatalf("no credential: got %d, want 401", anonymous)
				}
				if code := call(method, route, userToken, ""); code != http.StatusForbidden {
					t.Fatalf("plain user: got %d, want 403", code)
				}
				if code := call(method, route, adminToken, ""); refused(code) {
					t.Fatalf("an administrator was refused: %d", code)
				}
			case "internal":
				if anonymous != http.StatusUnauthorized {
					t.Fatalf("no credential: got %d, want 401", anonymous)
				}
				if code := call(method, route, adminToken, ""); code != http.StatusUnauthorized {
					t.Fatalf("an administrator's bearer: got %d, want 401", code)
				}
				if code := call(method, route, "", "internal-secret"); refused(code) {
					t.Fatalf("the internal token was refused: %d", code)
				}
			default:
				t.Fatalf("unknown class %q for %s", rights[key], key)
			}
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for key := range rights {
		if !mounted[key] {
			t.Errorf("routeRights lists %s, which the router no longer mounts", key)
		}
	}
}
