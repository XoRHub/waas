// Package guacd is the operator driver of the protocols guacd brokers
// (vnc, rdp): one type, instantiated per protocol name. guacd connects
// INTO the desktop on the protocol's own port, so all a driver adds is
// the generated session password and, when the template declares it on
// the driver's entry, the waas-agent (file transfer only).
package guacd

import (
	"slices"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	sharedprotocol "github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
)

// passwordEnv is the env the waas-core-images read their session
// password from (the WAAS_ contract).
const passwordEnv = "WAAS_DESKTOP_PASSWORD"

type driver struct {
	name  string
	agent protocol.AgentConfig
}

// New returns the driver of one guacd protocol; an empty sidecar image
// turns the sidecar off.
func New(name string, agent protocol.AgentConfig) protocol.Driver {
	return driver{name: name, agent: agent}
}

func (d driver) Name() string { return d.name }

// Enabled: the template declares this instance's protocol.
func (d driver) Enabled(tpl *waasv1alpha2.WorkspaceTemplate) bool {
	return tpl.Spec.ProtocolNamed(d.name) != nil
}

func (driver) NeedsPolicy() bool { return false }

// Credentials: waas-core-images containers authenticate every guacd
// protocol against ONE VncAuth file (xrdp's libvnc bridge forwards the
// RDP password to Xvnc), so the answer is for the whole template, the
// same from every instance: a password is generated when any guacd entry
// has no credentialsSecretRef and no env provides one. The resolver copy
// is waas-desktop-<workspace>, a name shared with the api-server via
// v1alpha2.DesktopSecretName.
//
// This is the protocol's own view. On a template mixing kasmvnc with
// vnc/rdp (stored before the webhook rejected that: admission never
// re-checks objects already stored) kasmvnc's password wins when it
// generates one, by the registry order: both mechanisms share the
// pod-copy Secret name, so only one may generate.
func (driver) Credentials(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) protocol.Credential {
	eligible := slices.ContainsFunc(tpl.Spec.Protocols, func(p waasv1alpha2.WorkspaceProtocol) bool {
		info, _ := sharedprotocol.Lookup(p.Name)
		return info.Class == sharedprotocol.ClassGuacd && p.CredentialsSecretRef == ""
	})
	return protocol.Credential{
		Generated: tpl.Spec.OS != waasv1alpha2.OSWindows && eligible &&
			protocol.FindEnv(protocol.MergedEnv(ws, tpl), passwordEnv) == nil,
		SecretName: waasv1alpha2.DesktopSecretName(ws.Name),
		EnvName:    passwordEnv,
		Label:      "desktop",
	}
}

func (driver) RenderConfig(*waasv1alpha2.WorkspaceTemplate, protocol.PolicyDecision) (map[string]string, error) {
	return nil, nil
}

// agentEnabled says whether THIS workspace gets the sidecar from this
// instance (protocol.AgentConfig.Enabled): the one of the template's
// AgentEntry, never the rdp instance.
func (d driver) agentEnabled(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) bool {
	return d.agent.Enabled(ws, tpl, d.name, d.Credentials(ws, tpl))
}

// Contribute adds the waas-agent, files only: guacd carries the sound.
// The sidecar authenticates wwt with the desktop's own session password,
// the one a vnc session resolves, copied from the desktop's
// WAAS_DESKTOP_PASSWORD entry whatever its source.
func (d driver) Contribute(in protocol.BuildInput) protocol.PodContribution {
	pw := protocol.FindEnv(in.Env, passwordEnv)
	if pw == nil || !d.agentEnabled(in.Workspace, in.Template) {
		return protocol.PodContribution{}
	}
	agent := d.agent.AgentContainer(in, *pw)
	agent.Env = append(agent.Env, corev1.EnvVar{Name: waasagent.EnvFilesOnly, Value: "true"})
	return protocol.PodContribution{Sidecars: []corev1.Container{agent}}
}

// ServicePorts is the sidecar's port, when the sidecar is injected.
func (d driver) ServicePorts(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) []corev1.ServicePort {
	if !d.agentEnabled(ws, tpl) {
		return nil
	}
	return protocol.AgentServicePorts()
}

func (driver) ManagedEnv() []string { return nil }
