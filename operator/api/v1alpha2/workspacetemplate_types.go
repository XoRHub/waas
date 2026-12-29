package v1alpha2

import (
	"fmt"
	"maps"
	"slices"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"

	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
)

// OSType is the operating-system family of a workspace.
// +kubebuilder:validation:Enum=linux;windows
type OSType string

const (
	OSLinux   OSType = "linux"
	OSWindows OSType = "windows"
)

// WorkloadKind selects which Kubernetes workload carries the desktop pod.
// +kubebuilder:validation:Enum=Deployment;StatefulSet;Pod
type WorkloadKind string

const (
	WorkloadDeployment  WorkloadKind = "Deployment"
	WorkloadStatefulSet WorkloadKind = "StatefulSet"
	WorkloadPod         WorkloadKind = "Pod"
)

// OverridableField names one template facet that workspace creators may be
// allowed to override at instantiation time.
// +kubebuilder:validation:Enum=env;securityContext;podSecurityContext;volumes;nodeSelector;tolerations;resources;protocol;protocolParams;schedule;placement;metadata
type OverridableField string

const (
	FieldEnv                OverridableField = "env"
	FieldSecurityContext    OverridableField = "securityContext"
	FieldPodSecurityContext OverridableField = "podSecurityContext"
	FieldVolumes            OverridableField = "volumes"
	FieldNodeSelector       OverridableField = "nodeSelector"
	FieldTolerations        OverridableField = "tolerations"
	FieldResources          OverridableField = "resources"
	FieldProtocol           OverridableField = "protocol"
	FieldProtocolParams     OverridableField = "protocolParams"
	FieldSchedule           OverridableField = "schedule"
	// FieldPlacement lets the creator pick a target namespace deviating
	// from the template's placement pattern (still owner-checked).
	FieldPlacement OverridableField = "placement"
	// FieldMetadata lets the creator add labels/annotations to the
	// workload (denylist-checked).
	FieldMetadata OverridableField = "metadata"
)

// AllOverridableFields enumerates every valid OverridableField. Keep in
// sync with the kubebuilder Enum marker above (guarded by a CRD-sync
// test); validators, scaffold hints, the meta API feeding the frontend
// and the enforcement registry (pkg/policy/overrides.go) all derive from
// this single list.
func AllOverridableFields() []OverridableField {
	return []OverridableField{
		FieldEnv, FieldSecurityContext, FieldPodSecurityContext, FieldVolumes,
		FieldNodeSelector, FieldTolerations, FieldResources, FieldProtocol,
		FieldProtocolParams, FieldSchedule, FieldPlacement, FieldMetadata,
	}
}

// OverridableFieldDescriptions documents what each right actually grants;
// served to the admin UI (policy and template editors) so the frontend
// never carries its own copy of the list. A field missing here fails the
// registry exhaustiveness test.
func OverridableFieldDescriptions() map[OverridableField]string {
	return map[OverridableField]string{
		FieldEnv:                "merge environment variables over the template's (same name wins)",
		FieldSecurityContext:    "replace the container security context",
		FieldPodSecurityContext: "replace the pod security context",
		FieldVolumes:            "add volumes and volume mounts to the template's",
		FieldNodeSelector:       "merge node selector entries over the template's",
		FieldTolerations:        "append tolerations to the template's",
		FieldResources:          "choose the workspace sizing (spec.resources present = override, bounded by the policy limits either way)",
		FieldProtocol:           "pick the default protocol among the template's declared ones",
		FieldProtocolParams:     "tune guacd parameters at connect time, and set the desktop's own protocol settings on the workspace (kasmvnc), within the template's per-protocol userParams allow-list — exact names or cat: category selectors",
		FieldSchedule:           "replace the template's uptime/downtime cron schedule",
		FieldPlacement:          "target a namespace deviating from the resolved default pattern (ownership still enforced)",
		FieldMetadata:           "add labels/annotations on the workload (reserved keys always rejected)",
	}
}

// NamespaceCleanupPolicy says what happens to an operator-created
// namespace once its last workspace is gone.
// +kubebuilder:validation:Enum=Retain;DeleteWhenEmpty
type NamespaceCleanupPolicy string

const (
	// CleanupRetain keeps the namespace forever (default): namespace
	// deletion also deletes home PVCs, which the platform promises to
	// keep across workspace deletion — Retain is the only default that
	// cannot destroy user data.
	CleanupRetain NamespaceCleanupPolicy = "Retain"
	// CleanupDeleteWhenEmpty deletes the namespace when the operator
	// created it AND no waas-labeled object (home PVCs included) remains.
	CleanupDeleteWhenEmpty NamespaceCleanupPolicy = "DeleteWhenEmpty"
)

// WorkspacePlacement controls where the workspace workloads land. The
// Workspace CR itself always stays in the platform namespace (with the
// templates, policies and webhook); only the Deployment/Service/PVC move.
type WorkspacePlacement struct {
	// Namespace is the target-namespace pattern. Tokens: {user}
	// (sanitized username) and {workspace} (sanitized workspace display
	// name); the recommended default is "waas-{user}" — one namespace per
	// user, matching the per-user policy limits. Empty = workloads stay
	// in the platform namespace (legacy behavior). Resolved once at
	// creation into workspace.spec.targetNamespace and frozen there.
	// +optional
	Namespace string `json:"namespace,omitempty"`

	// NamespaceLabels/NamespaceAnnotations are stamped on namespaces the
	// operator creates and kept in sync on those it still manages: added,
	// changed and removed keys follow the template, keys the template never
	// declared are left alone. In a shared namespace the template of the oldest live
	// workspace decides. Reserved keys (kubernetes.io, the platform
	// domain, injectors...) are rejected at admission; operator-owned
	// labels always win.
	// +optional
	NamespaceLabels map[string]string `json:"namespaceLabels,omitempty"`
	// +optional
	NamespaceAnnotations map[string]string `json:"namespaceAnnotations,omitempty"`

	// Cleanup picks the namespace end-of-life policy. Defaults to Retain.
	// +optional
	Cleanup NamespaceCleanupPolicy `json:"cleanup,omitempty"`

	// PodSecurity sets the Pod Security Admission levels stamped on
	// namespaces the operator creates; a level left unset follows the
	// platform default. Applied at namespace creation only: an existing
	// namespace keeps its labels. When enforce is set here, a workspace
	// whose existing target namespace carries a different enforce label
	// (or none) is refused (phase Failed); warn and audit are then only
	// checked, a mismatch raising an event.
	// +optional
	PodSecurity *PodSecuritySpec `json:"podSecurity,omitempty"`
}

// PodSecurityLevel is a Pod Security Admission level.
// +kubebuilder:validation:Enum=privileged;baseline;restricted
type PodSecurityLevel string

const (
	PodSecurityPrivileged PodSecurityLevel = "privileged"
	PodSecurityBaseline   PodSecurityLevel = "baseline"
	PodSecurityRestricted PodSecurityLevel = "restricted"
)

// PodSecuritySpec carries one Pod Security Admission level per mode
// (the pod-security.kubernetes.io/<mode> namespace labels).
type PodSecuritySpec struct {
	// Enforce rejects pods violating the level.
	// +optional
	Enforce PodSecurityLevel `json:"enforce,omitempty"`
	// Warn returns a client warning for pods violating the level.
	// +optional
	Warn PodSecurityLevel `json:"warn,omitempty"`
	// Audit records an audit annotation for pods violating the level.
	// +optional
	Audit PodSecurityLevel `json:"audit,omitempty"`
}

// WorkspaceSchedule declares planned uptime/downtime by cron. Downtime
// scales the workspace to 0 (same mechanism as pause); a manual action
// wins until the next opposite scheduled edge (conflict rule B). Empty
// lists mean "no schedule".
type WorkspaceSchedule struct {
	// Timezone is an IANA name (e.g. "Europe/Paris"). REQUIRED when any
	// cron is set: the controller never falls back to its own timezone.
	// +optional
	Timezone string `json:"timezone,omitempty"`

	// Uptime cron expressions (standard 5-field). Each fires a start edge
	// (bring the workspace up / scale to 1).
	// +optional
	Uptime []string `json:"uptime,omitempty"`

	// Downtime cron expressions (standard 5-field). Each fires a stop edge
	// (scale the workspace to 0, phase Stopped).
	// +optional
	Downtime []string `json:"downtime,omitempty"`
}

// WorkspaceWorkload shapes the workload wrapping the desktop container,
// beyond image and resources: how it is deployed and with which pod spec.
type WorkspaceWorkload struct {
	// Kind is the workload type stamping the desktop pod. Defaults to
	// Deployment; Pod keeps the legacy bare-pod behavior, StatefulSet
	// gives stable identity for stateful desktop stacks.
	// +optional
	Kind WorkloadKind `json:"kind,omitempty"`

	// SecurityContext is the desktop container's security context.
	// +optional
	SecurityContext *corev1.SecurityContext `json:"securityContext,omitempty"`

	// PodSecurityContext is the pod-level security context.
	// +optional
	PodSecurityContext *corev1.PodSecurityContext `json:"podSecurityContext,omitempty"`

	// Volumes are extra volumes added to the pod (the home PVC is always
	// mounted independently of this list).
	// +optional
	Volumes []corev1.Volume `json:"volumes,omitempty"`

	// VolumeMounts are extra mounts on the desktop container, matching
	// entries in Volumes.
	// +optional
	VolumeMounts []corev1.VolumeMount `json:"volumeMounts,omitempty"`

	// Sidecars are extra containers running next to the desktop, passed
	// to the pod as written. Admin-only: no workspace override reaches
	// them. Their images are not checked against the image catalog, and
	// their limits count in the owner's policy aggregate (which requires
	// cpu and memory limits on each). Linux only.
	// +optional
	Sidecars []corev1.Container `json:"sidecars,omitempty"`

	// InitContainers run to completion before the desktop starts, under
	// the same rules as Sidecars.
	// +optional
	InitContainers []corev1.Container `json:"initContainers,omitempty"`

	// NodeSelector constrains scheduling of the desktop pod.
	// +optional
	NodeSelector map[string]string `json:"nodeSelector,omitempty"`

	// Tolerations of the desktop pod.
	// +optional
	Tolerations []corev1.Toleration `json:"tolerations,omitempty"`

	// ServiceAccountName runs the desktop pod under a specific SA.
	// +optional
	ServiceAccountName string `json:"serviceAccountName,omitempty"`

	// Labels/Annotations are stamped on the workload object AND its pod
	// template. A Deployment or StatefulSet object follows edits and
	// removals on every reconcile; the pod template only when the
	// workspace is next stopped, resumed or reloaded. Reserved keys are
	// rejected at admission; the operator's own labels (ownership,
	// selectors) always win.
	// +optional
	Labels map[string]string `json:"labels,omitempty"`
	// +optional
	Annotations map[string]string `json:"annotations,omitempty"`
}

// WorkspaceHomeVolume describes the home volume: where the pod mounts it
// and, when persistent (the default), the claim new volumes are created
// from. The home PVC is decoupled from the pod lifecycle: destroying a
// workspace keeps it.
type WorkspaceHomeVolume struct {
	// Enabled says whether workspaces get a persistent home volume;
	// unset means true. When false the home is an emptyDir, lost at every
	// pause, scheduled stop, reload or pod restart. WARNING: turning it
	// from true to false permanently deletes the home volumes of the
	// template's workspaces (retained volumes are not touched). Refused on
	// windows templates.
	// +optional
	Enabled *bool `json:"enabled,omitempty"`

	// EmptyDir tunes the non-persistent home, passed to the pod as is. No
	// size limit by default. Ignored while enabled.
	// +optional
	EmptyDir *corev1.EmptyDirVolumeSource `json:"emptyDir,omitempty"`

	// MountPath is where the home volume is mounted in the pod.
	// Defaults to /home/kasm-user (the kasmweb/* images' home) when the
	// template serves kasmvnc, /config (the linuxserver.io images' home)
	// when it serves selkies, /home/waas_user (the waas-core-images
	// convention) otherwise. Changing it on a template only
	// affects pods rolled out afterwards — the volume itself is
	// path-agnostic.
	// +optional
	// +kubebuilder:validation:Pattern=`^/[^\0]+[^/\0]$`
	MountPath string `json:"mountPath,omitempty"`

	// VolumeClaimTemplate is the PVC a workspace's home volume is
	// created from.
	// +optional
	VolumeClaimTemplate *HomeVolumeClaimTemplate `json:"volumeClaimTemplate,omitempty"`
}

// HomeVolumeClaimTemplate is the home PVC as the template declares it.
// The operator owns the claim's name, namespace and owner labels.
type HomeVolumeClaimTemplate struct {
	// Metadata is stamped on the home PVC, typically to enroll it into
	// storage-side machinery (Longhorn recurring backup jobs, monitoring,
	// DR tooling).
	// +optional
	Metadata *HomeVolumeMetadata `json:"metadata,omitempty"`

	// Spec is the PersistentVolumeClaim spec a home volume is created
	// with, passed to Kubernetes as is with two defaults: accessModes
	// [ReadWriteOnce] and a 10Gi storage request. Admission, on template
	// update: storageClassName is immutable once set (unset to set is
	// allowed: an unset class resolved to the cluster default when each
	// volume was created) and the storage request may only grow. A
	// larger storage request is also applied to the existing volumes of
	// the template's workspaces: expanded in place, never shrunk, and
	// only when the storage class allows volume expansion. WaaS does not
	// rewrite the other fields of an existing volume: they apply to
	// volumes created afterwards. volumeName, selector, dataSource and
	// dataSourceRef are not vetted by WaaS: what they may point at is
	// the cluster's to control, and the template author's
	// responsibility. An explicit empty storageClassName is refused at
	// admission (Kubernetes reads it as no class, not as the default):
	// leave it unset for the default class. volumeMode Block is refused at admission: the home
	// is mounted as a filesystem.
	// +optional
	Spec corev1.PersistentVolumeClaimSpec `json:"spec,omitempty"`
}

// Meta is the claim metadata, zero when absent: nil and an empty block
// are the same thing.
func (c HomeVolumeClaimTemplate) Meta() HomeVolumeMetadata {
	if c.Metadata == nil {
		return HomeVolumeMetadata{}
	}
	return *c.Metadata
}

// Empty reports no label and no annotation.
func (m HomeVolumeMetadata) Empty() bool {
	return len(m.Labels) == 0 && len(m.Annotations) == 0
}

// HomeVolumeMetadata is the metadata a template may set on the home
// PVC: labels and annotations only.
type HomeVolumeMetadata struct {
	// Labels/Annotations are stamped on the home PVC and kept in sync
	// on every reconcile: template edits propagate to existing volumes
	// and removed keys are removed (tracked via the template-meta
	// ledger annotation). Reserved keys are rejected at admission;
	// operator-owned labels always win. Admin-set keys outside the
	// ledger are never touched.
	// +optional
	Labels map[string]string `json:"labels,omitempty"`
	// +optional
	Annotations map[string]string `json:"annotations,omitempty"`
}

// PulseAudioPort is the fixed TCP port the waas-core-images PulseAudio daemon
// serves the native protocol on (module-native-protocol-tcp in
// default.pa.tpl — baked into the image, not configurable). guacd dials
// it when the enable-audio parameter is set.
const PulseAudioPort int32 = 4713

// WorkspaceProtocol declares one way to reach the desktop, described in
// guacd terms: a protocol name, the port the workspace serves it on, and
// the guacd connection parameters to use.
type WorkspaceProtocol struct {
	// Name is the protocol identifier: a guacamole protocol (vnc, rdp)
	// brokered by guacd, or kasmvnc — the web-native KasmVNC endpoint
	// of kasmweb/* images, reverse-proxied by wwt (guacd is not
	// involved; Params are rejected for it, the registry has no kasmvnc
	// parameter, and UserParams names its delegable settings), or selkies — the native web endpoint of the
	// linuxserver.io Selkies images, reverse-proxied the same way. Which
	// protocols a template may declare follows its OS
	// (admission-enforced): a linux template serves vnc, kasmvnc or
	// selkies — kasmvnc and selkies are exclusive, a template declaring
	// one may declare no other protocol — while rdp exists only for
	// windows templates (KubeVirt VMs). ssh is not an in-cluster
	// protocol: it belongs to remote workspaces (off-cluster machines).
	// +kubebuilder:validation:Enum=vnc;rdp;kasmvnc;selkies
	Name string `json:"name"`

	// Port the workspace serves this protocol on.
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=65535
	Port int32 `json:"port"`

	// Default marks the protocol used when the user does not choose one.
	// The first entry wins when no entry is marked.
	// +optional
	Default bool `json:"default,omitempty"`

	// Params are guacd connection parameters for this protocol (e.g.
	// color-depth, security). Keys are the guacd wire names, validated
	// against the platform registry (operator/pkg/params) by the
	// admission webhook: unknown, malformed or platform-owned parameters
	// (credentials, gateways, repeaters) are rejected. hostname/port/
	// width/height/dpi are always managed by the platform.
	// +optional
	Params map[string]string `json:"params,omitempty"`

	// UserParams lists the guacd parameters users may set or override
	// when connecting. Each entry is either an exact parameter name
	// (color-depth) or a category selector (cat:audio) delegating every
	// parameter of that registry category for this protocol — including
	// parameters added to the category later, resolved dynamically at
	// validation time. Entries are additive; anything not covered is
	// locked to Params. On kasmvnc the entries name the settings users
	// may set on their own workspace (overrides.protocolSettings) over
	// this entry's Config, among a closed list:
	// encoding.max_frame_rate, encoding.rect_encoding_mode.min_quality
	// and max_quality, desktop.resolution.width and height,
	// desktop.allow_resize, keyboard.raw_keyboard. Delegation only takes
	// effect when the template's
	// overrides.allowedFields grants protocolParams (or for admins and
	// the template owner).
	// +optional
	UserParams []string `json:"userParams,omitempty"`

	// ExposeAudioPort additionally opens the workspace's PulseAudio port
	// (4713, fixed by the image) on the desktop container and the
	// workspace Service, so guacd can reach the audio server when the
	// enable-audio parameter is set — without it enable-audio dials a
	// port nothing routes. VNC only (webhook-enforced); like the session
	// ports it stays cluster-internal (ClusterIP), never on the Ingress.
	// +optional
	ExposeAudioPort bool `json:"exposeAudioPort,omitempty"`

	// CredentialsSecretRef names a Secret (in the workspace namespace)
	// holding the desktop credentials for this protocol, under the keys
	// username and password (both optional).
	// Resolved server-side at connect time and handed to guacd by the
	// proxy: credentials never appear in a CR and never reach the
	// browser. Ship the Secret via External Secrets/Vault.
	// +optional
	CredentialsSecretRef string `json:"credentialsSecretRef,omitempty"`

	// Config is the content of the protocol's own config file, a YAML
	// string, for a protocol that reads one (kasmvnc; the admission
	// webhook refuses it on the guacd protocols, tuned through Params).
	//
	// kasmvnc: the admin's user-level KasmVNC configuration, materialized
	// read-only at <homeVolume.mountPath>/.vnc/kasmvnc.yaml (a per-workspace
	// ConfigMap mounted with subPath — the .vnc directory itself stays
	// writable for the runtime artifacts KasmVNC generates there). The
	// string is opaque to the operator EXCEPT for the keys it owns
	// (clipboard DLP and watermark, derived from the owner's
	// WorkspacePolicy, and the runtime override settings, forced),
	// which it stamps over the config at reconcile. The webhook refuses a
	// config that sets them, or one of the keys that would undo the
	// governance (network, verbose DLP logging, watermark geometry, the
	// served directory and password file, auto shutdown). Every other
	// upstream option passes through unparsed, so no schema churn.
	//
	// This is admin-only surface (templates are admin-managed CRs).
	//
	// Unspecified keys are NOT lost: KasmVNC deep-merges this user file
	// over the image's own defaults (/usr/share/kasmvnc/kasmvnc_defaults.yaml
	// < /etc/kasmvnc/kasmvnc.yaml < ~/.vnc/kasmvnc.yaml), so a value set
	// here overrides the image default for that key and everything else
	// falls back to the image default — WaaS does NOT re-bake those
	// defaults (that would freeze them against future image versions).
	// Empty still yields a mount for a kasmvnc template (it carries the
	// policy-managed keys); the mount is unconditional, not gated on
	// this field. Reference for valid keys:
	// https://kasmweb.com/kasmvnc/docs/latest/configuration.html
	// +optional
	Config string `json:"config,omitempty"`

	// Options are WaaS viewer options for this protocol, not settings of
	// the protocol itself. Each protocol declares the keys it accepts and
	// every value is "true" or "false" (admission-enforced). kasmvnc:
	// showSidebar shows the embedded KasmVNC control bar, including its
	// fullscreen button when the browser supports fullscreen; it does not
	// change policy grants.
	// +optional
	Options map[string]string `json:"options,omitempty"`

	// Agent configures the waas-agent, the optional sidecar the operator
	// runs next to a linux desktop on a protocol that has one (the
	// admission webhook refuses the block on the other protocols and on
	// windows templates). kasmvnc: file transfer and audio; absent, the
	// agent runs with its defaults. vnc: file transfer only (guacd
	// carries the sound), and only when the block is declared, an empty
	// one included.
	// +optional
	Agent *ProtocolAgent `json:"agent,omitempty"`
}

// ProtocolAgent is a template's configuration of the waas-agent.
type ProtocolAgent struct {
	// Enabled runs the agent next to the desktop (default true, once the
	// block is declared on vnc). Without it, the features it serves
	// are unavailable whatever the WorkspacePolicy grants.
	// +optional
	Enabled *bool `json:"enabled,omitempty"`

	// Resources are merged key by key over the agent's defaults
	// (requests 20m / 32Mi, limits 500m / 128Mi): cpu and memory only.
	// A request may not exceed its limit, and both limits stay positive
	// (a namespace ResourceQuota refuses a container without them). Once
	// set, the agent's limits also count in the WorkspacePolicy's
	// limits.perWorkspace.sidecars.
	// +optional
	Resources *corev1.ResourceRequirements `json:"resources,omitempty"`

	// Files configures the agent's file transfer, on a protocol whose
	// agent serves it.
	// +optional
	Files *AgentFiles `json:"files,omitempty"`
}

// AgentFiles configures the waas-agent's file transfer.
type AgentFiles struct {
	// MaxUploadSize caps one upload (default 1Gi): a whole number of
	// bytes, at least 1Ki. The gateway or ingress in front of WaaS must
	// accept bodies of that size too
	// (ingress-nginx: nginx.ingress.kubernetes.io/proxy-body-size, 1m
	// by default).
	// +optional
	MaxUploadSize *resource.Quantity `json:"maxUploadSize,omitempty"`
}

// IsEnabled reports whether the template lets the agent run: true unless
// it says otherwise.
func (a *ProtocolAgent) IsEnabled() bool { return a == nil || ptr.Deref(a.Enabled, true) }

// SetsResources reports whether the template sizes the agent itself.
func (a *ProtocolAgent) SetsResources() bool {
	return a != nil && a.Resources != nil && len(a.Resources.Requests)+len(a.Resources.Limits) > 0
}

// EffectiveResources is the agent container's resources: the template's
// values merged key by key over the defaults. The one computation behind
// the pod spec, the quota math and admission, so they cannot diverge.
func (a *ProtocolAgent) EffectiveResources() corev1.ResourceRequirements {
	out := corev1.ResourceRequirements{
		Requests: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse(waasagent.CPURequest),
			corev1.ResourceMemory: resource.MustParse(waasagent.MemoryRequest),
		},
		Limits: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse(waasagent.CPULimit),
			corev1.ResourceMemory: resource.MustParse(waasagent.MemoryLimit),
		},
	}
	if a != nil && a.Resources != nil {
		maps.Copy(out.Requests, a.Resources.Requests)
		maps.Copy(out.Limits, a.Resources.Limits)
	}
	return out
}

// MaxUploadBytes is the cap on one upload's body. A value admission would
// have refused (a CR written past the webhook) falls back to the default:
// the agent exits on a cap that is not positive.
func (a *ProtocolAgent) MaxUploadBytes() int64 {
	if a != nil && a.Files != nil && a.Files.MaxUploadSize != nil {
		if size := a.Files.MaxUploadSize.Value(); size > 0 {
			return size
		}
	}
	return waasagent.DefaultMaxUploadBytes
}

// TemplateOverrides controls what workspace creators may deviate from the
// template. Platform admins may always override everything.
type TemplateOverrides struct {
	// AllowedFields users may override when instantiating a workspace.
	// +optional
	AllowedFields []OverridableField `json:"allowedFields,omitempty"`

	// Owner is the platform username owning this template: that user may
	// override any field on workspaces stamped from it, like an admin.
	// +optional
	Owner string `json:"owner,omitempty"`
}

// WorkspaceTemplateSpec defines the desired shape of workspaces stamped from
// this template. Templates are cluster-side configuration ("workspaces as
// code"): admins manage them via kubectl/GitOps or through the API server,
// which itself only manipulates this CRD.
type WorkspaceTemplateSpec struct {
	// DisplayName is the human-facing name shown in the portal.
	// +kubebuilder:validation:MinLength=1
	DisplayName string `json:"displayName"`

	// Description is shown to admins when picking a template.
	// +optional
	Description string `json:"description,omitempty"`

	// Logo is the icon shown for this template in the portal's picker.
	// Empty falls back to the icon of the matching catalog entry
	// (DiscoveredImage.Icon for the template's image), then to the OS
	// icon — the behavior templates had before this field existed.
	// Accepts the same three forms as DiscoveredImage.Icon: an absolute
	// https URL, a `file:<path>` path internal to the frontend, or a
	// dashboard-icons slug. Deliberately unvalidated here (no CRD
	// pattern, same precedent as DiscoveredImage.Icon): the frontend's
	// icon resolver treats the value as untrusted and falls back to the
	// OS icon on anything malformed. A `file:` path is served from the
	// frontend's web root (`file:custom/longhorn.svg`), a slug such as
	// `firefox` is loaded from the dashboard-icons CDN, and plain http is
	// never used.
	// +optional
	Logo string `json:"logo,omitempty"`

	// AllowedGroups restricts this template to members of at least one of
	// these IdP (OIDC) groups. Empty = no extra restriction. Combined with
	// the image's own AllowedGroups by AND: the image stays the ceiling, a
	// template can only narrow it further.
	// +optional
	AllowedGroups []string `json:"allowedGroups,omitempty"`

	// OS selects the workspace kind: linux (pod + VNC) or windows
	// (KubeVirt VM + RDP). Windows requires KubeVirt in the cluster and is
	// rejected by the validating webhook otherwise.
	OS OSType `json:"os"`

	// Image is the container image (linux) or containerdisk image (windows)
	// providing the desktop environment.
	// +kubebuilder:validation:MinLength=1
	Image string `json:"image"`

	// Resources are the compute resources of the workspace pod/VM.
	// +optional
	Resources corev1.ResourceRequirements `json:"resources,omitempty"`

	// Env is extra environment injected into linux workspace pods.
	// +optional
	Env []corev1.EnvVar `json:"env,omitempty"`

	// Workload shapes how the desktop is deployed (Deployment by default)
	// and the pod spec passthrough (security contexts, volumes, ...).
	// +optional
	Workload *WorkspaceWorkload `json:"workload,omitempty"`

	// HomeVolume is the persistent home volume: its mount path in the
	// pod and the claim (metadata, size, storage class, ...) it is
	// created from.
	// +optional
	HomeVolume *WorkspaceHomeVolume `json:"homeVolume,omitempty"`

	// Protocols are the connection protocols this workspace serves: at
	// least one, none is synthesized (a linux desktop usually declares vnc
	// on 5901, a windows VM rdp on 3389).
	// +kubebuilder:validation:MinItems=1
	Protocols []WorkspaceProtocol `json:"protocols"`

	// Overrides declares which fields workspace creators may override.
	// Absent means nothing is overridable except by admins.
	// +optional
	Overrides *TemplateOverrides `json:"overrides,omitempty"`

	// Schedule plans uptime/downtime by cron to cap resource use. Empty =
	// always available (subject to manual pause and lifecycle).
	// +optional
	Schedule *WorkspaceSchedule `json:"schedule,omitempty"`

	// Placement moves workloads into a dedicated namespace (pattern with
	// {user}/{workspace} tokens) with an operator-managed bootstrap
	// (Pod Security labels, ResourceQuota from the owner's policy,
	// default-deny NetworkPolicy). Absent = platform namespace.
	// +optional
	Placement *WorkspacePlacement `json:"placement,omitempty"`

	// ImageProfile overrides the protocol drivers' image defaults (ADR
	// 0005 § 5; resolution order: driver default, then this block).
	// The home path is homeVolume.mountPath, not a field here.
	// +optional
	ImageProfile *ImageProfile `json:"imageProfile,omitempty"`
}

// ImageProfile is what the template's image expects where the protocol
// drivers assume their default image (kasmweb/*, waas-core-images).
type ImageProfile struct {
	// User replaces the default username of the protocol a connection
	// resolves to (vnc: waas_user, kasmvnc: kasm_user), only for a
	// protocol that has one (rdp/ssh have none, none is invented). For
	// kasmvnc it is KasmVNC's HTTP Basic user, which the gateway injects,
	// not a unix account. A credentials Secret's username still wins.
	// Refused when no protocol of the template has a default user;
	// printable, no whitespace, no colon (it lands in a Basic auth pair).
	// +optional
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=64
	User string `json:"user,omitempty"`

	// UID replaces the waas-agent's 1000 fallback identity. Ranks
	// below every securityContext/podSecurityContext runAsUser (workspace
	// override, then template workload); never stamped on the desktop
	// container or the pod. kasmvnc templates only.
	// +optional
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=2147483647
	UID *int64 `json:"uid,omitempty"`

	// GID is UID's sibling for the sidecar's runAsGroup (fallback 1000).
	// +optional
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=2147483647
	GID *int64 `json:"gid,omitempty"`
}

// DefaultHomeSize is the size of a home volume whose template sets none:
// what the reconciler provisions and what the quota math counts.
const DefaultHomeSize = "10Gi"

// DefaultHomeMountPath is where the home volume lands when the template
// does not say otherwise (the waas-core-images convention).
const DefaultHomeMountPath = "/home/waas_user"

// HomeMountPathPattern is the CRD pattern of homeVolume.mountPath, for the
// callers refusing a value before the cluster does. The marker cannot name
// a constant: an envtest holds the two together.
const HomeMountPathPattern = `^/[^\0]+[^/\0]$`

// EffectiveHomeMountPath returns the template's home mount path, or the
// default: the home of the images of a protocol it serves that has one
// (the shared registry's HomeDir: /home/kasm-user for kasmvnc, also next
// to a grandfathered vnc entry; /config for selkies), /home/waas_user
// otherwise.
func (s *WorkspaceTemplateSpec) EffectiveHomeMountPath() string {
	if s.HomeVolume != nil && s.HomeVolume.MountPath != "" {
		return s.HomeVolume.MountPath
	}
	for _, info := range protocol.All() {
		if info.HomeDir != "" && s.ProtocolNamed(info.Name) != nil {
			return info.HomeDir
		}
	}
	return DefaultHomeMountPath
}

// HomeEnabled reports whether workspaces of this template get a persistent
// home volume. A windows VM always does: it boots with the claim.
func (s *WorkspaceTemplateSpec) HomeEnabled() bool {
	return s.OS == OSWindows || s.HomeVolume == nil || ptr.Deref(s.HomeVolume.Enabled, true)
}

// HomeClaimTemplate returns the declared home claim, zero when absent:
// a read-only view, without the defaults HomeClaimSpec applies.
func (s *WorkspaceTemplateSpec) HomeClaimTemplate() HomeVolumeClaimTemplate {
	if s.HomeVolume == nil || s.HomeVolume.VolumeClaimTemplate == nil {
		return HomeVolumeClaimTemplate{}
	}
	return *s.HomeVolume.VolumeClaimTemplate
}

// EnsureHomeClaimTemplate returns the template's home claim for writing,
// creating the homeVolume block as needed. For tests: no production code
// calls it (the CR is written whole), and they span several packages.
func (s *WorkspaceTemplateSpec) EnsureHomeClaimTemplate() *HomeVolumeClaimTemplate {
	if s.HomeVolume == nil {
		s.HomeVolume = &WorkspaceHomeVolume{}
	}
	if s.HomeVolume.VolumeClaimTemplate == nil {
		s.HomeVolume.VolumeClaimTemplate = &HomeVolumeClaimTemplate{}
	}
	return s.HomeVolume.VolumeClaimTemplate
}

// HomeClaimSpec returns the PVC spec a new home volume is created with:
// a copy of the declared one, defaulted to ReadWriteOnce and
// DefaultHomeSize.
func (s *WorkspaceTemplateSpec) HomeClaimSpec() corev1.PersistentVolumeClaimSpec {
	declared := s.HomeClaimTemplate().Spec
	spec := *declared.DeepCopy()
	if len(spec.AccessModes) == 0 {
		spec.AccessModes = []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce}
	}
	if _, ok := spec.Resources.Requests[corev1.ResourceStorage]; !ok {
		if spec.Resources.Requests == nil {
			spec.Resources.Requests = corev1.ResourceList{}
		}
		spec.Resources.Requests[corev1.ResourceStorage] = resource.MustParse(DefaultHomeSize)
	}
	return spec
}

const homeClaimSpecPath = "homeVolume.volumeClaimTemplate.spec"

// HomeClaimViolation refuses, on create (old is nil) and update alike,
// the claim values WaaS cannot consume. Unlike the unvetted fields this
// is no judgment on the cluster: no workspace of such a template would
// get a usable home. A Block volumeMode: the workload mounts the home
// through volumeMounts, and a Block claim needs volumeDevices. An
// explicit empty storage class: Kubernetes reads "" as "no class", not as
// the default class: no dynamic provisioning, only a pre-provisioned
// class-less volume can bind, which the home volume does not support. A
// zero or negative storage request (an empty YAML value decodes as 0): no
// volume can be provisioned from it. A resource other than storage under
// requests or limits: a PVC knows no other, and a typo there ("torage")
// silently yields the default size. An update keeping the Block mode, the
// empty class, such a size or such a key its template already stores is
// admitted: the object must stay updatable (finalizers, metadata, a
// deletion in progress). Returns "" when admitted.
func HomeClaimViolation(old, spec *WorkspaceTemplateSpec) string {
	if spec.OS == OSWindows && spec.HomeVolume != nil && !ptr.Deref(spec.HomeVolume.Enabled, true) {
		return "homeVolume.enabled false is not supported for windows: the VM needs its home volume"
	}
	if !spec.HomeEnabled() {
		return "" // the claim is ignored
	}
	// These rules grandfather what the object already stores: it must stay
	// updatable (finalizers, metadata, a deletion in progress). A claim
	// stored while disabled was never vetted.
	if old != nil && !old.HomeEnabled() {
		old = nil
	}
	if mode := spec.HomeClaimTemplate().Spec.VolumeMode; mode != nil && *mode != corev1.PersistentVolumeFilesystem &&
		(old == nil || old.HomeClaimTemplate().Spec.VolumeMode == nil || *old.HomeClaimTemplate().Spec.VolumeMode != *mode) {
		return fmt.Sprintf("%s.volumeMode %q cannot be mounted as a home: only Filesystem is supported", homeClaimSpecPath, *mode)
	}
	emptyClass := func(s *WorkspaceTemplateSpec) bool {
		class := s.HomeClaimTemplate().Spec.StorageClassName
		return class != nil && *class == ""
	}
	if emptyClass(spec) && (old == nil || !emptyClass(old)) {
		return fmt.Sprintf(`%s.storageClassName "": the home volume does not support an empty storage class (Kubernetes reads it as no class with static binding, not as the default); leave storageClassName unset to use the cluster's default class`, homeClaimSpecPath)
	}
	var stored corev1.VolumeResourceRequirements
	if old != nil {
		stored = old.HomeClaimTemplate().Spec.Resources
	}
	declared := spec.HomeClaimTemplate().Spec.Resources
	for _, list := range []struct {
		name      string
		next, was corev1.ResourceList
	}{{"requests", declared.Requests, stored.Requests}, {"limits", declared.Limits, stored.Limits}} {
		for _, key := range slices.Sorted(maps.Keys(list.next)) {
			if _, kept := list.was[key]; !kept && key != corev1.ResourceStorage {
				return fmt.Sprintf("%s.resources.%s: unknown resource %q: a volume claim only has %q", homeClaimSpecPath, list.name, key, corev1.ResourceStorage)
			}
		}
	}
	badSize := func(s *WorkspaceTemplateSpec) bool {
		size, set := s.HomeClaimTemplate().Spec.Resources.Requests[corev1.ResourceStorage]
		return set && size.Sign() <= 0
	}
	if badSize(spec) && (old == nil || !badSize(old)) {
		return fmt.Sprintf("%s.resources.requests.storage must be greater than zero; leave it unset for the default (%s)", homeClaimSpecPath, DefaultHomeSize)
	}
	return ""
}

// HomeClaimUpdateViolation refuses dropping a windows template's home
// and holds the home claim to PVC semantics across a template update, so a template never promises what its existing
// volumes cannot follow: the storage class is immutable once set (unset
// to set is allowed: an unset class resolved to the cluster default when
// each volume was created; an empty class counts as unset, the portal
// and the REST API never write one) and the storage request only grows
// (unset counts as DefaultHomeSize). Every other claim field stays editable and
// is not vetted: Kubernetes honors it on new claims only, and what
// volumeName, selector, dataSource and dataSourceRef may point at is the
// cluster's to control. Returns "" when the update is admitted.
func HomeClaimUpdateViolation(old, next *WorkspaceTemplateSpec) string {
	const path = homeClaimSpecPath
	// Its VM boots from the volume the switch would delete.
	if old.OS == OSWindows && old.HomeEnabled() && !next.HomeEnabled() {
		return "a windows template cannot turn homeVolume.enabled off: create a new template instead"
	}
	// No volume follows a disabled home.
	if !old.HomeEnabled() || !next.HomeEnabled() {
		return ""
	}
	was, now := old.HomeClaimSpec(), next.HomeClaimSpec()
	if wasClass := ptr.Deref(was.StorageClassName, ""); wasClass != "" && ptr.Deref(now.StorageClassName, "") != wasClass {
		return fmt.Sprintf("%s.storageClassName is immutable once set (was %q)", path, wasClass)
	}
	wasSize, nowSize := was.Resources.Requests[corev1.ResourceStorage], now.Resources.Requests[corev1.ResourceStorage]
	if nowSize.Cmp(wasSize) < 0 {
		return fmt.Sprintf("%s.resources.requests.storage may only grow (was %s, got %s)", path, wasSize.String(), nowSize.String())
	}
	return ""
}

// PlacementNamespacePattern returns the placement pattern, or "".
func (s *WorkspaceTemplateSpec) PlacementNamespacePattern() string {
	if s.Placement == nil {
		return ""
	}
	return s.Placement.Namespace
}

// CleanupPolicyOrDefault returns the namespace cleanup policy (Retain
// when unset).
func (s *WorkspaceTemplateSpec) CleanupPolicyOrDefault() NamespaceCleanupPolicy {
	if s.Placement == nil || s.Placement.Cleanup == "" {
		return CleanupRetain
	}
	return s.Placement.Cleanup
}

// AudioPortExposed reports whether any declared protocol asks for the
// PulseAudio port (4713) to be opened on the pod and the Service.
func (s *WorkspaceTemplateSpec) AudioPortExposed() bool {
	for _, p := range s.Protocols {
		if p.ExposeAudioPort {
			return true
		}
	}
	return false
}

// DefaultProtocol returns the protocol used when the user picks none:
// the first entry marked default, else the first entry.
func (s *WorkspaceTemplateSpec) DefaultProtocol() WorkspaceProtocol {
	for _, p := range s.Protocols {
		if p.Default {
			return p
		}
	}
	// Admission requires one entry, but never re-checks a template stored
	// before it did: the zero entry, not a panic.
	if len(s.Protocols) == 0 {
		return WorkspaceProtocol{}
	}
	return s.Protocols[0]
}

// ProtocolNamed returns the protocol entry with the given name, or nil.
func (s *WorkspaceTemplateSpec) ProtocolNamed(name string) *WorkspaceProtocol {
	for i := range s.Protocols {
		if s.Protocols[i].Name == name {
			return &s.Protocols[i]
		}
	}
	return nil
}

// HasKasmVNC reports whether the template serves the web-native KasmVNC
// endpoint: the one kasmvnc predicate.
func (s *WorkspaceTemplateSpec) HasKasmVNC() bool {
	return s.ProtocolNamed(string(ProtocolKasmVNC)) != nil
}

// AgentEntry returns the protocol entry the waas-agent runs for: the first
// one whose protocol has an agent that the template leaves enabled (on an
// opt-in protocol: declares and leaves enabled), nil when there is none.
// Never on a windows template: a VM has no pod to run a sidecar in. The
// one predicate behind the pod, the quota math and the session grants.
func (s *WorkspaceTemplateSpec) AgentEntry() *WorkspaceProtocol {
	if s.OS == OSWindows {
		return nil
	}
	for i := range s.Protocols {
		entry := &s.Protocols[i]
		info, _ := protocol.Lookup(entry.Name)
		if len(info.AgentFeatures) > 0 && (entry.Agent != nil || !info.AgentOptIn) && entry.Agent.IsEnabled() {
			return entry
		}
	}
	return nil
}

// AgentServes reports whether the template's waas-agent serves the
// sessions of the named protocol: those of its own entry.
func (s *WorkspaceTemplateSpec) AgentServes(name string) bool {
	entry := s.AgentEntry()
	return entry != nil && entry.Name == name
}

// WorkloadKindOrDefault returns the workload kind, defaulting to Deployment.
func (s *WorkspaceTemplateSpec) WorkloadKindOrDefault() WorkloadKind {
	if s.Workload != nil && s.Workload.Kind != "" {
		return s.Workload.Kind
	}
	return WorkloadDeployment
}

// FieldOverridable reports whether the template lets plain users override
// the given field.
func (s *WorkspaceTemplateSpec) FieldOverridable(field OverridableField) bool {
	if s.Overrides == nil {
		return false
	}
	for _, f := range s.Overrides.AllowedFields {
		if f == field {
			return true
		}
	}
	return false
}

// +kubebuilder:object:root=true
// +kubebuilder:resource:shortName=wst
// +kubebuilder:printcolumn:name="Display Name",type=string,JSONPath=`.spec.displayName`
// +kubebuilder:printcolumn:name="OS",type=string,JSONPath=`.spec.os`
// +kubebuilder:printcolumn:name="Image",type=string,JSONPath=`.spec.image`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// WorkspaceTemplate is the blueprint a Workspace references.
type WorkspaceTemplate struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec WorkspaceTemplateSpec `json:"spec"`
}

// +kubebuilder:object:root=true

// WorkspaceTemplateList contains a list of WorkspaceTemplate.
type WorkspaceTemplateList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []WorkspaceTemplate `json:"items"`
}

func init() {
	objectTypes = append(objectTypes, &WorkspaceTemplate{}, &WorkspaceTemplateList{})
}
