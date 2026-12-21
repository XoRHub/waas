// Package guacd is the operator driver of the protocols guacd brokers
// (vnc, rdp): one type, instantiated per protocol name. guacd connects
// INTO the desktop on the protocol's own port, so all a driver adds is
// the generated session password.
package guacd

import (
	"slices"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol"
	sharedprotocol "github.com/xorhub/waas/shared/protocol"
)

// passwordEnv is the env the waas-core-images read their session
// password from (the WAAS_ contract).
const passwordEnv = "WAAS_DESKTOP_PASSWORD"

type driver struct {
	name string
}

// New returns the driver of one guacd protocol.
func New(name string) protocol.Driver { return driver{name: name} }

func (d driver) Name() string { return d.name }

// Enabled reads the EFFECTIVE protocols: a legacy template with no
// protocols block serves a synthesized vnc or rdp entry.
func (d driver) Enabled(tpl *waasv1alpha1.WorkspaceTemplate) bool {
	return tpl.Spec.ProtocolNamed(d.name) != nil
}

func (driver) NeedsPolicy() bool { return false }

// Credentials: waas-core-images containers authenticate every guacd
// protocol against ONE VncAuth file (xrdp's libvnc bridge forwards the
// RDP password to Xvnc), so the answer is for the whole template, the
// same from every instance: a password is generated when any guacd entry
// has no credentialsSecretRef and no env provides one. The resolver copy
// is waas-desktop-<workspace>, a name shared with the api-server via
// v1alpha1.DesktopSecretName.
//
// This is the protocol's own view. On a template mixing kasmvnc with
// vnc/rdp (stored before the webhook rejected that: admission never
// re-checks objects already stored) kasmvnc's password wins when it
// generates one, by the registry order: both mechanisms share the
// pod-copy Secret name, so only one may generate.
func (driver) Credentials(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) protocol.Credential {
	eligible := slices.ContainsFunc(tpl.Spec.EffectiveProtocols(), func(p waasv1alpha1.WorkspaceProtocol) bool {
		info, _ := sharedprotocol.Lookup(p.Name)
		return info.Class == sharedprotocol.ClassGuacd && p.CredentialsSecretRef == ""
	})
	return protocol.Credential{
		Generated: tpl.Spec.OS != waasv1alpha1.OSWindows && eligible &&
			protocol.FindEnv(protocol.UnsanitizedEnv(ws, tpl), passwordEnv) == nil,
		SecretName: waasv1alpha1.DesktopSecretName(ws.Name),
		EnvName:    passwordEnv,
		Label:      "desktop",
	}
}

func (driver) RenderConfig(*waasv1alpha1.WorkspaceTemplate, protocol.PolicyDecision) (map[string]string, error) {
	return nil, nil
}

func (driver) Contribute(protocol.BuildInput) protocol.PodContribution {
	return protocol.PodContribution{}
}

func (driver) ServicePorts(*waasv1alpha1.Workspace, *waasv1alpha1.WorkspaceTemplate) []corev1.ServicePort {
	return nil
}

func (driver) ManagedEnv() []string { return nil }
