package service

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/shared/auth"
)

// newUserFixture wires a UserService against SQLite, seeded with the given
// users — same shape as newOIDCFixture, for profile self-service tests.
func newUserFixture(t *testing.T, seed []model.User) (*UserService, repository.UserRepository) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "users.db"))
	if err != nil {
		t.Fatalf("opening database: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	users := repository.NewSQLUserRepository(db)
	now := time.Now().UTC()
	for i := range seed {
		u := seed[i]
		if u.Role == "" {
			u.Role = auth.RoleUser
		}
		u.Active = true
		u.CreatedAt, u.UpdatedAt = now, now
		if err := users.Create(context.Background(), &u); err != nil {
			t.Fatalf("seeding user %s: %v", u.Username, err)
		}
	}
	return NewUserService(users, NewAuditService(repository.NewSQLAuditRepository(db))), users
}

// Two usernames the database accepts as distinct, but which resolve to
// one placement namespace, must not coexist: the second account would
// silently land in the first one's namespace, quota included. Refused at
// creation, where the admin can still pick another name.
func TestCreateRefusesPlacementNamespaceCollision(t *testing.T) {
	conflict := func(t *testing.T, err error) {
		t.Helper()
		var p *apierror.Problem
		if !errors.As(err, &p) || p.Status != 409 {
			t.Fatalf("want 409 Problem, got %v", err)
		}
	}
	for name, username := range map[string]string{
		"separator": "alice_smith",
		"case":      "ALICE.SMITH",
		"accent":    "álice.smith",
		"spacing":   "Alice Smith",
	} {
		t.Run(name, func(t *testing.T) {
			svc, _ := newUserFixture(t, []model.User{{ID: "u-alice", Username: "alice.smith", PasswordHash: "argon2:x"}})
			_, err := svc.Create(context.Background(), Actor{Username: "admin"},
				CreateUserInput{Username: username, Password: "s3cret-password"})
			conflict(t, err)
		})
	}

	// An EXACT duplicate keeps its own, plainer message: the UNIQUE
	// constraint is what rejects it, not this guard.
	t.Run("exact duplicate keeps the taken message", func(t *testing.T) {
		svc, _ := newUserFixture(t, []model.User{{ID: "u-alice", Username: "alice.smith", PasswordHash: "argon2:x"}})
		_, err := svc.Create(context.Background(), Actor{Username: "admin"},
			CreateUserInput{Username: "alice.smith", Password: "s3cret-password"})
		conflict(t, err)
		if !strings.Contains(err.Error(), "already taken") {
			t.Fatalf("want the duplicate-username message, got %v", err)
		}
	})

	// Above the token budget the resolution truncates and appends a hash
	// of the raw value, so two usernames sharing a sanitized form land in
	// DIFFERENT namespaces. Comparing sanitized forms would refuse this
	// pair for a collision that does not exist.
	t.Run("same sanitized form, different namespaces", func(t *testing.T) {
		long := strings.Repeat("a-b-c-d-e-f-g-h-i-j-", 3)[:59]
		other := strings.ReplaceAll(long, "-", "_")
		if naming.Sanitize(long) != naming.Sanitize(other) {
			t.Fatalf("fixture no longer shares a sanitized form: %q vs %q", long, other)
		}
		if naming.PersonalNamespace(long, "") == naming.PersonalNamespace(other, "") {
			t.Fatalf("fixture no longer resolves apart: %q", naming.PersonalNamespace(long, ""))
		}
		svc, _ := newUserFixture(t, []model.User{{ID: "u-long", Username: long, PasswordHash: "argon2:x"}})
		if _, err := svc.Create(context.Background(), Actor{Username: "admin"},
			CreateUserInput{Username: other, Password: "s3cret-password"}); err != nil {
			t.Fatalf("distinct namespaces must not be refused: %v", err)
		}
	})

	t.Run("distinct normalizations stay allowed", func(t *testing.T) {
		svc, _ := newUserFixture(t, []model.User{{ID: "u-alice", Username: "alice.smith", PasswordHash: "argon2:x"}})
		for _, username := range []string{"alice.smith2", "alicesmith", "bob"} {
			if _, err := svc.Create(context.Background(), Actor{Username: "admin"},
				CreateUserInput{Username: username, Password: "s3cret-password"}); err != nil {
				t.Fatalf("creating %q must be allowed: %v", username, err)
			}
		}
	})
}

// The floor protects an unrecoverable state. Under WAAS_LOGIN_OIDC_ONLY
// that state is recoverable — redeploy without the flag and sign in as
// the bootstrap admin — while the floor would block the very cleanup the
// mode calls for: a local admin account nobody can sign into any more.
func TestAdminFloorIsOffWhenLocalLoginIsDisabled(t *testing.T) {
	seed := []model.User{{ID: "u-admin", Username: "admin", Role: auth.RoleAdmin, PasswordHash: "argon2:x"}}
	roleptr := func(r auth.Role) *auth.Role { return &r }

	t.Run("enforced with local login available", func(t *testing.T) {
		svc, _ := newUserFixture(t, seed)
		_, _, err := svc.Update(context.Background(), Actor{ID: "u-admin"}, "u-admin",
			UpdateUserInput{Role: roleptr(auth.RoleUser)})
		var p *apierror.Problem
		if !errors.As(err, &p) || p.Status != 400 {
			t.Fatalf("want 400 Problem, got %v", err)
		}
	})

	t.Run("off under OIDC-only", func(t *testing.T) {
		svc, users := newUserFixture(t, seed)
		svc.WithLocalLoginDisabled(true)
		if _, _, err := svc.Update(context.Background(), Actor{ID: "u-admin"}, "u-admin",
			UpdateUserInput{Role: roleptr(auth.RoleUser)}); err != nil {
			t.Fatalf("demotion must be allowed: %v", err)
		}
		stored, _ := users.FindByID(context.Background(), "u-admin")
		if stored.Role != auth.RoleUser {
			t.Fatalf("demotion must land, got role=%s", stored.Role)
		}
	})
}

// Two refusals every admin edit goes past, and neither was pinned: an
// unknown account must not read as a server fault, and an unknown role
// must be caught before it reaches the column that per-request revocation
// compares against.
func TestUpdateRejectsUnknownAccountAndRole(t *testing.T) {
	svc, _ := newUserFixture(t, []model.User{{ID: "u-bob", Username: "bob"}})

	_, _, err := svc.Update(context.Background(), Actor{ID: "u-admin"}, "ghost", UpdateUserInput{})
	status(t, err, 404)

	bogus := auth.Role("superuser")
	_, _, err = svc.Update(context.Background(), Actor{ID: "u-admin"}, "u-bob", UpdateUserInput{Role: &bogus})
	status(t, err, 400)
}

func status(t *testing.T, err error, want int) {
	t.Helper()
	var p *apierror.Problem
	if !errors.As(err, &p) || p.Status != want {
		t.Fatalf("want %d Problem, got %v", want, err)
	}
}

func forbidden(t *testing.T, err error) {
	t.Helper()
	status(t, err, 403)
}

func strptr(s string) *string { return &s }

// Security-relevant admin edits must revoke outstanding tokens; benign
// ones must not (a quota bump must never log the user out everywhere).
func TestAdminUpdateRevokesTokensOnlyOnSecurityChanges(t *testing.T) {
	boolptr := func(b bool) *bool { return &b }
	roleptr := func(r auth.Role) *auth.Role { return &r }
	intptr := func(i int) *int { return &i }

	for name, tc := range map[string]struct {
		in         UpdateUserInput
		wantRevoke bool
	}{
		"deactivation":       {UpdateUserInput{Active: boolptr(false)}, true},
		"role change":        {UpdateUserInput{Role: roleptr(auth.RoleAdmin)}, true},
		"password reset":     {UpdateUserInput{Password: strptr("new-password")}, true},
		"same role":          {UpdateUserInput{Role: roleptr(auth.RoleUser)}, false},
		"still active":       {UpdateUserInput{Active: boolptr(true)}, false},
		"email only":         {UpdateUserInput{Email: strptr("new@example.com")}, false},
		"quota only":         {UpdateUserInput{MaxWorkspaces: intptr(5)}, false},
		"groups only":        {UpdateUserInput{Groups: &[]string{"dev"}}, false},
		"reactivate account": {UpdateUserInput{Active: boolptr(true), Email: strptr("x@y")}, false},
	} {
		t.Run(name, func(t *testing.T) {
			svc, users := newUserFixture(t, []model.User{{ID: "u-bob", Username: "bob"}})
			_, revoked, err := svc.Update(context.Background(), Actor{ID: "u-admin"}, "u-bob", tc.in)
			if err != nil {
				t.Fatalf("update: %v", err)
			}
			stored, _ := users.FindByID(context.Background(), "u-bob")
			if got := stored.TokensValidAfter != nil; got != tc.wantRevoke {
				t.Fatalf("revocation stamp: want %v, got bound %v", tc.wantRevoke, stored.TokensValidAfter)
			}
			// The reported flag must agree with what landed in the row:
			// the handler expires the caller's own session cookie from it,
			// so a false positive would sign an admin out for a quota bump.
			if revoked != tc.wantRevoke {
				t.Fatalf("reported revocation: want %v, got %v", tc.wantRevoke, revoked)
			}
		})
	}
}

func TestUpdateProfilePasswordChangeRevokesTokens(t *testing.T) {
	hash, err := HashPassword("old-password")
	if err != nil {
		t.Fatalf("hashing seed password: %v", err)
	}
	svc, users := newUserFixture(t, []model.User{{ID: "u-bob", Username: "bob", PasswordHash: hash}})

	// Preference edits must not end sessions.
	in := UpdateProfileInput{Preferences: &model.UserPreferences{Theme: "dark"}}
	if _, err := svc.UpdateProfile(context.Background(), Actor{ID: "u-bob"}, in); err != nil {
		t.Fatalf("preferences update: %v", err)
	}
	stored, _ := users.FindByID(context.Background(), "u-bob")
	if stored.TokensValidAfter != nil {
		t.Fatalf("a preference edit must not revoke tokens, got %v", stored.TokensValidAfter)
	}

	in = UpdateProfileInput{CurrentPassword: "old-password", NewPassword: "new-password"}
	if _, err := svc.UpdateProfile(context.Background(), Actor{ID: "u-bob"}, in); err != nil {
		t.Fatalf("password change: %v", err)
	}
	stored, _ = users.FindByID(context.Background(), "u-bob")
	if stored.TokensValidAfter == nil {
		t.Fatal("a password change must revoke every outstanding token")
	}
}

func TestUpdateProfileSSOAccountLocksIdentityAndPassword(t *testing.T) {
	// An IdP-owned account must not edit identity or set a local password:
	// identity gets overwritten at next SSO login, and the password path
	// used to die on the empty hash with an opaque error.
	for name, in := range map[string]UpdateProfileInput{
		"display name": {DisplayName: strptr("New Name")},
		"email":        {Email: strptr("new@example.com")},
		"password":     {CurrentPassword: "whatever", NewPassword: "supersecret"},
	} {
		t.Run(name, func(t *testing.T) {
			svc, users := newUserFixture(t, []model.User{
				{ID: "u-alice", Username: "alice", Email: "alice@example.com", OIDCSubject: "sub-alice"},
			})
			_, err := svc.UpdateProfile(context.Background(), Actor{ID: "u-alice"}, in)
			forbidden(t, err)
			stored, _ := users.FindByID(context.Background(), "u-alice")
			if stored.Email != "alice@example.com" || stored.DisplayName != "" || stored.PasswordHash != "" {
				t.Fatalf("SSO account must stay untouched, got %+v", stored)
			}
		})
	}
}

// A local account linked to SSO keeps its password (it still signs in
// with it unless local login is off), so it must be able to change it.
// Its identity stays the IdP's.
func TestUpdateProfileLinkedAccountChangesItsPassword(t *testing.T) {
	hash, err := HashPassword("old-password")
	if err != nil {
		t.Fatalf("hashing seed password: %v", err)
	}
	svc, users := newUserFixture(t, []model.User{
		{ID: "u-alice", Username: "alice", PasswordHash: hash, OIDCSubject: "sub-alice"},
	})
	ctx := context.Background()
	if _, err := svc.UpdateProfile(ctx, Actor{ID: "u-alice"}, UpdateProfileInput{DisplayName: strptr("New Name")}); err == nil {
		t.Fatal("identity fields must stay IdP-owned on a linked account")
	} else {
		forbidden(t, err)
	}
	_, err = svc.UpdateProfile(ctx, Actor{ID: "u-alice"}, UpdateProfileInput{CurrentPassword: "wrong", NewPassword: "new-password"})
	if !apierror.IsBadRequest(err) {
		t.Fatalf("the current password is still required, got %v", err)
	}
	if _, err := svc.UpdateProfile(ctx, Actor{ID: "u-alice"}, UpdateProfileInput{CurrentPassword: "old-password", NewPassword: "new-password"}); err != nil {
		t.Fatalf("password change on a linked account: %v", err)
	}
	stored, _ := users.FindByID(ctx, "u-alice")
	if ok, _ := VerifyPassword("new-password", stored.PasswordHash); !ok {
		t.Fatal("the new password must be stored")
	}
	if stored.TokensValidAfter == nil || stored.OIDCSubject != "sub-alice" {
		t.Fatalf("want tokens revoked and the link kept, got %+v", stored)
	}

	// SSO as the only way in: the password opens nothing, so changing it
	// is not offered, even with the right current one.
	svc.WithLocalLoginDisabled(true)
	_, err = svc.UpdateProfile(ctx, Actor{ID: "u-alice"}, UpdateProfileInput{CurrentPassword: "new-password", NewPassword: "another-one"})
	forbidden(t, err)
	if after, _ := users.FindByID(ctx, "u-alice"); after.PasswordHash != stored.PasswordHash {
		t.Fatal("a refused change must leave the password as it was")
	}
	if _, err := svc.UpdateProfile(ctx, Actor{ID: "u-alice"}, UpdateProfileInput{Preferences: &model.UserPreferences{Theme: "dark"}}); err != nil {
		t.Fatalf("preferences stay self-service when local login is off: %v", err)
	}
}

func TestUpdateProfileSSOAccountKeepsPreferencesEditable(t *testing.T) {
	svc, users := newUserFixture(t, []model.User{
		{ID: "u-alice", Username: "alice", OIDCSubject: "sub-alice"},
	})
	in := UpdateProfileInput{Preferences: &model.UserPreferences{Theme: "dark"}}
	if _, err := svc.UpdateProfile(context.Background(), Actor{ID: "u-alice"}, in); err != nil {
		t.Fatalf("preferences must stay self-service for SSO accounts: %v", err)
	}
	if stored, _ := users.FindByID(context.Background(), "u-alice"); stored.Preferences.Theme != "dark" {
		t.Fatalf("preferences not persisted, got %+v", stored.Preferences)
	}
}

// The key remap is bounded and its entries must be keysym hex strings.
func TestUpdateProfileValidatesKeyRemap(t *testing.T) {
	tooMany := map[string]string{}
	for i := 1; i <= maxKeyRemap+1; i++ {
		tooMany[fmt.Sprintf("0x%x", i)] = "0xffeb"
	}
	for name, remap := range map[string]map[string]string{
		"too many rules": tooMany,
		"bad source":     {"Super_L": "0xffe9"},
		"bad target":     {"0xffeb": "0xFFE9"},
		"padded":         {"0x0000ffeb": "0xffe9"},
		"zero":           {"0xffeb": "0x0"},
	} {
		t.Run(name, func(t *testing.T) {
			svc, _ := newUserFixture(t, []model.User{{ID: "u-bob", Username: "bob"}})
			in := UpdateProfileInput{Preferences: &model.UserPreferences{KeyRemap: remap}}
			_, err := svc.UpdateProfile(context.Background(), Actor{ID: "u-bob"}, in)
			status(t, err, 400)
		})
	}
	svc, users := newUserFixture(t, []model.User{{ID: "u-bob", Username: "bob"}})
	in := UpdateProfileInput{Preferences: &model.UserPreferences{KeyRemap: map[string]string{"0xffeb": "0xffe9"}}}
	if _, err := svc.UpdateProfile(context.Background(), Actor{ID: "u-bob"}, in); err != nil {
		t.Fatalf("valid key remap: %v", err)
	}
	if stored, _ := users.FindByID(context.Background(), "u-bob"); stored.Preferences.KeyRemap["0xffeb"] != "0xffe9" {
		t.Fatalf("key remap not persisted, got %+v", stored.Preferences)
	}
}

func TestUpdateProfileLocalAccountStillEditable(t *testing.T) {
	hash, err := HashPassword("old-password")
	if err != nil {
		t.Fatalf("hashing seed password: %v", err)
	}
	svc, users := newUserFixture(t, []model.User{
		{ID: "u-bob", Username: "bob", PasswordHash: hash},
	})
	in := UpdateProfileInput{
		DisplayName:     strptr("Bob"),
		Email:           strptr("bob@example.com"),
		CurrentPassword: "old-password",
		NewPassword:     "new-password",
	}
	if _, err := svc.UpdateProfile(context.Background(), Actor{ID: "u-bob"}, in); err != nil {
		t.Fatalf("local account update: %v", err)
	}
	stored, _ := users.FindByID(context.Background(), "u-bob")
	if stored.DisplayName != "Bob" || stored.Email != "bob@example.com" {
		t.Fatalf("identity not applied, got %+v", stored)
	}
	if ok, _ := VerifyPassword("new-password", stored.PasswordHash); !ok {
		t.Fatal("new password not applied")
	}

	_, err = svc.UpdateProfile(context.Background(), Actor{ID: "u-bob"},
		UpdateProfileInput{CurrentPassword: "wrong", NewPassword: "another-one"})
	var p *apierror.Problem
	if !errors.As(err, &p) || p.Status != 400 {
		t.Fatalf("wrong current password: want 400 Problem, got %v", err)
	}
}

// Deleting an account never destroys user data: while the user still owns
// a workspace (terminating included) or a retained volume the deletion is
// refused, naming what remains. Once clear, the rows that reference the
// account go with it and the remote workspaces' credential Secrets follow.
func TestDeleteRefusesWhileOwningDataThenCleansUp(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "u-admin", Username: "admin", Role: auth.RoleAdmin},
		{ID: "u-alice", Username: "alice"},
		{ID: "u-bob", Username: "bob"},
	}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	svc := NewUserService(f.users, f.auditSvc).WithOwnedResources(f.kube, testNS)
	admin := Actor{ID: "u-admin", Username: "admin", Role: "admin"}

	secretOf := map[string]string{}
	for _, owner := range []string{"u-alice", "u-bob"} {
		rw, err := f.remote.Create(ctx, Actor{ID: owner, Username: owner, Role: "user"},
			RemoteWorkspaceInput{Name: "lab", Hostname: "10.0.0.5", Port: 22, Protocol: "ssh"})
		if err != nil {
			t.Fatalf("seeding remote workspace of %s: %v", owner, err)
		}
		secretOf[owner] = rw.SecretName
	}
	if err := f.sessionsDB.Create(ctx, &model.Session{
		ID: "s1", UserID: "u-alice", WorkspaceID: "w1", WorkspaceName: "ws", Protocol: "vnc", StartedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	secretExists := func(name string) bool {
		t.Helper()
		err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: name}, &corev1.Secret{})
		if err != nil && !apierrors.IsNotFound(err) {
			t.Fatal(err)
		}
		return err == nil
	}
	refused := func(want string) {
		t.Helper()
		err := svc.Delete(ctx, admin, "u-alice")
		status(t, err, 409)
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("the refusal must name %s, got %v", want, err)
		}
		if _, err := f.users.FindByID(ctx, "u-alice"); err != nil {
			t.Fatalf("a refused deletion must leave the account: %v", err)
		}
		if !secretExists(secretOf["u-alice"]) {
			t.Fatal("a refused deletion must leave the credentials Secret")
		}
	}

	// A workspace whose deletion is still held by its finalizer counts:
	// the operator may yet retain its volume for this owner.
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Namespace: testNS, Name: "alice-desk", Finalizers: []string{"waas.xorhub.io/test"}},
		Spec:       waasv1alpha2.WorkspaceSpec{Owner: "u-alice"},
	}
	if err := f.kube.Create(ctx, ws); err != nil {
		t.Fatal(err)
	}
	refused(`workspace "alice-desk"`)
	if err := f.kube.Delete(ctx, ws); err != nil {
		t.Fatal(err)
	}
	refused(`workspace "alice-desk"`)
	if err := f.kube.Get(ctx, client.ObjectKeyFromObject(ws), ws); err != nil {
		t.Fatal(err)
	}
	if ws.DeletionTimestamp.IsZero() {
		t.Fatal("fixture: the workspace must be terminating")
	}
	ws.Finalizers = nil
	if err := f.kube.Update(ctx, ws); err != nil {
		t.Fatal(err)
	}

	// Retained volumes live wherever placement put them, not in testNS.
	pvc := &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{
		Namespace: "waas-alice", Name: "home-alice-desk", Finalizers: []string{"kubernetes.io/pvc-protection"},
		Labels: map[string]string{waasv1alpha2.LabelRetained: "true", waasv1alpha2.LabelOwner: "u-alice"},
	}}
	if err := f.kube.Create(ctx, pvc); err != nil {
		t.Fatal(err)
	}
	refused(`retained volume "waas-alice/home-alice-desk"`)
	// A volume already being deleted is hidden from the volume listings:
	// refusing over it would name something the admin cannot see or act on.
	if err := f.kube.Delete(ctx, pvc); err != nil {
		t.Fatal(err)
	}
	if err := f.kube.Get(ctx, client.ObjectKeyFromObject(pvc), pvc); err != nil || pvc.DeletionTimestamp.IsZero() {
		t.Fatalf("fixture: the volume must be terminating (err=%v)", err)
	}

	// The marker the operator reclaims the personal namespaces from: one
	// per committed deletion, never for a refused one.
	markers := func() []corev1.Secret {
		t.Helper()
		list := &corev1.SecretList{}
		if err := f.kube.List(ctx, list, client.InNamespace(testNS), client.HasLabels{waasv1alpha2.LabelDeletedOwner}); err != nil {
			t.Fatal(err)
		}
		return list.Items
	}
	if got := markers(); len(got) != 0 {
		t.Fatalf("a refused deletion must leave no deleted-owner marker, got %d", len(got))
	}

	if err := svc.Delete(ctx, admin, "u-alice"); err != nil {
		t.Fatalf("deleting a user with sessions and remote workspaces: %v", err)
	}
	if got := markers(); len(got) != 1 || got[0].Labels[waasv1alpha2.LabelDeletedOwner] != "u-alice" {
		t.Fatalf("the deletion must leave one marker naming the deleted account, got %+v", got)
	}
	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "user.deleted"}, 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	// The account row is gone: the entry is all that still names it.
	if len(logs) != 1 || logs[0].ResourceID != "u-alice" || logs[0].Detail != "username=alice sessions=1 remoteWorkspaces=1" {
		t.Fatalf("audit of the deletion: %+v", logs)
	}
	if _, err := f.users.FindByID(ctx, "u-alice"); !errors.Is(err, repository.ErrUserNotFound) {
		t.Fatalf("the account must be gone, got %v", err)
	}
	if secretExists(secretOf["u-alice"]) {
		t.Fatal("the deleted user's credentials Secret must be removed")
	}
	if !secretExists(secretOf["u-bob"]) {
		t.Fatal("another user's credentials Secret must survive")
	}

	status(t, svc.Delete(ctx, admin, "u-alice"), 404)
	status(t, svc.Delete(ctx, admin, "u-admin"), 400)
	if got := markers(); len(got) != 1 {
		t.Fatalf("only a committed deletion writes a marker, got %d", len(got))
	}
	// The floor, reached by an actor who is not the account itself.
	status(t, svc.Delete(ctx, Actor{ID: "u-bob"}, "u-admin"), 400)
}

// hookedUsers runs a hook around the repository's Delete, standing in for
// what happens concurrently with it.
type hookedUsers struct {
	repository.UserRepository
	before, after func()
}

func (h hookedUsers) Delete(ctx context.Context, id string) (repository.UserDeletion, error) {
	if h.before != nil {
		h.before()
	}
	deleted, err := h.UserRepository.Delete(ctx, id)
	if h.after != nil {
		h.after()
	}
	return deleted, err
}

// A remote workspace registered while the deletion is on its way to the
// database: its credential Secret must not outlive the account, so the
// Secret names come from the deleting transaction, not from an earlier read.
func TestDeleteRemovesSecretOfRemoteWorkspaceRegisteredMeanwhile(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "u-admin", Username: "admin", Role: auth.RoleAdmin},
		{ID: "u-alice", Username: "alice"},
	}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	var secretName string
	password := "s3cret"
	users := hookedUsers{UserRepository: f.users, before: func() {
		rw, err := f.remote.Create(ctx, Actor{ID: "u-alice", Role: "user"}, RemoteWorkspaceInput{
			Name: "lab", Hostname: "10.0.0.5", Port: 22, Protocol: "ssh",
			Credentials: &RemoteCredentialsInput{Password: &password},
		})
		if err != nil {
			t.Fatal(err)
		}
		secretName = rw.SecretName
	}}
	svc := NewUserService(users, f.auditSvc).WithOwnedResources(f.kube, testNS)

	if err := svc.Delete(ctx, Actor{ID: "u-admin", Role: "admin"}, "u-alice"); err != nil {
		t.Fatal(err)
	}
	err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: secretName}, &corev1.Secret{})
	if !apierrors.IsNotFound(err) {
		t.Fatalf("the credentials Secret must be gone with its owner, got %v", err)
	}
}

// The marker only serves a later cleanup: the cluster refusing it must not
// turn a committed deletion into an error.
func TestDeleteSurvivesAMarkerTheClusterRefuses(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "u-admin", Username: "admin", Role: auth.RoleAdmin},
		{ID: "u-alice", Username: "alice"},
	}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	svc := NewUserService(f.users, f.auditSvc).WithOwnedResources(refusingCreate{f.kube}, testNS)

	if err := svc.Delete(ctx, Actor{ID: "u-admin", Role: "admin"}, "u-alice"); err != nil {
		t.Fatalf("a refused marker must not fail the deletion: %v", err)
	}
	if _, err := f.users.FindByID(ctx, "u-alice"); !errors.Is(err, repository.ErrUserNotFound) {
		t.Fatalf("the account must be gone, got %v", err)
	}
}

// A cluster that hangs on the marker spends the whole post-commit
// deadline: the audit entry must already be written by then.
func TestDeleteAuditsBeforeWritingTheMarker(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "u-admin", Username: "admin", Role: auth.RoleAdmin},
		{ID: "u-alice", Username: "alice"},
	}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	audited := -1
	kube := createHook{Client: f.kube, hook: func() {
		logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "user.deleted"}, 1, 10)
		if err != nil {
			t.Fatal(err)
		}
		audited = len(logs)
	}}
	svc := NewUserService(f.users, f.auditSvc).WithOwnedResources(kube, testNS)

	if err := svc.Delete(ctx, Actor{ID: "u-admin", Role: "admin"}, "u-alice"); err != nil {
		t.Fatal(err)
	}
	if audited != 1 {
		t.Fatalf("user.deleted must be recorded before the marker is written, found %d entries at that point", audited)
	}
}

type createHook struct {
	client.Client
	hook func()
}

func (c createHook) Create(ctx context.Context, obj client.Object, opts ...client.CreateOption) error {
	c.hook()
	return c.Client.Create(ctx, obj, opts...)
}

type refusingCreate struct{ client.Client }

func (refusingCreate) Create(context.Context, client.Object, ...client.CreateOption) error {
	return errors.New("forbidden")
}

// The admin's request going away once the account is committed gone (a
// closed tab, a proxy timeout) must not skip what follows the commit: the
// audit entry would be lost and the credential Secrets orphaned.
func TestDeleteFinishesAfterTheRequestIsCancelled(t *testing.T) {
	f := newRemoteFixture(t, []model.User{
		{ID: "u-admin", Username: "admin", Role: auth.RoleAdmin},
		{ID: "u-alice", Username: "alice"},
	}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc := NewUserService(hookedUsers{UserRepository: f.users, after: cancel}, f.auditSvc).
		WithOwnedResources(f.kube, testNS)

	if err := svc.Delete(ctx, Actor{ID: "u-admin", Role: "admin"}, "u-alice"); err != nil {
		t.Fatal(err)
	}
	logs, _, err := f.auditSvc.List(context.Background(), repository.AuditFilter{Action: "user.deleted"}, 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(logs) != 1 {
		t.Fatalf("the deletion must be audited despite the cancelled request, got %d entries", len(logs))
	}
}

// The floor holds for deletion in every mode, OIDC-only included: unlike a
// demotion, no IdP group brings a deleted account back.
func TestDeleteRefusesTheLastAdmin(t *testing.T) {
	seed := []model.User{
		{ID: "u-admin", Username: "admin", Role: auth.RoleAdmin, Active: true},
		{ID: "u-bob", Username: "bob", Role: auth.RoleUser, Active: true},
	}
	for name, oidcOnly := range map[string]bool{"local login": false, "OIDC-only": true} {
		t.Run(name, func(t *testing.T) {
			svc, users := newUserFixture(t, seed)
			svc.WithLocalLoginDisabled(oidcOnly)
			status(t, svc.Delete(context.Background(), Actor{ID: "u-bob"}, "u-admin"), 400)
			if _, err := users.FindByID(context.Background(), "u-admin"); err != nil {
				t.Fatalf("the last admin must survive: %v", err)
			}
		})
	}
}

func TestUpdateNormalizesGroups(t *testing.T) {
	svc, repo := newUserFixture(t, []model.User{{ID: "u1", Username: "bob", Role: auth.RoleUser, Active: true}})
	if _, _, err := svc.Update(context.Background(), Actor{ID: "u-admin"}, "u1",
		UpdateUserInput{Groups: &[]string{" dev ", "", "dev", "ops"}}); err != nil {
		t.Fatal(err)
	}
	got, err := repo.FindByID(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got.Groups, []string{"dev", "ops"}) {
		t.Fatalf("groups not normalized: %q", got.Groups)
	}
}

// Groups are stored joined by commas: a name holding one is refused, and
// nothing of the request is applied.
func TestUserGroupsRefuseAComma(t *testing.T) {
	svc, users := newUserFixture(t, []model.User{{ID: "u-bob", Username: "bob", Groups: []string{"devs"}}})
	ctx, admin := context.Background(), Actor{ID: "u-admin", Username: "admin"}

	if _, err := svc.Create(ctx, admin, CreateUserInput{Username: "carol", Password: "carol-password", Groups: []string{"ops", "CN=a,OU=b"}}); !apierror.IsBadRequest(err) {
		t.Fatalf("create: want 400, got %v", err)
	}
	if _, err := users.FindByUsername(ctx, "carol"); !errors.Is(err, repository.ErrUserNotFound) {
		t.Fatalf("a refused creation must store nothing, got %v", err)
	}
	if _, _, err := svc.Update(ctx, admin, "u-bob", UpdateUserInput{Groups: &[]string{"a,b"}}); !apierror.IsBadRequest(err) {
		t.Fatalf("update: want 400, got %v", err)
	}
	if bob, _ := users.FindByID(ctx, "u-bob"); !slices.Equal(bob.Groups, []string{"devs"}) {
		t.Fatalf("a refused update must keep the groups, got %v", bob.Groups)
	}
}

// The entry of an edit says what changed, without the value of an email or
// a password; a field resent unchanged is not a change.
func TestUserUpdateAuditSaysWhatChanged(t *testing.T) {
	svc, _ := newUserFixture(t, []model.User{
		{ID: "u-root", Username: "root", Role: auth.RoleAdmin},
		{ID: "u-bob", Username: "bob", Email: "bob@example.com", Groups: []string{"devs"}, MaxWorkspaces: 3},
	})
	ctx, admin := context.Background(), Actor{ID: "u-root", Username: "root"}
	role, active, quota := auth.RoleAdmin, false, 5

	for _, in := range []UpdateUserInput{
		{Email: strptr("bob@example.com"), MaxWorkspaces: &quota, Groups: &[]string{"devs"}},
		{Email: strptr("new@example.com"), Password: strptr("s3cret-value"), Role: &role, Active: &active, Groups: &[]string{"ops", "qa"}},
	} {
		if _, _, err := svc.Update(ctx, admin, "u-bob", in); err != nil {
			t.Fatal(err)
		}
	}
	logs, _, err := svc.audit.List(ctx, repository.AuditFilter{Action: "user.updated"}, 1, 10)
	if err != nil || len(logs) != 2 {
		t.Fatalf("want 2 entries, got %+v (%v)", logs, err)
	}
	details := []string{logs[0].Detail, logs[1].Detail}
	slices.Sort(details) // both entries may carry the same second
	want := []string{
		`email=changed password=reset role=user->admin active=true->false groups="devs"->"ops,qa"`,
		"maxWorkspaces=3->5",
	}
	if !slices.Equal(details, want) {
		t.Fatalf("details:\n got %q\nwant %q", details, want)
	}
}
