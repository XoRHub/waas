package config

import (
	"strings"
	"testing"
	"time"
)

// setBaseEnv makes Load() pass its unrelated required-var checks and pins
// every OIDC variable so a developer's shell can't leak into the test.
func setBaseEnv(t *testing.T) {
	t.Helper()
	t.Setenv("WAAS_DEV", "true")
	for _, key := range []string{
		"WAAS_OIDC_ISSUER", "WAAS_OIDC_CLIENT_ID", "WAAS_OIDC_CLIENT_SECRET",
		"WAAS_OIDC_REDIRECT_URL", "WAAS_LOGIN_OIDC_ONLY",
		"WAAS_OIDC_LINK_CLAIM", "WAAS_OIDC_USERNAME_CLAIM", "WAAS_OIDC_GROUPS_CLAIM",
	} {
		t.Setenv(key, "")
	}
}

// WAAS_LOGIN_OIDC_ONLY without a configured IdP must refuse to start:
// letting it through would lock every account out with no login path left.
func TestLoadOIDCOnlyRequiresOIDC(t *testing.T) {
	setBaseEnv(t)
	t.Setenv("WAAS_LOGIN_OIDC_ONLY", "true")

	_, err := Load()
	if err == nil {
		t.Fatal("Load() accepted WAAS_LOGIN_OIDC_ONLY without OIDC configured")
	}
	if !strings.Contains(err.Error(), "WAAS_LOGIN_OIDC_ONLY") {
		t.Fatalf("error should name the offending variable, got: %v", err)
	}
}

func TestLoadOIDCOnlyWithOIDCConfigured(t *testing.T) {
	setBaseEnv(t)
	t.Setenv("WAAS_OIDC_ISSUER", "https://idp.example.com/application/o/waas/")
	t.Setenv("WAAS_OIDC_CLIENT_ID", "waas")
	t.Setenv("WAAS_OIDC_CLIENT_SECRET", "secret")
	t.Setenv("WAAS_OIDC_REDIRECT_URL", "https://waas.example.com/api/v1/auth/oidc/callback")
	t.Setenv("WAAS_LOGIN_OIDC_ONLY", "true")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() failed: %v", err)
	}
	if !cfg.OIDC.OIDCOnly {
		t.Fatal("cfg.OIDC.OIDCOnly should be true")
	}
}

func TestLoadOIDCOnlyDefaultsToFalse(t *testing.T) {
	setBaseEnv(t)

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() failed: %v", err)
	}
	if cfg.OIDC.OIDCOnly {
		t.Fatal("cfg.OIDC.OIDCOnly should default to false")
	}
}

func TestLoadCatalogSyncIntervalDefault(t *testing.T) {
	setBaseEnv(t)

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() failed: %v", err)
	}
	if want := 6 * time.Hour; cfg.CatalogSyncInterval != want {
		t.Fatalf("cfg.CatalogSyncInterval = %v, want %v", cfg.CatalogSyncInterval, want)
	}
}

// An invalid WAAS_CATALOG_SYNC_INTERVAL must NOT stop the api-server —
// unlike the operator's historical fail-closed behavior for this same
// setting, it only degrades a purely cosmetic sync cadence. It must
// still fall back to the default rather than e.g. parsing as zero.
func TestLoadCatalogSyncIntervalInvalidFallsBack(t *testing.T) {
	setBaseEnv(t)
	t.Setenv("WAAS_CATALOG_SYNC_INTERVAL", "not-a-duration")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() must not fail on an invalid catalog sync interval: %v", err)
	}
	if want := 6 * time.Hour; cfg.CatalogSyncInterval != want {
		t.Fatalf("cfg.CatalogSyncInterval = %v, want fallback %v", cfg.CatalogSyncInterval, want)
	}
}

func TestLoadCatalogSyncIntervalValid(t *testing.T) {
	setBaseEnv(t)
	t.Setenv("WAAS_CATALOG_SYNC_INTERVAL", "30m")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() failed: %v", err)
	}
	if want := 30 * time.Minute; cfg.CatalogSyncInterval != want {
		t.Fatalf("cfg.CatalogSyncInterval = %v, want %v", cfg.CatalogSyncInterval, want)
	}
}

func TestLoadWaaSVersion(t *testing.T) {
	setBaseEnv(t)
	t.Setenv("WAAS_VERSION", "")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() failed: %v", err)
	}
	if cfg.WaaSVersion != "" {
		t.Fatalf("cfg.WaaSVersion = %q, want empty by default", cfg.WaaSVersion)
	}

	t.Setenv("WAAS_VERSION", "0.7.0")
	cfg, err = Load()
	if err != nil {
		t.Fatalf("Load() failed: %v", err)
	}
	if cfg.WaaSVersion != "0.7.0" {
		t.Fatalf("cfg.WaaSVersion = %q, want 0.7.0", cfg.WaaSVersion)
	}
}

// Outside dev mode every required secret must stop the start; dev mode
// does without the database URL and the internal token.
func TestLoadRequiredSecrets(t *testing.T) {
	full := map[string]string{
		"WAAS_DATABASE_URL":       "postgres://db/waas",
		"WAAS_INTERNAL_TOKEN":     "token",
		"WAAS_OIDC_ISSUER":        "https://idp.example.com/",
		"WAAS_OIDC_CLIENT_ID":     "waas",
		"WAAS_OIDC_CLIENT_SECRET": "secret",
		"WAAS_OIDC_REDIRECT_URL":  "https://waas.example.com/callback",
	}
	for _, tc := range []struct {
		name  string
		dev   string
		unset []string
		want  string // empty: Load succeeds
	}{
		{name: "everything set"},
		{name: "no database URL", unset: []string{"WAAS_DATABASE_URL"}, want: "WAAS_DATABASE_URL"},
		{name: "no internal token", unset: []string{"WAAS_INTERNAL_TOKEN"}, want: "WAAS_INTERNAL_TOKEN"},
		{name: "no OIDC client secret", unset: []string{"WAAS_OIDC_CLIENT_SECRET"}, want: "WAAS_OIDC_CLIENT_SECRET"},
		{name: "no OIDC redirect URL", unset: []string{"WAAS_OIDC_REDIRECT_URL"}, want: "WAAS_OIDC_REDIRECT_URL"},
		{name: "dev mode", dev: "true", unset: []string{"WAAS_DATABASE_URL", "WAAS_INTERNAL_TOKEN"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setBaseEnv(t)
			for key, value := range full {
				t.Setenv(key, value)
			}
			t.Setenv("WAAS_DEV", tc.dev)
			for _, key := range tc.unset {
				t.Setenv(key, "")
			}
			_, err := Load()
			if tc.want == "" && err != nil {
				t.Fatalf("Load: %v", err)
			}
			if tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
				t.Fatalf("want an error naming %s, got %v", tc.want, err)
			}
		})
	}
}

// The link claim selects an account, so it must be one only the IdP
// administrator sets. Pointing it at the username claim, or at a profile
// claim people commonly edit themselves, would let anyone sign in as any
// unlinked local account, the bootstrap admin included: refuse to start.
func TestLoadRefusesUserControlledLinkClaim(t *testing.T) {
	for _, claim := range []string{
		"preferred_username", "email", "name", "given_name", "family_name",
		"nickname", "sub", "upn", "login", "groups",
	} {
		t.Run(claim, func(t *testing.T) {
			setBaseEnv(t)
			if claim == "login" {
				t.Setenv("WAAS_OIDC_USERNAME_CLAIM", "login")
			}
			t.Setenv("WAAS_OIDC_LINK_CLAIM", claim)
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), "WAAS_OIDC_LINK_CLAIM") {
				t.Fatalf("Load() must refuse %q as link claim and name the variable, got %v", claim, err)
			}
		})
	}

	setBaseEnv(t)
	t.Setenv("WAAS_OIDC_LINK_CLAIM", "waas_account")
	cfg, err := Load()
	if err != nil || cfg.OIDC.LinkClaim != "waas_account" {
		t.Fatalf("a dedicated claim must load, got %q (%v)", cfg.OIDC.LinkClaim, err)
	}
}

// The shared origin is an explicit opt-in: anything but "true" refuses it.
func TestLoadDesktopsSharedOrigin(t *testing.T) {
	setBaseEnv(t)
	for value, want := range map[string]bool{"": false, "false": false, "true": true} {
		t.Setenv("WAAS_DESKTOPS_ALLOW_SHARED_ORIGIN", value)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() failed: %v", err)
		}
		if cfg.DesktopsSharedOrigin != want {
			t.Errorf("%q: got %v, want %v", value, cfg.DesktopsSharedOrigin, want)
		}
	}
}
