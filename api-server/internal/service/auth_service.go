package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/shared/auth"
)

// AuthService implements local username/password authentication and access
// token issuance. OIDC providers plug in beside it later.
type AuthService struct {
	users  repository.UserRepository
	signer *auth.Signer
	audit  *AuditService

	issuer         string
	accessTokenTTL time.Duration
	streamTokenTTL time.Duration
}

func NewAuthService(users repository.UserRepository, signer *auth.Signer, audit *AuditService, issuer string, accessTokenTTL, streamTokenTTL time.Duration) *AuthService {
	return &AuthService{users: users, signer: signer, audit: audit, issuer: issuer, accessTokenTTL: accessTokenTTL, streamTokenTTL: streamTokenTTL}
}

// LoginResult is returned to the frontend after a successful login.
type LoginResult struct {
	AccessToken string      `json:"accessToken"`
	ExpiresAt   time.Time   `json:"expiresAt"`
	User        *model.User `json:"user"`
}

// dummyHash equalizes the unknown-username path with the real
// verification cost: without it, a caller can enumerate accounts by
// timing (not-found returned instantly vs ~50ms of argon2id). Computed
// once at startup with the live parameters; it never matches anything.
var dummyHash = func() string {
	h, err := HashPassword("waas-timing-equalizer")
	if err != nil {
		panic(fmt.Sprintf("computing timing-equalizer hash: %v", err))
	}
	return h
}()

// Login verifies credentials and issues an access token.
func (s *AuthService) Login(ctx context.Context, username, password, clientIP string) (*LoginResult, error) {
	// A name no database column can hold names no account.
	var user *model.User
	err := error(repository.ErrUserNotFound)
	if utf8.ValidString(username) && !strings.ContainsRune(username, 0) {
		user, err = s.users.FindByUsername(ctx, username)
	}
	if err != nil {
		if errors.Is(err, repository.ErrUserNotFound) {
			// Burn the same argon2id cost as an existing account and
			// leave the same audit trail as the other failure paths
			// (no user ID to record for a nonexistent account).
			_, _ = VerifyPassword(password, dummyHash)
			s.audit.Record(ctx, Actor{Username: username, ClientIP: clientIP}, "user.login_failed", "user", "", "unknown username")
			return nil, apierror.Unauthorized("invalid credentials")
		}
		return nil, fmt.Errorf("looking up user %s: %w", username, err)
	}
	if user.PasswordHash == "" {
		// SSO-provisioned account: it has no local credential and must
		// not reveal that fact to a password-guessing caller.
		s.audit.Record(ctx, Actor{Username: username, ClientIP: clientIP}, "user.login_failed", "user", user.ID, "sso-only account")
		return nil, apierror.Unauthorized("invalid credentials")
	}
	ok, err := VerifyPassword(password, user.PasswordHash)
	if err != nil {
		return nil, fmt.Errorf("verifying password for %s: %w", username, err)
	}
	if !ok || !user.Active {
		s.audit.Record(ctx, Actor{Username: username, ClientIP: clientIP}, "user.login_failed", "user", user.ID, "")
		return nil, apierror.Unauthorized("invalid credentials")
	}

	claims := auth.NewAccessClaims(s.issuer, user.ID, user.Role, s.accessTokenTTL)
	token, err := s.signer.Sign(claims)
	if err != nil {
		return nil, fmt.Errorf("issuing access token for %s: %w", username, err)
	}

	now := time.Now().UTC()
	user.LastLoginAt = &now
	user.UpdatedAt = now
	// Targeted write, never the full row: this copy of the row predates
	// the ~50-100ms of argon2id above, and writing it back whole would
	// silently undo an admin change — a deactivation or demotion — that
	// landed in between.
	if err := s.users.RecordLogin(ctx, user.ID, now); err != nil {
		return nil, fmt.Errorf("recording last login for %s: %w", username, err)
	}
	s.audit.Record(ctx, Actor{ID: user.ID, Username: user.Username, ClientIP: clientIP}, "user.logged_in", "user", user.ID, "")

	return &LoginResult{
		AccessToken: token,
		ExpiresAt:   claims.ExpiresAt.Time,
		User:        user,
	}, nil
}

// Logout revokes every outstanding token of the calling user by stamping
// tokens_valid_after to now. Global by design: one logout ends the
// account's sessions on every device — the safe default for a security
// control (per-device revocation would need per-session state, a jti
// denylist this deliberately avoids). Idempotent: logging out an account
// that no longer exists is a no-op, never an error. The bound is NEVER
// written at login — the token minted there would be issued in the same
// second and die on the iat comparison (see middleware).
func (s *AuthService) Logout(ctx context.Context, actor Actor) error {
	if err := s.users.SetTokensValidAfter(ctx, actor.ID, time.Now().UTC()); err != nil {
		if errors.Is(err, repository.ErrUserNotFound) {
			return nil
		}
		return fmt.Errorf("revoking tokens for %s: %w", actor.ID, err)
	}
	s.audit.Record(ctx, actor, "user.logged_out", "user", actor.ID, "all sessions revoked")
	return nil
}

// StreamTokenResult is returned after minting an SSE stream token.
type StreamTokenResult struct {
	StreamToken string    `json:"streamToken"`
	ExpiresAt   time.Time `json:"expiresAt"`
}

// StreamToken mints the short-lived waas-stream token the SSE client passes
// as a query parameter. The user is re-read from the database so a disabled
// account or a changed role is picked up at mint time instead of being
// copied from the presented bearer's claims.
func (s *AuthService) StreamToken(ctx context.Context, userID string) (*StreamTokenResult, error) {
	user, err := s.users.FindByID(ctx, userID)
	if err != nil {
		if errors.Is(err, repository.ErrUserNotFound) {
			return nil, apierror.Unauthorized("account no longer exists")
		}
		return nil, fmt.Errorf("looking up user %s: %w", userID, err)
	}
	if !user.Active {
		return nil, apierror.Unauthorized("account is disabled")
	}
	claims := auth.NewStreamClaims(s.issuer, user.ID, user.Role, s.streamTokenTTL)
	token, err := s.signer.Sign(claims)
	if err != nil {
		return nil, fmt.Errorf("issuing stream token for %s: %w", userID, err)
	}
	return &StreamTokenResult{StreamToken: token, ExpiresAt: claims.ExpiresAt.Time}, nil
}

// Me returns the authenticated user's profile.
func (s *AuthService) Me(ctx context.Context, userID string) (*model.User, error) {
	user, err := s.users.FindByID(ctx, userID)
	if errors.Is(err, repository.ErrUserNotFound) {
		return nil, apierror.Unauthorized("account no longer exists")
	}
	return user, err
}
