package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/shared/auth"
)

// The dual-backend suites below assert the SAME behavior on sqlite and
// PostgreSQL, deliberately hitting the historical divergence traps:
// timestamp round-trips (RFC3339 scanners), JSON columns (groups,
// preferences, params, protocols) and NULL vs zero-value handling.

func TestUserRepositorySuite(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLUserRepository(db)
		ctx := context.Background()
		created := time.Date(2026, 7, 8, 10, 30, 0, 0, time.UTC)

		u := &model.User{
			ID: "u1", Username: "alice", Email: "a@x", Role: auth.RoleUser,
			Active: true, Groups: []string{"dev", "ops"},
			Preferences: model.UserPreferences{Language: "fr", WorkspaceFolders: map[string]string{"w1": "infra"}},
			CreatedAt:   created, UpdatedAt: created,
		}
		if err := repo.Create(ctx, u); err != nil {
			t.Fatal(err)
		}
		// Timestamp round-trip: the exact instant, whatever the backend
		// stores it as (the RFC3339-scanner divergence class).
		got, err := repo.FindByID(ctx, "u1")
		if err != nil {
			t.Fatal(err)
		}
		if !got.CreatedAt.Equal(created) {
			t.Fatalf("created_at round-trip: want %v got %v", created, got.CreatedAt)
		}
		if len(got.Groups) != 2 || got.Groups[0] != "dev" {
			t.Fatalf("groups JSON round-trip: %v", got.Groups)
		}
		if got.Preferences.WorkspaceFolders["w1"] != "infra" {
			t.Fatalf("preferences JSON round-trip: %+v", got.Preferences)
		}
		if got.TokensValidAfter != nil {
			t.Fatalf("fresh user must carry no token bound (NULL round-trip): %v", got.TokensValidAfter)
		}

		// Username lookup + duplicate rejection.
		if _, err := repo.FindByUsername(ctx, "alice"); err != nil {
			t.Fatal(err)
		}
		dup := *u
		if err := repo.Create(ctx, &dup); !errors.Is(err, ErrDuplicate) {
			t.Fatalf("duplicate create must return ErrDuplicate, got %v", err)
		}

		// Update: groups replaced wholesale (the admin-edit contract).
		// The token bound keeps its sub-second precision through storage:
		// revocation compares it against a second-truncated JWT iat, so a
		// backend rounding it (the RFC3339-scanner divergence class) would
		// silently change which tokens die.
		bound := time.Date(2026, 7, 8, 11, 0, 0, 500_000_000, time.UTC)
		got.Groups = []string{"sec"}
		if err := repo.Update(ctx, got); err != nil {
			t.Fatal(err)
		}
		if err := repo.SetRole(ctx, "u1", auth.RoleAdmin); err != nil {
			t.Fatal(err)
		}
		if err := repo.SetTokensValidAfter(ctx, "u1", bound); err != nil {
			t.Fatal(err)
		}
		got, err = repo.FindByID(ctx, "u1")
		if err != nil {
			t.Fatal(err)
		}
		if len(got.Groups) != 1 || got.Groups[0] != "sec" || got.Role != auth.RoleAdmin {
			t.Fatalf("update round-trip: %+v", got)
		}
		if got.TokensValidAfter == nil || !got.TokensValidAfter.Equal(bound) {
			t.Fatalf("tokens_valid_after round-trip: want %v got %v", bound, got.TokensValidAfter)
		}

		// Revocation substrate must survive a later full-row write: Update
		// carries a copy read BEFORE the bound, demotion and deactivation
		// existed, and writing it back would resurrect revoked tokens, an
		// old role and a disabled account (audit 2026-07-25, F5). got was
		// fetched before these setters run, so it is exactly that stale
		// copy — admin, active, and (nulled below) no bound.
		if err := repo.SetRole(ctx, "u1", auth.RoleUser); err != nil {
			t.Fatal(err)
		}
		if err := repo.SetActive(ctx, "u1", false); err != nil {
			t.Fatal(err)
		}
		got.TokensValidAfter = nil
		got.DisplayName = "post-revocation edit"
		if err := repo.Update(ctx, got); err != nil {
			t.Fatal(err)
		}
		got, err = repo.FindByID(ctx, "u1")
		if err != nil {
			t.Fatal(err)
		}
		if got.TokensValidAfter == nil || !got.TokensValidAfter.Equal(bound) {
			t.Fatalf("a full-row Update must not clear the token bound, got %v", got.TokensValidAfter)
		}
		if got.Role != auth.RoleUser {
			t.Fatalf("a full-row Update must not undo a demotion, got role %q", got.Role)
		}
		if got.Active {
			t.Fatal("a full-row Update must not reactivate a deactivated account")
		}
		if got.DisplayName != "post-revocation edit" {
			t.Fatalf("the non-substrate columns must still round-trip, got %q", got.DisplayName)
		}

		// RecordLogin: the login paths' only write — targeted, both stamps.
		loginAt := time.Date(2026, 7, 8, 12, 0, 0, 0, time.UTC)
		if err := repo.RecordLogin(ctx, "u1", loginAt); err != nil {
			t.Fatal(err)
		}
		got, err = repo.FindByID(ctx, "u1")
		if err != nil {
			t.Fatal(err)
		}
		if got.LastLoginAt == nil || !got.LastLoginAt.Equal(loginAt) || !got.UpdatedAt.Equal(loginAt) {
			t.Fatalf("RecordLogin round-trip: last_login_at %v updated_at %v", got.LastLoginAt, got.UpdatedAt)
		}

		// Missing rows fail typed, not with sql.ErrNoRows. The targeted
		// writers need saying too: an UPDATE matching no row is not an SQL
		// error, so only the RowsAffected check stands between a caller and
		// a silent nil on a user that no longer exists.
		if _, err := repo.FindByID(ctx, "ghost"); !errors.Is(err, ErrUserNotFound) {
			t.Fatalf("want ErrUserNotFound, got %v", err)
		}
		if err := repo.RecordLogin(ctx, "ghost", loginAt); !errors.Is(err, ErrUserNotFound) {
			t.Fatalf("RecordLogin on a missing user: want ErrUserNotFound, got %v", err)
		}
		if err := repo.SetRole(ctx, "ghost", auth.RoleAdmin); !errors.Is(err, ErrUserNotFound) {
			t.Fatalf("SetRole on a missing user: want ErrUserNotFound, got %v", err)
		}
		if err := repo.SetActive(ctx, "ghost", true); !errors.Is(err, ErrUserNotFound) {
			t.Fatalf("SetActive on a missing user: want ErrUserNotFound, got %v", err)
		}

		if n, err := repo.Count(ctx); err != nil || n != 1 {
			t.Fatalf("count: %d %v", n, err)
		}
		if _, err := repo.Delete(ctx, "u1"); err != nil {
			t.Fatal(err)
		}
		if _, err := repo.FindByID(ctx, "u1"); !errors.Is(err, ErrUserNotFound) {
			t.Fatal("deleted user must be gone")
		}
	})
}

// The admin floor is enforced by the WRITE, not by a count the caller
// took earlier: a pre-check cannot survive two admins dropping their
// rights at the same moment. Runs on both backends because the mechanism
// differs — PostgreSQL needs serializable isolation, SQLite serializes on
// its single connection.
func TestAdminFloorIsEnforcedByTheWrite(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLUserRepository(db)
		ctx := context.Background()
		now := time.Date(2026, 7, 25, 12, 0, 0, 0, time.UTC)
		seed := func(id string, role auth.Role, active bool) {
			t.Helper()
			u := &model.User{ID: id, Username: id, Role: role, Active: active, CreatedAt: now, UpdatedAt: now}
			if err := repo.Create(ctx, u); err != nil {
				t.Fatalf("seeding %s: %v", id, err)
			}
		}
		seed("admin-1", auth.RoleAdmin, true)
		seed("admin-2", auth.RoleAdmin, true)
		seed("plain", auth.RoleUser, true)

		// Two admins: either may step down.
		if err := repo.SetRoleUnlessLastAdmin(ctx, "admin-2", auth.RoleUser); err != nil {
			t.Fatalf("demoting one of two admins: %v", err)
		}
		// One left: it cannot, by demotion or by deactivation.
		if err := repo.SetRoleUnlessLastAdmin(ctx, "admin-1", auth.RoleUser); !errors.Is(err, ErrLastAdmin) {
			t.Fatalf("demoting the last admin: want ErrLastAdmin, got %v", err)
		}
		if err := repo.SetActiveUnlessLastAdmin(ctx, "admin-1", false); !errors.Is(err, ErrLastAdmin) {
			t.Fatalf("deactivating the last admin: want ErrLastAdmin, got %v", err)
		}
		// And the refusal rolled the write back rather than half-applying.
		if got, err := repo.FindByID(ctx, "admin-1"); err != nil {
			t.Fatal(err)
		} else if got.Role != auth.RoleAdmin || !got.Active {
			t.Fatalf("a refused write must leave the row untouched, got role=%s active=%v", got.Role, got.Active)
		}

		// The floor is about REMOVING the last admin, not about the table
		// always having one: a non-admin's edit is never held hostage by it.
		if err := repo.SetActiveUnlessLastAdmin(ctx, "plain", false); err != nil {
			t.Fatalf("deactivating a non-admin: %v", err)
		}
		if err := repo.SetRoleUnlessLastAdmin(ctx, "ghost", auth.RoleUser); !errors.Is(err, ErrUserNotFound) {
			t.Fatalf("missing account: want ErrUserNotFound, got %v", err)
		}

		// Promoting is never refused — that is how you get out of the
		// refusal above.
		if err := repo.SetRoleUnlessLastAdmin(ctx, "admin-2", auth.RoleAdmin); err != nil {
			t.Fatalf("promoting back: %v", err)
		}
		if err := repo.SetRoleUnlessLastAdmin(ctx, "admin-1", auth.RoleUser); err != nil {
			t.Fatalf("demotion must be allowed once a replacement exists: %v", err)
		}
	})
}

// sessions and remote_workspaces reference users without a cascade: an
// account that ever connected or registered a machine must still be
// deletable, and its rows must go with it rather than dangle.
func TestUserDeleteTakesSessionsAndRemoteWorkspaces(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLUserRepository(db)
		sessions := NewSQLSessionRepository(db)
		remotes := NewSQLRemoteWorkspaceRepository(db)
		ctx := context.Background()
		now := time.Date(2026, 7, 25, 12, 0, 0, 0, time.UTC)
		for _, u := range []model.User{
			{ID: "admin-1", Username: "admin-1", Role: auth.RoleAdmin},
			{ID: "alice", Username: "alice", Role: auth.RoleUser},
			{ID: "bob", Username: "bob", Role: auth.RoleUser},
		} {
			u.Active, u.CreatedAt, u.UpdatedAt = true, now, now
			if err := repo.Create(ctx, &u); err != nil {
				t.Fatalf("seeding %s: %v", u.ID, err)
			}
			if err := sessions.Create(ctx, &model.Session{
				ID: "s-" + u.ID, UserID: u.ID, WorkspaceID: "w1", WorkspaceName: "ws", Protocol: "vnc", StartedAt: now,
			}); err != nil {
				t.Fatalf("seeding session of %s: %v", u.ID, err)
			}
			if err := remotes.Create(ctx, &model.RemoteWorkspace{
				ID: "r-" + u.ID, OwnerID: u.ID, Name: "lab", Hostname: "10.0.0.5", Port: 22, Protocol: "ssh",
				SecretName: "waas-remote-r-" + u.ID,
			}); err != nil {
				t.Fatalf("seeding remote workspace of %s: %v", u.ID, err)
			}
		}

		deleted, err := repo.Delete(ctx, "alice")
		if err != nil {
			t.Fatalf("deleting a user with sessions and remote workspaces: %v", err)
		}
		// What the caller audits and cleans up afterwards.
		if deleted.Username != "alice" || deleted.Sessions != 1 ||
			len(deleted.RemoteSecrets) != 1 || deleted.RemoteSecrets[0] != "waas-remote-r-alice" {
			t.Fatalf("deletion report: %+v", deleted)
		}
		if _, err := repo.FindByID(ctx, "alice"); !errors.Is(err, ErrUserNotFound) {
			t.Fatalf("deleted user must be gone, got %v", err)
		}
		if _, err := sessions.FindByID(ctx, "s-alice"); !errors.Is(err, ErrSessionNotFound) {
			t.Fatalf("the deleted user's session must be gone, got %v", err)
		}
		if _, err := remotes.FindByID(ctx, "r-alice"); !errors.Is(err, ErrRemoteWorkspaceNotFound) {
			t.Fatalf("the deleted user's remote workspace must be gone, got %v", err)
		}
		// Someone else's rows are not collateral.
		if _, err := sessions.FindByID(ctx, "s-bob"); err != nil {
			t.Fatalf("another user's session must survive: %v", err)
		}
		if _, err := remotes.FindByID(ctx, "r-bob"); err != nil {
			t.Fatalf("another user's remote workspace must survive: %v", err)
		}

		// The floor holds for deletion too, and a refusal deletes nothing.
		if _, err := repo.Delete(ctx, "admin-1"); !errors.Is(err, ErrLastAdmin) {
			t.Fatalf("deleting the last admin: want ErrLastAdmin, got %v", err)
		}
		if _, err := sessions.FindByID(ctx, "s-admin-1"); err != nil {
			t.Fatalf("a refused deletion must leave the sessions in place: %v", err)
		}
		if _, err := repo.Delete(ctx, "ghost"); !errors.Is(err, ErrUserNotFound) {
			t.Fatalf("missing account: want ErrUserNotFound, got %v", err)
		}
	})
}

// A user who keeps connecting while an admin deletes the account: an
// insert landing between the child deletes and the account's would fail
// the deletion on the foreign key (PostgreSQL; sqlite serializes writers).
// The deletion must win every time, and nothing of the user may remain.
func TestUserDeleteSurvivesConcurrentInserts(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo, sessions := NewSQLUserRepository(db), NewSQLSessionRepository(db)
		ctx := context.Background()
		now := time.Date(2026, 7, 25, 12, 0, 0, 0, time.UTC)

		for round := 0; round < 30; round++ {
			u := &model.User{ID: "u", Username: "u", Role: auth.RoleUser, Active: true, CreatedAt: now, UpdatedAt: now}
			if err := repo.Create(ctx, u); err != nil {
				t.Fatalf("seeding: %v", err)
			}
			done := make(chan struct{})
			for w := 0; w < 4; w++ {
				go func() {
					// Errors are expected once the account is gone.
					for i := 0; i < 20; i++ {
						_ = sessions.Create(ctx, &model.Session{
							ID: fmt.Sprintf("%d-%d-%d", round, w, i), UserID: "u",
							WorkspaceID: "w", WorkspaceName: "w", Protocol: "vnc", StartedAt: now,
						})
					}
					done <- struct{}{}
				}()
			}
			time.Sleep(2 * time.Millisecond)
			if _, err := repo.Delete(ctx, "u"); err != nil {
				t.Fatalf("round %d: deleting a user who is connecting: %v", round, err)
			}
			for w := 0; w < 4; w++ {
				<-done
			}
			var left int
			if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sessions WHERE user_id = 'u'`).Scan(&left); err != nil {
				t.Fatal(err)
			}
			if left != 0 {
				t.Fatalf("round %d: %d sessions outlived their user", round, left)
			}
		}
	})
}

// Two admins deleting each other at the same moment: exactly one goes.
func TestAdminFloorSurvivesMutualDeletion(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLUserRepository(db)
		ctx := context.Background()
		now := time.Date(2026, 7, 25, 12, 0, 0, 0, time.UTC)

		for round := 0; round < 30; round++ {
			if _, err := db.ExecContext(ctx, `DELETE FROM users`); err != nil {
				t.Fatalf("resetting users: %v", err)
			}
			for _, id := range []string{"a", "b"} {
				u := &model.User{ID: id, Username: id, Role: auth.RoleAdmin, Active: true, CreatedAt: now, UpdatedAt: now}
				if err := repo.Create(ctx, u); err != nil {
					t.Fatalf("seeding %s: %v", id, err)
				}
			}
			errs := make(chan error, 2)
			for _, id := range []string{"a", "b"} {
				go func() {
					_, err := repo.Delete(ctx, id)
					errs <- err
				}()
			}
			e1, e2 := <-errs, <-errs
			admins, err := repo.CountActiveAdmins(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if admins != 1 || (e1 == nil) == (e2 == nil) || !errors.Is(errors.Join(e1, e2), ErrLastAdmin) {
				t.Fatalf("round %d: %d admins left, results %v / %v", round, admins, e1, e2)
			}
		}
	})
}

// The property the floor actually has to hold: two admins dropping their
// rights at the SAME moment write two DIFFERENT rows, so row locks alone
// would let both pass a count that still sees the other — write skew,
// ending in a platform nobody can administer. Repeated because a race
// that only fails sometimes is a race that passes sometimes.
func TestAdminFloorSurvivesConcurrentDemotions(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLUserRepository(db)
		ctx := context.Background()
		now := time.Date(2026, 7, 25, 12, 0, 0, 0, time.UTC)

		for round := 0; round < 20; round++ {
			// Raw reset: Delete holds the floor too and would keep the
			// previous round's surviving admin.
			if _, err := db.ExecContext(ctx, `DELETE FROM users`); err != nil {
				t.Fatalf("resetting users: %v", err)
			}
			for _, id := range []string{"a", "b"} {
				u := &model.User{ID: id, Username: id, Role: auth.RoleAdmin, Active: true, CreatedAt: now, UpdatedAt: now}
				if err := repo.Create(ctx, u); err != nil {
					t.Fatalf("seeding %s: %v", id, err)
				}
			}

			start := make(chan struct{})
			errs := make(chan error, 2)
			for _, id := range []string{"a", "b"} {
				go func() {
					<-start
					errs <- repo.SetRoleUnlessLastAdmin(ctx, id, auth.RoleUser)
				}()
			}
			close(start)
			first, second := <-errs, <-errs

			admins, err := repo.CountActiveAdmins(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if admins < 1 {
				t.Fatalf("round %d: both demotions landed, no administrator left (%v / %v)", round, first, second)
			}
			// One of them must have been told why it did not go through,
			// rather than silently no-oping.
			if first == nil && second == nil {
				t.Fatalf("round %d: both reported success with %d admin(s) left", round, admins)
			}
			if first != nil && !errors.Is(first, ErrLastAdmin) {
				t.Fatalf("round %d: unexpected error %v", round, first)
			}
			if second != nil && !errors.Is(second, ErrLastAdmin) {
				t.Fatalf("round %d: unexpected error %v", round, second)
			}
		}
	})
}

// SyncOIDCLogin writes what the IdP owns and nothing else: the SSO login
// holds a copy read before the IdP round-trip, so anything saved since
// (password reset, preferences, quota) must survive it.
func TestSyncOIDCLogin(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLUserRepository(db)
		ctx := context.Background()
		created := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
		u := &model.User{
			ID: "u1", Username: "alice", Email: "old@example.com", PasswordHash: "argon2:x", Role: auth.RoleUser, Active: true,
			MaxWorkspaces: 4, Groups: []string{"old"}, Preferences: model.UserPreferences{Theme: "dark"},
			OIDCSubject: "sub-1", CreatedAt: created, UpdatedAt: created,
		}
		if err := repo.Create(ctx, u); err != nil {
			t.Fatal(err)
		}
		at := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
		if err := repo.SyncOIDCLogin(ctx, "u1", OIDCLoginSync{Email: "new@example.com", DisplayName: "Alice", Groups: []string{"dev", "ops"}, At: at}); err != nil {
			t.Fatal(err)
		}
		got, err := repo.FindByID(ctx, "u1")
		if err != nil {
			t.Fatal(err)
		}
		if got.Email != "new@example.com" || got.DisplayName != "Alice" || len(got.Groups) != 2 || got.Groups[1] != "ops" {
			t.Fatalf("IdP-owned fields not written: %+v", got)
		}
		if got.LastLoginAt == nil || !got.LastLoginAt.Equal(at) || !got.UpdatedAt.Equal(at) {
			t.Fatalf("login not stamped: last=%v updated=%v", got.LastLoginAt, got.UpdatedAt)
		}
		if got.PasswordHash != "argon2:x" || got.Preferences.Theme != "dark" || got.MaxWorkspaces != 4 || got.OIDCSubject != "sub-1" {
			t.Fatalf("columns the IdP does not own were touched: %+v", got)
		}

		// A token without email or name keeps what is stored, an existing
		// display name is never replaced, and no group means no group.
		if err := repo.SyncOIDCLogin(ctx, "u1", OIDCLoginSync{DisplayName: "Other", At: at}); err != nil {
			t.Fatal(err)
		}
		got, _ = repo.FindByID(ctx, "u1")
		if got.Email != "new@example.com" || got.DisplayName != "Alice" || len(got.Groups) != 0 {
			t.Fatalf("want email and display name kept, groups emptied, got %+v", got)
		}

		if err := repo.SyncOIDCLogin(ctx, "ghost", OIDCLoginSync{At: at}); !errors.Is(err, ErrUserNotFound) {
			t.Fatalf("missing account: want ErrUserNotFound, got %v", err)
		}
	})
}

// LinkOIDCSubject binds a subject to an account that has none, and is the
// only writer of the column after Create: neither a second link nor a
// full-row Update from a copy read before the link may change it.
func TestLinkOIDCSubject(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLUserRepository(db)
		ctx := context.Background()
		now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
		seed := func(id, subject string, active bool) {
			t.Helper()
			u := &model.User{ID: id, Username: id, Role: auth.RoleUser, Active: active, OIDCSubject: subject, CreatedAt: now, UpdatedAt: now}
			if err := repo.Create(ctx, u); err != nil {
				t.Fatalf("seeding %s: %v", id, err)
			}
		}
		subjectOf := func(id string) string {
			t.Helper()
			u, err := repo.FindByID(ctx, id)
			if err != nil {
				t.Fatal(err)
			}
			return u.OIDCSubject
		}
		seed("local", "", true)
		seed("other-local", "", true)
		seed("sso", "sub-sso", true)
		seed("disabled", "", false)

		stale, err := repo.FindByID(ctx, "local")
		if err != nil {
			t.Fatal(err)
		}
		if err := repo.LinkOIDCSubject(ctx, "local", "sub-local"); err != nil {
			t.Fatalf("linking a local account: %v", err)
		}
		if got, err := repo.FindByOIDCSubject(ctx, "sub-local"); err != nil || got.ID != "local" {
			t.Fatalf("the linked account must resolve by subject: %v", err)
		}

		// Refusals leave the row as it was.
		if err := repo.LinkOIDCSubject(ctx, "local", "sub-thief"); !errors.Is(err, ErrNotLinkable) {
			t.Fatalf("relinking a linked account: want ErrNotLinkable, got %v", err)
		}
		if err := repo.LinkOIDCSubject(ctx, "sso", "sub-thief"); !errors.Is(err, ErrNotLinkable) {
			t.Fatalf("linking an SSO-provisioned account: want ErrNotLinkable, got %v", err)
		}
		if err := repo.LinkOIDCSubject(ctx, "disabled", "sub-thief"); !errors.Is(err, ErrNotLinkable) {
			t.Fatalf("linking a deactivated account: want ErrNotLinkable, got %v", err)
		}
		if err := repo.LinkOIDCSubject(ctx, "ghost", "sub-thief"); !errors.Is(err, ErrNotLinkable) {
			t.Fatalf("linking a missing account: want ErrNotLinkable, got %v", err)
		}
		if err := repo.LinkOIDCSubject(ctx, "other-local", ""); !errors.Is(err, ErrNotLinkable) {
			t.Fatalf("linking the empty subject: want ErrNotLinkable, got %v", err)
		}
		// One subject, one account: the unique index speaks on both backends.
		if err := repo.LinkOIDCSubject(ctx, "other-local", "sub-sso"); !errors.Is(err, ErrDuplicate) {
			t.Fatalf("linking a subject already bound elsewhere: want ErrDuplicate, got %v", err)
		}
		for id, want := range map[string]string{"local": "sub-local", "sso": "sub-sso", "disabled": "", "other-local": ""} {
			if got := subjectOf(id); got != want {
				t.Fatalf("%s: subject = %q, want %q", id, got, want)
			}
		}

		// A full-row Update from a copy read before the link (an admin
		// edit or a profile save in flight) must not unbind the account.
		stale.DisplayName = "edited meanwhile"
		if err := repo.Update(ctx, stale); err != nil {
			t.Fatal(err)
		}
		if got := subjectOf("local"); got != "sub-local" {
			t.Fatalf("a stale full-row Update must not clear the subject, got %q", got)
		}

		// Two unknown subjects claiming the same account at the same
		// moment: exactly one wins, the other is told so.
		for round := 0; round < 20; round++ {
			id := fmt.Sprintf("race-%d", round)
			seed(id, "", true)
			start := make(chan struct{})
			errs := make(chan error, 2)
			for _, subject := range []string{id + "-a", id + "-b"} {
				go func() {
					<-start
					errs <- repo.LinkOIDCSubject(ctx, id, subject)
				}()
			}
			close(start)
			first, second := <-errs, <-errs
			if (first == nil) == (second == nil) || !errors.Is(errors.Join(first, second), ErrNotLinkable) {
				t.Fatalf("round %d: want one link and one ErrNotLinkable, got %v / %v", round, first, second)
			}
			if got := subjectOf(id); got != id+"-a" && got != id+"-b" {
				t.Fatalf("round %d: subject = %q", round, got)
			}
		}
	})
}

func TestSessionRepositorySuite(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLSessionRepository(db)
		ctx := context.Background()
		started := time.Date(2026, 7, 8, 9, 0, 0, 0, time.UTC)
		// sessions.user_id is a real FK: the user must exist.
		if err := NewSQLUserRepository(db).Create(ctx, &model.User{
			ID: "u1", Username: "alice", Role: auth.RoleUser, Active: true,
			CreatedAt: started, UpdatedAt: started,
		}); err != nil {
			t.Fatal(err)
		}

		s1 := &model.Session{
			ID: "s1", UserID: "u1", WorkspaceID: "w1", WorkspaceName: "ws one",
			Protocol: "kasmvnc", StartedAt: started,
			Params: map[string]string{"color-depth": "16"},
		}
		s2 := &model.Session{
			ID: "s2", UserID: "u1", WorkspaceID: "w1", WorkspaceName: "ws one",
			Protocol: "vnc", StartedAt: started.Add(time.Minute), Kind: model.SessionKindWorkspace,
		}
		for _, s := range []*model.Session{s1, s2} {
			if err := repo.Create(ctx, s); err != nil {
				t.Fatal(err)
			}
		}

		got, err := repo.FindByID(ctx, "s1")
		if err != nil {
			t.Fatal(err)
		}
		if got.EndedAt != nil {
			t.Fatal("fresh session must be open (ended_at NULL round-trip)")
		}
		if got.Params["color-depth"] != "16" {
			t.Fatalf("params JSON round-trip: %v", got.Params)
		}
		if !got.StartedAt.Equal(started) {
			t.Fatalf("started_at round-trip: want %v got %v", started, got.StartedAt)
		}

		if got.LastSeenAt != nil {
			t.Fatal("fresh session must have no heartbeat (last_seen_at NULL round-trip)")
		}
		seen := started.Add(time.Minute)
		if err := repo.Touch(ctx, "s1", seen); err != nil {
			t.Fatal(err)
		}
		if got, err = repo.FindByID(ctx, "s1"); err != nil || got.LastSeenAt == nil || !got.LastSeenAt.Equal(seen) {
			t.Fatalf("Touch round-trip: want %v got %+v err=%v", seen, got, err)
		}

		// End one (only once its heartbeat is strictly older than the
		// cutoff; never-heartbeated s2 never matches), then close the rest
		// via the workspace-wide sweep.
		endAt := started.Add(2 * time.Minute)
		for _, tc := range []struct {
			id     string
			cutoff time.Time
			want   bool
		}{{"s1", seen, false}, {"s2", endAt, false}, {"s1", seen.Add(time.Second), true}} {
			if ended, err := repo.EndIfStale(ctx, tc.id, tc.cutoff, endAt); err != nil || ended != tc.want {
				t.Fatalf("EndIfStale(%s, %v): ended=%v err=%v, want %v", tc.id, tc.cutoff, ended, err, tc.want)
			}
		}
		if got, err = repo.FindByID(ctx, "s1"); err != nil || got.EndedAt == nil || !got.EndedAt.Equal(endAt) {
			t.Fatalf("EndIfStale must stamp ended_at: %+v err=%v", got, err)
		}
		// A late heartbeat (in flight at end) must not touch an ended row.
		if err := repo.Touch(ctx, "s1", endAt.Add(time.Minute)); err != nil {
			t.Fatal(err)
		}
		if got, err = repo.FindByID(ctx, "s1"); err != nil || !got.LastSeenAt.Equal(seen) {
			t.Fatalf("Touch after End must be a no-op: %+v err=%v", got, err)
		}
		open, err := repo.ListOpen(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(open) != 1 || open[0].ID != "s2" {
			t.Fatalf("ListOpen after End: %+v", open)
		}
		n, err := repo.EndAllForWorkspace(ctx, "w1", endAt.Add(time.Minute))
		if err != nil || n != 1 {
			t.Fatalf("EndAllForWorkspace: n=%d err=%v", n, err)
		}

		activity, err := repo.Activity(ctx)
		if err != nil {
			t.Fatal(err)
		}
		act, ok := activity["w1"]
		if !ok || act.ActiveNow {
			t.Fatalf("activity after closing everything: %+v", activity)
		}
	})
}

func TestRemoteWorkspaceRepositorySuite(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLRemoteWorkspaceRepository(db)
		ctx := context.Background()
		// remote_workspaces.owner_id is a real FK: the owner must exist.
		now := time.Now().UTC()
		if err := NewSQLUserRepository(db).Create(ctx, &model.User{
			ID: "u1", Username: "alice", Role: auth.RoleUser, Active: true,
			CreatedAt: now, UpdatedAt: now,
		}); err != nil {
			t.Fatal(err)
		}

		rw := &model.RemoteWorkspace{
			ID: "r1", OwnerID: "u1", Name: "lab", Hostname: "10.0.0.5",
			Port: 22, Protocol: "ssh",
			Protocols: []model.RemoteProtocol{
				{Name: "ssh", Port: 22, Default: true},
				{Name: "kasmvnc", Port: 6901},
			},
			MACAddress: "aa:bb:cc:dd:ee:ff",
			SecretName: "waas-remote-r1",
		}
		if err := repo.Create(ctx, rw); err != nil {
			t.Fatal(err)
		}
		got, err := repo.FindByID(ctx, "r1")
		if err != nil {
			t.Fatal(err)
		}
		if len(got.Protocols) != 2 || got.Protocols[1].Name != "kasmvnc" {
			t.Fatalf("protocols JSON round-trip: %+v", got.Protocols)
		}
		if got.MACAddress != "aa:bb:cc:dd:ee:ff" || got.SecretName != "waas-remote-r1" {
			t.Fatalf("scalar round-trip: %+v", got)
		}

		byOwner, err := repo.ListByOwner(ctx, "u1")
		if err != nil || len(byOwner) != 1 {
			t.Fatalf("ListByOwner: %d %v", len(byOwner), err)
		}
		if all, err := repo.ListAll(ctx); err != nil || len(all) != 1 {
			t.Fatalf("ListAll: %v", err)
		}

		got.Hostname = "10.0.0.9"
		if err := repo.Update(ctx, got); err != nil {
			t.Fatal(err)
		}
		got, _ = repo.FindByID(ctx, "r1")
		if got.Hostname != "10.0.0.9" {
			t.Fatal("update must persist")
		}

		if err := repo.Delete(ctx, "r1"); err != nil {
			t.Fatal(err)
		}
		if _, err := repo.FindByID(ctx, "r1"); !errors.Is(err, ErrRemoteWorkspaceNotFound) {
			t.Fatalf("want ErrRemoteWorkspaceNotFound, got %v", err)
		}
	})
}

func TestAuditRepositorySuite(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLAuditRepository(db)
		ctx := context.Background()
		base := time.Date(2026, 7, 8, 8, 0, 0, 0, time.UTC)

		for i, action := range []string{"workspace.created", "workspace.deleted", "session.started"} {
			entry := &model.AuditLog{
				ID:         fmt.Sprintf("a%d", i),
				OccurredAt: base.Add(time.Duration(i) * time.Hour),
				ActorID:    "u1", ActorUsername: "alice",
				Action: action, ResourceType: "workspace", ResourceID: "w1",
			}
			if err := repo.Insert(ctx, entry); err != nil {
				t.Fatal(err)
			}
		}

		// Prefix filter on action + total count with pagination.
		rows, total, err := repo.List(ctx, AuditFilter{Action: "workspace."}, 1, 1)
		if err != nil {
			t.Fatal(err)
		}
		if total != 2 || len(rows) != 1 {
			t.Fatalf("action-prefix filter: total=%d rows=%d", total, len(rows))
		}

		// Time window bounds occurred_at on both ends.
		rows, total, err = repo.List(ctx, AuditFilter{From: base.Add(30 * time.Minute), To: base.Add(90 * time.Minute)}, 1, 10)
		if err != nil {
			t.Fatal(err)
		}
		if total != 1 || rows[0].Action != "workspace.deleted" {
			t.Fatalf("time-window filter: total=%d rows=%+v", total, rows)
		}

		// Actor substring match.
		_, total, err = repo.List(ctx, AuditFilter{Actor: "lic"}, 1, 10)
		if err != nil || total != 3 {
			t.Fatalf("actor substring: total=%d err=%v", total, err)
		}

		// An entry stored without a name is found through its account, in
		// the count and the page alike; a deleted account's is not, and a
		// stored name is never overridden by the account's.
		if err := NewSQLUserRepository(db).Create(ctx, &model.User{
			ID: "u2", Username: "bobby", Role: auth.RoleUser, Active: true,
			CreatedAt: base, UpdatedAt: base,
		}); err != nil {
			t.Fatal(err)
		}
		for _, e := range []model.AuditLog{
			{ID: "unnamed", ActorID: "u2"},
			{ID: "deleted", ActorID: "gone"},
			{ID: "named", ActorID: "u2", ActorUsername: "before"},
		} {
			e.OccurredAt, e.Action, e.ResourceType = base, "user.logged_out", "user"
			if err := repo.Insert(ctx, &e); err != nil {
				t.Fatal(err)
			}
		}
		rows, total, err = repo.List(ctx, AuditFilter{Actor: "obb"}, 1, 10)
		if err != nil || total != 1 || len(rows) != 1 || rows[0].ID != "unnamed" {
			t.Fatalf("unnamed entry by account name: total=%d rows=%+v err=%v", total, rows, err)
		}

		// A filter matches as typed: the LIKE wildcards and the escape
		// character are plain text, in a stored name and an account's alike.
		if err := NewSQLUserRepository(db).Create(ctx, &model.User{
			ID: "u3", Username: `x_y%z\w`, Role: auth.RoleUser, Active: true,
			CreatedAt: base, UpdatedAt: base,
		}); err != nil {
			t.Fatal(err)
		}
		for _, e := range []model.AuditLog{
			{ID: "literal", ActorUsername: `a_b%c\d`, Action: "user_x.%done"},
			{ID: "literal-unnamed", ActorID: "u3", Action: "user.logged_out"},
		} {
			e.OccurredAt, e.ResourceType = base, "user"
			if err := repo.Insert(ctx, &e); err != nil {
				t.Fatal(err)
			}
		}
		for filter, want := range map[AuditFilter]int{
			{Actor: "_"}: 2, {Actor: "%"}: 2, {Actor: `\`}: 2, {Actor: "a_b%c"}: 1, {Actor: "a.b"}: 0,
			{Action: "user_"}: 1, {Action: "user_x.%"}: 1, {Action: "%"}: 0, {Action: "user."}: 4,
		} {
			if _, total, err := repo.List(ctx, filter, 1, 10); err != nil || total != want {
				t.Fatalf("literal filter %+v: total=%d want=%d err=%v", filter, total, want, err)
			}
		}
	})
}

func TestCatalogRepositorySuite(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLCatalogRepository(db)
		ctx := context.Background()
		synced := time.Date(2026, 7, 8, 8, 0, 0, 0, time.UTC)

		// No rows yet: an empty, non-nil slice, never an error.
		got, err := repo.ListEntries(ctx, "ubuntu-xfce")
		if err != nil || len(got) != 0 {
			t.Fatalf("empty catalog: got=%v err=%v", got, err)
		}

		first := []CatalogEntry{
			{Image: "ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.0.0", OS: "linux", App: "ubuntu-xfce", Version: "1.0.0", Icon: "linux", DisplayName: "Ubuntu XFCE", Description: "Full XFCE desktop, VNC.", Profile: "hardened", Recommended: json.RawMessage(`{"podSecurityContext":{"runAsUser":1000}}`), KasmVNC: json.RawMessage(`{"version":"1.5.1","defaults":"---\ndesktop:\n  allow_resize: true\n"}`), Architectures: []string{"amd64"}, SyncedAt: synced},
			{Image: "ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0", App: "firefox", SyncedAt: synced},
		}
		if err := repo.ReplaceEntries(ctx, "ubuntu-xfce", first); err != nil {
			t.Fatal(err)
		}
		// A second, unrelated WorkspaceImage's rows must not leak across.
		if err := repo.ReplaceEntries(ctx, "windows-server", []CatalogEntry{
			{Image: "ghcr.io/xorhub/waas-workspace-images/windows:2022", SyncedAt: synced},
		}); err != nil {
			t.Fatal(err)
		}

		got, err = repo.ListEntries(ctx, "ubuntu-xfce")
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 2 {
			t.Fatalf("expected 2 entries, got %+v", got)
		}
		// image ordering (ORDER BY image): firefox before ubuntu-xfce.
		if got[0].Image != "ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0" || got[0].App != "firefox" {
			t.Fatalf("unexpected first entry: %+v", got[0])
		}
		if got[1].DisplayName != "Ubuntu XFCE" || got[1].Icon != "linux" || got[1].Description != "Full XFCE desktop, VNC." {
			t.Fatalf("scalar round-trip: %+v", got[1])
		}
		if got[0].Description != "" {
			t.Fatalf("absent description should stay empty: %+v", got[0])
		}
		// Structural comparison, not literal string equality: Postgres's
		// real jsonb column reformats to its own canonical text on
		// storage (whitespace, key order), unlike SQLite's TEXT-affinity
		// passthrough.
		var recommended struct {
			PodSecurityContext struct {
				RunAsUser int `json:"runAsUser"`
			} `json:"podSecurityContext"`
		}
		if got[1].Profile != "hardened" || got[1].Recommended == nil {
			t.Fatalf("profile/recommended round-trip: %+v", got[1])
		}
		if err := json.Unmarshal(got[1].Recommended, &recommended); err != nil {
			t.Fatalf("recommended is not valid JSON: %v (%s)", err, got[1].Recommended)
		}
		if recommended.PodSecurityContext.RunAsUser != 1000 {
			t.Fatalf("recommended round-trip mismatch: %+v", recommended)
		}
		if got[0].Profile != "" || got[0].Recommended != nil {
			t.Fatalf("absent profile/recommended should stay zero: %+v", got[0])
		}
		var kasmvnc struct {
			Version  string `json:"version"`
			Defaults string `json:"defaults"`
		}
		if got[1].KasmVNC == nil {
			t.Fatalf("kasmvnc round-trip: %+v", got[1])
		}
		if err := json.Unmarshal(got[1].KasmVNC, &kasmvnc); err != nil {
			t.Fatalf("kasmvnc is not valid JSON: %v (%s)", err, got[1].KasmVNC)
		}
		if kasmvnc.Version != "1.5.1" || kasmvnc.Defaults != "---\ndesktop:\n  allow_resize: true\n" {
			t.Fatalf("kasmvnc round-trip mismatch: %+v", kasmvnc)
		}
		if got[0].KasmVNC != nil {
			t.Fatalf("absent kasmvnc should stay nil: %+v", got[0])
		}
		if len(got[1].Architectures) != 1 || got[1].Architectures[0] != "amd64" {
			t.Fatalf("architectures round-trip: %+v", got[1].Architectures)
		}
		if got[0].Architectures != nil {
			t.Fatalf("absent architectures should stay nil: %+v", got[0].Architectures)
		}
		if !got[1].SyncedAt.Equal(synced) {
			t.Fatalf("synced_at round-trip: want %v got %v", synced, got[1].SyncedAt)
		}

		other, err := repo.ListEntries(ctx, "windows-server")
		if err != nil || len(other) != 1 {
			t.Fatalf("windows-server entries: %v %v", other, err)
		}

		// A second sync fully replaces the first: dropped images
		// disappear, survivors keep their fresh values.
		second := []CatalogEntry{
			{Image: "ghcr.io/xorhub/waas-workspace-images/firefox:1.1.0", App: "firefox", Version: "1.1.0", SyncedAt: synced.Add(time.Hour)},
		}
		if err := repo.ReplaceEntries(ctx, "ubuntu-xfce", second); err != nil {
			t.Fatal(err)
		}
		got, err = repo.ListEntries(ctx, "ubuntu-xfce")
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 1 || got[0].Version != "1.1.0" {
			t.Fatalf("replace must swap the whole set: %+v", got)
		}
		// The other WorkspaceImage's rows are untouched by an unrelated
		// ReplaceEntries call.
		other, err = repo.ListEntries(ctx, "windows-server")
		if err != nil || len(other) != 1 {
			t.Fatalf("windows-server entries after unrelated replace: %v %v", other, err)
		}
	})
}

// The per-version columns (20261224100000_add_catalog_versions) round
// trip, and a row written before them — every new column NULL — reads
// back as zero values with an empty DefaultImage (never grouped by the UI).
func TestCatalogRepositoryVersionColumns(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLCatalogRepository(db)
		ctx := context.Background()
		synced := time.Date(2026, 12, 24, 8, 0, 0, 0, time.UTC)

		if err := repo.ReplaceEntries(ctx, "waas-images", []CatalogEntry{
			{Image: "firefox:1.0.0", Version: "1.0.0", Channel: "stable", WaasRange: ">=0.8 <1.0", Deprecated: true, ReleasedAt: "2026-11-01", DefaultImage: "firefox:1.1.0", SyncedAt: synced},
			{Image: "firefox:1.1.0", Version: "1.1.0", Channel: "stable", DefaultImage: "firefox:1.1.0", SyncedAt: synced},
			{Image: "firefox:1.2.0-rc1", Version: "1.2.0-rc1", Channel: "edge", WaasRange: ">=0.9", DefaultImage: "firefox:1.1.0", SyncedAt: synced},
			{Image: "terminal:1.0.0", SyncedAt: synced},
		}); err != nil {
			t.Fatal(err)
		}
		// A pre-migration-style row: only the original columns written.
		if _, err := db.ExecContext(ctx, db.Rebind(`INSERT INTO catalog_entries (workspace_image_name, image, synced_at) VALUES (?, ?, ?)`),
			"waas-images", "legacy:1.0.0", timeArg(synced)); err != nil {
			t.Fatalf("inserting legacy row: %v", err)
		}

		got, err := repo.ListEntries(ctx, "waas-images")
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 5 {
			t.Fatalf("expected 5 entries, got %+v", got)
		}
		// ORDER BY image: firefox:1.0.0, 1.1.0, 1.2.0-rc1, legacy, terminal.
		old, def, edge, legacy, plain := got[0], got[1], got[2], got[3], got[4]
		if old.Channel != "stable" || old.WaasRange != ">=0.8 <1.0" || !old.Deprecated || old.ReleasedAt != "2026-11-01" || old.DefaultImage != "firefox:1.1.0" {
			t.Fatalf("version columns round-trip: %+v", old)
		}
		if def.DefaultImage != def.Image || def.Deprecated || def.WaasRange != "" || def.ReleasedAt != "" {
			t.Fatalf("default version round-trip: %+v", def)
		}
		if edge.Channel != "edge" || edge.WaasRange != ">=0.9" || edge.DefaultImage != "firefox:1.1.0" {
			t.Fatalf("edge version round-trip: %+v", edge)
		}
		for _, e := range []CatalogEntry{legacy, plain} {
			if e.Channel != "" || e.WaasRange != "" || e.Deprecated || e.ReleasedAt != "" || e.DefaultImage != "" {
				t.Fatalf("entry outside a versions group must read back as zero values: %+v", e)
			}
		}
	})
}

func TestBrandingRepositorySuite(t *testing.T) {
	forEachBackend(t, func(t *testing.T, db *database.DB) {
		repo := NewSQLBrandingRepository(db)
		ctx := context.Background()
		at := time.Date(2026, 12, 30, 9, 0, 0, 0, time.UTC)

		// Nothing saved: nil, never an error.
		if raw, err := repo.Settings(ctx); err != nil || raw != nil {
			t.Fatalf("empty settings: raw=%q err=%v", raw, err)
		}
		// The second save replaces the single row.
		for _, doc := range []string{`{"productName":"Acme"}`, `{"productName":"Bureau é"}`} {
			if err := repo.SaveSettings(ctx, []byte(doc), at); err != nil {
				t.Fatal(err)
			}
			if raw, err := repo.Settings(ctx); err != nil || string(raw) != doc {
				t.Fatalf("settings round-trip: raw=%q err=%v", raw, err)
			}
		}

		if _, err := repo.Image(ctx, "favicon"); !errors.Is(err, ErrBrandingImageNotFound) {
			t.Fatalf("missing image: %v", err)
		}
		// Binary round-trip, byte for byte: every byte value, NUL included,
		// and more than a megabyte (the bytea / blob divergence class).
		data := make([]byte, 2<<20)
		for i := range data {
			data[i] = byte(i)
		}
		if err := repo.SaveImage(ctx, &BrandingImage{Slot: "wallpaper-light", ContentType: "image/png", Data: data, ETag: "e1"}, at); err != nil {
			t.Fatal(err)
		}
		if err := repo.SaveImage(ctx, &BrandingImage{Slot: "favicon", ContentType: "image/x-icon", Data: []byte{0, 0, 1, 0}, ETag: "f1"}, at); err != nil {
			t.Fatal(err)
		}
		got, err := repo.Image(ctx, "wallpaper-light")
		if err != nil || got.ContentType != "image/png" || got.ETag != "e1" || string(got.Data) != string(data) {
			t.Fatalf("image round-trip: err=%v type=%v etag=%v len=%d", err, got.ContentType, got.ETag, len(got.Data))
		}
		// Saving the slot again replaces it.
		if err := repo.SaveImage(ctx, &BrandingImage{Slot: "favicon", ContentType: "image/png", Data: []byte{1}, ETag: "f2"}, at); err != nil {
			t.Fatal(err)
		}
		etags, err := repo.ImageETags(ctx)
		if err != nil || len(etags) != 2 || etags["favicon"] != "f2" || etags["wallpaper-light"] != "e1" {
			t.Fatalf("etags: %v err=%v", etags, err)
		}

		if err := repo.DeleteImage(ctx, "favicon"); err != nil {
			t.Fatal(err)
		}
		if err := repo.DeleteImage(ctx, "favicon"); !errors.Is(err, ErrBrandingImageNotFound) {
			t.Fatalf("deleting an empty slot: %v", err)
		}
	})
}
