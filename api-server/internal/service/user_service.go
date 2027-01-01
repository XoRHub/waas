package service

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

const defaultMaxWorkspaces = 3

// Keep the remap list sane.
const maxKeyRemap = 64

// Exactly what the frontend's keysymHex produces: unpadded, non-zero.
var keysymHex = regexp.MustCompile(`^0x[1-9a-f][0-9a-f]{0,7}$`)

// UserService manages platform accounts.
type UserService struct {
	users repository.UserRepository
	audit *AuditService

	// localLoginDisabled mirrors WAAS_LOGIN_OIDC_ONLY. It switches the
	// admin floor OFF for edits — see WithLocalLoginDisabled — and the
	// self-service password change with it (UpdateProfile).
	localLoginDisabled bool

	// Set by WithOwnedResources; nil kube = Delete checks nothing in the
	// cluster.
	kube      client.Client
	namespace string
}

// WithOwnedResources gives Delete what it needs beyond the users table:
// the cluster view of what the account still owns (workspaces, retained
// volumes) and namespace, where its remote workspaces' credential Secrets
// live.
func (s *UserService) WithOwnedResources(kube client.Client, namespace string) *UserService {
	s.kube, s.namespace = kube, namespace
	return s
}

func NewUserService(users repository.UserRepository, audit *AuditService) *UserService {
	return &UserService{users: users, audit: audit}
}

// WithLocalLoginDisabled reports WAAS_LOGIN_OIDC_ONLY, which turns the
// last-admin floor OFF for edits (role, activation). Delete keeps it in
// every mode: a deleted account is not brought back by an IdP group.
//
// The floor exists because losing the last administrator has no way back.
// That premise does not hold here: local sign-in is disabled, so admin
// rights come from the IdP's group mapping, and the deployment keeps a
// documented break-glass — redeploy without the flag and sign in as the
// bootstrap admin (main.go says so at startup). What the floor WOULD do
// in this mode is refuse to demote or deactivate a local admin account
// that cannot log in any more, which is the opposite of helping.
func (s *UserService) WithLocalLoginDisabled(disabled bool) *UserService {
	s.localLoginDisabled = disabled
	return s
}

// CreateUserInput is the admin-facing account creation payload.
type CreateUserInput struct {
	Username      string    `json:"username"`
	Email         string    `json:"email"`
	Password      string    `json:"password"`
	Role          auth.Role `json:"role"`
	MaxWorkspaces int       `json:"maxWorkspaces"`
	// Groups seeds the IdP group mirror at creation (drives policy
	// matching). Overwritten by the IdP claim at the first OIDC login when
	// SSO is enabled; empty = only subjects-less policies match (the
	// "default" policy).
	Groups []string `json:"groups"`
}

// UpdateUserInput carries optional field updates (nil = unchanged).
type UpdateUserInput struct {
	Email         *string    `json:"email"`
	Password      *string    `json:"password"`
	Role          *auth.Role `json:"role"`
	Active        *bool      `json:"active"`
	MaxWorkspaces *int       `json:"maxWorkspaces"`
	// Groups overrides the IdP group mirror. Temporary admin
	// affordance until OIDC login syncs it from the IdP.
	Groups *[]string `json:"groups"`
}

func (s *UserService) Create(ctx context.Context, actor Actor, in CreateUserInput) (*model.User, error) {
	if in.Username == "" || in.Password == "" {
		return nil, apierror.BadRequest("username and password are required")
	}
	if in.Role == "" {
		in.Role = auth.RoleUser
	}
	if in.Role != auth.RoleAdmin && in.Role != auth.RoleUser {
		return nil, apierror.BadRequest("role must be admin or user")
	}
	if in.MaxWorkspaces <= 0 {
		in.MaxWorkspaces = defaultMaxWorkspaces
	}
	groups, err := normalizeGroups(in.Groups)
	if err != nil {
		return nil, err
	}

	// Before argon2id, so a rejected creation costs nothing.
	conflict, err := placementUsernameConflict(ctx, s.users, in.Username)
	if err != nil {
		return nil, err
	}
	if conflict != nil {
		return nil, apierror.Conflict(fmt.Sprintf(
			"username %q collides with the existing account %q: both resolve to the personal namespace %q — pick a username that differs by more than case, accents or separators",
			in.Username, conflict.Username, conflict.Namespace))
	}

	hash, err := HashPassword(in.Password)
	if err != nil {
		return nil, fmt.Errorf("hashing password: %w", err)
	}
	now := time.Now().UTC()
	user := &model.User{
		ID:            uuid.NewString(),
		Username:      in.Username,
		Email:         in.Email,
		PasswordHash:  hash,
		Role:          in.Role,
		Active:        true,
		MaxWorkspaces: in.MaxWorkspaces,
		Groups:        groups,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	if err := s.users.Create(ctx, user); err != nil {
		if errors.Is(err, repository.ErrDuplicate) {
			return nil, apierror.Conflict(fmt.Sprintf("username %q is already taken", in.Username))
		}
		return nil, err
	}
	detail := "username=" + user.Username
	if len(user.Groups) > 0 {
		detail += " groups=" + strings.Join(user.Groups, ",")
	}
	s.audit.Record(ctx, actor, "user.created", "user", user.ID, detail)
	return user, nil
}

// errLastAdmin is the single wording for the admin floor, raised both by
// the pre-check and by the guarded write that actually enforces it.
func errLastAdmin() error {
	return apierror.BadRequest(
		"the platform must keep at least one active administrator — promote another account first")
}

// normalizeGroups trims, de-dups and drops blanks from a group list. The
// list is stored, and handed to the operator, joined by commas: a name
// holding one is not supported.
func normalizeGroups(in []string) ([]string, error) {
	seen := map[string]bool{}
	var out []string
	for _, g := range in {
		g = strings.TrimSpace(g)
		if g == "" || seen[g] {
			continue
		}
		if strings.Contains(g, ",") {
			return nil, apierror.BadRequest(fmt.Sprintf("groups: %q: group names containing a comma are not supported", g))
		}
		seen[g] = true
		out = append(out, g)
	}
	return out, nil
}

func (s *UserService) Get(ctx context.Context, id string) (*model.User, error) {
	user, err := s.users.FindByID(ctx, id)
	if errors.Is(err, repository.ErrUserNotFound) {
		return nil, apierror.NotFound("user not found")
	}
	return user, err
}

func (s *UserService) List(ctx context.Context, page, pageSize int) ([]model.User, int, error) {
	return s.users.List(ctx, page, pageSize)
}

// Update applies an admin edit. The bool reports whether the edit
// REVOKED the account's tokens — the caller needs it when an admin does
// this to their OWN account: their session dies with the edit, and the
// handler has to expire the cookie that carried it.
func (s *UserService) Update(ctx context.Context, actor Actor, id string, in UpdateUserInput) (*model.User, bool, error) {
	user, err := s.Get(ctx, id)
	if err != nil {
		return nil, false, err
	}
	// revoke: a security-relevant change (deactivation, role change,
	// password reset) bounds the validity of every outstanding token to
	// now. Written by SetTokensValidAfter AFTER the row update, never as
	// part of it — see the Update doc in the repository: a full-row write
	// carries a copy read before this call and would clobber a concurrent
	// revocation.
	revoke := false
	// Captured before the fields are applied: the last-admin guard below
	// compares this account's state before and after the edit.
	wasActiveAdmin := user.Role == auth.RoleAdmin && user.Active
	// What the audit entry says changed. Never the value of an email or a
	// password.
	var changes []string
	if in.Email != nil && *in.Email != user.Email {
		user.Email = *in.Email
		changes = append(changes, "email=changed")
	}
	if in.Password != nil {
		changes = append(changes, "password=reset")
		hash, err := HashPassword(*in.Password)
		if err != nil {
			return nil, false, fmt.Errorf("hashing password: %w", err)
		}
		user.PasswordHash = hash
		revoke = true
	}
	if in.Role != nil {
		if *in.Role != auth.RoleAdmin && *in.Role != auth.RoleUser {
			return nil, false, apierror.BadRequest("role must be admin or user")
		}
		if *in.Role != user.Role {
			changes = append(changes, fmt.Sprintf("role=%s->%s", user.Role, *in.Role))
			revoke = true
		}
		user.Role = *in.Role
	}
	if in.Active != nil {
		if *in.Active != user.Active {
			changes = append(changes, fmt.Sprintf("active=%t->%t", user.Active, *in.Active))
		}
		revoke = revoke || (user.Active && !*in.Active)
		user.Active = *in.Active
	}
	// The platform must keep an administrator. Demoting or deactivating
	// the last active one locks everyone out of governance with no
	// in-product way back — it would take a database edit or a redeploy
	// against an empty database. Compared as two states rather than
	// per-field, so one request touching both role and active is judged
	// on what it actually leaves behind.
	//
	// This is the FRIENDLY check: it refuses before any write, so the
	// caller gets the message instead of a half-applied edit. It is not
	// the enforcement — two admins demoting themselves at the same moment
	// would both pass it. The floor is held by the writes below, inside
	// the transaction that performs them.
	stillActiveAdmin := user.Role == auth.RoleAdmin && user.Active
	// Off entirely under WAAS_LOGIN_OIDC_ONLY — see WithLocalLoginDisabled.
	guardAdminFloor := wasActiveAdmin && !stillActiveAdmin && !s.localLoginDisabled
	if guardAdminFloor {
		admins, err := s.users.CountActiveAdmins(ctx)
		if err != nil {
			return nil, false, fmt.Errorf("counting active admins: %w", err)
		}
		// This account is still counted (the write has not landed yet), so
		// 1 means it is the only one left.
		if admins <= 1 {
			return nil, false, errLastAdmin()
		}
	}
	if in.MaxWorkspaces != nil {
		if *in.MaxWorkspaces != user.MaxWorkspaces {
			changes = append(changes, fmt.Sprintf("maxWorkspaces=%d->%d", user.MaxWorkspaces, *in.MaxWorkspaces))
		}
		user.MaxWorkspaces = *in.MaxWorkspaces
	}
	if in.Groups != nil {
		groups, err := normalizeGroups(*in.Groups)
		if err != nil {
			return nil, false, err
		}
		if !slices.Equal(groups, user.Groups) {
			changes = append(changes, fmt.Sprintf("groups=%q->%q", strings.Join(user.Groups, ","), strings.Join(groups, ",")))
		}
		user.Groups = groups
	}
	user.UpdatedAt = time.Now().UTC()
	if err := s.users.Update(ctx, user); err != nil {
		return nil, false, err
	}
	// role/active live outside the full-row Update (they are what
	// per-request revocation reads — see the repository's Update doc);
	// the admin's change is written targeted, and only when the request
	// actually carried the field, so a read-modify-write here can never
	// clobber a concurrent edit of either.
	// The guarded writers hold the admin floor inside the transaction that
	// performs the write, which is what makes it survive two admins
	// dropping their rights at the same moment. The plain ones are used
	// when there is no floor to hold.
	setRole, setActive := s.users.SetRole, s.users.SetActive
	if guardAdminFloor {
		setRole, setActive = s.users.SetRoleUnlessLastAdmin, s.users.SetActiveUnlessLastAdmin
	}
	if in.Role != nil {
		if err := setRole(ctx, user.ID, *in.Role); err != nil {
			if errors.Is(err, repository.ErrLastAdmin) {
				return nil, false, errLastAdmin()
			}
			return nil, false, fmt.Errorf("setting role for %s: %w", user.ID, err)
		}
	}
	if in.Active != nil {
		if err := setActive(ctx, user.ID, *in.Active); err != nil {
			if errors.Is(err, repository.ErrLastAdmin) {
				return nil, false, errLastAdmin()
			}
			return nil, false, fmt.Errorf("setting activation for %s: %w", user.ID, err)
		}
	}
	if revoke {
		now := user.UpdatedAt
		if err := s.users.SetTokensValidAfter(ctx, user.ID, now); err != nil {
			return nil, false, fmt.Errorf("revoking tokens for %s: %w", user.ID, err)
		}
		user.TokensValidAfter = &now
	}
	s.audit.Record(ctx, actor, "user.updated", "user", user.ID, strings.Join(changes, " "))
	return user, revoke, nil
}

// UpdateProfileInput is the self-service subset of a user record (nil =
// unchanged). Username, role, groups and quotas stay admin/OIDC-owned.
type UpdateProfileInput struct {
	DisplayName *string                `json:"displayName"`
	Email       *string                `json:"email"`
	Preferences *model.UserPreferences `json:"preferences"`
	// Password change requires proving knowledge of the current one.
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

// UpdateProfile lets the authenticated user edit their own profile.
func (s *UserService) UpdateProfile(ctx context.Context, actor Actor, in UpdateProfileInput) (*model.User, error) {
	user, err := s.Get(ctx, actor.ID)
	if err != nil {
		return nil, err
	}
	// IdP-owned account: identity is managed by the identity provider.
	if user.OIDCSubject != "" && (in.DisplayName != nil || in.Email != nil) {
		return nil, apierror.Forbidden("identity fields are managed by your identity provider")
	}
	// A password is self-service only where it opens something: an
	// account provisioned by SSO has none, and under WAAS_LOGIN_OIDC_ONLY
	// nobody signs in with one. A local account linked to SSO kept its
	// own and, local login allowed, still uses it.
	if (in.NewPassword != "" || in.CurrentPassword != "") && (user.PasswordHash == "" || s.localLoginDisabled) {
		return nil, apierror.Forbidden("password sign-in is managed by your identity provider")
	}
	// The portal resends the name on every identity save: an unchanged one
	// is not judged, so an old stored value blocks nothing.
	if in.DisplayName != nil && *in.DisplayName != user.DisplayName {
		if user.DisplayName, err = validateDisplayName("displayName", *in.DisplayName); err != nil {
			return nil, err
		}
	}
	if in.Email != nil {
		user.Email = *in.Email
	}
	if in.Preferences != nil {
		if len(in.Preferences.KeyRemap) > maxKeyRemap {
			return nil, apierror.BadRequest(fmt.Sprintf("keyRemap: at most %d rules", maxKeyRemap))
		}
		for from, to := range in.Preferences.KeyRemap {
			if !keysymHex.MatchString(from) || !keysymHex.MatchString(to) {
				return nil, apierror.BadRequest("keyRemap: keysyms must be lowercase hex like 0xffeb")
			}
		}
		if !slices.Contains([]string{"", "cards", "list"}, in.Preferences.PortalView) {
			return nil, apierror.BadRequest(`portalView: must be "cards" or "list"`)
		}
		if !slices.Contains([]string{"", "cards", "list"}, in.Preferences.AdminTemplatesView) {
			return nil, apierror.BadRequest(`adminTemplatesView: must be "cards" or "list"`)
		}
		if !slices.Contains([]string{"", "right", "top"}, in.Preferences.SessionMenuSide) {
			return nil, apierror.BadRequest(`sessionMenuSide: must be "right" or "top"`)
		}
		user.Preferences = *in.Preferences
	}
	if in.NewPassword != "" {
		ok, err := VerifyPassword(in.CurrentPassword, user.PasswordHash)
		if err != nil {
			return nil, fmt.Errorf("verifying current password: %w", err)
		}
		if !ok {
			return nil, apierror.BadRequest("current password is incorrect")
		}
		hash, err := HashPassword(in.NewPassword)
		if err != nil {
			return nil, fmt.Errorf("hashing password: %w", err)
		}
		user.PasswordHash = hash
	}
	user.UpdatedAt = time.Now().UTC()
	if err := s.users.Update(ctx, user); err != nil {
		return nil, err
	}
	if in.NewPassword != "" {
		// A credential change ends every session, the current device
		// included: after a password change the only sound assumption is
		// that the old credential may have been compromised. Revoked after
		// the row write, never within it (see the repository's Update doc).
		now := user.UpdatedAt
		if err := s.users.SetTokensValidAfter(ctx, user.ID, now); err != nil {
			return nil, fmt.Errorf("revoking tokens for %s: %w", user.ID, err)
		}
		user.TokensValidAfter = &now
	}
	s.audit.Record(ctx, actor, "user.profile_updated", "user", user.ID, "")
	return user, nil
}

func (s *UserService) Delete(ctx context.Context, actor Actor, id string) error {
	if actor.ID == id {
		return apierror.BadRequest("you cannot delete your own account")
	}
	if s.kube != nil {
		if err := s.refuseWhileOwningData(ctx, id); err != nil {
			return err
		}
	}
	deleted, err := s.users.Delete(ctx, id)
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrUserNotFound):
			return apierror.NotFound("user not found")
		case errors.Is(err, repository.ErrLastAdmin):
			return errLastAdmin()
		}
		return err
	}
	// The account is committed gone: what follows must not stop because
	// the admin's request did, or the audit entry is lost and the
	// credential Secrets orphaned.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	// After the commit: a Secret removed first would leave a remote
	// workspace without credentials had the deletion been refused. A
	// failure here only orphans the Secret, so it is logged, not returned.
	if s.kube != nil {
		for _, name := range deleted.RemoteSecrets {
			secret := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Namespace: s.namespace, Name: name}}
			if err := s.kube.Delete(ctx, secret); err != nil && !apierrors.IsNotFound(err) {
				slog.Error("deleting credentials secret of a deleted user failed; secret is orphaned",
					"secret", name, "user", id, "error", err)
			}
		}
	}
	// The row is gone, so the entry carries what still identifies it.
	s.audit.Record(ctx, actor, "user.deleted", "user", id, fmt.Sprintf(
		"username=%s sessions=%d remoteWorkspaces=%d", deleted.Username, deleted.Sessions, len(deleted.RemoteSecrets)))
	if s.kube != nil {
		// Tells the operator to reclaim the account's empty personal
		// namespaces: left behind, they refuse a later account of the same
		// name. Only ever written here, after the commit, so it never names
		// a living account. A failure costs that cleanup, not the deletion.
		// After the audit entry: a cluster that hangs here would spend the
		// deadline the entry needs.
		marker := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
			Namespace:    s.namespace,
			GenerateName: "waas-deleted-user-",
			Labels:       map[string]string{waasv1alpha2.LabelDeletedOwner: id},
		}}
		if err := s.kube.Create(ctx, marker); err != nil {
			slog.Error("recording the deleted user for namespace cleanup failed; their personal namespaces stay",
				"user", id, "error", err)
		}
	}
	return nil
}

// refuseWhileOwningData answers 409 while the account still owns a
// workspace (a terminating one included: its volume may yet be retained)
// or a retained volume. Deleting the account never destroys user data;
// the admin removes it first, or deactivates the account to keep it.
//
// Accepted gap: this is a check, then a delete, with no lock across the
// cluster and the database. A workspace created in between is admitted
// (its owner's token is only refused once the account row is gone) and
// stays behind, owned by an id that no longer exists; an admin still sees
// and deletes it. Closing the gap would take the operator's webhook
// reading the database, which it must never do.
func (s *UserService) refuseWhileOwningData(ctx context.Context, id string) error {
	workspaces := &waasv1alpha2.WorkspaceList{}
	if err := s.kube.List(ctx, workspaces, client.InNamespace(s.namespace)); err != nil {
		return fmt.Errorf("listing workspaces: %w", err)
	}
	var owned []string
	for i := range workspaces.Items {
		if workspaces.Items[i].Spec.Owner == id {
			owned = append(owned, fmt.Sprintf("workspace %q", workspaces.Items[i].Name))
		}
	}
	// Cluster-wide by labels, like the retained volume listings.
	pvcs := &corev1.PersistentVolumeClaimList{}
	if err := s.kube.List(ctx, pvcs, client.MatchingLabels{
		waasv1alpha2.LabelRetained: "true", waasv1alpha2.LabelOwner: id,
	}); err != nil {
		return fmt.Errorf("listing retained volumes: %w", err)
	}
	for i := range pvcs.Items {
		// Already being deleted: hidden from the volume listings, so
		// naming it would block on something the admin cannot act on.
		if !pvcs.Items[i].DeletionTimestamp.IsZero() {
			continue
		}
		owned = append(owned, fmt.Sprintf("retained volume %q", pvcs.Items[i].Namespace+"/"+pvcs.Items[i].Name))
	}
	if len(owned) == 0 {
		return nil
	}
	return apierror.Conflict(fmt.Sprintf(
		"this user still owns %s — delete them first, or deactivate the account to keep the data",
		strings.Join(owned, ", ")))
}

// EnsureBootstrapAdmin creates the initial admin account on an empty
// database. If no password is configured, one is generated and logged once —
// zero external dependency to get started.
func (s *UserService) EnsureBootstrapAdmin(ctx context.Context, username, password string) error {
	count, err := s.users.Count(ctx)
	if err != nil {
		return fmt.Errorf("checking for existing users: %w", err)
	}
	if count > 0 {
		return nil
	}

	generated := false
	if password == "" {
		raw := make([]byte, 18)
		if _, err := rand.Read(raw); err != nil {
			return fmt.Errorf("generating admin password: %w", err)
		}
		password = base64.RawURLEncoding.EncodeToString(raw)
		generated = true
	}
	if _, err := s.Create(ctx, Actor{Username: "system"}, CreateUserInput{
		Username: username,
		Password: password,
		Role:     auth.RoleAdmin,
	}); err != nil {
		return fmt.Errorf("creating bootstrap admin: %w", err)
	}
	if generated {
		slog.Warn("bootstrap admin created with a generated password — change it immediately",
			"username", username, "password", password)
	} else {
		slog.Info("bootstrap admin created", "username", username)
	}
	return nil
}
