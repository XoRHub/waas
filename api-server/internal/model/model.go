// Package model holds the platform's persisted and API-facing entities.
package model

import (
	"encoding/json"
	"time"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// UserPreferences is the user-owned UI settings blob (JSON column).
type UserPreferences struct {
	// OpenWorkspaceInNewTab: nil means "never asked" — the portal shows
	// the choice dialog on first open and persists the answer.
	OpenWorkspaceInNewTab *bool `json:"openWorkspaceInNewTab,omitempty"`
	// Language is the preferred UI locale (e.g. "en", "fr").
	Language string `json:"language,omitempty"`
	// Theme is "light" or "dark"; empty follows the system preference.
	Theme string `json:"theme,omitempty"`
	// WorkspaceFolders maps workspace ID → folder name, the user's own
	// portal grouping ("infra", "dev", ...). Purely presentational.
	WorkspaceFolders map[string]string `json:"workspaceFolders,omitempty"`
	// WorkspaceSettings stores per-workspace connection choices; the
	// server judges them at connect time and ignores what no longer fits.
	WorkspaceSettings map[string]WorkspaceConnectionPrefs `json:"workspaceSettings,omitempty"`
	// KeyRemap maps a source keysym to the keysym sent instead, both as
	// lowercase hex ("0xffeb"); applied client-side to guac sessions.
	KeyRemap map[string]string `json:"keyRemap,omitempty"`
	// PortalView is "cards" or "list"; empty is the portal's default.
	PortalView string `json:"portalView,omitempty"`
	// AdminTemplatesView is "cards" or "list", for the admin templates page
	// only; empty is the portal's default.
	AdminTemplatesView string `json:"adminTemplatesView,omitempty"`
	// SessionMenuSide is "right" or "top"; empty is the portal's default.
	SessionMenuSide string `json:"sessionMenuSide,omitempty"`
}

// WorkspaceConnectionPrefs is the user's saved connection tuning for one
// workspace: preferred protocol and guacd parameter overrides.
type WorkspaceConnectionPrefs struct {
	Protocol string `json:"protocol,omitempty"`
	// Params are the overrides of the CHOSEN protocol — what the
	// connect call sends.
	Params map[string]string `json:"params,omitempty"`
	// ParamsByProtocol keeps the overrides per protocol, so the settings
	// tabs round-trip values for protocols other than the chosen one
	// (quick-switching restores them). Without this field here, the
	// PATCH /me unmarshal silently dropped what the frontend saved.
	ParamsByProtocol map[string]map[string]string `json:"paramsByProtocol,omitempty"`
}

// User is a platform account (local auth).
type User struct {
	ID            string     `json:"id"`
	Username      string     `json:"username"`
	DisplayName   string     `json:"displayName,omitempty"`
	Email         string     `json:"email,omitempty"`
	PasswordHash  string     `json:"-"`
	Role          auth.Role  `json:"role"`
	Active        bool       `json:"active"`
	MaxWorkspaces int        `json:"maxWorkspaces"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
	LastLoginAt   *time.Time `json:"lastLoginAt,omitempty"`
	// TokensValidAfter, when set, is the lower bound on the issue time
	// (JWT "iat") of acceptable access/stream tokens: the auth middleware
	// rejects any token issued before it. Stamped to "now" on logout,
	// deactivation, role change and password change (session revocation).
	// nil = no bound. Never serialized.
	TokensValidAfter *time.Time `json:"-"`
	// Groups mirrors the IdP OIDC groups claim: admin-editable
	// until SSO login refreshes it automatically. Drives WorkspacePolicy
	// and WorkspaceImage group matching.
	Groups []string `json:"groups,omitempty"`
	// Preferences is self-service UI state, editable via PATCH /me.
	Preferences UserPreferences `json:"preferences"`
	// OIDCSubject is the IdP's stable "sub" claim, pinned at the first
	// SSO login. It is the durable SSO identity — username is only a
	// display/provisioning hint. Empty = local-only account.
	OIDCSubject string `json:"-"`
	// SSO reports whether the account is IdP-owned (OIDC-provisioned, or
	// a local account linked to its subject afterwards).
	// Output-only: derived from OIDCSubject at serialization time,
	// ignored on input and never persisted.
	SSO bool `json:"sso"`
	// HasPassword reports whether the account holds a local password: a
	// local account, linked to SSO or not. An account provisioned by SSO
	// has none. Output-only, derived like SSO.
	HasPassword bool `json:"hasPassword"`
}

// MarshalJSON derives SSO and HasPassword so every endpoint returning a User carries it,
// however the struct was populated.
func (u User) MarshalJSON() ([]byte, error) {
	type alias User // sheds the method, avoids recursion
	a := alias(u)
	a.SSO = u.OIDCSubject != ""
	a.HasPassword = u.PasswordHash != ""
	return json.Marshal(a)
}

// SessionKind says what a session's WorkspaceID points at.
const (
	SessionKindWorkspace = "workspace" // provisioned Workspace CR (UID)
	SessionKindRemote    = "remote"    // RemoteWorkspace row (ID)
)

// Session records one desktop connection through the proxy.
type Session struct {
	ID            string     `json:"id"`
	UserID        string     `json:"userId"`
	WorkspaceID   string     `json:"workspaceId"`
	WorkspaceName string     `json:"workspaceName"`
	Protocol      string     `json:"protocol"`
	ClientIP      string     `json:"clientIp,omitempty"`
	StartedAt     time.Time  `json:"startedAt"`
	EndedAt       *time.Time `json:"endedAt,omitempty"`
	// Params are the user's connect-time guacd parameter overrides,
	// already validated against the template's userParams allow-list.
	Params map[string]string `json:"params,omitempty"`
	// Kind distinguishes provisioned-workspace sessions from remote-
	// workspace sessions (empty = workspace, for pre-migration rows).
	Kind string `json:"kind,omitempty"`
	// LastSeenAt is wwt's last heartbeat for a live kasmvnc stream (nil:
	// never heartbeated). Internal: only the session sweeper reads it.
	LastSeenAt *time.Time `json:"-"`
}

// RemoteWorkspace is a user-registered machine OUTSIDE the cluster,
// reachable through guacd. It shares nothing with provisioned
// workspaces: no template, no operator lifecycle, no compute. The
// credentials live in the Kubernetes Secret named SecretName (one per
// row), never in the database or this struct.
// RemoteProtocol is one endpoint a remote machine serves — the same
// shape the frontend already consumes for provisioned workspaces
// (name/port/default), so cards, forms and the protocol switch treat
// both kinds identically.
type RemoteProtocol struct {
	Name string `json:"name"`
	Port int32  `json:"port"`
	// Default marks the protocol used when the user picks none.
	Default bool `json:"default,omitempty"`
	// Params are guacd parameters for THIS protocol (registry-gated).
	Params map[string]string `json:"params,omitempty"`
	// Files opts the endpoint in to guacd's SFTP file transfer (protocols
	// whose registry entry has RemoteSFTP). Off by default; the connecting
	// user's fileTransfer grant still decides each direction.
	Files bool `json:"files,omitempty"`
	// SFTP is where that SFTP connects on a protocol whose own login is
	// not SSH's (registry RemoteSFTPLogin: vnc); nil elsewhere. Its
	// credentials are in the Secret, under the sftp-* keys.
	SFTP *RemoteSFTP `json:"sftp,omitempty"`
}

// RemoteSFTP is the SSH server of an endpoint's SFTP, on the machine's
// own hostname.
type RemoteSFTP struct {
	// Port of the SSH server; 0 is 22.
	Port int32 `json:"port,omitempty"`
	// HostKey is the server's known-hosts entry; empty leaves its
	// identity unverified.
	HostKey string `json:"hostKey,omitempty"`
}

type RemoteWorkspace struct {
	ID       string `json:"id"`
	OwnerID  string `json:"ownerId"`
	Name     string `json:"name"`
	Hostname string `json:"hostname"`
	// Port/Protocol/Params mirror the DEFAULT entry of Protocols — kept
	// for API and storage compatibility with single-protocol clients.
	Port     int32  `json:"port"`
	Protocol string `json:"protocol"`
	// Protocols are every endpoint the machine serves. Empty on legacy
	// rows: EffectiveProtocols synthesizes the single legacy entry.
	Protocols []RemoteProtocol `json:"protocols,omitempty"`
	// MACAddress enables Wake-on-LAN when set (canonical lower-case,
	// colon-separated). Empty = no WoL.
	MACAddress string `json:"macAddress,omitempty"`
	// Params are guacd connection parameters, validated against the
	// platform registry (non-platform tiers only).
	Params map[string]string `json:"params,omitempty"`
	// SecretName is internal plumbing — never serialized.
	SecretName string `json:"-"`
	// CredentialKeys lists which credential fields are stored
	// (username/password/private-key/passphrase, and the same under
	// sftp- for the SSH login of an endpoint's SFTP), so the UI can display
	// "credentials stored" without any Secret access.
	CredentialKeys []string  `json:"credentialKeys,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

// EffectiveProtocols returns the declared endpoints, or the single
// legacy entry for rows created before multi-protocol support.
func (rw *RemoteWorkspace) EffectiveProtocols() []RemoteProtocol {
	if len(rw.Protocols) > 0 {
		return rw.Protocols
	}
	return []RemoteProtocol{{Name: rw.Protocol, Port: rw.Port, Default: true, Params: rw.Params}}
}

// DefaultProtocol returns the endpoint used when the user picks none.
func (rw *RemoteWorkspace) DefaultProtocol() RemoteProtocol {
	protos := rw.EffectiveProtocols()
	for _, p := range protos {
		if p.Default {
			return p
		}
	}
	return protos[0]
}

// ProtocolNamed returns the endpoint with the given name, or nil.
func (rw *RemoteWorkspace) ProtocolNamed(name string) *RemoteProtocol {
	protos := rw.EffectiveProtocols()
	for i := range protos {
		if protos[i].Name == name {
			return &protos[i]
		}
	}
	return nil
}

// AuditLog is one append-only audit trail entry.
type AuditLog struct {
	ID            string    `json:"id"`
	OccurredAt    time.Time `json:"occurredAt"`
	ActorID       string    `json:"actorId,omitempty"`
	ActorUsername string    `json:"actorUsername,omitempty"`
	Action        string    `json:"action"`
	ResourceType  string    `json:"resourceType"`
	ResourceID    string    `json:"resourceId,omitempty"`
	Detail        string    `json:"detail,omitempty"`
	ClientIP      string    `json:"clientIp,omitempty"`
}

// Workspace is the API projection of a Workspace CR.
type Workspace struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"displayName,omitempty"`
	TemplateRef string `json:"templateRef"`
	OwnerID     string `json:"ownerId"`
	// OwnerUsername is resolved for admin listings only (the fleet view
	// groups by owner); best-effort — empty when the owner is gone.
	OwnerUsername string `json:"ownerUsername,omitempty"`
	// OwnerDisplayName follows OwnerUsername; empty too when unset.
	OwnerDisplayName string    `json:"ownerDisplayName,omitempty"`
	Phase            string    `json:"phase"`
	OS               string    `json:"os,omitempty"`
	Protocol         string    `json:"protocol,omitempty"`
	Paused           bool      `json:"paused"`
	Message          string    `json:"message,omitempty"`
	CreatedAt        time.Time `json:"createdAt"`
	// Namespace is where the workloads run (empty = platform namespace)
	// and WorkloadName the frozen Deployment/Service name — display-only.
	Namespace    string `json:"namespace,omitempty"`
	WorkloadName string `json:"workloadName,omitempty"`
	// Protocols the workspace serves, with the user-tunable guacd
	// parameter names per protocol (resolved from the template).
	Protocols []WorkspaceProtocol `json:"protocols,omitempty"`
	// Schedule is the effective uptime/downtime schedule (override or
	// template), so the UI can show and edit it.
	Schedule *waasv1alpha2.WorkspaceSchedule `json:"schedule,omitempty"`
	// NextTransition is the next planned lifecycle change (from status).
	NextTransition *ScheduledTransition `json:"nextTransition,omitempty"`
	// TemplateDrifted: the template changed since this workspace's
	// workload was built; the new shape applies at the next resume
	// (docs/adr/0001) — the card shows a "will restart with updates"
	// notice.
	TemplateDrifted bool `json:"templateDrifted,omitempty"`
	// ProtocolSettingsIgnored: some of the owner's own protocol settings
	// (runtime.protocolSettings) are left out of the desktop: their right
	// was withdrawn, the template no longer opens them, or a value is out
	// of its bounds. The card says so.
	ProtocolSettingsIgnored bool `json:"protocolSettingsIgnored,omitempty"`
	// SettableProtocolSettings names the settings the workspace's owner
	// may add or change in runtime.protocolSettings today: their right,
	// the policy and the template's userParams, under the role the
	// workspace carries unless that is an admin role its owner lost. A
	// stored name outside this list gets the whole map refused, the kept
	// ones excepted.
	SettableProtocolSettings []string `json:"settableProtocolSettings,omitempty"`
	// KeptProtocolSettings names the stored settings an admin set and the
	// owner, no longer one, may not change: still applied, and accepted
	// back unchanged or removed.
	KeptProtocolSettings []string `json:"keptProtocolSettings,omitempty"`
	// HomeDeletionPending: the home volume is permanently deleted at the
	// workspace's next restart (its template no longer keeps one).
	HomeDeletionPending bool `json:"homeDeletionPending,omitempty"`
	// HomeVolume describes the user-state volume, for the deletion
	// dialog ("volume X (10Gi) will be deleted — keep it?").
	HomeVolume *HomeVolumeInfo `json:"homeVolume,omitempty"`
	// Runtime is the workspace's CURRENT admitted deviations (env,
	// placement, sizing) — what the runtime settings tab edits through
	// PATCH /workspaces/{id}/overrides.
	Runtime *WorkspaceRuntime `json:"runtime,omitempty"`
}

// WorkspaceRuntime mirrors the workspace's runtime-reconfigurable
// overrides. PATCH /workspaces/{id}/overrides replaces each PROVIDED
// field wholesale; the change reaches the live desktop at the next
// scale-up boundary or on manual reload (docs/adr/0001).
type WorkspaceRuntime struct {
	Env          []corev1.EnvVar     `json:"env,omitempty"`
	NodeSelector map[string]string   `json:"nodeSelector,omitempty"`
	Tolerations  []corev1.Toleration `json:"tolerations,omitempty"`
	// Resources is the user-chosen sizing ({"cpu","memory"} quantities),
	// empty when the template sizing applies.
	Resources map[string]string `json:"resources,omitempty"`
	// Labels/Annotations are the workload-metadata OVERRIDE as stored —
	// not the merged result (the operator merges them under the
	// template's workload metadata, platform keys winning).
	Labels      map[string]string `json:"labels,omitempty"`
	Annotations map[string]string `json:"annotations,omitempty"`
	// Schedule is the schedule OVERRIDE, nil when the template's applies
	// (the workspace-level Schedule field carries the effective one).
	Schedule *waasv1alpha2.WorkspaceSchedule `json:"schedule,omitempty"`
	// ProtocolSettings are the user's values as stored, for the settings
	// the template opens to its users; one it no longer opens is still
	// listed, and ignored by the operator.
	ProtocolSettings map[string]string `json:"protocolSettings,omitempty"`
}

// HomeVolumeInfo is the display projection of a workspace's home volume.
type HomeVolumeInfo struct {
	Name string `json:"name"`
	Size string `json:"size,omitempty"`
	// TemplateSize is set by the admin fleet listing only, when the volume
	// is larger than its template's home size; Size is then the volume's.
	// Without it, Size is the size the template declares (empty when it
	// declares none), not read from the volume.
	TemplateSize string `json:"templateSize,omitempty"`
}

// RetainedVolume is a home volume kept from a deleted workspace: still
// the user's property, still counted against their storage quota, until
// deleted or reattached to a new workspace.
type RetainedVolume struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Size      string `json:"size"`
	OwnerID   string `json:"ownerId"`
	// OwnerUsername is resolved for admin listings only (the fleet view
	// groups by owner); best-effort — empty when the owner is gone.
	OwnerUsername string `json:"ownerUsername,omitempty"`
	// OwnerDisplayName follows OwnerUsername; empty too when unset.
	OwnerDisplayName string     `json:"ownerDisplayName,omitempty"`
	OriginWorkspace  string     `json:"originWorkspace,omitempty"`
	RetainedAt       *time.Time `json:"retainedAt,omitempty"`
}

// ScheduledTransition is the next planned up/down change of a workspace.
type ScheduledTransition struct {
	Time time.Time `json:"time"`
	Up   bool      `json:"up"`
}

// RemoteWorkspaceAdmin is one row of the admin fleet's remote-workspaces
// tab: metadata + owner + last connection (never credentials).
type RemoteWorkspaceAdmin struct {
	ID            string `json:"id"`
	OwnerID       string `json:"ownerId"`
	OwnerUsername string `json:"ownerUsername,omitempty"`
	// OwnerDisplayName follows OwnerUsername; empty when unset.
	OwnerDisplayName string     `json:"ownerDisplayName,omitempty"`
	Name             string     `json:"name"`
	Hostname         string     `json:"hostname"`
	Port             int32      `json:"port"`
	Protocol         string     `json:"protocol"`
	MACAddress       string     `json:"macAddress,omitempty"`
	HasCredentials   bool       `json:"hasCredentials"`
	LastConnectedAt  *time.Time `json:"lastConnectedAt,omitempty"`
	ActiveNow        bool       `json:"activeNow"`
	CreatedAt        time.Time  `json:"createdAt"`
}

// WorkspaceProtocol is one connection option of a workspace.
type WorkspaceProtocol struct {
	Name    string `json:"name"`
	Port    int32  `json:"port,omitempty"`
	Default bool   `json:"default,omitempty"`
	// Params are the template's locked guacd parameters: what a session
	// inherits wherever the user overrides nothing (workspace views carry
	// them too, for the connect-time forms' "Default" labels).
	Params map[string]string `json:"params,omitempty"`
	// UserParams is the template's connect-time delegation list AS
	// CONFIGURED: exact parameter names and/or cat: category selectors
	// (cat:audio). The template editor edits this raw list — cat: intact,
	// so it can tell a category delegated wholesale from names picked
	// one by one.
	UserParams []string `json:"userParams,omitempty"`
	// ResolvedUserParams is UserParams expanded server-side against the
	// parameter registry and the settings catalogue into the flat set of
	// names actually open to users (cat: selectors resolved, platform
	// tier excluded): guacd parameters, overridable at connect time, or
	// the protocol's own settings (kasmvnc), set on the workspace. The
	// forms consume THIS list — the frontend never parses cat: syntax
	// itself. A workspace view sends it empty when the owner may override
	// nothing, and omits it when that could not be resolved.
	ResolvedUserParams []string `json:"resolvedUserParams,omitzero"`
	// CredentialsSecretRef names the credentials Secret (reference only,
	// never its content).
	CredentialsSecretRef string `json:"credentialsSecretRef,omitempty"`
	// ExposeAudioPort: the template opens the workspace's PulseAudio
	// port (4713) on the pod and Service, so guacd's enable-audio
	// parameter actually reaches an audio server (vnc only).
	ExposeAudioPort bool `json:"exposeAudioPort,omitempty"`
	// Config is the content of the protocol's own config file (template
	// views only; kasmvnc: the admin's ~/.vnc/kasmvnc.yaml overrides,
	// merged key-by-key over the image's defaults by KasmVNC; the
	// policy-managed keys are refused). See
	// https://kasmweb.com/kasmvnc/docs/latest/configuration.html
	Config string `json:"config,omitempty"`
	// Options are the protocol's WaaS viewer options, "true"/"false"
	// flags (template views only; kasmvnc: showSidebar).
	Options map[string]string `json:"options,omitempty"`
	// Agent is the CR's agent block verbatim (template views only): the
	// waas-agent's switch, resources and upload cap, on a protocol whose
	// /meta/protocols entry lists agentFeatures.
	Agent *waasv1alpha2.ProtocolAgent `json:"agent,omitempty"`
}

// ObjectVersion says which state of a CR a client read. Sent back with a
// save, which replaces the whole spec, it has the save refused (409) once
// the object is no longer in that state; left out, nothing is checked.
// Generation and not resourceVersion: a status write is no change of what
// is edited. The UID tells an object created again under the same name,
// whose generation starts over.
type ObjectVersion struct {
	UID        string `json:"uid,omitempty"`
	Generation int64  `json:"generation,omitempty"`
}

// WorkspaceTemplate is the API projection of a WorkspaceTemplate CR.
type WorkspaceTemplate struct {
	ObjectVersion `tstype:",extends"`

	ID          string `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Description string `json:"description,omitempty"`
	// Logo is the template's icon reference (https URL, `file:<path>`,
	// or dashboard-icons slug); empty falls back to the matching
	// catalog entry's icon, then the OS icon.
	Logo string `json:"logo,omitempty"`
	// AllowedGroups is the CR field verbatim (empty = no extra restriction).
	AllowedGroups []string          `json:"allowedGroups,omitempty"`
	OS            string            `json:"os"`
	Image         string            `json:"image"`
	Requests      map[string]string `json:"requests,omitempty"`
	Limits        map[string]string `json:"limits,omitempty"`
	CreatedAt     time.Time         `json:"createdAt"`
	// Workload is the workload kind stamping desktops (Deployment,
	// StatefulSet or Pod).
	Workload string `json:"workload,omitempty"`
	// WorkloadSpec is the CR's workload block verbatim (pod-spec
	// passthrough), for the template editor's advanced section.
	WorkloadSpec *waasv1alpha2.WorkspaceWorkload `json:"workloadSpec,omitempty"`
	// Env is the CR's env verbatim (valueFrom included) so the editor can
	// round-trip it. Secret VALUES never appear here — only references.
	Env []corev1.EnvVar `json:"env,omitempty"`
	// Protocols the template declares.
	Protocols []WorkspaceProtocol `json:"protocols,omitempty"`
	// AllowedOverrides are the template fields plain users may override
	// at instantiation.
	AllowedOverrides []string `json:"allowedOverrides,omitempty"`
	// OverridesOwner is the username owning this template (may override
	// everything on workspaces stamped from it).
	OverridesOwner string `json:"overridesOwner,omitempty"`
	// Schedule is the CR's uptime/downtime schedule verbatim.
	Schedule *waasv1alpha2.WorkspaceSchedule `json:"schedule,omitempty"`
	// Placement is the CR's placement block verbatim (target-namespace
	// pattern, namespace metadata, cleanup policy).
	Placement *waasv1alpha2.WorkspacePlacement `json:"placement,omitempty"`
	// HomeVolume is the CR's homeVolume block verbatim: mount path
	// (empty: /home/kasm-user for a kasmvnc template, /home/waas_user
	// otherwise) and the home PVC's claim template. An unset size is
	// 10Gi; an empty storage class is served as unset.
	HomeVolume *waasv1alpha2.WorkspaceHomeVolume `json:"homeVolume,omitempty"`
	// ImageProfile is the CR's imageProfile block verbatim (user, uid,
	// gid overriding the protocol drivers' image defaults).
	ImageProfile *waasv1alpha2.ImageProfile `json:"imageProfile,omitempty"`
	// SidecarOverhead (cpu/memory) is what runs next to this template's
	// desktop for a workspace's whole life — the waas-agent, the
	// template's sidecars and restartable init containers: the aggregate
	// counts it on top of the desktop sizing, so the create slider
	// subtracts it from the remaining room. Absent when nothing runs along.
	SidecarOverhead map[string]string `json:"sidecarOverhead,omitempty"`
}

// CatalogImage is the API projection of a WorkspaceImage CR, already
// filtered down to what the requesting user may deploy.
type CatalogImage struct {
	ObjectVersion `tstype:",extends"`

	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Description string `json:"description,omitempty"`
	Image       string `json:"image,omitempty"`
	// Registry approves every image under this prefix (exclusive with Image).
	Registry string `json:"registry,omitempty"`
	// TagPolicy: digest | tag | any (empty = tag).
	TagPolicy string `json:"tagPolicy,omitempty"`
	// ImagePullSecretRef names the registry pull-credentials Secret.
	ImagePullSecretRef string            `json:"imagePullSecretRef,omitempty"`
	Protocols          []string          `json:"protocols,omitempty"`
	Architectures      []string          `json:"architectures,omitempty"`
	Enabled            bool              `json:"enabled"`
	AllowedGroups      []string          `json:"allowedGroups,omitempty"`
	Defaults           map[string]string `json:"defaults,omitempty"`
	Min                map[string]string `json:"min,omitempty"`
	Max                map[string]string `json:"max,omitempty"`
	// Templates using this image, so the portal can go straight from
	// catalog card to "create workspace".
	Templates []string `json:"templates,omitempty"`
	// Discovered are the entries of the last catalog sync
	// (WorkspaceImage.status.catalog) of a registry-mode entry —
	// display metadata (os/app/version/icon) for the picker, nested
	// here (not a root-level list) because each picker card needs both
	// the discovered entry AND the parent's bounds/protocols without
	// re-correlating two lists. Same visibility gate as the rest of
	// the CatalogImage: policy.AllowedImages, nothing extra.
	Discovered []DiscoveredImage `json:"discovered,omitempty"`
	// Catalog is the sync state of this entry's catalog source
	// (spec.catalog); nil when the image has none. Its presence is
	// what gates the admin "Sync now" action.
	Catalog *CatalogSyncStatus `json:"catalog,omitempty"`
	// CatalogSource echoes spec.catalog itself — the admin-editable
	// sync-source configuration, distinct from the read-only Catalog
	// status above (which already owns the json key "catalog"). The
	// governance editor renames it back to the PUT payload key
	// "catalog" (UpsertImageInput.Catalog), so a full-spec update
	// round-trips the sync source instead of wiping it.
	CatalogSource *CatalogSourceModel `json:"catalogSource,omitempty"`
}

// CatalogSyncStatus mirrors WorkspaceImage.status.catalog for the wire
// — read-only sync state of a catalog-backed entry. All fields are
// empty until the first sync; LastSyncError is cleared on a later
// success, like the CRD field it mirrors.
type CatalogSyncStatus struct {
	// Source: "Fetched" (live URL) or "Static" (ConfigMap/Secret).
	Source        string     `json:"source,omitempty"`
	LastSyncTime  *time.Time `json:"lastSyncTime,omitempty"`
	LastSyncError string     `json:"lastSyncError,omitempty"`
}

// CatalogSourceModel mirrors WorkspaceImage.spec.catalog for the wire —
// the catalog-manifest sync source of a registry-mode entry. Own wire
// types rather than the operator structs, same split (and for the same
// compatibility-cadence reason) as DiscoveredImage vs shared/catalog.Entry.
type CatalogSourceModel struct {
	// From is the manifest source — exactly one of URL /
	// ConfigMapKeyRef / SecretKeyRef / RegistryAPI (validated on
	// upsert, mirroring the CRD's XValidation).
	From CatalogSourceFrom `json:"from"`
	// Auth configures the live fetch — only meaningful with From.URL.
	Auth *CatalogSourceAuth `json:"auth,omitempty"`
}

// CatalogSourceFrom names the catalog manifest source.
type CatalogSourceFrom struct {
	// URL is fetched live and periodically.
	URL string `json:"url,omitempty"`
	// ConfigMapKeyRef reads the manifest from a ConfigMap key in the
	// platform workspace namespace.
	ConfigMapKeyRef *CatalogConfigMapRef `json:"configMapKeyRef,omitempty"`
	// SecretKeyRef reads the manifest from a Secret key instead.
	SecretKeyRef *CatalogSecretRef `json:"secretKeyRef,omitempty"`
	// RegistryAPI syncs from a third-party registry's listing API,
	// converted by the api-server, instead of a catalog manifest.
	RegistryAPI *CatalogRegistryAPI `json:"registryAPI,omitempty"`
}

// CatalogRegistryAPI names a third-party registry listing API.
type CatalogRegistryAPI struct {
	// Type is the listing format: "kasm" or "linuxserver".
	Type string `json:"type"`
	// URL of the listing; empty uses the type's public endpoint.
	URL string `json:"url,omitempty"`
	// Channel is the image tag the catalog references; empty follows
	// the registry's default channel (kasm) or is "latest" (linuxserver).
	Channel string `json:"channel,omitempty"`
}

// CatalogConfigMapRef names a ConfigMap key holding a catalog manifest.
type CatalogConfigMapRef struct {
	Name string `json:"name"`
	// Key inside it; empty reads "catalog.yaml".
	Key string `json:"key,omitempty"`
}

// CatalogSecretRef names a Secret key holding a catalog manifest; the
// key is required (no naming convention is assumed for a Secret).
type CatalogSecretRef struct {
	Name string `json:"name"`
	Key  string `json:"key"`
}

// CatalogSourceAuth holds one authentication method for the catalog
// fetch — only BearerToken exists today, same shape as the CRD.
type CatalogSourceAuth struct {
	BearerToken *CatalogBearerToken `json:"bearerToken,omitempty"`
}

// CatalogBearerToken names the Secret (key "token") holding the bearer
// token sent on the catalog fetch.
type CatalogBearerToken struct {
	SecretRef string `json:"secretRef"`
}

// DiscoveredImage is one catalog-sync entry of a registry-mode
// WorkspaceImage — display metadata only, never an approval.
type DiscoveredImage struct {
	// Image is the exact, pinned reference (digest recommended).
	Image string `json:"image"`
	// OS is "linux" or "windows"; empty renders as linux.
	OS string `json:"os,omitempty"`
	// App is a logical grouping slug (e.g. "firefox").
	App     string `json:"app,omitempty"`
	Version string `json:"version,omitempty"`
	// Icon is an icon reference (https URL, `file:<path>`, or a
	// dashboard-icons slug fetched live from the CDN — see
	// docs/image-catalog.md); malformed or absent falls back to the
	// OS icon.
	Icon        string `json:"icon,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
	// Description is the full description published by the catalog — a
	// prefill hint for the admin template form's description field (and
	// a tooltip in the image picker); never enforcement.
	Description string `json:"description,omitempty"`
	// Profile is a display badge ("hardened"/"normal"); empty shows no
	// badge.
	Profile string `json:"profile,omitempty"`
	// Architectures this exact image is published for (amd64/arm64) —
	// per image, unlike the parent CatalogImage.Architectures. Drives
	// the template form's nodeSelector prefill (kubernetes.io/arch when
	// exactly one is listed); empty = unknown, the parent's list is the
	// fallback hint.
	Architectures []string `json:"architectures,omitempty"`
	// Protocols this exact image supports — per image, unlike the parent
	// CatalogImage.Protocols. Derived at projection time as the union of
	// the recommendation's env-hint protocol tags (EnvHint.protocols in
	// the source catalog); kasmvnc never derives (entry-level only).
	// Drives the template form's protocol prefill; empty = unknown, the
	// parent's list is the fallback hint. That fallback is also what
	// carries kasmvnc: it never derives from hints, so a kasmvnc image
	// derives empty and reaches the form via its catalog's [kasmvnc]
	// spec.Protocols. The parent CR's spec.Protocols stays the
	// enforcement boundary.
	Protocols []string `json:"protocols,omitempty"`
	// Recommended is an optional deployment-prefill hint the admin
	// template form may copy into a Workload on explicit request —
	// never applied automatically, never enforced. Deliberately its
	// own type rather than shared/catalog.Recommendation: this is the
	// api-server/frontend wire contract (tygo-generated), the other is
	// the inter-repo catalog.yaml contract — two different
	// compatibility cadences, same split as DiscoveredImage vs
	// shared/catalog.Entry.
	Recommended *DeploymentRecommendation `json:"recommended,omitempty"`
	// KasmVNC is the KasmVNC server this image bundles (version and its
	// own kasmvnc_defaults.yaml, verbatim): the admin template editor
	// derives its KasmVNC option list, control types and default values
	// from it. Display/prefill only, same split from shared/catalog as
	// Recommended. Only the admin listing (/admin/images) carries it;
	// the end-user catalog strips it. Absent = unknown (image not
	// catalogued, or a catalog predating the field).
	KasmVNC *KasmVNCInfo `json:"kasmvnc,omitempty"`
	// Channel is the release channel of this version ("stable" or
	// "edge"); empty when the catalog entry publishes no versions.
	Channel string `json:"channel,omitempty"`
	// Deprecated marks a version that should no longer be picked for
	// new templates. A display hint, never enforcement.
	Deprecated bool `json:"deprecated,omitempty"`
	// ReleasedAt is the release date published by the catalog, verbatim.
	ReleasedAt string `json:"releasedAt,omitempty"`
	// DefaultImage is the image reference of the group's default
	// version (the newest stable one); empty when the catalog entry
	// publishes no versions. A UI groups the rows sharing the same
	// non-empty defaultImage, and a row is the default one when
	// image == defaultImage.
	DefaultImage string `json:"defaultImage,omitempty"`
	// Waas is the raw range of platform versions this image version
	// declares support for (e.g. ">=0.8 <1.0"), as published.
	Waas string `json:"waas,omitempty"`
	// Compatible is Waas evaluated against the running platform
	// version. Absent = unknown (no range, an unparseable range, or an
	// unknown platform version) — never treat absent as incompatible.
	// A display hint, never enforcement.
	Compatible *bool `json:"compatible,omitempty"`
}

// KasmVNCInfo mirrors shared/catalog.KasmVNCInfo.
type KasmVNCInfo struct {
	Version  string `json:"version,omitempty"`
	Defaults string `json:"defaults,omitempty"`
}

// DeploymentRecommendation mirrors shared/catalog.Recommendation for
// the api-server/frontend wire contract. See DiscoveredImage.Recommended.
type DeploymentRecommendation struct {
	PodSecurityContext *corev1.PodSecurityContext `json:"podSecurityContext,omitempty"`
	SecurityContext    *corev1.SecurityContext    `json:"securityContext,omitempty"`
	Volumes            []RecommendedVolume        `json:"volumes,omitempty"`
	Env                []RecommendedEnvVar        `json:"env,omitempty"`
}

// RecommendedVolume mirrors shared/catalog.RecommendedVolume.
type RecommendedVolume struct {
	Name      string `json:"name"`
	MountPath string `json:"mountPath"`
	ReadOnly  bool   `json:"readOnly,omitempty"`
}

// RecommendedEnvVar mirrors shared/catalog.EnvHint. Protocols stays
// []string here: there is no CRD Protocol type to reuse on this side,
// unlike the operator.
type RecommendedEnvVar struct {
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Protocols   []string `json:"protocols,omitempty"`
	Requires    []string `json:"requires,omitempty"`
	Default     string   `json:"default,omitempty"`
}

// QuotaStatus is "where do I stand" for one user: applied policy, hard
// limits, and current consumption — everything the portal needs to render
// "2/3 workspaces, 6 Gi RAM left".
type QuotaStatus struct {
	Policy         string `json:"policy"`
	PolicyPriority int32  `json:"policyPriority"`
	MaxWorkspaces  *int32 `json:"maxWorkspaces,omitempty"`
	UsedWorkspaces int    `json:"usedWorkspaces"`
	// MaxRunningWorkspaces caps compute concurrency: paused workspaces
	// and retained volumes do not count (unlike maxWorkspaces).
	MaxRunningWorkspaces *int32            `json:"maxRunningWorkspaces,omitempty"`
	RunningWorkspaces    int               `json:"runningWorkspaces"`
	Limits               map[string]string `json:"limits,omitempty"`       // aggregate caps (cpu/memory/storage)
	Used                 map[string]string `json:"used,omitempty"`         // current aggregates
	PerWorkspace         map[string]string `json:"perWorkspace,omitempty"` // desktop caps the sliders clamp to (cpu/memory/home)
	Defaults             map[string]string `json:"defaults,omitempty"`     // policy-proposed sizing (image defaults win)
	Lifecycle            map[string]string `json:"lifecycle,omitempty"`    // idleSuspendAfter / idleDisconnectAfter / maxLifetime
	// Features flags what the resolved policy opts the user into (e.g.
	// "remoteWorkspaces"); the UI hides gated tabs from it.
	Features map[string]bool `json:"features,omitempty"`
	// AllowedOverrides is the policy-level override allow-list (nil = the
	// template's own list applies alone).
	AllowedOverrides []string `json:"allowedOverrides,omitzero"`
	// RetainedVolumes/RetainedStorage break down how much of the storage
	// usage comes from volumes kept after workspace deletion (already
	// included in Used["storage"] — display detail, same server-side
	// computation as the enforcement).
	RetainedVolumes int    `json:"retainedVolumes,omitempty"`
	RetainedStorage string `json:"retainedStorage,omitempty"`
}

// PolicyModel is the API projection of a WorkspacePolicy CR for the
// admin console.
type PolicyModel struct {
	ObjectVersion `tstype:",extends"`

	Name      string                `json:"name"`
	Priority  int32                 `json:"priority"`
	Subjects  []PolicySubject       `json:"subjects,omitempty"`
	Images    []string              `json:"images,omitempty"`
	Limits    PolicyLimitsModel     `json:"limits"`
	Lifecycle map[string]string     `json:"lifecycle,omitempty"`
	Clipboard *ClipboardPolicyModel `json:"clipboard,omitempty"`
	// FileTransfer mirrors the CRD block (nil = both directions denied).
	FileTransfer *FileTransferPolicyModel `json:"fileTransfer,omitempty"`
	// Audio mirrors the CRD block (nil = both directions denied).
	Audio *AudioPolicyModel `json:"audio,omitempty"`
	// Watermark is the KasmVNC desktop watermark template ("" = none).
	Watermark string `json:"watermark,omitempty"`
	// Overrides is the policy-level restriction on template overrides
	// (nil = no restriction; empty list = all overrides forbidden).
	Overrides *PolicyOverridesModel `json:"overrides,omitempty"`
	// RemoteWorkspaces opts governed users into the remote workspaces
	// feature.
	RemoteWorkspaces bool `json:"remoteWorkspaces,omitempty"`
}

// PolicyOverridesModel mirrors the CRD overrides block.
type PolicyOverridesModel struct {
	// AllowedFields: the EMPTY list is semantic (every override
	// forbidden) and must serialize as [] — non-nil guaranteed by
	// policyToModel.
	AllowedFields []string `json:"allowedFields"`
}

// ClipboardPolicyModel mirrors the CRD clipboard block (nil = allowed).
type ClipboardPolicyModel struct {
	CopyFromWorkspace *bool `json:"copyFromWorkspace,omitempty"`
	PasteToWorkspace  *bool `json:"pasteToWorkspace,omitempty"`
	// MaxCopyBytes/MaxPasteBytes cap one transfer, in bytes (nil = no
	// limit); applied on kasmvnc only.
	MaxCopyBytes  *int64 `json:"maxCopyBytes,omitempty"`
	MaxPasteBytes *int64 `json:"maxPasteBytes,omitempty"`
}

// FileTransferPolicyModel mirrors the CRD fileTransfer block (opt-in:
// nil or false = denied).
type FileTransferPolicyModel struct {
	Upload   bool `json:"upload"`
	Download bool `json:"download"`
	// MaxUploadBytes caps one upload request, in bytes (nil = no policy
	// limit); applied on kasmvnc only.
	MaxUploadBytes *int64 `json:"maxUploadBytes,omitempty"`
}

// AudioPolicyModel mirrors the CRD audio block (opt-in: nil or false =
// denied).
type AudioPolicyModel struct {
	Playback   bool `json:"playback"`
	Microphone bool `json:"microphone"`
}

// PolicySubject mirrors the CRD subject.
type PolicySubject struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
}

// PolicyLimitsModel mirrors the CRD limits in string form.
type PolicyLimitsModel struct {
	MaxWorkspaces        *int32             `json:"maxWorkspaces,omitempty"`
	MaxRunningWorkspaces *int32             `json:"maxRunningWorkspaces,omitempty"`
	PerWorkspace         *PerWorkspaceModel `json:"perWorkspace,omitempty"`
	Aggregate            map[string]string  `json:"aggregate,omitempty"`
	Defaults             map[string]string  `json:"defaults,omitempty"`
}

// PerWorkspaceModel mirrors the CRD limits.perWorkspace block in string
// form ("" = no cap): the desktop's own caps, then one nested block per
// other kind of bound. The desktop caps keep the keys and values of the
// former flat map; only the JSON key order differs (cpu, memory, home).
type PerWorkspaceModel struct {
	CPU    string `json:"cpu,omitempty"`
	Memory string `json:"memory,omitempty"`
	Home   string `json:"home,omitempty"`
	// Sidecars (cpu/memory) caps the template's own sidecars and init
	// containers, whatever the desktop's size.
	Sidecars map[string]string `json:"sidecars,omitempty"`
}

// EffectivePolicy is the admin debug view answering "which policy governs
// this user, and why": the resolved identity, every policy with its match
// outcome, and the winner — computed by the same pkg/policy code the
// admission webhook runs.
type EffectivePolicy struct {
	UserID   string `json:"userId"`
	Username string `json:"username"`
	// Groups: non-nil guaranteed by EffectivePolicyOf's construction.
	Groups []string `json:"groups"`
	// Evaluated lists every policy in resolution order (priority desc).
	// non-nil guaranteed at construction (the report page iterates it
	// unguarded).
	Evaluated []EvaluatedPolicy `json:"evaluated"`
	// Effective is the winning policy, absent when nothing matches
	// (fail-closed: the user cannot create workspaces at all).
	Effective *PolicyModel `json:"effective,omitempty"`
	Warnings  []string     `json:"warnings,omitempty"`
	Denial    string       `json:"denial,omitempty"`
	// Templates names the templates the user's own catalog lists, sorted,
	// by the same computation. Tag, protocol, size and quota rules are
	// judged at creation, which may still refuse one of them.
	// non-nil guaranteed at construction.
	Templates []string `json:"templates"`
}

// EvaluatedPolicy is one policy's outcome during resolution.
type EvaluatedPolicy struct {
	Name     string `json:"name"`
	Priority int32  `json:"priority"`
	Matched  bool   `json:"matched"`
	// Via is the matching subject ("Group:nymphe:dev", "User:marc") or "*"
	// for a subjects-less catch-all.
	Via      string `json:"via,omitempty"`
	Selected bool   `json:"selected"`
}

// UserUsage is one row of the admin consumption view. The limit fields
// carry the winning policy's values with the QuotaStatus semantics;
// maxWorkspaces, maxRunningWorkspaces and limits are absent when no
// policy matches (Policy is empty).
type UserUsage struct {
	UserID     string            `json:"userId"`
	Username   string            `json:"username,omitempty"`
	Groups     []string          `json:"groups,omitempty"`
	Policy     string            `json:"policy,omitempty"`
	Workspaces int               `json:"workspaces"`
	Used       map[string]string `json:"used,omitempty"`

	MaxWorkspaces        *int32            `json:"maxWorkspaces,omitempty"`
	MaxRunningWorkspaces *int32            `json:"maxRunningWorkspaces,omitempty"`
	RunningWorkspaces    int               `json:"runningWorkspaces"`
	Limits               map[string]string `json:"limits,omitempty"` // aggregate caps (cpu/memory/storage)
}

// SessionCapabilities is what the session may do, per clipboard,
// file-transfer and audio direction; the overlay reflects it, the proxy
// enforces it. A denied clipboard direction carries WHY in its lock field
// so the overlay can tell an admin policy denial (immutable for the
// user) from the user's own disable-copy/disable-paste connection setting
// (undo + reconnect). File transfer and audio have no params to clamp
// them: the policy alone decides. A denial a protocol did not apply would
// be named in UnenforcedDenials.
type SessionCapabilities struct {
	ClipboardCopy  bool `json:"clipboardCopy"`
	ClipboardPaste bool `json:"clipboardPaste"`
	// ClipboardCopyLock/ClipboardPasteLock name the gate that denied the
	// direction: ClipboardLockPolicy or ClipboardLockParams. Empty when
	// the direction is allowed.
	ClipboardCopyLock  ClipboardLock `json:"clipboardCopyLock,omitempty"`
	ClipboardPasteLock ClipboardLock `json:"clipboardPasteLock,omitempty"`
	FileUpload         bool          `json:"fileUpload"`
	FileDownload       bool          `json:"fileDownload"`
	// FileUploadMaxBytes is the cap on one upload where the session's
	// protocol applies one: on one request (all its files together)
	// through the waas-agent, the smaller of the template's and the
	// policy's; on one file over a remote endpoint's SFTP, the policy's.
	// Absent when upload is denied or nothing caps it here.
	FileUploadMaxBytes int64 `json:"fileUploadMaxBytes,omitempty"`
	AudioPlayback      bool  `json:"audioPlayback"`
	Microphone         bool  `json:"microphone"`
	// IdleDisconnectSeconds is how long the session may stay without
	// input before the portal ends it (the policy's
	// lifecycle.idleDisconnectAfter). Absent: never.
	IdleDisconnectSeconds int64 `json:"idleDisconnectSeconds,omitempty"`
	// Extras are the session protocol's own viewer preferences, read off
	// the template: a key is present when set, never carried as "false"
	// (kasmvnc: showSidebar). Absent when there is none.
	Extras map[string]string `json:"extras,omitempty"`
	// UnenforcedDenials names the capabilities (the /meta/protocols
	// capability names) on which a direction is denied above although
	// nothing applies that denial on this session's protocol: it is NOT
	// protected and must not be shown as such (ADR 0005 § 4.2). Absent
	// when there is none.
	UnenforcedDenials []string `json:"unenforcedDenials,omitempty"`
}

// VersionInfo is GET /meta/version. Version is empty when the api-server
// runs without WAAS_VERSION (outside the chart): the UI then hides it.
type VersionInfo struct {
	Version string `json:"version"`
}

// ProtocolCapability is one cell of a protocol's static capability
// matrix (GET /meta/protocols), copied from shared/protocol: State is
// supported, enforced-by-policy or unavailable; Handler (native, waas)
// is empty when unavailable, Reason set only then; Enforcement is how
// the policy decision is applied (gateway, config, portal, param), "none" for a
// decision nothing applies, or "not-applicable". Every field is always
// present.
type ProtocolCapability struct {
	Name        string `json:"name"`
	State       string `json:"state"`
	Handler     string `json:"handler"`
	Reason      string `json:"reason"`
	Enforcement string `json:"enforcement"`
}

// ClipboardLock names the gate that denied a clipboard direction.
type ClipboardLock string

const (
	// ClipboardLockPolicy: the WorkspacePolicy denies the direction (or
	// its resolution failed closed) — not undoable by the user.
	ClipboardLockPolicy ClipboardLock = "policy"
	// ClipboardLockParams: the policy allows it but the session's
	// effective disable-copy/disable-paste param blocks it — the user
	// can re-enable it in the connection settings and reconnect.
	ClipboardLockParams ClipboardLock = "params"
)

// WorkspaceEvent is one aggregated Kubernetes Event of a workspace (the
// CR itself or any managed child resource), pre-authorized server-side.
type WorkspaceEvent struct {
	// Type is Normal or Warning.
	Type       string    `json:"type"`
	Reason     string    `json:"reason"`
	Message    string    `json:"message"`
	ObjectKind string    `json:"objectKind"`
	ObjectName string    `json:"objectName"`
	Count      int32     `json:"count"`
	FirstSeen  time.Time `json:"firstSeen"`
	LastSeen   time.Time `json:"lastSeen"`
}

// BrandingVisibility says who is sent a footer link or the announcement.
// The server filters on it: an anonymous read never carries an entry
// reserved to signed-in users.
type BrandingVisibility string

const (
	BrandingEverywhere   BrandingVisibility = "everywhere"
	BrandingBeforeSignIn BrandingVisibility = "before-sign-in"
	BrandingAfterSignIn  BrandingVisibility = "after-sign-in"
)

// Branding is the instance appearance: what the read endpoints answer,
// with defaults filled in and without what the caller may not see, and
// what an administrator sends to replace it (PUT /admin/branding). Every
// text is plain text, never markup.
type Branding struct {
	// ProductName replaces "WaaS" in the browser tab title and in the
	// sentences that name the product. The logo is an image of its own.
	ProductName string `json:"productName"`
	// LogoHeight is in pixels; 0 keeps the portal's own.
	LogoHeight int `json:"logoHeight"`
	// Colors overrides the portal's --waas-* variables, per theme.
	Colors BrandingColors `json:"colors"`
	// CornerStyle is "default", "square" or "round".
	CornerStyle string        `json:"cornerStyle"`
	Login       BrandingLogin `json:"login"`
	// Wallpaper is what the pages are laid over. Optional when written;
	// always answered, defaults filled in.
	Wallpaper BrandingWallpaper `json:"wallpaper"`
	// Announcement is absent when there is none, or none for the caller.
	Announcement *BrandingAnnouncement `json:"announcement,omitempty"`
	FooterLinks  []BrandingLink        `json:"footerLinks,omitempty"`
	// Images maps a slot (logo-light, logo-dark, favicon, wallpaper-light,
	// wallpaper-dark, login-visual) to the URL of its uploaded image. The
	// URL changes with the image. A slot left out has no upload: the
	// portal's own.
	// Read-only: images have their own upload and delete.
	Images map[string]string `json:"images,omitempty"`
}

// BrandingColors maps a token name without its --waas- prefix
// ("primary", "on-primary"...) to a "#rrggbb" value. A token left out
// keeps the portal's own color.
type BrandingColors struct {
	Light map[string]string `json:"light,omitempty"`
	Dark  map[string]string `json:"dark,omitempty"`
}

// BrandingLogin is the sign-in page. Empty texts keep the portal's own.
type BrandingLogin struct {
	// Layout is "split" (the form, then an illustration on the right),
	// "left" (the illustration on the left) or "centered" (the form over
	// the illustration, drawn behind it).
	Layout   string `json:"layout"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle"`
	// Visual is the illustration: "desktop" (the portal's own, the default),
	// "image" (the login-visual image slot; the portal's own while the slot
	// is empty) or "plain" (none). Optional when written; always answered.
	Visual string `json:"visual"`
}

// BrandingWallpaper is the background behind the pages. A field the mode
// does not use is kept as sent, for the day the mode changes. When
// written, a field left out, empty or 0 takes its default; a read always
// carries the four fields.
type BrandingWallpaper struct {
	// Mode is "waas" (the portal's own wallpaper, the default), "none"
	// (the canvas color alone), "motif" (the pattern), "color" (the color)
	// or "image" (the wallpaper-light and wallpaper-dark image slots; the
	// portal's own for a theme whose slot is empty).
	Mode string `json:"mode"`
	// Pattern is what the "motif" mode draws: "plis" (the default), "w" or
	// "windows".
	Pattern string `json:"pattern"`
	// Color is what the "color" mode paints, "#rrggbb": required in that
	// mode, and may be empty in the others.
	Color string `json:"color"`
	// Veil is, in the "image" mode, the percentage of the canvas color
	// laid over the image: 60 to 95, default 75. 0 when written means the
	// default.
	Veil int `json:"veil"`
}

// BrandingAnnouncement is a short message shown to the visitors its
// visibility names.
type BrandingAnnouncement struct {
	Text string `json:"text"`
	// Level is "info" or "warning".
	Level      string             `json:"level"`
	Visibility BrandingVisibility `json:"visibility"`
}

// BrandingLink is one footer entry. Without a URL the label shows alone.
type BrandingLink struct {
	Label string `json:"label"`
	// URL is http or https only.
	URL        string             `json:"url"`
	Visibility BrandingVisibility `json:"visibility"`
	// Position is "center" or "right".
	Position string `json:"position"`
}
