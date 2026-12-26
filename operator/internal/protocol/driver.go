// Package protocol is the operator face of the protocol driver contract
// (ADR 0005 § 3): what one protocol adds to the objects the operator
// produces for a workspace. The names, classes and placement rules live
// in the shared registry (shared/protocol); a driver only carries
// behavior.
//
// A driver is pure: it reads its arguments and returns values. The
// controller does the I/O (resolving the owner's policy, creating the
// Secrets and the ConfigMap) and assembles the pod, so a driver cannot
// reorder what the other parts of the pod template contribute.
//
// Decisions that constrain this interface:
//   - Admission is NOT a driver face. The webhook and the api-server call
//     ONE shared validation, protocolrules.ValidateTemplate (under
//     operator/pkg, because the api-server cannot import
//     operator/internal/...), which also documents the admission order. A
//     driver method wrapping it would have no caller.
//   - The spec's HasKasmVNC is the one kasmvnc predicate; the kasmvnc
//     driver's Enabled delegates to it (through
//     policy.TemplateHasKasmVNC). The quota math does not read it: it
//     counts the waas-agent from the spec's AgentEntry, since a template
//     can turn the agent off.
//   - guacd is ONE driver type instantiated per in-cluster protocol name
//     (vnc, rdp). Both instances report the same generated
//     WAAS_DESKTOP_PASSWORD credential, so "first driver wins" yields
//     the same env whichever comes first; the credential priority is
//     Registry.All order (exclusive protocols first, so kasmvnc's VNC_PW
//     beats it on a grandfathered kasmvnc+vnc template).
//   - The waas-agent predicate, hence ServicePorts, and every driver's
//     Credentials read the SANITIZED desktop env (MergedEnv, in env.go):
//     a valueFrom override the pod never gets is no password source.
//   - The controller resolves the owner's policy only for a template with
//     an Enabled driver that NeedsPolicy (today: only when the template
//     has kasmvnc), so a guacd reconcile does not pay one more
//     WorkspacePolicy list.
package protocol

import (
	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// AudioPortName names the PulseAudio port on the desktop container and
// the Service. Reserved: no driver port may take it.
const AudioPortName = waasv1alpha2.AudioPortName

// Driver is one protocol's operator-side behavior. The controller only
// calls the methods below Enabled for a template the driver is Enabled on.
type Driver interface {
	// Name is the protocol's name in the shared registry.
	Name() string

	// Enabled reports whether the template declares this protocol (an
	// entry of Spec.Protocols).
	Enabled(tpl *waasv1alpha2.WorkspaceTemplate) bool

	// NeedsPolicy reports whether RenderConfig or Contribute reads the
	// owner's policy. When no Enabled driver does, the controller skips the
	// resolution and hands every driver the zero PolicyDecision.
	NeedsPolicy() bool

	// Credentials says whether this workspace needs an operator-generated
	// password for this protocol, and where it goes. It is the driver's
	// own view: a workspace gets at most one generated password, the one
	// of the first Enabled driver in Registry.All order that asks for it.
	Credentials(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) Credential

	// RenderConfig returns the data of the workspace's ConfigMap (file
	// name to content) for the owner's policy decision, or nil when the
	// protocol has no config file. The controller renders it once per
	// reconcile and hands it to Contribute through BuildInput.Config.
	RenderConfig(tpl *waasv1alpha2.WorkspaceTemplate, policy PolicyDecision) (map[string]string, error)

	// Contribute returns what the protocol adds to the pod template. It
	// must be deterministic and must not modify its input: the pod
	// template is hashed, and a different hash rolls the workload.
	Contribute(in BuildInput) PodContribution

	// ServicePorts returns the Service ports the protocol needs beyond
	// the one port per declared protocol entry, which the controller
	// names after the protocol.
	ServicePorts(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) []corev1.ServicePort

	// ManagedEnv lists the env names the driver owns on the desktop
	// container. When the driver is Enabled, the builder drops EVERY
	// merged template or override entry of these names (not only the
	// first) before it appends the contributions, and admission
	// (protocolrules.ValidateTemplate) must refuse a template that sets one
	// (the conformance suite checks it on the inputs admission accepts).
	ManagedEnv() []string
}

// Credential describes a protocol's session password.
//
// One controller function generates it for every protocol
// (ensureCredential, controller credentials.go). Label carries the name
// the error texts have always used ("creating kasm secret ...",
// "creating desktop secret ...").
type Credential struct {
	// Generated: no explicit source provides the password, so the
	// operator generates one for this workspace. Generated implies a
	// non-empty SecretName and EnvName.
	Generated bool
	// SecretName is the copy next to the Workspace CR, which the
	// api-server resolves at connect time (v1alpha2.KasmSecretName,
	// v1alpha2.SelkiesSecretName, v1alpha2.DesktopSecretName).
	SecretName string
	// EnvName is the env var the desktop image reads the password from.
	EnvName string
	// Label names the credential in error texts: "kasm", "selkies",
	// "desktop".
	Label string
}

// WebCredential is the credential of a protocol whose image authenticates
// its own web endpoint with a password read from the env (kasmvnc,
// selkies): generated when the template serves the protocol with no
// explicit password source for THIS workspace, neither the entry's
// credentialsSecretRef nor the env itself.
func WebCredential(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, name, envName, secretName, label string) Credential {
	entry := tpl.Spec.ProtocolNamed(name)
	return Credential{
		Generated: entry != nil && entry.CredentialsSecretRef == "" &&
			FindEnv(MergedEnv(ws, tpl), envName) == nil,
		SecretName: secretName,
		EnvName:    envName,
		Label:      label,
	}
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
	// MaxCopyBytes and MaxPasteBytes cap one clipboard transfer per
	// direction; 0 means no limit.
	MaxCopyBytes, MaxPasteBytes int64
	// Upload and Download are the file-transfer rights (browser to
	// session, session to browser).
	Upload, Download bool
	// AudioPlayback and Microphone are the audio rights.
	AudioPlayback, Microphone bool
	// Watermark is the policy's watermark template, empty for none, and
	// Username the owner's name it may mention. Rendering one into the
	// other is the driver's: what is safe to draw depends on the protocol.
	Watermark, Username string
	// Settings are the owner's own protocol settings
	// (overrides.protocolSettings), name to value, reduced to what their
	// template and their policy admit today.
	Settings map[string]string
}

// BuildInput is what the workload builder hands a driver.
type BuildInput struct {
	Workspace *waasv1alpha2.Workspace
	Template  *waasv1alpha2.WorkspaceTemplate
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
	// password when there is one (the waas-agent copies the
	// desktop's VNC_PW entry, whatever its source). The builder's order
	// is: merged env (template, then admitted overrides) -> drop every
	// entry named in an Enabled driver's ManagedEnv -> each Enabled
	// driver's PodContribution.Env, in Registry.All order -> the winning
	// Credential.Env LAST (golden waas-agent-on.json: KASM_SVC_*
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
	// When two drivers set the same key, the later one in Registry.All
	// order wins (the builder copies each contribution over the last).
	Annotations map[string]string
}
