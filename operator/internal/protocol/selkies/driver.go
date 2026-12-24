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
	"github.com/xorhub/waas/operator/pkg/selkiescfg"
)

// The operator-managed /dev/shm of selkies pods (protocol.Shm): the
// linuxserver.io documentation asks for 1 GB.
const (
	ShmVolume = "selkies-shm"
	ShmSize   = "1Gi"
)

type driver struct{}

// New returns the selkies driver.
func New() protocol.Driver { return driver{} }

func (driver) Name() string { return string(waasv1alpha2.ProtocolSelkies) }

func (d driver) Enabled(tpl *waasv1alpha2.WorkspaceTemplate) bool {
	return tpl.Spec.ProtocolNamed(d.Name()) != nil
}

// NeedsPolicy: the owner's policy decides every setting Contribute stamps.
func (driver) NeedsPolicy() bool { return true }

func (driver) ManagedEnv() []string { return selkiescfg.ManagedEnv }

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

// Contribute adds /dev/shm and the owner's policy as Selkies settings, in
// selkiescfg.PolicyEnv order. The clipboard and file-transfer values are
// server policies the client cannot widen (checked on a live image: a
// client SETTINGS message is ignored, an upload answers 403); "|locked"
// only exists on booleans.
func (driver) Contribute(in protocol.BuildInput) protocol.PodContribution {
	var out protocol.PodContribution
	out.Volumes, out.Mounts = protocol.Shm(in.Mounts, ShmVolume, ShmSize)

	p := in.Policy
	clipboard := "false"
	switch {
	case p.ClipboardCopy && p.ClipboardPaste:
		clipboard = "true"
	case p.ClipboardCopy:
		clipboard = "out"
	case p.ClipboardPaste:
		clipboard = "in"
	}
	var transfers []string
	if p.Upload {
		transfers = append(transfers, "upload")
	}
	if p.Download {
		transfers = append(transfers, "download")
	}
	if transfers == nil {
		transfers = []string{"none"}
	}
	values := map[string]string{
		selkiescfg.EnvClipboard:     clipboard,
		selkiescfg.EnvFileTransfers: strings.Join(transfers, ","),
		selkiescfg.EnvAudio:         locked(p.AudioPlayback),
		// Selkies drops the microphone with the audio anyway.
		selkiescfg.EnvMicrophone: locked(p.AudioPlayback && p.Microphone),
		selkiescfg.EnvPrinting:   locked(p.Download),
		selkiescfg.EnvSharing:    locked(false),
		// A section with nothing left to offer is hidden.
		selkiescfg.EnvShowClipboard: locked(p.ClipboardCopy || p.ClipboardPaste),
		selkiescfg.EnvShowFiles:     locked(p.Upload || p.Download),
		selkiescfg.EnvShowAudio:     locked(p.AudioPlayback),
		selkiescfg.EnvShowSharing:   locked(false),
	}
	for _, name := range selkiescfg.PolicyEnv {
		out.Env = append(out.Env, corev1.EnvVar{Name: name, Value: values[name]})
	}
	return out
}

// locked renders a Selkies boolean the client's own settings cannot change.
func locked(on bool) string {
	if on {
		return "true|locked"
	}
	return "false|locked"
}
