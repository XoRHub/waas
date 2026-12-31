package server

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/xorhub/waas/api-server/internal/config"
	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/handler"
	"github.com/xorhub/waas/api-server/internal/k8s"
	"github.com/xorhub/waas/api-server/internal/middleware"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/api-server/internal/service"
	"github.com/xorhub/waas/shared/auth"
)

// ---- login contract ---------------------------------------------------

func TestLoginRejectsBadCredentialsAndIssuesWorkingTokens(t *testing.T) {
	h, _ := newTestServer(t)

	rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
		"username": "admin", "password": "wrong",
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("bad password must 401, got %d", rec.Code)
	}
	var problem struct {
		Title  string `json:"title"`
		Status int    `json:"status"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &problem); err != nil || problem.Status != 401 {
		t.Fatalf("errors must be problem+json shaped: %s", rec.Body.String())
	}
	// The 401 must not leak whether the user exists.
	recGhost := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
		"username": "ghost", "password": "wrong",
	})
	if recGhost.Code != http.StatusUnauthorized {
		t.Fatalf("unknown user must 401 too, got %d", recGhost.Code)
	}

	// A good login yields a token the protected routes accept…
	token := login(t, h)
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/auth/me", token, nil); rec.Code != http.StatusOK {
		t.Fatalf("issued token rejected: %d %s", rec.Code, rec.Body.String())
	}
	// …and protected routes reject its absence and garbage.
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/auth/me", "", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("missing token must 401, got %d", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/auth/me", "not-a-jwt", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("garbage token must 401, got %d", rec.Code)
	}
}

// An unknown username must leave the same audit trail as the other
// login failures (it used to be the only silent path — and the only
// instant one, a remotely measurable account-enumeration oracle).
func TestLoginUnknownUserIsAudited(t *testing.T) {
	h, _ := newTestServer(t)

	if rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
		"username": "ghost", "password": "whatever",
	}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unknown user must 401, got %d", rec.Code)
	}

	token := login(t, h)
	rec := doJSON(t, h, http.MethodGet, "/api/v1/audit-logs", token, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("listing audit logs: %d %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data []struct {
			Action        string `json:"action"`
			ActorUsername string `json:"actorUsername"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decoding audit logs: %v", err)
	}
	for _, e := range payload.Data {
		if e.Action == "user.login_failed" && e.ActorUsername == "ghost" {
			return
		}
	}
	t.Fatalf("no user.login_failed audit event for the unknown username: %s", rec.Body.String())
}

// An authenticated action is stored under the caller's name, so that the
// person filter of the audit log finds it.
func TestAuthenticatedActionCarriesItsActorName(t *testing.T) {
	h, _ := newTestServer(t)
	token := login(t, h)
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/users", token, map[string]string{
		"username": "audited", "password": "a-long-password",
	}); rec.Code != http.StatusCreated {
		t.Fatalf("creating a user: %d %s", rec.Code, rec.Body.String())
	}
	rec := doJSON(t, h, http.MethodGet, "/api/v1/audit-logs?action=user.created&actor=admin", token, nil)
	if !strings.Contains(rec.Body.String(), `"actorUsername":"admin"`) {
		t.Fatalf("user.created not found under its actor: %d %s", rec.Code, rec.Body.String())
	}
}

// The login route is rate-limited per IP (10/min): the 11th attempt in
// the window must be rejected before reaching the credential check.
func TestLoginRateLimitedPerIP(t *testing.T) {
	h, _ := newTestServer(t)

	for i := 0; i < 10; i++ {
		if rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
			"username": "admin", "password": "wrong",
		}); rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: want 401, got %d", i+1, rec.Code)
		}
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
		"username": "admin", "password": "wrong",
	}); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("11th attempt must 429, got %d", rec.Code)
	}
}

// Request bodies are capped for every route, the unauthenticated login
// included: past the cap the decoder stops reading and the answer is 413.
// A body right under the cap still reaches the handler.
func TestRequestBodyIsCapped(t *testing.T) {
	h, _ := newTestServer(t)

	post := func(usernameLen int) int {
		body := `{"username":"` + strings.Repeat("a", usernameLen) + `","password":"x"}`
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(body))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	if code := post(middleware.MaxBodyBytes); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body: want 413, got %d", code)
	}
	if code := post(middleware.MaxBodyBytes - 1024); code != http.StatusUnauthorized {
		t.Fatalf("body under the cap must reach the handler: want 401, got %d", code)
	}
}

// PATCH /me must round-trip the FULL preferences blob: keyRemap,
// portalView, adminTemplatesView, sessionMenuSide and
// workspaceSettings.paramsByProtocol (the latter used to be dropped: the
// Go model lacked it and the unmarshal silently discarded it, so
// per-protocol connection params never survived a page reload).
func TestProfilePreferencesRoundTripParamsByProtocol(t *testing.T) {
	h, _ := newTestServer(t)
	token := login(t, h)

	prefs := map[string]any{
		"openWorkspaceInNewTab": true,
		"portalView":            "list",
		"adminTemplatesView":    "list",
		"sessionMenuSide":       "top",
		"keyRemap":              map[string]string{"0xffeb": "0xffe9"},
		"workspaceSettings": map[string]any{
			"ws-1": map[string]any{
				"protocol": "rdp",
				"params":   map[string]string{"enable-audio": "true"},
				"paramsByProtocol": map[string]any{
					"rdp": map[string]string{"enable-audio": "true"},
					"vnc": map[string]string{"color-depth": "16"},
				},
			},
		},
	}
	if rec := doJSON(t, h, http.MethodPatch, "/api/v1/me", token, map[string]any{
		"preferences": prefs,
	}); rec.Code != http.StatusOK {
		t.Fatalf("PATCH /me: %d %s", rec.Code, rec.Body.String())
	}
	// Rejected values must leave the saved blob untouched (checked below).
	for _, key := range []string{"portalView", "adminTemplatesView", "sessionMenuSide"} {
		if rec := doJSON(t, h, http.MethodPatch, "/api/v1/me", token, map[string]any{
			"preferences": map[string]any{key: "bogus"},
		}); rec.Code != http.StatusBadRequest {
			t.Fatalf("PATCH /me bad %s: want 400, got %d %s", key, rec.Code, rec.Body.String())
		}
	}

	rec := doJSON(t, h, http.MethodGet, "/api/v1/auth/me", token, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /auth/me: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Data struct {
			Preferences struct {
				KeyRemap           map[string]string `json:"keyRemap"`
				PortalView         string            `json:"portalView"`
				AdminTemplatesView string            `json:"adminTemplatesView"`
				SessionMenuSide    string            `json:"sessionMenuSide"`
				WorkspaceSettings  map[string]struct {
					Protocol         string                       `json:"protocol"`
					ParamsByProtocol map[string]map[string]string `json:"paramsByProtocol"`
				} `json:"workspaceSettings"`
			} `json:"preferences"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decoding /auth/me: %v", err)
	}
	if p := out.Data.Preferences; p.PortalView != "list" || p.AdminTemplatesView != "list" || p.SessionMenuSide != "top" {
		t.Fatalf("portalView/adminTemplatesView/sessionMenuSide dropped on the round trip: %s", rec.Body.String())
	}
	ws, ok := out.Data.Preferences.WorkspaceSettings["ws-1"]
	if !ok {
		t.Fatalf("workspaceSettings lost: %s", rec.Body.String())
	}
	if ws.ParamsByProtocol["vnc"]["color-depth"] != "16" || ws.ParamsByProtocol["rdp"]["enable-audio"] != "true" {
		t.Fatalf("paramsByProtocol dropped on the round trip: %+v", ws.ParamsByProtocol)
	}
	if out.Data.Preferences.KeyRemap["0xffeb"] != "0xffe9" {
		t.Fatalf("keyRemap dropped on the round trip: %s", rec.Body.String())
	}
}

// ---- users PATCH: RBAC + groups contract --------------------------------

func TestUsersPatchIsAdminOnlyAndReplacesGroupsWholesale(t *testing.T) {
	h, _ := newTestServer(t)
	admin := login(t, h)

	// Admin creates a plain user with initial groups.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/users", admin, map[string]any{
		"username": "bob", "password": "bob-password1", "role": "user",
		"groups": []string{"dev", "ops"},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("creating user: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Data struct {
			ID     string   `json:"id"`
			Groups []string `json:"groups"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}

	// The plain user cannot edit accounts — authorization is SERVER-side.
	bobToken := loginAs(t, h, "bob", "bob-password1")
	rec = doJSON(t, h, http.MethodPatch, "/api/v1/users/"+created.Data.ID, bobToken, map[string]any{
		"role": "admin",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-admin PATCH must 403, got %d %s", rec.Code, rec.Body.String())
	}

	// Admin PATCH sends the COMPLETE groups list: the result is exactly
	// that list — nothing merged, nothing silently kept.
	rec = doJSON(t, h, http.MethodPatch, "/api/v1/users/"+created.Data.ID, admin, map[string]any{
		"role": "user", "maxWorkspaces": 3, "groups": []string{"sec"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("admin PATCH: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/users/"+created.Data.ID, admin, nil)
	var got struct {
		Data struct {
			Groups []string `json:"groups"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Data.Groups) != 1 || got.Data.Groups[0] != "sec" {
		t.Fatalf("groups must be replaced wholesale, got %v", got.Data.Groups)
	}
}

func loginAs(t *testing.T, h http.Handler, username, password string) string {
	t.Helper()
	rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
		"username": username, "password": password,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login %s: %d %s", username, rec.Code, rec.Body.String())
	}
	var out struct {
		Data struct {
			AccessToken string `json:"accessToken"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Data.AccessToken
}

// ---- connect contract ---------------------------------------------------

func TestConnectRequiresAuthAndScopesToOwner(t *testing.T) {
	h, _ := newTestServer(t)
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/workspaces/some-id/connect", "", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("connect without auth must 401, got %d", rec.Code)
	}
	token := login(t, h)
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/workspaces/nonexistent/connect", token, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("connect on a missing workspace must 404, got %d", rec.Code)
	}
}

// ---- OIDC callback against a real (stubbed) IdP --------------------------

// stubIdP is a minimal OIDC provider: discovery, JWKS and a token
// endpoint returning an RS256 id_token with the claims under test. It
// exercises the REAL go-oidc verification path — no client mocking.
type stubIdP struct {
	server *httptest.Server
	key    *rsa.PrivateKey
	claims map[string]any
	// nonce is echoed into the id_token like a real IdP echoes the
	// authorize request's nonce parameter (OIDC Core §3.1.3.7 rule 11).
	nonce string
	// gotVerifier records the code_verifier the client sent at the token
	// exchange, so the test can check the PKCE round-trip.
	gotVerifier string
}

func newStubIdP(t *testing.T) *stubIdP {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	idp := &stubIdP{key: key}
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                 idp.server.URL,
			"authorization_endpoint": idp.server.URL + "/authorize",
			"token_endpoint":         idp.server.URL + "/token",
			"jwks_uri":               idp.server.URL + "/keys",
		})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]any{{
				"kty": "RSA", "alg": "RS256", "use": "sig", "kid": "test",
				"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
				"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
			}},
		})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		idp.gotVerifier = r.Form.Get("code_verifier")
		claims := jwt.MapClaims{
			"iss": idp.server.URL, "aud": "waas-client", "sub": "idp-sub-1",
			"exp": time.Now().Add(time.Hour).Unix(), "iat": time.Now().Unix(),
		}
		if idp.nonce != "" {
			claims["nonce"] = idp.nonce
		}
		for k, v := range idp.claims {
			claims[k] = v
		}
		tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
		tok.Header["kid"] = "test"
		signed, err := tok.SignedString(key)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": "at", "token_type": "Bearer", "id_token": signed,
		})
	})
	idp.server = httptest.NewServer(mux)
	t.Cleanup(idp.server.Close)
	return idp
}

// newOIDCTestServer wires the stack with SSO pointed at the stub IdP.
func newOIDCTestServer(t *testing.T, idp *stubIdP) (http.Handler, repository.UserRepository) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "oidc.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatal(err)
	}
	kube, err := k8s.NewClient(true)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{
		JWTIssuer: "waas-test", AccessTokenTTL: time.Hour, ConnectionTokenTTL: time.Minute, StreamTokenTTL: time.Minute,
		WorkspaceNamespace: "test-ns", InternalToken: "x", AdminUsername: "admin",
		OIDC: config.OIDCConfig{
			IssuerURL: idp.server.URL, ClientID: "waas-client", ClientSecret: "s",
			RedirectURL: "http://waas.test/api/v1/auth/oidc/callback", FrontendURL: "/",
			Scopes: []string{"openid", "profile"}, UsernameClaim: "preferred_username",
			GroupsClaim: "groups", AdminGroups: []string{"idp:admins"}, LinkClaim: "waas_account",
		},
	}
	users := repository.NewSQLUserRepository(db)
	sessions := repository.NewSQLSessionRepository(db)
	audit := service.NewAuditService(repository.NewSQLAuditRepository(db))
	authSvc := service.NewAuthService(users, signer, audit, cfg.JWTIssuer, cfg.AccessTokenTTL, cfg.StreamTokenTTL)
	oidcSvc := service.NewOIDCService(cfg.OIDC, users, audit, signer, cfg.JWTIssuer, cfg.AccessTokenTTL)
	userSvc := service.NewUserService(users, audit)
	templateSvc := service.NewTemplateService(kube, cfg.WorkspaceNamespace, audit,
		service.NewGovernanceService(kube, cfg.WorkspaceNamespace, users, audit, repository.NewSQLCatalogRepository(db)))
	workspaceSvc := service.NewWorkspaceService(kube, cfg.WorkspaceNamespace, users, sessions, audit, signer,
		templateSvc, cfg.JWTIssuer, cfg.ConnectionTokenTTL)
	return New(cfg, signer, users, Handlers{
		Auth:       handler.NewAuthHandler(authSvc, oidcSvc, cfg.OIDC, signer),
		Users:      handler.NewUserHandler(userSvc),
		Templates:  handler.NewTemplateHandler(templateSvc),
		Workspaces: handler.NewWorkspaceHandler(workspaceSvc),
		Admin:      handler.NewAdminHandler(audit, service.NewSessionService(sessions)),
		Internal:   handler.NewInternalHandler(workspaceSvc),
		Meta:       handler.NewMetaHandler(""),
	}), users
}

// oidcStart begins a login: the authorize URL the browser is sent to and
// the state cookie it keeps for the callback.
func oidcStart(t *testing.T, h http.Handler) (*url.URL, *http.Cookie) {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/start", nil))
	if rec.Code != http.StatusFound {
		t.Fatalf("start must redirect to the IdP, got %d %s", rec.Code, rec.Body.String())
	}
	loc, _ := url.Parse(rec.Header().Get("Location"))
	var stateCookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if strings.Contains(c.Name, "state") {
			stateCookie = c
		}
	}
	if loc.Query().Get("state") == "" || stateCookie == nil {
		t.Fatalf("state handshake incomplete: location=%s cookies=%v", loc, rec.Result().Cookies())
	}
	return loc, stateCookie
}

// oidcCallback answers the IdP's redirect for a login oidcStart began.
func oidcCallback(h http.Handler, loc *url.URL, stateCookie *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet,
		"/api/v1/auth/oidc/callback?code=c&state="+url.QueryEscape(loc.Query().Get("state")), nil)
	req.AddCookie(stateCookie)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func sessionCookieSet(rec *httptest.ResponseRecorder) bool {
	for _, c := range rec.Result().Cookies() {
		if strings.HasSuffix(c.Name, "waas_session") && c.Value != "" {
			return true
		}
	}
	return false
}

// Over https the state cookie is bound to the portal's hostname like the
// session cookie: a state another hostname of the site planted under the
// bare name (a sibling can set a cookie for the parent domain) must not
// complete a login the victim's browser never started, which would sign
// it into the attacker's account.
func TestOIDCStateCookieIsHostBoundOverHTTPS(t *testing.T) {
	idp := newStubIdP(t)
	idp.claims = map[string]any{"preferred_username": "mallory"}
	h, _ := newOIDCTestServer(t, idp)
	https := func(path string, cookie *http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("X-Forwarded-Proto", "https")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	stateCookieOf := func(rec *httptest.ResponseRecorder) *http.Cookie {
		for _, c := range rec.Result().Cookies() {
			if strings.HasSuffix(c.Name, "waas_oidc_state") {
				return c
			}
		}
		return nil
	}
	hostBound := func(c *http.Cookie) bool {
		return c != nil && c.Name == "__Host-waas_oidc_state" && c.Path == "/" && c.Domain == "" && c.Secure && c.HttpOnly
	}

	start := https("/api/v1/auth/oidc/start", nil)
	loc, _ := url.Parse(start.Header().Get("Location"))
	state := stateCookieOf(start)
	// Lax, not Strict: the callback is a top-level navigation coming
	// back from the IdP's site.
	if !hostBound(state) || state.SameSite != http.SameSiteLaxMode {
		t.Fatalf("over https the state cookie must be __Host-, Secure, Path=/, without Domain, Lax; got %+v", state)
	}
	idp.nonce = loc.Query().Get("nonce")
	callback := "/api/v1/auth/oidc/callback?code=c&state=" + url.QueryEscape(loc.Query().Get("state"))

	planted := https(callback, &http.Cookie{Name: "waas_oidc_state", Value: state.Value})
	if planted.Code != http.StatusUnauthorized || sessionCookieSet(planted) {
		t.Fatalf("a bare-name state cookie must be refused over https, got %d, session=%v", planted.Code, sessionCookieSet(planted))
	}

	rec := https(callback, state)
	if !sessionCookieSet(rec) {
		t.Fatalf("the browser's own state cookie must complete the login, got %d %s", rec.Code, rec.Header().Get("Location"))
	}
	// A clear whose attributes differ from the set is a cookie the
	// browser keeps (and a __Host- one it refuses outright).
	if cleared := stateCookieOf(rec); !hostBound(cleared) || cleared.MaxAge >= 0 {
		t.Fatalf("the callback must expire the state cookie with the attributes it was set with, got %+v", cleared)
	}
}

// A login the callback refuses ends on the frontend with the reason and
// without a session: an id_token answering another authorization request
// than the one this browser started, and an account deactivated since
// its last login.
func TestOIDCCallbackRefusals(t *testing.T) {
	idp := newStubIdP(t)
	idp.claims = map[string]any{"preferred_username": "carol"}
	h, users := newOIDCTestServer(t, idp)
	refused := func(t *testing.T, rec *httptest.ResponseRecorder, reason string) {
		t.Helper()
		redirect, _ := url.Parse(rec.Header().Get("Location"))
		fragment, _ := url.ParseQuery(redirect.Fragment)
		if rec.Code != http.StatusFound || !strings.Contains(fragment.Get("error"), reason) {
			t.Fatalf("expected a redirect carrying %q, got %d %s", reason, rec.Code, rec.Header().Get("Location"))
		}
		if sessionCookieSet(rec) {
			t.Fatal("a refused login must not open a session")
		}
	}

	loc, stateCookie := oidcStart(t, h)
	idp.nonce = "nonce-of-another-request"
	refused(t, oidcCallback(h, loc, stateCookie), "nonce")
	if _, err := users.FindByUsername(context.Background(), "carol"); err == nil {
		t.Fatal("a refused login must not provision the account")
	}

	// A first, valid login provisions carol; an admin then deactivates her.
	loc, stateCookie = oidcStart(t, h)
	idp.nonce = loc.Query().Get("nonce")
	if rec := oidcCallback(h, loc, stateCookie); !sessionCookieSet(rec) {
		t.Fatalf("the valid login must open a session, got %d %s", rec.Code, rec.Header().Get("Location"))
	}
	carol, err := users.FindByUsername(context.Background(), "carol")
	if err != nil {
		t.Fatal(err)
	}
	if err := users.SetActive(context.Background(), carol.ID, false); err != nil {
		t.Fatal(err)
	}
	loc, stateCookie = oidcStart(t, h)
	idp.nonce = loc.Query().Get("nonce")
	refused(t, oidcCallback(h, loc, stateCookie), "deactivated")
}

func TestOIDCCallbackMirrorsGroupsAndSyncsAdminRole(t *testing.T) {
	idp := newStubIdP(t)
	idp.claims = map[string]any{
		"preferred_username": "carol",
		"email":              "carol@example.com",
		"groups":             []string{"idp:dev", "idp:admins"},
	}
	h, users := newOIDCTestServer(t, idp)

	// 1. /oidc/start: capture the state cookie + the state in the URL.
	loc, stateCookie := oidcStart(t, h)
	// PKCE and nonce must ride the authorization request; the stub echoes
	// the nonce into the id_token like a real IdP.
	challenge := loc.Query().Get("code_challenge")
	if loc.Query().Get("code_challenge_method") != "S256" || challenge == "" {
		t.Fatalf("authorize URL must carry an S256 PKCE challenge, got %s", loc.RawQuery)
	}
	idp.nonce = loc.Query().Get("nonce")
	if idp.nonce == "" {
		t.Fatalf("authorize URL must carry a nonce, got %s", loc.RawQuery)
	}

	// 2. State mismatch is rejected before any token exchange.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/callback?code=c&state=WRONG", nil)
	req.AddCookie(stateCookie)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("state mismatch must 401, got %d", rec.Code)
	}

	// 3. The real callback: token exchange against the stub, id_token
	// verified by go-oidc, user provisioned with mirrored groups and the
	// admin role (idp:admins ∈ adminGroups).
	rec = oidcCallback(h, loc, stateCookie)
	if rec.Code != http.StatusFound {
		t.Fatalf("callback must redirect to the frontend, got %d %s", rec.Code, rec.Body.String())
	}
	redirect := rec.Header().Get("Location")
	if strings.Contains(redirect, "error=") {
		t.Fatalf("callback failed: %s", redirect)
	}
	// The session arrives as an httpOnly cookie, never in the redirect: a
	// fragment stays out of server logs but is still handed to
	// JavaScript, which is the exposure finding #13 was about.
	if strings.Contains(redirect, "token=") {
		t.Fatalf("the SSO redirect must not carry a credential, got %s", redirect)
	}
	var session *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if strings.HasSuffix(c.Name, "waas_session") {
			session = c
		}
	}
	if session == nil || session.Value == "" {
		t.Fatal("the SSO callback must set the waas_session cookie")
	}
	if !session.HttpOnly || session.SameSite != http.SameSiteStrictMode {
		t.Fatalf("SSO session cookie must be HttpOnly + SameSite=Strict, got %+v", session)
	}
	// The token exchange must prove possession of the PKCE verifier
	// matching the challenge sent at authorize time.
	sum := sha256.Sum256([]byte(idp.gotVerifier))
	if idp.gotVerifier == "" || base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
		t.Fatalf("code_verifier %q does not match the S256 challenge %q", idp.gotVerifier, challenge)
	}

	user, err := users.FindByUsername(context.Background(), "carol")
	if err != nil {
		t.Fatalf("SSO user must be provisioned: %v", err)
	}
	if len(user.Groups) != 2 || user.Groups[0] != "idp:dev" {
		t.Fatalf("groups must mirror the IdP claim, got %v", user.Groups)
	}
	if user.Role != auth.RoleAdmin {
		t.Fatalf("idp:admins membership must sync the admin role, got %s", user.Role)
	}
}

// SSO introduced after local accounts exist: the link claim hands the
// person their local account back through the real callback, id_token
// decoding included, instead of provisioning a second one.
func TestOIDCCallbackLinksLocalAccount(t *testing.T) {
	idp := newStubIdP(t)
	idp.claims = map[string]any{
		"preferred_username": "carol.durand",
		"waas_account":       "carol",
		"groups":             []string{"idp:dev"},
	}
	h, users := newOIDCTestServer(t, idp)
	ctx := context.Background()
	now := time.Now().UTC()
	local := &model.User{
		ID: "u-carol", Username: "carol", PasswordHash: "argon2:x", Role: auth.RoleUser, Active: true,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := users.Create(ctx, local); err != nil {
		t.Fatal(err)
	}

	loc, stateCookie := oidcStart(t, h)
	idp.nonce = loc.Query().Get("nonce")
	if rec := oidcCallback(h, loc, stateCookie); !sessionCookieSet(rec) {
		t.Fatalf("the linking login must open a session, got %d %s", rec.Code, rec.Header().Get("Location"))
	}
	linked, err := users.FindByOIDCSubject(ctx, "idp-sub-1")
	if err != nil || linked.ID != "u-carol" {
		t.Fatalf("the subject must be bound to the local account, got %+v (%v)", linked, err)
	}
	if len(linked.Groups) != 1 || linked.Groups[0] != "idp:dev" || linked.PasswordHash != "argon2:x" {
		t.Fatalf("want IdP groups and the local password kept, got %+v", linked)
	}
	if n, _ := users.Count(ctx); n != 1 {
		t.Fatalf("no second account may be provisioned, got %d", n)
	}
}
