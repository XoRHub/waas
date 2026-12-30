// Package config loads the API server configuration from the environment.
package config

import (
	"fmt"
	"log/slog"
	"os"
	"slices"
	"strings"
	"time"
)

// Config is the fully resolved runtime configuration.
type Config struct {
	// ListenAddr is the HTTP(S) bind address.
	ListenAddr string
	// DatabaseURL selects the store: postgres://… in production, a plain
	// file path (SQLite, pure-Go driver) in dev mode only.
	DatabaseURL string
	// DevMode swaps Postgres for SQLite and the real cluster for an
	// in-memory fake, so the API can run on a laptop with zero deps.
	DevMode bool
	// WorkspaceNamespace is where Workspace/WorkspaceTemplate CRs live.
	WorkspaceNamespace string
	// DefaultNamespacePattern is the operator-wide workload placement
	// pattern (template pattern > this > built-in per-user "waas-{user}").
	// MUST carry the same value as the operator deployment — one Helm
	// values key feeds both. Only affects NEW workspaces.
	DefaultNamespacePattern string

	JWTIssuer          string
	JWTPrivateKeyPath  string
	AccessTokenTTL     time.Duration
	ConnectionTokenTTL time.Duration
	// StreamTokenTTL bounds how long a freshly minted SSE stream token can
	// OPEN /events; like the connection token it is verified once at
	// connect, so the stream itself lives on past expiry. Keep it short:
	// the token travels in the URL query string (EventSource cannot set
	// headers) and the frontend re-mints one on every reconnect.
	StreamTokenTTL time.Duration

	// DesktopsHost is the optional second hostname the pages the
	// desktops serve (KasmVNC, Selkies) are reached at, handed to the
	// portal with every connection. wwt and the ingress get the same
	// value (one Helm values key); empty = everything on one hostname.
	// The API itself is refused on that name (middleware.NotOnHost).
	DesktopsHost string
	// DesktopsSharedOrigin accepts that, without a DesktopsHost,
	// the pages of the annex protocols (kasmvnc, selkies) run on the
	// portal's own origin. False refuses these sessions at connect.
	DesktopsSharedOrigin bool

	// InternalToken authenticates service-to-service calls from the
	// WebSocket proxy (mounted from the same Secret in both pods).
	InternalToken string

	// ClusterDomain is the cluster's DNS domain, used to recognize
	// in-cluster names (*.svc.<domain>). WAAS_CLUSTER_DOMAIN when set,
	// otherwise discovered from the pod's /etc/resolv.conf with a
	// cluster.local fallback (see DiscoverClusterDomain).
	ClusterDomain string
	// RemoteBlockedCIDRs are extra CIDRs refused as remote-workspace
	// targets — typically the cluster's pod and service CIDRs, which
	// nothing can discover reliably from inside a pod. Kept as raw
	// strings here; parsing (and the refuse-to-start on a malformed
	// entry) happens in service.ParseBlockedCIDRs.
	RemoteBlockedCIDRs []string

	// Bootstrap admin, created on first boot when the users table is empty.
	AdminUsername string
	AdminPassword string

	TLSCertFile string
	TLSKeyFile  string

	// CORSAllowedOrigins is only needed in dev (Vite on another port).
	CORSAllowedOrigins []string

	// IdleSweepInterval is how often the idle sweeper looks for
	// workspaces to auto-pause (policy lifecycle.idleSuspendAfter).
	// Zero disables the sweeper.
	IdleSweepInterval time.Duration

	// SessionSweepInterval is how often the session sweeper closes
	// session rows whose workspace/remote no longer exists (deletions
	// done outside the API, lost end-of-session callbacks). Zero
	// disables the sweeper.
	SessionSweepInterval time.Duration
	// EventsPollInterval is handed to the frontend events panel: how
	// often it refetches while open (server-driven, no rebuild needed).
	EventsPollInterval time.Duration

	// CatalogSyncInterval is how often CatalogSyncWorker re-fetches
	// every registry-mode WorkspaceImage's published catalog manifest
	// into catalog_entries. Purely cosmetic (picker refresh cadence):
	// see durationOrLogged for why an invalid value falls back instead
	// of refusing to start.
	CatalogSyncInterval time.Duration
	// WaaSVersion is the running platform version (the chart sets it to
	// its appVersion). Served by GET /meta/version and used to evaluate
	// the catalog's per-version `waas` compatibility ranges, a display
	// hint; empty = unknown, no version or hint shown.
	WaaSVersion string

	// MetricsEnabled mounts the Prometheus /metrics endpoint (and its
	// request-observing middleware). Off by default: the endpoint is
	// unauthenticated and must only exist when a scraper wants it —
	// cluster-internal only, never routed through the public ingress.
	MetricsEnabled bool

	// OIDC configures the optional SSO login (any OIDC
	// provider). Enabled when IssuerURL and ClientID are both set; local
	// username/password login remains available (bootstrap admin,
	// break-glass when the IdP is down) unless OIDCOnly opts out of it.
	OIDC OIDCConfig

	// WoL configures the Wake-on-LAN relay used to power on remote
	// workspaces. Disabled when RelayURL is empty.
	WoL WoLConfig
}

// WoLConfig points at an external relay that emits the magic packet on
// the target's L2 network (a K8s pod cannot broadcast onto the office
// LAN).
type WoLConfig struct {
	// RelayURL is the relay's HTTP endpoint. The api-server POSTs
	// {"mac": "..."} to it; the relay broadcasts the magic packet.
	RelayURL string
	// AuthToken is sent as a Bearer token to the relay when set.
	AuthToken string
}

// OIDCConfig is the SSO provider wiring.
type OIDCConfig struct {
	// IssuerURL is the OIDC discovery issuer, e.g.
	// https://idp.example.com/application/o/waas/
	IssuerURL    string
	ClientID     string
	ClientSecret string
	// RedirectURL is this api-server's public callback URL, e.g.
	// https://waas.example.com/api/v1/auth/oidc/callback
	RedirectURL string
	// Scopes requested at authorization. Most IdPs ship the groups claim
	// in its default profile scope mapping.
	Scopes []string
	// UsernameClaim maps the IdP identity to the platform username.
	UsernameClaim string
	// GroupsClaim carries the IdP group names mirrored into
	// users.user_groups at every login (drives WorkspacePolicy matching).
	GroupsClaim string
	// LinkClaim names an optional claim carrying the username of the
	// LOCAL account the person already has: the first SSO login then
	// takes that account over instead of provisioning a new one — for a
	// platform that gets SSO after local accounts exist. Empty = no
	// linking. The claim must be set by the IdP administrator and never
	// be editable by the user: whoever controls it picks the account.
	LinkClaim string
	// AdminGroups grant the platform admin role; when set, role is synced
	// at every login (membership lost = demoted). Empty = roles stay
	// admin-managed.
	AdminGroups []string
	// ProviderName labels the SSO button in the login page.
	ProviderName string
	// FrontendURL is where the browser lands after the callback (the SPA
	// origin). Default "/" works when the frontend shares the origin.
	FrontendURL string
	// OIDCOnly disables local username/password login entirely once OIDC
	// is configured — every account must authenticate through the IdP.
	// Requires Enabled() == true (validated at startup); the bootstrap
	// admin account still EXISTS (EnsureBootstrapAdmin is unconditional)
	// but cannot log in locally while this is set; the break-glass is
	// redeploying without the flag.
	OIDCOnly bool
}

// userEditableClaims are refused as link claim (see Load): standard
// identity claims that people can usually change in their own profile, or
// that already identify them. "sub" is in because linking on it would bind
// a subject to whichever local account happens to bear it as username.
var userEditableClaims = []string{
	"sub", "preferred_username", "email", "name", "given_name", "family_name", "middle_name", "nickname", "upn",
}

// Enabled reports whether SSO login is configured.
func (o OIDCConfig) Enabled() bool { return o.IssuerURL != "" && o.ClientID != "" }

// Load reads configuration from WAAS_* environment variables.
func Load() (*Config, error) {
	cfg := &Config{
		ListenAddr:              envOr("WAAS_LISTEN_ADDR", ":8080"),
		DatabaseURL:             os.Getenv("WAAS_DATABASE_URL"),
		DevMode:                 os.Getenv("WAAS_DEV") == "true",
		WorkspaceNamespace:      envOr("WAAS_WORKSPACE_NAMESPACE", "waas"),
		DefaultNamespacePattern: os.Getenv("WAAS_DEFAULT_NAMESPACE_PATTERN"),
		JWTIssuer:               envOr("WAAS_JWT_ISSUER", "waas"),
		JWTPrivateKeyPath:       os.Getenv("WAAS_JWT_PRIVATE_KEY_FILE"),
		AccessTokenTTL:          durationOr("WAAS_ACCESS_TOKEN_TTL", 8*time.Hour),
		ConnectionTokenTTL:      durationOr("WAAS_CONNECTION_TOKEN_TTL", 5*time.Minute),
		StreamTokenTTL:          durationOr("WAAS_STREAM_TOKEN_TTL", 2*time.Minute),
		InternalToken:           os.Getenv("WAAS_INTERNAL_TOKEN"),
		DesktopsHost:            os.Getenv("WAAS_DESKTOPS_HOST"),
		DesktopsSharedOrigin:    os.Getenv("WAAS_DESKTOPS_ALLOW_SHARED_ORIGIN") == "true",
		ClusterDomain:           envOr("WAAS_CLUSTER_DOMAIN", DiscoverClusterDomain()),
		RemoteBlockedCIDRs:      splitList(os.Getenv("WAAS_REMOTE_BLOCKED_CIDRS")),
		AdminUsername:           envOr("WAAS_ADMIN_USERNAME", "admin"),
		AdminPassword:           os.Getenv("WAAS_ADMIN_PASSWORD"),
		TLSCertFile:             os.Getenv("WAAS_TLS_CERT_FILE"),
		TLSKeyFile:              os.Getenv("WAAS_TLS_KEY_FILE"),
		IdleSweepInterval:       durationOr("WAAS_IDLE_SWEEP_INTERVAL", 5*time.Minute),
		SessionSweepInterval:    durationOr("WAAS_SESSION_SWEEP_INTERVAL", time.Minute),
		EventsPollInterval:      durationOr("WAAS_EVENTS_POLL_INTERVAL", 10*time.Second),
		CatalogSyncInterval:     durationOrLogged("WAAS_CATALOG_SYNC_INTERVAL", 6*time.Hour),
		WaaSVersion:             os.Getenv("WAAS_VERSION"),
		MetricsEnabled:          os.Getenv("WAAS_METRICS_ENABLED") == "true",
	}
	if origins := os.Getenv("WAAS_CORS_ALLOWED_ORIGINS"); origins != "" {
		cfg.CORSAllowedOrigins = strings.Split(origins, ",")
	}

	cfg.OIDC = OIDCConfig{
		IssuerURL:     os.Getenv("WAAS_OIDC_ISSUER"),
		ClientID:      os.Getenv("WAAS_OIDC_CLIENT_ID"),
		ClientSecret:  os.Getenv("WAAS_OIDC_CLIENT_SECRET"),
		RedirectURL:   os.Getenv("WAAS_OIDC_REDIRECT_URL"),
		Scopes:        splitList(envOr("WAAS_OIDC_SCOPES", "openid,profile,email")),
		UsernameClaim: envOr("WAAS_OIDC_USERNAME_CLAIM", "preferred_username"),
		GroupsClaim:   envOr("WAAS_OIDC_GROUPS_CLAIM", "groups"),
		LinkClaim:     os.Getenv("WAAS_OIDC_LINK_CLAIM"),
		AdminGroups:   splitList(os.Getenv("WAAS_OIDC_ADMIN_GROUPS")),
		ProviderName:  envOr("WAAS_OIDC_PROVIDER_NAME", "OIDC"),
		FrontendURL:   envOr("WAAS_OIDC_FRONTEND_URL", "/"),
		// Deliberately outside the WAAS_OIDC_* prefix: this is a global
		// login policy, not a provider parameter.
		OIDCOnly: os.Getenv("WAAS_LOGIN_OIDC_ONLY") == "true",
	}
	cfg.WoL = WoLConfig{
		RelayURL:  os.Getenv("WAAS_WOL_RELAY_URL"),
		AuthToken: os.Getenv("WAAS_WOL_RELAY_TOKEN"),
	}

	if cfg.OIDC.Enabled() {
		if cfg.OIDC.ClientSecret == "" {
			return nil, fmt.Errorf("WAAS_OIDC_CLIENT_SECRET is required when OIDC is enabled")
		}
		if cfg.OIDC.RedirectURL == "" {
			return nil, fmt.Errorf("WAAS_OIDC_REDIRECT_URL is required when OIDC is enabled")
		}
	}
	// Fail closed: a mistyped flag with no IdP configured would otherwise
	// lock every account out silently.
	if cfg.OIDC.OIDCOnly && !cfg.OIDC.Enabled() {
		return nil, fmt.Errorf("WAAS_LOGIN_OIDC_ONLY requires OIDC to be configured (WAAS_OIDC_ISSUER/WAAS_OIDC_CLIENT_ID)")
	}

	// Fail closed like the guard above: this claim selects an account, so
	// one the person can set themselves hands them any unlinked local
	// account, the bootstrap admin included. The list holds the claims a
	// directory commonly lets people edit, plus the two this platform
	// already reads for something else; it cannot know every IdP, so a
	// dedicated administrator-set claim stays the operator's duty.
	if c := cfg.OIDC.LinkClaim; c != "" {
		if c == cfg.OIDC.UsernameClaim || c == cfg.OIDC.GroupsClaim || slices.Contains(userEditableClaims, c) {
			return nil, fmt.Errorf("WAAS_OIDC_LINK_CLAIM=%q is not a safe link claim: it must be a dedicated claim "+
				"set by the IdP administrator, not the username claim, the groups claim or a standard profile claim", c)
		}
	}

	if cfg.DatabaseURL == "" {
		if !cfg.DevMode {
			return nil, fmt.Errorf("WAAS_DATABASE_URL is required outside dev mode")
		}
		cfg.DatabaseURL = "waas-dev.db"
	}
	if cfg.InternalToken == "" && !cfg.DevMode {
		return nil, fmt.Errorf("WAAS_INTERNAL_TOKEN is required outside dev mode")
	}
	return cfg, nil
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// splitList parses a comma-separated list, trimming blanks.
func splitList(s string) []string {
	if s == "" {
		return nil
	}
	var out []string
	for _, part := range strings.Split(s, ",") {
		if part = strings.TrimSpace(part); part != "" {
			out = append(out, part)
		}
	}
	return out
}

func durationOr(key string, fallback time.Duration) time.Duration {
	if v := os.Getenv(key); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			return d
		}
	}
	return fallback
}

// durationOrLogged parses a duration env var like durationOr, but an
// invalid value is logged as an ERROR (visible and alertable) instead
// of failing silently. This sits deliberately between durationOr's
// plain silent fallback and the operator's historical fail-closed
// behavior for the same setting (os.Exit(1) on an invalid
// WAAS_CATALOG_SYNC_INTERVAL, back when it gated a CR reconciler):
// here the value only controls a purely cosmetic sync cadence
// (catalog picker freshness) on a process that ALSO serves live user
// traffic (sessions, workspace creation, auth) — killing the whole
// api-server over a mistyped duration would be a disproportionate
// blast radius, but the mistake must not vanish into the fallback
// unnoticed either.
func durationOrLogged(key string, fallback time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		slog.Error("invalid duration, falling back to default", "env", key, "value", v, "default", fallback)
		return fallback
	}
	return d
}
