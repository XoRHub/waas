// Package driver is the API face of the protocol drivers (ADR 0005 § 3):
// what a session of a given protocol reports to the portal. A driver
// applies the connecting user's rights, it never decides them (§ 4.1):
// the policy resolution stays with the service, which hands the result
// over as Grants. The face only carries what a call site consumes; the
// rest of the ADR's sketch (connection resolution, validation, schema)
// lands with the lot that needs it.
package driver

import (
	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/shared/auth"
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
}

// Driver is one protocol's API face.
type Driver interface {
	// Capabilities builds the session's capability view from the grants.
	Capabilities(g Grants) *model.SessionCapabilities
	// Extras adds what the protocol alone reads off the session's
	// template; only called with a template that resolved and declares
	// the protocol.
	Extras(tpl *waasv1alpha1.WorkspaceTemplate, caps *model.SessionCapabilities)
}

// For returns the protocol's driver. An unknown name (a session row may
// outlive its protocol) gets the common behavior: the grants are reported
// as resolved and nothing protocol-specific is added.
func For(name string) Driver {
	if name == string(waasv1alpha1.ProtocolKasmVNC) {
		return kasmvnc{}
	}
	return common{}
}

// common is every guacd protocol's driver, and the base of the others.
type common struct{}

// Capabilities reports the effective per-direction rights plus, on each
// denied clipboard direction, WHICH gate denied it — the policy
// (admin-imposed, the user cannot undo it) or the disable-* params (the
// user's own connection setting, undoable + reconnect). File transfer and
// audio are reported as resolved — nothing clamps them.
func (common) Capabilities(g Grants) *model.SessionCapabilities {
	return &model.SessionCapabilities{
		ClipboardCopy:      g.Clipboard.Copy,
		ClipboardPaste:     g.Clipboard.Paste,
		ClipboardCopyLock:  clipboardLock(g.PolicyClipboard.Copy, g.Clipboard.Copy),
		ClipboardPasteLock: clipboardLock(g.PolicyClipboard.Paste, g.Clipboard.Paste),
		FileUpload:         g.Files.Upload,
		FileDownload:       g.Files.Download,
		AudioPlayback:      g.Audio.Playback,
		Microphone:         g.Audio.Microphone,
	}
}

func (common) Extras(*waasv1alpha1.WorkspaceTemplate, *model.SessionCapabilities) {}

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

// Extras: whether the viewer shows KasmVNC's native sidebar, a template
// preference.
func (kasmvnc) Extras(tpl *waasv1alpha1.WorkspaceTemplate, caps *model.SessionCapabilities) {
	caps.KasmVNCShowSidebar = tpl.Spec.KasmVNCShowSidebar
}
