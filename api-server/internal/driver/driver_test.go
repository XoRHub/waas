package driver

import (
	"testing"

	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/protocol"
)

// Every protocol, plus a name the registry does not know (a session row
// may outlive its protocol): a driver always exists.
func everyProtocol() []string { return append(protocol.Names(), "telnet") }

var allGranted = Grants{
	Clipboard:       auth.ClipboardGrant{Copy: true, Paste: true},
	PolicyClipboard: auth.ClipboardGrant{Copy: true, Paste: true},
	Files:           auth.FileTransferGrant{Upload: true, Download: true},
	Audio:           auth.AudioGrant{Playback: true, Microphone: true},
}

// The grants land in the capabilities as they are, on every protocol: a
// driver applies rights, it never decides them. A denied clipboard
// direction names its gate; the policy wins the label when both deny.
func TestCapabilitiesMirrorTheGrants(t *testing.T) {
	for _, tc := range []struct {
		name                string
		grants              Grants
		copyLock, pasteLock model.ClipboardLock
	}{
		{name: "everything granted", grants: allGranted},
		{name: "zero value denies everything", copyLock: model.ClipboardLockPolicy, pasteLock: model.ClipboardLockPolicy},
		{name: "params clamp copy, the policy denies paste",
			grants: Grants{
				PolicyClipboard: auth.ClipboardGrant{Copy: true},
				Files:           auth.FileTransferGrant{Upload: true},
				Audio:           auth.AudioGrant{Microphone: true},
			},
			copyLock: model.ClipboardLockParams, pasteLock: model.ClipboardLockPolicy},
		{name: "one direction each",
			grants: Grants{
				Clipboard:       auth.ClipboardGrant{Paste: true},
				PolicyClipboard: auth.ClipboardGrant{Paste: true},
				Files:           auth.FileTransferGrant{Download: true},
				Audio:           auth.AudioGrant{Playback: true},
			},
			copyLock: model.ClipboardLockPolicy},
	} {
		for _, proto := range everyProtocol() {
			got := For(proto).Capabilities(tc.grants)
			g := tc.grants
			if got.ClipboardCopy != g.Clipboard.Copy || got.ClipboardPaste != g.Clipboard.Paste ||
				got.ClipboardCopyLock != tc.copyLock || got.ClipboardPasteLock != tc.pasteLock ||
				got.FileUpload != g.Files.Upload || got.FileDownload != g.Files.Download ||
				got.AudioPlayback != g.Audio.Playback || got.Microphone != g.Audio.Microphone ||
				got.KasmVNCShowSidebar {
				t.Errorf("%s on %s: got %+v", tc.name, proto, got)
			}
		}
	}
}

// The sidebar preference is kasmvnc's own extra: no other protocol reads
// it off the template.
func TestExtras(t *testing.T) {
	for _, show := range []bool{true, false} {
		tpl := &waasv1alpha1.WorkspaceTemplate{Spec: waasv1alpha1.WorkspaceTemplateSpec{KasmVNCShowSidebar: show}}
		for _, proto := range everyProtocol() {
			d := For(proto)
			caps := d.Capabilities(allGranted)
			d.Extras(tpl, caps)
			if want := show && proto == "kasmvnc"; caps.KasmVNCShowSidebar != want {
				t.Errorf("%s with showSidebar=%t: sidebar %t, want %t", proto, show, caps.KasmVNCShowSidebar, want)
			}
		}
	}
}
