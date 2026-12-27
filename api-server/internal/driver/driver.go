// Package driver is the API face of the protocol drivers (ADR 0005 § 3):
// what a session of a given protocol reports to the portal. A driver
// applies the connecting user's rights, it never decides them (§ 4.1):
// the policy resolution stays with the service, which hands the result
// over as Grants. The face only carries what a call site consumes; the
// rest of the ADR's sketch (connection resolution, validation, schema)
// lands with the lot that needs it.
package driver

import (
	"time"

	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/protocol"
)

// Grants are the CONNECTING user's session rights, resolved live from
// their WorkspacePolicy at /connect (never the workspace owner's
// reconcile-time decision, which the operator bakes into the workload).
// They are permissions: the zero value denies everything, the fail-closed
// outcome of any resolution failure.
type Grants struct {
	// Clipboard is the effective right, the one the connection token
	// carries: PolicyClipboard clamped by the session's
	// disable-copy/disable-paste params, which only ever restrict.
	Clipboard auth.ClipboardGrant
	// PolicyClipboard is what the policy alone grants; set against
	// Clipboard it names the gate that denied a direction.
	PolicyClipboard auth.ClipboardGrant
	Files           auth.FileTransferGrant
	Audio           auth.AudioGrant
	// IdleDisconnectAfter is the policy's bound on a session without
	// input, applied by the portal; 0 = none.
	IdleDisconnectAfter time.Duration
}

// WithoutAgent drops the rights only the waas-agent serves on the entry's
// protocol when no agent serves the session (served false: turned off,
// never declared on vnc, or the pod runs without the sidecar): the
// policy still grants them, nothing is there to serve them, and the
// portal hides what the capabilities deny. A right the protocol handles
// itself (guacd's audio, everything on selkies) is kept.
func (g Grants) WithoutAgent(entry *waasv1alpha2.WorkspaceProtocol, served bool) Grants {
	if entry == nil || served {
		return g
	}
	info, _ := protocol.Lookup(entry.Name)
	if info.HasAgent(protocol.AgentFiles) {
		g.Files = auth.FileTransferGrant{}
	}
	if info.HasAgent(protocol.AgentAudio) {
		g.Audio = auth.AudioGrant{}
	}
	return g
}

// Driver is one protocol's API face.
type Driver interface {
	// Capabilities builds the session's capability view from the grants.
	Capabilities(g Grants) *model.SessionCapabilities
	// Extras adds what the protocol alone reads off the session's
	// template; only called with a template that resolved and declares
	// the protocol.
	Extras(tpl *waasv1alpha2.WorkspaceTemplate, caps *model.SessionCapabilities)
	// ConfigMapKey is the key of the protocol's operator-rendered config
	// in the workspace's ConfigMap; empty when the protocol has none.
	ConfigMapKey() string
	// GeneratedSecretName names the Secret, next to the Workspace CR,
	// holding the password the operator generates for a workspace of the
	// protocol when no explicit source provides one (the operator
	// driver's Credential.SecretName); empty when it generates none.
	GeneratedSecretName(workspace string) string
}

// For returns the protocol's driver. An unknown name (a session row may
// outlive its protocol) gets the common behavior on an empty registry
// entry: the grants are reported as resolved and nothing
// protocol-specific is added or claimed.
func For(name string) Driver {
	info, _ := protocol.Lookup(name)
	switch name {
	case string(waasv1alpha2.ProtocolKasmVNC):
		return kasmvnc{common{info}}
	case string(waasv1alpha2.ProtocolSelkies):
		return selkies{common{info}}
	}
	return common{info}
}

// common is every guacd protocol's driver, and the base of the others.
type common struct{ info protocol.Info }

// Capabilities reports the effective per-direction rights plus, on each
// denied clipboard direction, WHICH gate denied it — the policy
// (admin-imposed, the user cannot undo it) or the disable-* params (the
// user's own connection setting, undoable + reconnect). File transfer and
// audio are reported as resolved — nothing clamps them — with the
// policy's upload cap where wwt applies it: on the waas-agent's upload
// route, and on the upload streams of a remote endpoint's SFTP.
//
// UnenforcedDenials surfaces what the booleans alone would hide (ADR 0005
// § 4.2): a right the grants deny on a capability whose registry cell
// says nothing applies the decision (enforcement "none"). Only that rule:
// a "config" cell follows the workspace OWNER's reconcile-time decision,
// which can only differ from these grants when someone else connects, and
// /connect is strictly owner-only today.
func (d common) Capabilities(g Grants) *model.SessionCapabilities {
	var unenforced []string
	for _, c := range d.info.Capabilities {
		if c.Enforcement == protocol.EnforcementNone && denies(g, c.Name) {
			unenforced = append(unenforced, string(c.Name))
		}
	}
	var uploadCap int64
	if g.Files.Upload && (d.info.HasAgent(protocol.AgentFiles) || d.info.RemoteSFTP) {
		uploadCap = g.Files.MaxUploadBytes
	}
	return &model.SessionCapabilities{
		UnenforcedDenials:  unenforced,
		FileUploadMaxBytes: uploadCap,
		ClipboardCopy:      g.Clipboard.Copy,
		ClipboardPaste:     g.Clipboard.Paste,
		ClipboardCopyLock:  clipboardLock(g.PolicyClipboard.Copy, g.Clipboard.Copy),
		ClipboardPasteLock: clipboardLock(g.PolicyClipboard.Paste, g.Clipboard.Paste),
		FileUpload:         g.Files.Upload,
		FileDownload:       g.Files.Download,
		AudioPlayback:      g.Audio.Playback,
		Microphone:         g.Audio.Microphone,

		IdleDisconnectSeconds: int64(g.IdleDisconnectAfter.Seconds()),
	}
}

// denies reports whether the grants deny a right on the capability.
// Capabilities no session grant decides (key remap, resize; the
// watermark, the clipboard size limit, the upload limit and the idle
// disconnect, obligations) are never a denial.
func denies(g Grants, c protocol.CapabilityName) bool {
	switch c {
	case protocol.Clipboard:
		return !g.Clipboard.Copy || !g.Clipboard.Paste
	case protocol.FileTransfer:
		return !g.Files.Upload || !g.Files.Download
	case protocol.Audio:
		return !g.Audio.Playback || !g.Audio.Microphone
	}
	return false
}

// Extras lowers the upload cap to the template's, which the agent
// applies: the portal shows the smaller of the two.
func (d common) Extras(tpl *waasv1alpha2.WorkspaceTemplate, caps *model.SessionCapabilities) {
	if !caps.FileUpload || !d.info.HasAgent(protocol.AgentFiles) || !tpl.Spec.AgentServes(d.info.Name) {
		return
	}
	if agentCap := tpl.Spec.AgentEntry().Agent.MaxUploadBytes(); caps.FileUploadMaxBytes == 0 || agentCap < caps.FileUploadMaxBytes {
		caps.FileUploadMaxBytes = agentCap
	}
}

func (common) ConfigMapKey() string { return "" }

// GeneratedSecretName: vnc and rdp share one desktop password per
// workspace; nothing is generated for a protocol no template declares.
func (d common) GeneratedSecretName(workspace string) string {
	if !d.info.InCluster() {
		return ""
	}
	return waasv1alpha2.DesktopSecretName(workspace)
}

// clipboardLock: the policy wins the label when both gates deny —
// removing the param would change nothing.
func clipboardLock(policyAllows, effective bool) model.ClipboardLock {
	switch {
	case effective:
		return ""
	case policyAllows:
		return model.ClipboardLockParams
	default:
		return model.ClipboardLockPolicy
	}
}

type kasmvnc struct{ common }

// Extras: showSidebar when the template's kasmvnc entry opts in to
// KasmVNC's native sidebar in the viewer (options.showSidebar).
func (d kasmvnc) Extras(tpl *waasv1alpha2.WorkspaceTemplate, caps *model.SessionCapabilities) {
	if entry := tpl.Spec.ProtocolNamed(d.info.Name); entry != nil && entry.Options["showSidebar"] == "true" {
		caps.Extras = map[string]string{"showSidebar": "true"}
	}
	d.common.Extras(tpl, caps)
}

func (kasmvnc) ConfigMapKey() string { return kasmcfg.ConfigKey }

func (kasmvnc) GeneratedSecretName(workspace string) string {
	return waasv1alpha2.KasmSecretName(workspace)
}

// selkies: Selkies applies the rights itself, from the owner's policy the
// operator stamps on its env; only the credential is its own here.
type selkies struct{ common }

func (selkies) GeneratedSecretName(workspace string) string {
	return waasv1alpha2.SelkiesSecretName(workspace)
}
