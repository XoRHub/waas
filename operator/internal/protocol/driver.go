// Package protocol is the operator face of the protocol driver contract
// (ADR 0005 § 3): what one protocol adds to a workspace's admission and
// to the objects the operator produces. The names, classes and placement
// rules live in the shared registry (shared/protocol); a driver only
// carries behavior.
//
// A driver is pure: it reads its arguments and returns values. The
// controller does the I/O (resolving the owner's policy, creating the
// Secrets and the ConfigMap) and assembles the pod, so a driver cannot
// reorder what the other parts of the pod template contribute.
//
// Decisions that constrain this interface (their code is sub-lot 1c's):
//   - Admission: the webhook and the api-server call ONE shared
//     validation under operator/pkg (protocolrules.ValidateTemplate),
//     because the api-server cannot import operator/internal/.... The
//     drivers' validation methods will delegate to it, with the
//     ValidateEntry/Validate split arriving with the drivers.
//   - policy.TemplateHasKasmVNC stays in operator/pkg/policy as the one
//     kasmvnc predicate (policy.LoadOf uses it for the sidecar quota
//     math); the kasmvnc driver's Enabled delegates to it.
//   - guacd is ONE driver type instantiated per in-cluster protocol name
//     (vnc, rdp). Both instances report the same generated
//     WAAS_DESKTOP_PASSWORD credential, so "first driver wins" yields
//     the same env whichever comes first; the credential priority is
//     Registry.All order (exclusive protocols first, so kasmvnc's VNC_PW
//     beats it on a grandfathered kasmvnc+vnc template).
//   - The kasmvnc sidecar predicate, hence ServicePorts, reads the
//     SANITIZED desktop env (kasmvncSidecarEnabled -> desktopEnvOf ->
//     sanitizeOverrideEnv), while kasmPasswordGenerated and
//     desktopPasswordGenerated merge the override env UNSANITIZED. The
//     helpers (mergeEnv, sanitizeOverrideEnv, kasmPasswordEnv) live in
//     the controller package: 1c must move them to a package a driver
//     can import without a cycle, or have the controller compute both
//     envs once and pass them in, keeping each caller's variant.
//   - The controller should resolve the owner's policy only when an
//     Enabled driver renders a config (today: only when the template has
//     kasmvnc), so a guacd reconcile does not pay one more
//     WorkspacePolicy list.
//
// Admission order. The webhook denies on the FIRST rule a template
// breaks, so the order is part of the contract:
//  1. per protocol entry, in declaration order: duplicate name, params,
//     userParams, then the entry's driver ValidateEntry (the OS rule —
//     kasmvnc not on windows, rdp only on windows — then exposeAudioPort
//     only on vnc);
//  2. the PulseAudio port collision, then "at most one default";
//  3. the Validate of every Enabled driver, in Registry.All order
//     (kasmvnc: exclusivity, policy-managed kasmvncConfig keys, managed
//     env);
//  4. schedule, placement, workload, homeVolume.
//
// "kasmvncConfig requires a kasmvnc protocol entry" and the same for
// kasmvncShowSidebar fire when kasmvnc is ABSENT, so no driver Validate
// can host them (a driver only runs when Enabled): they stay generic
// checks. Their condition is disjoint from the kasmvnc driver's
// Validate, so running them just before or after step 3 reports the
// same first error (today they sit between exclusivity and the
// policy-managed keys).
package protocol

import (
	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
)

// Names the workload builder owns; a driver refers to them and never
// redefines them.
const (
	// HomeVolumeName is the pod volume of the workspace's home PVC.
	HomeVolumeName = "home"
	// AudioPortName names the PulseAudio port on the desktop container
	// and the Service. Reserved: no driver port may take it.
	AudioPortName = "audio"
)

// Driver is one protocol's operator-side behavior.
type Driver interface {
	// Name is the protocol's name in the shared registry.
	Name() string

	// Enabled reports whether the template serves this protocol. Which
	// protocol list it reads is part of each driver's contract: kasmvnc
	// reads the raw Spec.Protocols (policy.TemplateHasKasmVNC), while a
	// guacd driver must read Spec.EffectiveProtocols() so that a legacy
	// template with no protocols block (synthesized vnc or rdp) is
	// covered.
	Enabled(tpl *waasv1alpha1.WorkspaceTemplate) bool

	// ValidateEntry checks one protocol entry of this driver's name, at
	// the entry's place in the declaration order, after the generic
	// per-entry checks (step 1 of the admission order, package doc). The
	// error text is the admin-facing reason; the caller wraps it
	// (admission denial).
	ValidateEntry(tpl *waasv1alpha1.WorkspaceTemplate, entry *waasv1alpha1.WorkspaceProtocol) error

	// Validate checks the template-level rules of a template the driver
	// is Enabled on (step 3 of the admission order, package doc). Two
	// methods rather than one, so that a template breaking several rules
	// keeps reporting the same one first.
	Validate(tpl *waasv1alpha1.WorkspaceTemplate) error

	// Credentials says whether this workspace needs an operator-generated
	// password for this protocol, and where it goes. It is the driver's
	// own view: a workspace gets at most one generated password, the one
	// of the first driver in Registry.All order that asks for it.
	Credentials(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) Credential

	// RenderConfig returns the data of the workspace's ConfigMap (file
	// name to content) for the owner's policy decision, or nil when the
	// protocol has no config file. The controller renders it once per
	// reconcile and hands it to Contribute through BuildInput.Config.
	RenderConfig(tpl *waasv1alpha1.WorkspaceTemplate, policy PolicyDecision) (map[string]string, error)

	// Contribute returns what the protocol adds to the pod template. It
	// must be deterministic and must not modify its input: the pod
	// template is hashed, and a different hash rolls the workload.
	Contribute(in BuildInput) PodContribution

	// ServicePorts returns the Service ports the protocol needs beyond
	// the one port per declared protocol entry, which the controller
	// names after the protocol.
	ServicePorts(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) []corev1.ServicePort

	// ManagedEnv lists the env names the driver owns on the desktop
	// container. When the driver is Enabled, the builder drops EVERY
	// merged template or override entry of these names (not only the
	// first) before it appends the contributions, and Validate refuses a
	// template that sets one.
	ManagedEnv() []string
}

// Credential describes a protocol's session password.
//
// Today two mechanisms generate one (controller kasm_credentials.go and
// desktop_credentials.go); 1c unifies them behind this type. Label
// carries the name their error texts use ("creating kasm secret ...",
// "creating desktop secret ..."), so the unified code keeps them.
type Credential struct {
	// Generated: no explicit source provides the password, so the
	// operator generates one for this workspace. Generated implies a
	// non-empty SecretName and EnvName.
	Generated bool
	// SecretName is the copy next to the Workspace CR, which the
	// api-server resolves at connect time (v1alpha1.KasmSecretName,
	// v1alpha1.DesktopSecretName).
	SecretName string
	// EnvName is the env var the desktop image reads the password from.
	EnvName string
	// Label names the credential in error texts: "kasm", "desktop".
	Label string
}

// Env is the desktop container's injection of a generated password. It
// reads the pod-namespace copy, a Secret named after the workload.
func (c Credential) Env(workloadName string) corev1.EnvVar {
	return corev1.EnvVar{
		Name: c.EnvName,
		ValueFrom: &corev1.EnvVarSource{
			SecretKeyRef: &corev1.SecretKeySelector{
				LocalObjectReference: corev1.LocalObjectReference{Name: workloadName},
				Key:                  "password",
			},
		},
	}
}

// PolicyDecision is what the workspace OWNER's WorkspacePolicy allows,
// resolved by the controller at reconcile time (ADR 0005 § 4.1). A driver
// applies it and never resolves a policy itself. The zero value is the
// fail-closed outcome.
type PolicyDecision struct {
	ClipboardCopy, ClipboardPaste bool
	// Download is the file-transfer download right (session to browser).
	Download bool
	// Watermark is the rendered watermark text; empty means none.
	Watermark string
}

// BuildInput is what the workload builder hands a driver.
type BuildInput struct {
	Workspace *waasv1alpha1.Workspace
	Template  *waasv1alpha1.WorkspaceTemplate
	// WorkloadName also names the workspace's ConfigMap and the
	// pod-namespace copy of its generated password.
	WorkloadName string
	Policy       PolicyDecision
	// Config is this driver's RenderConfig output, rendered once by the
	// controller: Contribute hashes it (the config-hash annotation)
	// instead of rendering it again, so the ConfigMap and the annotation
	// cannot disagree. Nil when the driver has no config file.
	Config map[string]string
	// Env is a LOOKUP VIEW of the desktop container's env, NOT its final
	// order: the merged template and override env plus the generated
	// password when there is one (the kasmvnc sidecar copies the
	// desktop's VNC_PW entry, whatever its source). The builder's order
	// is: merged env (template, then admitted overrides) -> drop every
	// entry named in an Enabled driver's ManagedEnv -> each Enabled
	// driver's PodContribution.Env, in Registry.All order -> the winning
	// Credential.Env LAST (golden kasmvnc-sidecar-on.json: KASM_SVC_*
	// and PULSE_SERVER before VNC_PW).
	Env []corev1.EnvVar
	// Mounts are the desktop container's mounts before any driver's: the
	// home volume, then the template and override passthrough.
	Mounts []corev1.VolumeMount
	// The desktop's effective security contexts (the workspace override
	// when set, else the template's); nil when neither sets one.
	SecurityContext    *corev1.SecurityContext
	PodSecurityContext *corev1.PodSecurityContext
}

// PodContribution is what a driver adds to the pod template. The builder
// appends each list after what it already holds, in the given order.
type PodContribution struct {
	Volumes []corev1.Volume
	// Mounts go on the desktop container.
	Mounts []corev1.VolumeMount
	// Env goes on the desktop container after the ManagedEnv drop and
	// before the generated password (full order: BuildInput.Env), so it
	// wins over any template or override value. Every name must be in
	// the driver's ManagedEnv.
	Env []corev1.EnvVar
	// Sidecars are extra containers, after the desktop.
	Sidecars []corev1.Container
	// Annotations go on the pod template, e.g. the hash of a config
	// mounted from a ConfigMap, so a config change rolls the workload.
	Annotations map[string]string
}
