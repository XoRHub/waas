// Package repository defines the persistence interfaces and their SQL
// implementations. Services depend on the interfaces only.
package repository

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/shared/auth"
)

var (
	ErrUserNotFound            = errors.New("user not found")
	ErrSessionNotFound         = errors.New("session not found")
	ErrRemoteWorkspaceNotFound = errors.New("remote workspace not found")
	ErrDuplicate               = errors.New("duplicate record")
	// ErrNotLinkable: the account cannot take an SSO subject — it already
	// has one, is deactivated, or is gone.
	ErrNotLinkable = errors.New("account not linkable")
	// ErrLastAdmin: the write would have left no active administrator.
	ErrLastAdmin = errors.New("last active administrator")
)

// UserDeletion reports what UserRepository.Delete removed with the account.
type UserDeletion struct {
	Username string
	Sessions int
	// RemoteSecrets names the credential Secret of each remote workspace
	// removed, as read by the deleting transaction itself.
	RemoteSecrets []string
}

// OIDCLoginSync is what one SSO login writes to an existing account.
type OIDCLoginSync struct {
	// Email and DisplayName are optional claims: empty keeps what is
	// stored. DisplayName only ever fills an empty one.
	Email, DisplayName string
	// Groups replaces the mirror wholesale, empty included.
	Groups []string
	At     time.Time
}

// UserRepository persists platform accounts.
type UserRepository interface {
	Create(ctx context.Context, user *model.User) error
	FindByID(ctx context.Context, id string) (*model.User, error)
	FindByUsername(ctx context.Context, username string) (*model.User, error)
	FindByOIDCSubject(ctx context.Context, subject string) (*model.User, error)
	// ListUsernames returns every account's username, unpaginated: the
	// callers compare DNS-1123 projections, which SQL cannot express.
	ListUsernames(ctx context.Context) ([]string, error)
	List(ctx context.Context, page, pageSize int) ([]model.User, int, error)
	// Update rewrites the row EXCEPT tokens_valid_after, role and active:
	// those are revocation substrate, written only through the targeted
	// setters below so a read-modify-write can never carry a stale copy
	// over a concurrent revocation, demotion or deactivation (rationale
	// on SQLUserRepository.Update). It leaves oidc_subject alone too:
	// Create and LinkOIDCSubject are that column's only writers.
	Update(ctx context.Context, user *model.User) error
	// LinkOIDCSubject binds an active account that has no SSO subject to
	// one, and never replaces a subject: ErrNotLinkable when the account
	// has one already, is deactivated or does not exist, ErrDuplicate
	// when the subject is bound to another account.
	LinkOIDCSubject(ctx context.Context, id, subject string) error
	// RecordLogin stamps last_login_at/updated_at in one targeted write —
	// the login paths' only row write, since their copy of the row
	// predates password verification.
	RecordLogin(ctx context.Context, id string, at time.Time) error
	// SyncOIDCLogin is the SSO login's only row write on an existing
	// account: the IdP-owned columns and the login stamp, nothing else,
	// for the reason RecordLogin gives.
	SyncOIDCLogin(ctx context.Context, id string, sync OIDCLoginSync) error
	SetRole(ctx context.Context, id string, role auth.Role) error
	SetActive(ctx context.Context, id string, active bool) error
	// SetRoleUnlessLastAdmin and SetActiveUnlessLastAdmin are the admin
	// API's writers: they refuse (ErrLastAdmin) when the change would
	// leave the platform with no active administrator, judged inside the
	// transaction that performs it. The unguarded setters above stay for
	// the OIDC role sync, where the IdP owns the role.
	SetRoleUnlessLastAdmin(ctx context.Context, id string, role auth.Role) error
	SetActiveUnlessLastAdmin(ctx context.Context, id string, active bool) error
	SetTokensValidAfter(ctx context.Context, id string, at time.Time) error
	// Delete removes the account with its sessions and remote workspace
	// rows, in one transaction and under the same floor (ErrLastAdmin).
	// The remote workspaces' credential Secrets are the caller's to remove.
	Delete(ctx context.Context, id string) (UserDeletion, error)
	Count(ctx context.Context) (int, error)
	// CountActiveAdmins counts the accounts that can still administer the
	// platform — deactivated ones excluded, they cannot sign in.
	CountActiveAdmins(ctx context.Context) (int, error)
}

// SessionRepository persists desktop connection sessions.
type SessionRepository interface {
	Create(ctx context.Context, session *model.Session) error
	FindByID(ctx context.Context, id string) (*model.Session, error)
	End(ctx context.Context, id string, at time.Time) error
	// Touch stamps an open session's last heartbeat (no-op once ended):
	// the session sweeper ends it when the stamp goes stale.
	Touch(ctx context.Context, id string, at time.Time) error
	// EndIfStale ends an open session at endedAt only if its last heartbeat
	// is older than cutoff, reporting whether it did: a heartbeat landing
	// after the caller read the row keeps the session open.
	EndIfStale(ctx context.Context, id string, cutoff, endedAt time.Time) (bool, error)
	// EndAllForWorkspace closes every still-open session of one workspace
	// (or remote workspace) and returns how many it closed. Called when
	// the target is deleted: an open session row without a target would
	// stay "active" forever and pollute the activity aggregates.
	EndAllForWorkspace(ctx context.Context, workspaceID string, at time.Time) (int, error)
	// ListOpen returns every session without an end timestamp — the
	// session sweeper's orphan-detection input.
	ListOpen(ctx context.Context) ([]model.Session, error)
	List(ctx context.Context, page, pageSize int) ([]model.Session, int, error)
	// Activity summarizes desktop usage per workspace for the idle
	// sweeper: last observed activity and whether a session is open now.
	Activity(ctx context.Context) (map[string]WorkspaceActivity, error)
}

// WorkspaceActivity is one workspace's session summary.
type WorkspaceActivity struct {
	LastActivity time.Time
	ActiveNow    bool
}

// RemoteWorkspaceRepository persists user-registered external machines.
// Credentials are NOT part of this contract — they live in Kubernetes
// Secrets handled by the service layer.
type RemoteWorkspaceRepository interface {
	Create(ctx context.Context, rw *model.RemoteWorkspace) error
	FindByID(ctx context.Context, id string) (*model.RemoteWorkspace, error)
	ListByOwner(ctx context.Context, ownerID string) ([]model.RemoteWorkspace, error)
	// ListAll returns every remote workspace (admin fleet view). Metadata
	// only — credentials never leave their Secret.
	ListAll(ctx context.Context) ([]model.RemoteWorkspace, error)
	Update(ctx context.Context, rw *model.RemoteWorkspace) error
	Delete(ctx context.Context, id string) error
}

// AuditFilter narrows an audit listing. Zero values mean "no filter":
// Actor matches the username as a substring, ActorID the account exactly
// (a username is a substring of another's), Action as a prefix (actions
// are namespaced, e.g. "workspace."), From/To bound occurred_at.
type AuditFilter struct {
	Actor   string
	ActorID string
	Action  string
	From    time.Time
	To      time.Time
}

// AuditRepository is append-only: it deliberately exposes no update or
// delete operation, matching the audit_logs table contract.
type AuditRepository interface {
	Insert(ctx context.Context, entry *model.AuditLog) error
	List(ctx context.Context, filter AuditFilter, page, pageSize int) ([]model.AuditLog, int, error)
}

// CatalogRepository persists the images discovered by CatalogSyncWorker
// out of each registry-mode WorkspaceImage's published manifest —
// display metadata only (os/app/version/icon), never read by
// enforcement.
type CatalogRepository interface {
	// ReplaceEntries atomically replaces every row of
	// workspaceImageName with entries — one registry's sync is one
	// all-or-nothing swap, never a mix of old and new. Must not be
	// called with entries built from a failed fetch/parse: the caller
	// (CatalogSyncWorker) leaves the table untouched on failure so a
	// stale-but-served row survives a transient sync error.
	ReplaceEntries(ctx context.Context, workspaceImageName string, entries []CatalogEntry) error
	// ListEntries returns the discovered images of one WorkspaceImage,
	// for the admin/catalog API projections.
	ListEntries(ctx context.Context, workspaceImageName string) ([]CatalogEntry, error)
}

// CatalogEntry is one discovered image, mirroring the catalog.yaml wire
// format (shared/catalog.Entry) plus the sync timestamp.
type CatalogEntry struct {
	Image       string
	OS          string
	App         string
	Version     string
	Icon        string
	DisplayName string
	// Description mirrors shared/catalog.Entry's Description: the full
	// per-image description, a template-form prefill hint only. Empty =
	// unknown (manifest without the field).
	Description string
	// Profile and Recommended mirror shared/catalog.Entry's
	// Profile/Recommended: display/prefill hints only, opaque to this
	// layer. Recommended is stored as the raw JSON produced by the
	// worker from shared/catalog.Recommendation — this repository
	// never parses it, so it isn't coupled to the wire-format's or the
	// API model's compatibility cadence.
	Profile     string
	Recommended json.RawMessage
	// KasmVNC mirrors shared/catalog.Entry's KasmVNC the same opaque
	// way as Recommended: the raw JSON of the image's KasmVNC
	// version/defaults, a template-form hint only. Nil = unknown.
	KasmVNC json.RawMessage
	// Architectures the image is published for (amd64/arm64), per
	// image — a template-form prefill hint, never enforcement. Nil =
	// unknown (manifest without the field).
	Architectures []string
	// Channel, WaasRange, Deprecated, ReleasedAt and DefaultImage
	// describe one version of a catalog entry publishing `versions`
	// (shared/catalog.Version): one row per version. Display hints
	// only, never enforcement. WaasRange is the raw, unparsed `waas`
	// constraint string. DefaultImage is the group identity: the
	// entry's default image on every row of that entry, empty for an
	// entry without `versions` (never grouped by the UI).
	Channel      string
	WaasRange    string
	Deprecated   bool
	ReleasedAt   string
	DefaultImage string
	SyncedAt     time.Time
}

// ErrBrandingImageNotFound: the slot holds no uploaded image.
var ErrBrandingImageNotFound = errors.New("branding image not found")

// BrandingRepository persists the instance appearance: one settings
// document and the uploaded images, one per slot. It stores what it is
// given: validating both is the service's job.
type BrandingRepository interface {
	// Settings returns the stored JSON document, nil when none was saved.
	Settings(ctx context.Context) ([]byte, error)
	SaveSettings(ctx context.Context, settings []byte, at time.Time) error
	// ImageETags maps each slot holding an image to its ETag, without
	// loading the images.
	ImageETags(ctx context.Context) (map[string]string, error)
	Image(ctx context.Context, slot string) (*BrandingImage, error)
	// SaveImage replaces the slot's image.
	SaveImage(ctx context.Context, img *BrandingImage, at time.Time) error
	DeleteImage(ctx context.Context, slot string) error
}

// BrandingImage is one uploaded image.
type BrandingImage struct {
	Slot        string
	ContentType string
	Data        []byte
	ETag        string
}
