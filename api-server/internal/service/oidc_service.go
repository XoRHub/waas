package service

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/google/uuid"
	"golang.org/x/oauth2"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/config"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/shared/auth"
)

// OIDCService implements SSO login against any OIDC IdP (Authentik,
// Keycloak, Okta, Zitadel…). It exists NEXT TO local auth by default:
// local login stays available for the bootstrap admin and as break-glass
// when the IdP is down. The one documented, opt-in exception is
// WAAS_LOGIN_OIDC_ONLY (config.OIDCConfig.OIDCOnly), which disables local
// login for everyone — bootstrap admin included; the break-glass then is
// redeploying without the flag.
//
// The one non-negotiable job of this service is the group mirror: at every
// SSO login, the IdP's groups claim overwrites users.user_groups, which is
// what WorkspacePolicy subject matching runs on. Stale groups here were the
// root cause of "policy priorities don't work" — an empty mirror silently
// downgrades everyone to the subjects-less default policy.
type OIDCService struct {
	cfg   config.OIDCConfig
	users repository.UserRepository
	audit *AuditService

	signer         *auth.Signer
	issuer         string
	accessTokenTTL time.Duration

	// Discovery is lazy so the api-server still boots (and local login
	// still works) when the IdP is unreachable.
	mu       sync.Mutex
	provider *oidc.Provider
}

// NewOIDCService wires SSO login. Callers must check cfg.Enabled() first.
func NewOIDCService(cfg config.OIDCConfig, users repository.UserRepository, audit *AuditService,
	signer *auth.Signer, issuer string, accessTokenTTL time.Duration) *OIDCService {
	return &OIDCService{
		cfg: cfg, users: users, audit: audit,
		signer: signer, issuer: issuer, accessTokenTTL: accessTokenTTL,
	}
}

// ensureProvider performs (or reuses) OIDC discovery.
func (s *OIDCService) ensureProvider(ctx context.Context) (*oidc.Provider, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.provider != nil {
		return s.provider, nil
	}
	provider, err := oidc.NewProvider(ctx, s.cfg.IssuerURL)
	if err != nil {
		return nil, fmt.Errorf("OIDC discovery against %s: %w", s.cfg.IssuerURL, err)
	}
	s.provider = provider
	return provider, nil
}

func (s *OIDCService) oauthConfig(provider *oidc.Provider) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     s.cfg.ClientID,
		ClientSecret: s.cfg.ClientSecret,
		RedirectURL:  s.cfg.RedirectURL,
		Endpoint:     provider.Endpoint(),
		Scopes:       s.cfg.Scopes,
	}
}

// AuthRequest is one authorization round-trip's browser-side secrets: the
// handler pins them in a cookie and hands them back at the callback. All
// three are base64url (no separator collisions when packed).
type AuthRequest struct {
	URL      string // the IdP authorization redirect
	State    string // CSRF binding (RFC 6749 §10.12)
	Verifier string // PKCE code verifier (RFC 7636, S256)
	Nonce    string // id_token replay binding (OIDC Core §3.1.2.1)
}

// AuthURL builds the authorization redirect and the per-request secrets to
// pin in a browser cookie.
func (s *OIDCService) AuthURL(ctx context.Context) (*AuthRequest, error) {
	provider, err := s.ensureProvider(ctx)
	if err != nil {
		return nil, apierror.Unavailable("SSO provider is unreachable")
	}
	req := &AuthRequest{
		State:    randomToken(),
		Verifier: oauth2.GenerateVerifier(),
		Nonce:    randomToken(),
	}
	req.URL = s.oauthConfig(provider).AuthCodeURL(req.State,
		oauth2.S256ChallengeOption(req.Verifier), oidc.Nonce(req.Nonce))
	return req, nil
}

// randomToken returns 24 bytes of CSPRNG entropy, base64url-encoded.
func randomToken() string {
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		panic(fmt.Sprintf("reading crypto/rand: %v", err))
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

// Callback exchanges the authorization code (proving possession of the
// PKCE verifier), verifies the ID token against the pinned nonce, syncs
// the local account (groups above all) and issues a platform access token.
func (s *OIDCService) Callback(ctx context.Context, code, verifier, nonce, clientIP string) (*LoginResult, error) {
	provider, err := s.ensureProvider(ctx)
	if err != nil {
		return nil, apierror.Unavailable("SSO provider is unreachable")
	}
	token, err := s.oauthConfig(provider).Exchange(ctx, code, oauth2.VerifierOption(verifier))
	if err != nil {
		return nil, apierror.Unauthorized("SSO code exchange failed")
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok {
		return nil, apierror.Unauthorized("SSO provider returned no id_token")
	}
	idToken, err := provider.Verifier(&oidc.Config{ClientID: s.cfg.ClientID}).Verify(ctx, rawIDToken)
	if err != nil {
		return nil, apierror.Unauthorized("SSO id_token verification failed")
	}
	if idToken.Nonce != nonce {
		// The id_token was minted for a different authorization request
		// than the one this browser started (token injection).
		return nil, apierror.Unauthorized("SSO nonce mismatch — restart the login")
	}

	var claims map[string]any
	if err := idToken.Claims(&claims); err != nil {
		return nil, fmt.Errorf("decoding id_token claims: %w", err)
	}
	if idToken.Subject == "" {
		// "sub" is REQUIRED by OIDC Core; without it there is no durable
		// identity to bind the account to.
		return nil, apierror.Unauthorized("id_token carries no subject")
	}
	identity := s.identityFromClaims(idToken.Subject, claims)
	if identity.Username == "" {
		return nil, apierror.Unauthorized(fmt.Sprintf("id_token carries no usable %q claim", s.cfg.UsernameClaim))
	}

	user, err := s.syncUser(ctx, idToken.Subject, identity, clientIP)
	if err != nil {
		return nil, err
	}

	accessClaims := auth.NewAccessClaims(s.issuer, user.ID, user.Role, s.accessTokenTTL)
	accessToken, err := s.signer.Sign(accessClaims)
	if err != nil {
		return nil, fmt.Errorf("issuing access token for %s: %w", user.Username, err)
	}
	return &LoginResult{AccessToken: accessToken, ExpiresAt: accessClaims.ExpiresAt.Time, User: user}, nil
}

// oidcIdentity is what the platform consumes from the IdP.
type oidcIdentity struct {
	Username    string
	Email       string
	DisplayName string
	Groups      []string
	// LinkUsername is the value of the configured link claim: the local
	// account this person already has. Empty when the claim is not
	// configured, absent, or not a string.
	LinkUsername string
}

func (s *OIDCService) identityFromClaims(subject string, claims map[string]any) oidcIdentity {
	id := oidcIdentity{}
	if v, ok := claims[s.cfg.UsernameClaim].(string); ok && v != "" {
		id.Username = v
	} else if subject != "" {
		id.Username = subject
	}
	if v, ok := claims["email"].(string); ok {
		id.Email = v
	}
	if v, ok := claims["name"].(string); ok {
		id.DisplayName = cleanDisplayName(v)
	}
	// Group claims arrive as []any of strings (JSON array).
	if raw, ok := claims[s.cfg.GroupsClaim].([]any); ok {
		var ignored []string
		for _, g := range raw {
			name, ok := g.(string)
			switch {
			case !ok || name == "":
			case strings.Contains(name, ","):
				// Ignored rather than refused: a login never fails over a group.
				ignored = append(ignored, name)
			default:
				id.Groups = append(id.Groups, name)
			}
		}
		if len(ignored) > 0 {
			slog.Warn("ignoring identity provider groups: group names containing a comma are not supported",
				"username", id.Username, "groups", ignored)
		}
	}
	if s.cfg.LinkClaim != "" {
		id.LinkUsername, _ = claims[s.cfg.LinkClaim].(string)
	}
	return id
}

// syncUser provisions the account on first SSO login and refreshes the
// IdP-owned fields (groups, email, role when AdminGroups is configured) on
// every subsequent one.
func (s *OIDCService) syncUser(ctx context.Context, subject string, id oidcIdentity, clientIP string) (*model.User, error) {
	now := time.Now().UTC()
	role := auth.RoleUser
	if s.adminByGroups(id.Groups) {
		role = auth.RoleAdmin
	}

	user, err := s.resolveUser(ctx, subject, id, clientIP)
	if err != nil {
		return nil, err
	}
	if user == nil {
		user = &model.User{
			ID:       uuid.NewString(),
			Username: id.Username,
			Email:    id.Email,
			// No password hash: SSO-only account, local login refuses it.
			Role:          role,
			Active:        true,
			MaxWorkspaces: defaultMaxWorkspaces,
			Groups:        id.Groups,
			DisplayName:   id.DisplayName,
			OIDCSubject:   subject,
			CreatedAt:     now,
			UpdatedAt:     now,
			LastLoginAt:   &now,
		}
		if err := s.users.Create(ctx, user); err != nil {
			return nil, fmt.Errorf("provisioning SSO user %s: %w", id.Username, err)
		}
		detail := "username=" + user.Username
		if id.LinkUsername != "" {
			// Reaching here with a link value means it named no account
			// (linkLocalAccount). Kept on the record: a mistyped value
			// just cost this person their existing account, and once the
			// subject is bound the claim is never read again.
			detail += fmt.Sprintf(" link claim %s=%q matched no account", s.cfg.LinkClaim, id.LinkUsername)
		}
		s.audit.Record(ctx, Actor{ID: user.ID, Username: user.Username, ClientIP: clientIP},
			"user.provisioned_oidc", "user", user.ID, detail)
	} else {
		if !user.Active {
			s.audit.Record(ctx, Actor{Username: id.Username, ClientIP: clientIP}, "user.login_failed", "user", user.ID, "provider=oidc inactive")
			return nil, apierror.Unauthorized("account is deactivated")
		}
		if len(s.cfg.AdminGroups) > 0 && user.Role != role {
			if err := s.users.SetRole(ctx, user.ID, role); err != nil {
				return nil, fmt.Errorf("syncing role for SSO user %s: %w", id.Username, err)
			}
			s.audit.Record(ctx, Actor{ID: user.ID, Username: user.Username, ClientIP: clientIP},
				"user.role_synced_oidc", "user", user.ID, fmt.Sprintf("role=%s was=%s", role, user.Role))
			user.Role = role
		}
		// IdP-owned fields: the mirror refreshes at every login, through
		// a write that touches nothing else (see SyncOIDCLogin). The
		// copy returned to the caller follows the same rules.
		if err := s.users.SyncOIDCLogin(ctx, user.ID, repository.OIDCLoginSync{
			Email: id.Email, DisplayName: id.DisplayName, Groups: id.Groups, At: now,
		}); err != nil {
			return nil, fmt.Errorf("recording SSO login for %s: %w", id.Username, err)
		}
		user.Groups = id.Groups
		if id.Email != "" {
			user.Email = id.Email
		}
		if user.DisplayName == "" {
			user.DisplayName = id.DisplayName
		}
		user.UpdatedAt, user.LastLoginAt = now, &now
	}

	s.audit.Record(ctx, Actor{ID: user.ID, Username: user.Username, ClientIP: clientIP},
		"user.logged_in", "user", user.ID, "provider=oidc")
	return user, nil
}

// resolveUser maps the verified IdP identity to a platform account, or nil
// when a fresh one must be provisioned. The durable key is the OIDC
// subject — the username claim never selects an account: a collision with
// an existing username (local or bound to another subject) is treated as
// an attempted takeover — many IdPs let users pick their own username
// claim — and fails closed. A username that merely NORMALIZES onto an
// existing one fails closed too, for a different reason: both accounts
// would share a placement namespace (placementUsernameConflict).
//
// The one way an unknown subject reaches an existing account is the link
// claim (linkLocalAccount), consulted before any of the above and only
// here: a subject already bound never reads it.
func (s *OIDCService) resolveUser(ctx context.Context, subject string, id oidcIdentity, clientIP string) (*model.User, error) {
	user, err := s.users.FindByOIDCSubject(ctx, subject)
	if err == nil {
		return user, nil
	}
	if !errors.Is(err, repository.ErrUserNotFound) {
		return nil, fmt.Errorf("looking up SSO subject: %w", err)
	}

	if id.LinkUsername != "" {
		if user, err := s.linkLocalAccount(ctx, subject, id, clientIP); user != nil || err != nil {
			return user, err
		}
	}

	user, err = s.users.FindByUsername(ctx, id.Username)
	if errors.Is(err, repository.ErrUserNotFound) {
		// No account owns this exact username, but one may still own the
		// DNS-1123 label it projects onto — the placement namespace both
		// would land in. Provisioning here would silently merge two
		// accounts into one namespace, quota included.
		conflict, cerr := placementUsernameConflict(ctx, s.users, id.Username)
		if cerr != nil {
			return nil, cerr
		}
		if conflict != nil {
			// The detail goes to the audit trail and the logs, never to
			// the login page: the caller is unauthenticated, and the
			// message would disclose another account's username.
			s.audit.Record(ctx, Actor{Username: id.Username, ClientIP: clientIP}, "user.sso_placement_conflict",
				"user", "", fmt.Sprintf("username %q resolves to the personal namespace %q, already used by account %q",
					id.Username, conflict.Namespace, conflict.Username))
			return nil, errSSOLoginRefused()
		}
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("looking up SSO user %s: %w", id.Username, err)
	}

	s.audit.Record(ctx, Actor{Username: id.Username, ClientIP: clientIP}, "user.sso_link_conflict",
		"user", user.ID, "username claim collides with an existing account")
	return nil, errSSOLoginRefused()
}

// errSSOLoginRefused is the single answer to every refused account
// resolution. The reason goes to the audit trail, never to the login page:
// the caller is unauthenticated, and it would disclose another account.
func errSSOLoginRefused() error {
	return apierror.Unauthorized("SSO login failed for this account — contact an administrator")
}

// linkLocalAccount binds an unknown subject to the local account its link
// claim names, so a person who had an account before SSO arrived keeps it
// (same id: workspaces, volumes and namespace follow). Returns nil, nil
// when the claim names no account, leaving the login to ordinary
// provisioning.
//
// Unlike the username claim, this one is trusted to select an account:
// the operator opted in and vouches that only the IdP administrator can
// set it. It still never takes an account away from a subject, and never
// revives a deactivated one — both fail closed rather than fall through,
// since provisioning a second account for a person the IdP says already
// has one would hide the problem.
func (s *OIDCService) linkLocalAccount(ctx context.Context, subject string, id oidcIdentity, clientIP string) (*model.User, error) {
	target, err := s.users.FindByUsername(ctx, id.LinkUsername)
	if errors.Is(err, repository.ErrUserNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("looking up link target %s: %w", id.LinkUsername, err)
	}

	// The write is the judge, not the copy read above: its conditions
	// hold against a concurrent link or deactivation.
	err = s.users.LinkOIDCSubject(ctx, target.ID, subject)
	if errors.Is(err, repository.ErrNotLinkable) || errors.Is(err, repository.ErrDuplicate) {
		// The same person signing in twice at once (two tabs) loses this
		// write to themselves: the subject now sits on the very account
		// asked for, which is a login and not a conflict.
		if bound, ferr := s.users.FindByOIDCSubject(ctx, subject); ferr == nil && bound.ID == target.ID {
			return bound, nil
		}
		reason := "the account or the subject was linked during this login"
		switch {
		case target.OIDCSubject != "":
			reason = "the account is already linked to another SSO subject"
		case !target.Active:
			reason = "the account is deactivated"
		}
		s.audit.Record(ctx, Actor{Username: id.Username, ClientIP: clientIP}, "user.sso_link_conflict",
			"user", target.ID, fmt.Sprintf("link claim %q names account %q: %s", s.cfg.LinkClaim, target.Username, reason))
		return nil, errSSOLoginRefused()
	}
	if err != nil {
		return nil, fmt.Errorf("linking SSO subject to %s: %w", target.Username, err)
	}
	target.OIDCSubject = subject
	s.audit.Record(ctx, Actor{ID: target.ID, Username: target.Username, ClientIP: clientIP}, "user.sso_linked",
		"user", target.ID, fmt.Sprintf("claim=%s subject=%s idp_username=%s", s.cfg.LinkClaim, subject, id.Username))
	return target, nil
}

func (s *OIDCService) adminByGroups(groups []string) bool {
	for _, g := range s.cfg.AdminGroups {
		if slices.Contains(groups, g) {
			return true
		}
	}
	return false
}
