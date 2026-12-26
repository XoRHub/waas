// Package selkies is the operator driver of the selkies protocol, the
// native web endpoint of the linuxserver.io Selkies images: the generated
// HTTP Basic PASSWORD and the owner's policy stamped on the Selkies
// settings. Selkies handles clipboard, files and audio itself, so there
// is no sidecar and no config file.
package selkies

import (
	"strings"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/selkiescfg"
)

// The operator-managed /dev/shm of selkies pods (protocol.Shm): the
// linuxserver.io documentation asks for 1 GB.
const (
	ShmVolume = "selkies-shm"
	ShmSize   = "1Gi"
)

const protocolName = string(waasv1alpha2.ProtocolSelkies)

type driver struct{}

// New returns the selkies driver.
func New() protocol.Driver { return driver{} }

func (driver) Name() string { return protocolName }

func (d driver) Enabled(tpl *waasv1alpha2.WorkspaceTemplate) bool {
	return tpl.Spec.ProtocolNamed(d.Name()) != nil
}

// NeedsPolicy: the owner's policy decides every setting Contribute stamps.
func (driver) NeedsPolicy() bool { return true }

func (driver) ManagedEnv() []string { return params.ManagedEnv(protocolName) }

// Credentials: the images serve their web endpoint without any
// authentication unless PASSWORD is set, then HTTP Basic (user
// CUSTOM_USER, abc by default). Generated when the template serves
// selkies with no explicit password source for THIS workspace, as for
// kasmvnc; wwt injects the pair. Admission refuses a template whose
// explicit source leaves PASSWORD unset (protocolrules).
func (d driver) Credentials(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) protocol.Credential {
	return protocol.WebCredential(ws, tpl, d.Name(), selkiescfg.EnvPassword, waasv1alpha2.SelkiesSecretName(ws.Name), "selkies")
}

// RenderConfig: Selkies is configured through its environment only.
func (driver) RenderConfig(*waasv1alpha2.WorkspaceTemplate, protocol.PolicyDecision) (map[string]string, error) {
	return nil, nil
}

func (driver) ServicePorts(*waasv1alpha2.Workspace, *waasv1alpha2.WorkspaceTemplate) []corev1.ServicePort {
	return nil
}

// Contribute adds /dev/shm and the catalogue's env: the owner's policy as
// Selkies settings, and what WaaS forces. The clipboard and file-transfer
// values are server policies the client cannot widen (checked on a live
// image: a client SETTINGS message is ignored, an upload answers 403).
func (driver) Contribute(in protocol.BuildInput) protocol.PodContribution {
	var out protocol.PodContribution
	out.Volumes, out.Mounts = protocol.Shm(in.Mounts, ShmVolume, ShmSize)
	out.Env = protocol.CatalogueEnv(protocolName, in.Policy, policyValues)
	return out
}

// policyValues converts the owner's policy decision into the value of each
// policy setting of the catalogue.
var policyValues = map[string]func(protocol.PolicyDecision) any{
	"SELKIES_ENABLE_CLIPBOARD": func(p protocol.PolicyDecision) any {
		switch {
		case p.ClipboardCopy && p.ClipboardPaste:
			return "true"
		case p.ClipboardCopy:
			return "out"
		case p.ClipboardPaste:
			return "in"
		}
		return "false"
	},
	"SELKIES_FILE_TRANSFERS": func(p protocol.PolicyDecision) any {
		var transfers []string
		if p.Upload {
			transfers = append(transfers, "upload")
		}
		if p.Download {
			transfers = append(transfers, "download")
		}
		if transfers == nil {
			return "none"
		}
		return strings.Join(transfers, ",")
	},
	"SELKIES_AUDIO_ENABLED": func(p protocol.PolicyDecision) any { return locked(p.AudioPlayback) },
	// Selkies drops the microphone with the audio anyway.
	"SELKIES_MICROPHONE_ENABLED": func(p protocol.PolicyDecision) any { return locked(p.AudioPlayback && p.Microphone) },
	"SELKIES_PRINTING_ENABLED":   func(p protocol.PolicyDecision) any { return locked(p.Download) },
	// A sidebar section with nothing left to offer is hidden.
	"SELKIES_UI_SIDEBAR_SHOW_CLIPBOARD":      func(p protocol.PolicyDecision) any { return locked(p.ClipboardCopy || p.ClipboardPaste) },
	"SELKIES_UI_SIDEBAR_SHOW_FILES":          func(p protocol.PolicyDecision) any { return locked(p.Upload || p.Download) },
	"SELKIES_UI_SIDEBAR_SHOW_AUDIO_SETTINGS": func(p protocol.PolicyDecision) any { return locked(p.AudioPlayback) },
}

// locked renders a Selkies boolean the client's own settings cannot change.
func locked(on bool) string {
	if on {
		return "true|locked"
	}
	return "false|locked"
}
