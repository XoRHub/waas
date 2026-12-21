package controller

import (
	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol"
)

// desktopPasswordEnv is the env the waas-core-images read their session
// password from (the WAAS_ contract).
const desktopPasswordEnv = "WAAS_DESKTOP_PASSWORD"

// desktopCredential is the vnc and rdp protocols' generated password
// (the mechanism itself: credentials.go); a temporary bridge until the
// guacd driver (sub-lot 1c-3) takes it over as its Credentials method.
//
// waas-core-images containers authenticate both protocols against ONE
// VncAuth file (xrdp's libvnc bridge forwards the RDP password to Xvnc),
// so the answer is the same for vnc and for rdp, and a workspace gets
// one password whether it exposes vnc, rdp, or both. The resolver copy
// is waas-desktop-<workspace>, a name shared with the api-server via
// v1alpha1.DesktopSecretName.
//
// This is the protocol's own view. On a template mixing kasmvnc with
// vnc/rdp (stored before the webhook rejected that: admission never
// re-checks objects already stored) kasmvnc's password wins when it
// generates one, by the order of generatedCredential: both mechanisms
// share the pod-copy Secret name, so only one may generate.
func desktopCredential(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) protocol.Credential {
	return protocol.Credential{
		Generated:  desktopPasswordGenerated(ws, tpl),
		SecretName: waasv1alpha1.DesktopSecretName(ws.Name),
		EnvName:    desktopPasswordEnv,
		Label:      "desktop",
	}
}

// desktopPasswordGenerated says whether the template serves vnc or rdp
// with no explicit password source for THIS workspace. One answer for
// the whole workspace, never per protocol: the container has a single
// session password.
func desktopPasswordGenerated(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) bool {
	if tpl.Spec.OS == waasv1alpha1.OSWindows {
		return false
	}
	eligible := false
	for _, p := range tpl.Spec.EffectiveProtocols() {
		if (p.Name == string(waasv1alpha1.ProtocolVNC) || p.Name == string(waasv1alpha1.ProtocolRDP)) &&
			p.CredentialsSecretRef == "" {
			eligible = true
			break
		}
	}
	if !eligible {
		return false
	}
	for _, env := range overrideEnvOf(ws, tpl) {
		if env.Name == desktopPasswordEnv {
			return false
		}
	}
	return true
}
