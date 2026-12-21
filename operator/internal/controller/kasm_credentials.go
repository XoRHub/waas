package controller

import (
	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/shared/kasmvncsidecar"
)

// kasmCredential is the kasmvnc protocol's generated password (the
// mechanism itself: credentials.go); a temporary bridge until the kasmvnc
// driver (sub-lot 1c-3) takes it over as its Credentials method.
//
// kasmweb/* images authenticate their web endpoint with HTTP Basic
// (fixed user kasm_user, password from the VNC_PW env — deliberately
// NOT renamed to the WAAS_ contract: VNC_PW is the kasmweb images'
// vocabulary, a foreign boundary we do not own). The resolver copy is
// waas-kasm-<workspace>, a name shared with the api-server via
// v1alpha1.KasmSecretName.
func kasmCredential(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) protocol.Credential {
	return protocol.Credential{
		Generated:  kasmPasswordGenerated(ws, tpl),
		SecretName: waasv1alpha1.KasmSecretName(ws.Name),
		EnvName:    kasmvncsidecar.EnvPassword,
		Label:      "kasm",
	}
}

// kasmPasswordGenerated says whether the template serves kasmvnc with no
// explicit password source for THIS workspace.
func kasmPasswordGenerated(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) bool {
	if tpl.Spec.OS == waasv1alpha1.OSWindows {
		return false
	}
	var kasm *waasv1alpha1.WorkspaceProtocol
	for _, p := range tpl.Spec.EffectiveProtocols() {
		if p.Name == string(waasv1alpha1.ProtocolKasmVNC) {
			kasm = &p
			break
		}
	}
	if kasm == nil || kasm.CredentialsSecretRef != "" {
		return false
	}
	return protocol.FindEnv(protocol.UnsanitizedEnv(ws, tpl), kasmvncsidecar.EnvPassword) == nil
}
