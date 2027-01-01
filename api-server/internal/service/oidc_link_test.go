package service

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"testing"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/config"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/shared/auth"
)

// The link claim (WAAS_OIDC_LINK_CLAIM) covers SSO arriving after local
// accounts exist: the IdP admin publishes each person's local username in
// a dedicated claim, here "waas_account", and the first SSO login binds
// the subject to that account instead of provisioning an empty one.
var linkCfg = config.OIDCConfig{UsernameClaim: "preferred_username", GroupsClaim: "groups", LinkClaim: "waas_account"}

func localAlice() model.User {
	return model.User{ID: "u-alice", Username: "alice", PasswordHash: "argon2:x", Groups: []string{"local-group"}}
}

// ssoLogin runs the account resolution of one SSO login from raw claims,
// so the claim parsing is part of what the tests exercise.
func ssoLogin(svc *OIDCService, subject string, claims map[string]any) (*model.User, error) {
	return svc.syncUser(context.Background(), subject, svc.identityFromClaims(subject, claims), "1.2.3.4")
}

func auditCount(t *testing.T, svc *OIDCService, action, resourceID string) int {
	t.Helper()
	logs, _, err := svc.audit.repo.List(context.Background(), repository.AuditFilter{Action: action}, 1, 50)
	if err != nil {
		t.Fatalf("listing audit entries: %v", err)
	}
	n := 0
	for _, l := range logs {
		if l.Action == action && l.ResourceID == resourceID {
			n++
		}
	}
	return n
}

func TestSyncUserLinksLocalAccountThroughLinkClaim(t *testing.T) {
	svc, users := newOIDCFixture(t, linkCfg, []model.User{localAlice()})
	ctx := context.Background()
	// The directory names her differently: the username claim alone would
	// have provisioned a second, empty account.
	user, err := ssoLogin(svc, "sub-alice", map[string]any{
		"preferred_username": "alice.martin", "waas_account": "alice", "groups": []any{"dev"},
	})
	if err != nil {
		t.Fatalf("syncUser: %v", err)
	}
	if user.ID != "u-alice" || user.Username != "alice" {
		t.Fatalf("want the local account back (same id, same username), got %s/%s", user.ID, user.Username)
	}
	stored, err := users.FindByOIDCSubject(ctx, "sub-alice")
	if err != nil || stored.ID != "u-alice" {
		t.Fatalf("the subject must be bound to the local account in storage: %v", err)
	}
	if stored.PasswordHash != "argon2:x" {
		t.Fatalf("the local password must survive the link, got %q", stored.PasswordHash)
	}
	if len(stored.Groups) != 1 || stored.Groups[0] != "dev" {
		t.Fatalf("groups come from the IdP once linked, got %v", stored.Groups)
	}
	if n, _ := users.Count(ctx); n != 1 {
		t.Fatalf("no second account may be provisioned, got %d", n)
	}
	if n := auditCount(t, svc, "user.sso_linked", "u-alice"); n != 1 {
		t.Fatalf("want one user.sso_linked audit entry on u-alice, got %d", n)
	}

	// Second login: resolved by subject, the claim is not consulted — even
	// when it now names somebody else's local account.
	if err := users.Create(ctx, &model.User{ID: "u-bob", Username: "bob", PasswordHash: "argon2:y", Role: auth.RoleUser, Active: true}); err != nil {
		t.Fatal(err)
	}
	again, err := ssoLogin(svc, "sub-alice", map[string]any{"preferred_username": "alice.martin", "waas_account": "bob"})
	if err != nil || again.ID != "u-alice" {
		t.Fatalf("second login must resolve by subject to u-alice, got %v (%v)", again, err)
	}
	if bob, _ := users.FindByID(ctx, "u-bob"); bob.OIDCSubject != "" {
		t.Fatalf("a known subject must never link another account, bob got %q", bob.OIDCSubject)
	}
	if n := auditCount(t, svc, "user.sso_linked", "u-alice"); n != 1 {
		t.Fatalf("the link is audited once, not at every login, got %d", n)
	}
}

// Unset variable = behaviour unchanged: the claim in the token is ignored
// and a colliding username claim is still refused as a takeover.
func TestSyncUserIgnoresLinkClaimWhenUnset(t *testing.T) {
	cfg := linkCfg
	cfg.LinkClaim = ""
	svc, users := newOIDCFixture(t, cfg, []model.User{localAlice()})

	user, err := ssoLogin(svc, "sub-alice", map[string]any{"preferred_username": "alice.martin", "waas_account": "alice"})
	if err != nil || user.ID == "u-alice" {
		t.Fatalf("want a freshly provisioned account, got %v (%v)", user, err)
	}
	_, err = ssoLogin(svc, "sub-other", map[string]any{"preferred_username": "alice", "waas_account": "alice"})
	unauthorized(t, err)
	if alice, _ := users.FindByID(context.Background(), "u-alice"); alice.OIDCSubject != "" {
		t.Fatalf("local account must stay unlinked, got %q", alice.OIDCSubject)
	}
}

// A claim that names no local account, or is not a string, is no link
// request at all: the login falls through to ordinary provisioning. The
// match is exact — no case folding, no trimming.
func TestSyncUserLinkClaimFallsThrough(t *testing.T) {
	for name, claim := range map[string]any{
		"unknown value": "nobody",
		"other case":    "Alice",
		"padded":        " alice ",
		"array":         []any{"alice"},
		"number":        float64(42),
		"bool":          true,
		"empty":         "",
		"null":          nil,
	} {
		t.Run(name, func(t *testing.T) {
			svc, users := newOIDCFixture(t, linkCfg, []model.User{localAlice()})
			user, err := ssoLogin(svc, "sub-new", map[string]any{"preferred_username": "newcomer", "waas_account": claim})
			if err != nil {
				t.Fatalf("syncUser: %v", err)
			}
			if user.ID == "u-alice" || user.Username != "newcomer" {
				t.Fatalf("want a fresh account for newcomer, got %s/%s", user.ID, user.Username)
			}
			if alice, _ := users.FindByID(context.Background(), "u-alice"); alice.OIDCSubject != "" {
				t.Fatalf("local account must stay unlinked, got %q", alice.OIDCSubject)
			}
		})
	}
}

// Neither the username claim nor the email ever links: only the dedicated
// claim does, because users can often edit the other two themselves.
func TestSyncUserNeverLinksOnUsernameOrEmail(t *testing.T) {
	alice := localAlice()
	alice.Email = "alice@example.com"
	svc, users := newOIDCFixture(t, linkCfg, []model.User{alice})

	_, err := ssoLogin(svc, "sub-x", map[string]any{"preferred_username": "alice", "email": "alice@example.com"})
	unauthorized(t, err)
	if stored, _ := users.FindByID(context.Background(), "u-alice"); stored.OIDCSubject != "" {
		t.Fatalf("local account must stay unlinked, got %q", stored.OIDCSubject)
	}
}

// The link fails closed — same generic message as every other SSO refusal,
// detail in the audit trail only — and never provisions a spare account.
func TestSyncUserRefusesLinkClaim(t *testing.T) {
	for name, prepare := range map[string]func(users repository.UserRepository) error{
		"deactivated": func(users repository.UserRepository) error {
			return users.SetActive(context.Background(), "u-alice", false)
		},
		"already linked": func(users repository.UserRepository) error {
			return users.LinkOIDCSubject(context.Background(), "u-alice", "sub-owner")
		},
	} {
		t.Run(name, func(t *testing.T) {
			svc, users := newOIDCFixture(t, linkCfg, []model.User{localAlice()})
			ctx := context.Background()
			if err := prepare(users); err != nil {
				t.Fatal(err)
			}
			before, _ := users.FindByID(ctx, "u-alice")

			_, err := ssoLogin(svc, "sub-intruder", map[string]any{"preferred_username": "alice.martin", "waas_account": "alice"})
			unauthorized(t, err)
			var p *apierror.Problem
			if errors.As(err, &p); p.Detail != "SSO login failed for this account — contact an administrator" {
				t.Fatalf("the refusal must stay generic, got %q", p.Detail)
			}
			after, _ := users.FindByID(ctx, "u-alice")
			if after.OIDCSubject != before.OIDCSubject {
				t.Fatalf("subject must stay %q, got %q", before.OIDCSubject, after.OIDCSubject)
			}
			if n, _ := users.Count(ctx); n != 1 {
				t.Fatalf("a refused link must not provision an account, got %d", n)
			}
			if n := auditCount(t, svc, "user.sso_link_conflict", "u-alice"); n != 1 {
				t.Fatalf("want the refusal audited once on u-alice, got %d", n)
			}
			if n := auditCount(t, svc, "user.sso_linked", "u-alice"); n != 0 {
				t.Fatalf("a refused link must not be audited as linked, got %d", n)
			}
		})
	}
}

// Linking hands the role to the IdP when adminGroups is configured, like
// any SSO account: a local admin absent from those groups becomes a user,
// the last one included — the recoverable exemption pinned by
// TestSyncUserDemotesEvenTheLastAdmin. Without adminGroups the role is
// left alone.
func TestSyncUserLinkedAdminRoleFollowsAdminGroups(t *testing.T) {
	admin := model.User{ID: "u-root", Username: "root", PasswordHash: "argon2:x", Role: auth.RoleAdmin}
	claims := map[string]any{"preferred_username": "r.oot", "waas_account": "root", "groups": []any{"dev"}}
	ctx := context.Background()

	t.Run("no adminGroups keeps the role", func(t *testing.T) {
		svc, users := newOIDCFixture(t, linkCfg, []model.User{admin})
		if _, err := ssoLogin(svc, "sub-root", claims); err != nil {
			t.Fatalf("syncUser: %v", err)
		}
		if stored, _ := users.FindByID(ctx, "u-root"); stored.Role != auth.RoleAdmin || stored.OIDCSubject != "sub-root" {
			t.Fatalf("want a linked admin, got role=%s subject=%q", stored.Role, stored.OIDCSubject)
		}
	})

	t.Run("adminGroups without membership demotes", func(t *testing.T) {
		cfg := linkCfg
		cfg.AdminGroups = []string{"platform-admins"}
		svc, users := newOIDCFixture(t, cfg, []model.User{admin})
		user, err := ssoLogin(svc, "sub-root", claims)
		if err != nil {
			t.Fatalf("syncUser: %v", err)
		}
		if stored, _ := users.FindByID(ctx, "u-root"); user.Role != auth.RoleUser || stored.Role != auth.RoleUser {
			t.Fatalf("the IdP verdict must win, got token role=%s stored=%s", user.Role, stored.Role)
		}
		// Recoverable as documented: the group comes back, by subject now.
		back, err := ssoLogin(svc, "sub-root", map[string]any{"preferred_username": "r.oot", "groups": []any{"platform-admins"}})
		if err != nil || back.ID != "u-root" || back.Role != auth.RoleAdmin {
			t.Fatalf("re-adding the group must restore the role, got %+v (%v)", back, err)
		}
	})
}

// hookRepo runs a callback right before one repository write, to place a
// concurrent request exactly where the race is.
type hookRepo struct {
	repository.UserRepository
	beforeLink, beforeSync func()
}

func (h *hookRepo) LinkOIDCSubject(ctx context.Context, id, subject string) error {
	if h.beforeLink != nil {
		h.beforeLink()
	}
	return h.UserRepository.LinkOIDCSubject(ctx, id, subject)
}

func (h *hookRepo) SyncOIDCLogin(ctx context.Context, id string, sync repository.OIDCLoginSync) error {
	if h.beforeSync != nil {
		h.beforeSync()
	}
	return h.UserRepository.SyncOIDCLogin(ctx, id, sync)
}

// A value that names no account still provisions (the claim may simply
// not concern this person), but the value is kept: a typo here costs the
// person their account until an administrator steps in, and the audit
// trail is where that administrator looks.
func TestSyncUserRecordsUnmatchedLinkClaim(t *testing.T) {
	svc, _ := newOIDCFixture(t, linkCfg, []model.User{localAlice()})
	user, err := ssoLogin(svc, "sub-alice", map[string]any{"preferred_username": "alice.martin", "waas_account": "Alice"})
	if err != nil {
		t.Fatalf("syncUser: %v", err)
	}
	logs, _, err := svc.audit.repo.List(context.Background(), repository.AuditFilter{Action: "user.provisioned_oidc"}, 1, 50)
	if err != nil || len(logs) != 1 || logs[0].ResourceID != user.ID {
		t.Fatalf("want one provisioning entry on the new account, got %+v (%v)", logs, err)
	}
	if d := logs[0].Detail; !strings.Contains(d, `"Alice"`) || !strings.Contains(d, "waas_account") {
		t.Fatalf("the provisioning entry must carry the unmatched claim and its value, got %q", d)
	}

	// Without a claim value there is nothing to report.
	plain, err := ssoLogin(svc, "sub-bob", map[string]any{"preferred_username": "bob"})
	if err != nil {
		t.Fatalf("syncUser: %v", err)
	}
	logs, _, _ = svc.audit.repo.List(context.Background(), repository.AuditFilter{Action: "user.provisioned_oidc"}, 1, 50)
	for _, l := range logs {
		if l.ResourceID == plain.ID && strings.Contains(l.Detail, "waas_account") {
			t.Fatalf("no claim value, no mention: got %q", l.Detail)
		}
	}
}

// Two tabs, one person: both first logins find the subject unknown and
// both try to link. The loser of the write is the same subject on the
// same account, so it is a login, not a conflict.
func TestSyncUserConcurrentFirstLoginsOfOneSubject(t *testing.T) {
	svc, users := newOIDCFixture(t, linkCfg, []model.User{localAlice()})
	svc.users = &hookRepo{UserRepository: users, beforeLink: func() {
		if err := users.LinkOIDCSubject(context.Background(), "u-alice", "sub-alice"); err != nil {
			t.Errorf("the concurrent login must link first: %v", err)
		}
	}}
	user, err := ssoLogin(svc, "sub-alice", map[string]any{"preferred_username": "alice.martin", "waas_account": "alice"})
	if err != nil || user.ID != "u-alice" || user.OIDCSubject != "sub-alice" {
		t.Fatalf("want the linked account, got %+v (%v)", user, err)
	}
	if n := auditCount(t, svc, "user.sso_link_conflict", "u-alice"); n != 0 {
		t.Fatalf("losing the write to oneself is no conflict, got %d entries", n)
	}
	if n := auditCount(t, svc, "user.sso_linked", "u-alice"); n != 0 {
		t.Fatalf("the link is audited by the login that made it, not by this one, got %d", n)
	}

	// Another subject losing the same write is still refused.
	svc.users = users
	_, err = ssoLogin(svc, "sub-intruder", map[string]any{"preferred_username": "x", "waas_account": "alice"})
	unauthorized(t, err)
	if n := auditCount(t, svc, "user.sso_link_conflict", "u-alice"); n != 1 {
		t.Fatalf("want the foreign subject refused and audited once, got %d", n)
	}
}

// The login holds a copy of the row read before the IdP round-trip ended.
// Writing all of it back would undo whatever the account owner or an
// administrator saved meanwhile.
func TestSyncUserKeepsConcurrentPasswordAndPreferences(t *testing.T) {
	alice := localAlice()
	alice.OIDCSubject = "sub-alice"
	alice.DisplayName = "Alice"
	svc, users := newOIDCFixture(t, linkCfg, []model.User{alice})
	ctx := context.Background()
	svc.users = &hookRepo{UserRepository: users, beforeSync: func() {
		u, err := users.FindByID(ctx, "u-alice")
		if err != nil {
			t.Error(err)
			return
		}
		u.PasswordHash = "argon2:reset"
		u.Preferences = model.UserPreferences{Theme: "dark"}
		u.MaxWorkspaces = 7
		if err := users.Update(ctx, u); err != nil {
			t.Error(err)
		}
	}}
	if _, err := ssoLogin(svc, "sub-alice", map[string]any{
		"preferred_username": "a.m", "email": "alice@idp.example", "name": "From IdP", "groups": []any{"dev"},
	}); err != nil {
		t.Fatalf("syncUser: %v", err)
	}
	stored, _ := users.FindByID(ctx, "u-alice")
	if stored.PasswordHash != "argon2:reset" || stored.Preferences.Theme != "dark" || stored.MaxWorkspaces != 7 {
		t.Fatalf("the login must not write back what it does not own, got hash=%q prefs=%+v max=%d",
			stored.PasswordHash, stored.Preferences, stored.MaxWorkspaces)
	}
	if stored.Email != "alice@idp.example" || len(stored.Groups) != 1 || stored.Groups[0] != "dev" || stored.LastLoginAt == nil {
		t.Fatalf("the IdP-owned fields must still be refreshed, got %+v", stored)
	}
	if stored.DisplayName != "Alice" {
		t.Fatalf("an existing display name is kept, got %q", stored.DisplayName)
	}
}

// A role the IdP changes at login is traceable, the linking login above
// all: that is where a local admin silently became a user.
func TestSyncUserAuditsRoleSync(t *testing.T) {
	cfg := linkCfg
	cfg.AdminGroups = []string{"platform-admins"}
	svc, _ := newOIDCFixture(t, cfg, []model.User{{ID: "u-root", Username: "root", PasswordHash: "argon2:x", Role: auth.RoleAdmin}})
	claims := map[string]any{"preferred_username": "r.oot", "waas_account": "root", "groups": []any{"dev"}}
	if _, err := ssoLogin(svc, "sub-root", claims); err != nil {
		t.Fatalf("syncUser: %v", err)
	}
	logs, _, err := svc.audit.repo.List(context.Background(), repository.AuditFilter{Action: "user.role_synced_oidc"}, 1, 50)
	if err != nil || len(logs) != 1 || logs[0].ResourceID != "u-root" {
		t.Fatalf("want one role sync entry on u-root, got %+v (%v)", logs, err)
	}
	if d := logs[0].Detail; !strings.Contains(d, "admin") || !strings.Contains(d, "user") {
		t.Fatalf("the entry must name both roles, got %q", d)
	}
	// Same verdict at the next login: nothing changed, nothing recorded.
	if _, err := ssoLogin(svc, "sub-root", claims); err != nil {
		t.Fatalf("syncUser: %v", err)
	}
	if n := auditCount(t, svc, "user.role_synced_oidc", "u-root"); n != 1 {
		t.Fatalf("an unchanged role is not an event, got %d entries", n)
	}
}

// A group the platform cannot store is left out; the others, and the login,
// are unaffected. One log line says which, however many.
func TestIdentityIgnoresGroupsContainingAComma(t *testing.T) {
	var logged strings.Builder
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	svc := &OIDCService{cfg: config.OIDCConfig{GroupsClaim: "groups"}}
	id := svc.identityFromClaims("sub", map[string]any{"groups": []any{"devs", "CN=ops,OU=teams", "", 7, "a,b", "qa"}})
	if !slices.Equal(id.Groups, []string{"devs", "qa"}) {
		t.Fatalf("groups: %v", id.Groups)
	}
	if out := logged.String(); strings.Count(out, "level=WARN") != 1 ||
		!strings.Contains(out, "CN=ops,OU=teams") || !strings.Contains(out, "a,b") {
		t.Fatalf("want one warning naming both groups, got %q", out)
	}
	if svc.identityFromClaims("sub", map[string]any{"groups": []any{"devs"}}); strings.Count(logged.String(), "level=WARN") != 1 {
		t.Fatalf("no ignored group, no warning: %q", logged.String())
	}
}
