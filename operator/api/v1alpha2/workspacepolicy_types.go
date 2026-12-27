package v1alpha2

import (
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// SubjectKind says what a policy subject name refers to.
// +kubebuilder:validation:Enum=User;Group
type SubjectKind string

const (
	SubjectUser  SubjectKind = "User"
	SubjectGroup SubjectKind = "Group"
)

// PolicySubject binds a policy to an identity. Groups are IdP (OIDC)
// group names carried by the OIDC claims; users match the workspace
// owner identity (see the webhook's trusted-writer model).
type PolicySubject struct {
	Kind SubjectKind `json:"kind"`
	// +kubebuilder:validation:MinLength=1
	Name string `json:"name"`
}

// WorkspacePolicySpec is the admin-defined envelope for self-service.
//
// Resolution rule (deliberate, keep in sync with pkg/policy): among all
// policies whose subjects match the user, the HIGHEST spec.priority wins
// and applies as a whole — no field merging between policies. Ties break
// on the lexicographically smallest name and surface a warning, because
// two same-priority matches are a configuration smell. A policy with no
// subjects matches every authenticated user: name one "default" with
// priority 0 as the restrictive fallback. No matching policy at all
// means DENY (fail closed).
type WorkspacePolicySpec struct {
	// Priority orders competing policies; higher wins. Convention:
	// 0 = default fallback, 100–999 = group policies, 1000+ = per-user
	// exceptions.
	// +kubebuilder:validation:Minimum=0
	// +optional
	Priority int32 `json:"priority,omitempty"`

	// Subjects this policy applies to (OR). Empty = every authenticated
	// user.
	// +optional
	Subjects []PolicySubject `json:"subjects,omitempty"`

	// Images is the subset of catalog entries (WorkspaceImage names)
	// this policy allows. Empty = the whole enabled catalog (each image's
	// own allowedGroups still applies).
	// +optional
	Images []string `json:"images,omitempty"`

	// Limits caps what the matched user can consume.
	// +optional
	Limits PolicyLimits `json:"limits,omitempty"`

	// Lifecycle bounds workspace longevity to fight accumulation.
	// +optional
	Lifecycle *PolicyLifecycle `json:"lifecycle,omitempty"`

	// Clipboard controls the clipboard bridge between the user's machine
	// and their workspace sessions. Absent = both directions allowed.
	// Enforced by the WebSocket proxy (instruction filtering, rights
	// stamped into the connection token) — the portal only reflects it.
	// +optional
	Clipboard *ClipboardPolicy `json:"clipboard,omitempty"`

	// FileTransfer gates file movement between the user's machine and
	// their workspace sessions, per direction. Absent = both directions
	// denied (fail closed): a wider channel than the clipboard, so it is
	// opt-in. Carried in the connection token and the session
	// capabilities; it reaches the kasmvnc and selkies data planes
	// (printing follows download) and, through the waas-agent, the
	// in-cluster linux vnc desktops whose template declares the agent
	// (protocols[].agent). A remote workspace transfers files only over
	// guacd's SFTP, on an ssh endpoint whose owner enabled it; the guacd
	// sftp/drive parameters stay platform-owned everywhere.
	// +optional
	FileTransfer *FileTransferPolicy `json:"fileTransfer,omitempty"`

	// Audio gates the session's sound, per direction. Absent = both
	// denied (fail closed), like FileTransfer. Carried in the connection
	// token and the session capabilities. Enforced on guacd vnc and rdp
	// (the gateway switches a denied direction off in the connection,
	// over the template's and the user's parameters), on kasmvnc (the
	// gateway gates the waas-agent's /audio and /mic per direction) and
	// on selkies (the workspace owner's decision, set on the desktop's
	// Selkies). ssh carries no audio, vnc no microphone.
	// +optional
	Audio *AudioPolicy `json:"audio,omitempty"`

	// Watermark is a text template KasmVNC renders over the desktop of
	// the governed users' kasmvnc sessions — a deterrent enforced by Xvnc
	// inside the container, so a soft control: the session's occupant
	// owns Xvnc and can restart it without the watermark. Xvnc
	// expands strftime directives live (%H:%M); the WaaS token {user} is
	// replaced by the workspace owner's username at reconcile. Empty =
	// no watermark. Single quotes, $ and control characters are refused:
	// KasmVNC's vncserver expands ${NAME} from its environment, then hands
	// the text to Xvnc single-quoted and unescaped through a shell (both
	// markers mirrored by kasmcfg.ValidateWatermark).
	// +kubebuilder:validation:MaxLength=200
	// +kubebuilder:validation:Pattern=`^[^'$\x00-\x1f\x7f]*$`
	// +optional
	Watermark string `json:"watermark,omitempty"`

	// Overrides bounds instantiation-time template overrides for the
	// governed users, on top of each template's own allow-list.
	// +optional
	Overrides *PolicyOverrides `json:"overrides,omitempty"`

	// RemoteWorkspaces opts the governed users into the Remote Workspaces
	// feature: registering out-of-cluster machines (host/port/protocol +
	// credentials Secret) and connecting to them through guacd. Absent or
	// false = feature hidden and refused (fail closed).
	// +optional
	RemoteWorkspaces bool `json:"remoteWorkspaces,omitempty"`
}

// PolicyOverrides restricts template overrides per policy. The effective
// allow-list of a creator is the INTERSECTION of the template's
// overrides.allowedFields and AllowedFields here. nil = no policy
// restriction (the template list applies alone); non-nil with an empty
// list = this policy forbids every override. Platform admins bypass both
// lists; a template owner bypasses the template list but stays subject
// to the policy list.
type PolicyOverrides struct {
	// AllowedFields the governed users may override when the template
	// also allows them.
	// +optional
	AllowedFields []OverridableField `json:"allowedFields,omitempty"`
}

// ClipboardPolicy gates the two clipboard directions independently.
// Absent booleans default to true (allowed).
type ClipboardPolicy struct {
	// CopyFromWorkspace permits copying FROM the workspace to the local
	// clipboard (data exfiltration direction).
	// +optional
	CopyFromWorkspace *bool `json:"copyFromWorkspace,omitempty"`
	// PasteToWorkspace permits pasting the local clipboard INTO the
	// workspace (data injection direction).
	// +optional
	PasteToWorkspace *bool `json:"pasteToWorkspace,omitempty"`
	// MaxCopyBytes caps one copy FROM the workspace, in bytes, for each
	// format the clipboard carries (plain text, HTML, an image), not
	// their total; a format over the limit is dropped whole, not
	// truncated. Absent = no limit. Applied on kasmvnc only (by Xvnc
	// inside the container, a soft control like the watermark): on the
	// other protocols the limit is not applied.
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=2147483647
	// +optional
	MaxCopyBytes *int64 `json:"maxCopyBytes,omitempty"`
	// MaxPasteBytes caps one paste INTO the workspace, like MaxCopyBytes.
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=2147483647
	// +optional
	MaxPasteBytes *int64 `json:"maxPasteBytes,omitempty"`
}

// FileTransferPolicy gates the two file-transfer directions
// independently. Absent booleans mean denied.
type FileTransferPolicy struct {
	// Upload permits sending files from the user's machine INTO the
	// workspace (data injection direction).
	// +optional
	Upload bool `json:"upload,omitempty"`
	// Download permits fetching files FROM the workspace to the user's
	// machine (data exfiltration direction). On kasmvnc and selkies it
	// also enables printing — print-to-PDF then download, the same egress
	// class.
	// +optional
	Download bool `json:"download,omitempty"`
	// MaxUploadBytes caps one upload, in bytes: one request (every file
	// it carries, together) through the waas-agent, one file over a
	// remote ssh endpoint's SFTP. Absent = no policy limit: the template's
	// agent.files.maxUploadSize alone applies; with both, the smaller
	// wins. Applied by the gateway, from the connecting user's policy,
	// where it relays the files (kasmvnc, agent-served vnc, remote ssh);
	// on the other protocols the limit is not applied.
	// +kubebuilder:validation:Minimum=1024
	// +optional
	MaxUploadBytes *int64 `json:"maxUploadBytes,omitempty"`
}

// AudioPolicy decides the two audio directions independently. Absent
// booleans mean denied (see WorkspacePolicySpec.Audio).
type AudioPolicy struct {
	// Playback permits hearing the workspace's sound in the browser.
	// +optional
	Playback bool `json:"playback,omitempty"`
	// Microphone permits sending the browser's microphone INTO the
	// workspace (data injection direction, and a live capture of the
	// user's surroundings — the stricter of the two).
	// +optional
	Microphone bool `json:"microphone,omitempty"`
}

// PolicyLimits — absent fields mean "unlimited" so the restrictive
// default policy must set them all explicitly.
type PolicyLimits struct {
	// MaxWorkspaces is the max simultaneous workspaces per user. Paused
	// workspaces count: their home PVC still holds storage.
	// +kubebuilder:validation:Minimum=0
	// +optional
	MaxWorkspaces *int32 `json:"maxWorkspaces,omitempty"`

	// MaxRunningWorkspaces is the max simultaneously running (compute
	// active) workspaces per user. Paused workspaces do not count:
	// pausing frees a slot, resuming re-acquires one. Detached volumes
	// do not count either.
	// +kubebuilder:validation:Minimum=0
	// +optional
	MaxRunningWorkspaces *int32 `json:"maxRunningWorkspaces,omitempty"`

	// PerWorkspace caps a single workspace. The effective cap is
	// min(these, image.resources.max).
	// +optional
	PerWorkspace *PerWorkspaceCaps `json:"perWorkspace,omitempty"`

	// Aggregate caps the SUM across all of the user's workspaces
	// (paused included for storage; compute of paused workspaces is
	// released and therefore not counted).
	// +optional
	Aggregate *AggregateCaps `json:"aggregate,omitempty"`

	// Defaults is the sizing the portal proposes when the user does not
	// choose. Display-only: a per-image default (image.resources.default)
	// takes precedence, and enforcement is unaffected either way.
	// +optional
	Defaults *ComputeSize `json:"defaults,omitempty"`
}

// PerWorkspaceCaps bounds one workspace.
type PerWorkspaceCaps struct {
	// +optional
	CPU *resource.Quantity `json:"cpu,omitempty"`
	// +optional
	Memory *resource.Quantity `json:"memory,omitempty"`
	// Home caps the persistent home volume size.
	// +optional
	Home *resource.Quantity `json:"home,omitempty"`
	// Sidecars caps what a template's own workload.sidecars and
	// workload.initContainers weigh, whatever the desktop's size: per
	// resource, the larger of the containers running along (sidecars and
	// restartable init containers, summed) and the largest init container
	// running to completion. The waas-agent the operator injects is
	// not counted, unless the template sizes it (agent.resources). Absent = no cap; an unset cpu or memory leaves that
	// resource uncapped, and 0 allows no such container with that resource.
	// Whichever of the two is capped, every one of those containers must
	// then set both a cpu and a memory limit (as under an aggregate cpu or
	// memory cap), or the workspace is denied.
	// +optional
	Sidecars *ComputeSize `json:"sidecars,omitempty"`
}

// AggregateCaps bounds the per-user sum.
type AggregateCaps struct {
	// +optional
	CPU *resource.Quantity `json:"cpu,omitempty"`
	// +optional
	Memory *resource.Quantity `json:"memory,omitempty"`
	// Storage caps the sum of home volume sizes.
	// +optional
	Storage *resource.Quantity `json:"storage,omitempty"`
}

// PolicyLifecycle — enforcement is split by data ownership: the
// api-server (which owns session data) pauses idle workspaces, the
// operator (which owns the CR lifecycle) deletes expired ones.
type PolicyLifecycle struct {
	// IdleSuspendAfter pauses a workspace with no active session for
	// this long (compute freed, home kept). Zero/absent = never.
	// +optional
	IdleSuspendAfter *metav1.Duration `json:"idleSuspendAfter,omitempty"`

	// IdleDisconnectAfter ends a session left without keyboard, pointer
	// or touch input for this long, so the workspace can then count as
	// idle for idleSuspendAfter. The portal applies it, after a
	// one-minute warning, on every session protocol: a soft control (the
	// user may reconnect at once, and watching a video is not input).
	// Absent = a session is never ended for inactivity.
	// +kubebuilder:validation:XValidation:rule="duration(self) >= duration('2m')",message="idleDisconnectAfter must be at least 2m"
	// +optional
	IdleDisconnectAfter *metav1.Duration `json:"idleDisconnectAfter,omitempty"`

	// MaxLifetime deletes the workspace (home included) this long after
	// creation. Zero/absent = never. Deletion is announced through the
	// workspace's Events and status conditions.
	// +optional
	MaxLifetime *metav1.Duration `json:"maxLifetime,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:resource:shortName=wsp
// +kubebuilder:printcolumn:name="Priority",type=integer,JSONPath=`.spec.priority`
// +kubebuilder:printcolumn:name="Max WS",type=integer,JSONPath=`.spec.limits.maxWorkspaces`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// WorkspacePolicy is the self-service envelope for a user or group.
type WorkspacePolicy struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec WorkspacePolicySpec `json:"spec"`
}

// +kubebuilder:object:root=true

// WorkspacePolicyList contains a list of WorkspacePolicy.
type WorkspacePolicyList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []WorkspacePolicy `json:"items"`
}

func init() {
	objectTypes = append(objectTypes, &WorkspacePolicy{}, &WorkspacePolicyList{})
}
