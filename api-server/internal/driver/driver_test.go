package driver

import (
	"encoding/json"
	"slices"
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

// A denial nothing applies on the protocol is surfaced, never reported as
// protected (ADR 0005 § 4.2): the cells with enforcement "none". A granted
// right is never flagged, nor a denial a gateway, config or param cell
// applies.
func TestUnenforcedDenials(t *testing.T) {
	playbackOnly := Grants{Audio: auth.AudioGrant{Playback: true}}
	for _, tc := range []struct {
		name   string
		proto  string
		grants Grants
		want   []string
	}{
		{"vnc plays sound whatever the grant", "vnc", Grants{}, []string{"audio"}},
		{"rdp too", "rdp", Grants{}, []string{"audio"}},
		// guacd's vnc has no microphone: that denial holds by construction.
		{"vnc has no microphone to deny", "vnc", playbackOnly, nil},
		{"rdp's microphone is not gated", "rdp", playbackOnly, []string{"audio"}},
		{"rdp playback denied alone", "rdp", Grants{Audio: auth.AudioGrant{Microphone: true}}, []string{"audio"}},
		{"granted on vnc", "vnc", allGranted, nil},
		{"granted on rdp", "rdp", allGranted, nil},
		{"ssh carries no audio", "ssh", Grants{}, nil},
		{"kasmvnc applies every denial", "kasmvnc", Grants{}, nil},
		{"an unknown protocol claims nothing", "telnet", Grants{}, nil},
	} {
		if got := For(tc.proto).Capabilities(tc.grants).UnenforcedDenials; !slices.Equal(got, tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

// The rule follows the registry, cell by cell: with everything denied,
// exactly the grant-backed "none" cells are flagged, in catalogue order.
func TestUnenforcedDenialsFollowTheRegistry(t *testing.T) {
	// The capabilities a session grant decides; the watermark is an
	// obligation, not a grant.
	grantBacked := map[protocol.CapabilityName]bool{protocol.Clipboard: true, protocol.FileTransfer: true, protocol.Audio: true}
	for _, p := range protocol.All() {
		var want []string
		for _, c := range p.Capabilities {
			if c.Enforcement == protocol.EnforcementNone && grantBacked[c.Name] {
				want = append(want, string(c.Name))
			}
		}
		if got := For(p.Name).Capabilities(Grants{}).UnenforcedDenials; !slices.Equal(got, want) {
			t.Errorf("%s: got %v, want %v", p.Name, got, want)
		}
		if got := For(p.Name).Capabilities(allGranted).UnenforcedDenials; len(got) != 0 {
			t.Errorf("%s: a granted right is flagged: %v", p.Name, got)
		}
	}
}

// The wire shape: the pre-existing fields keep their names, and the list
// is an array or absent, never null (the portal's types promise an array).
func TestCapabilitiesJSON(t *testing.T) {
	const denied = `{"clipboardCopy":false,"clipboardPaste":false,"clipboardCopyLock":"policy","clipboardPasteLock":"policy",` +
		`"fileUpload":false,"fileDownload":false,"audioPlayback":false,"microphone":false`
	for proto, want := range map[string]string{
		"kasmvnc": denied + `}`,
		"vnc":     denied + `,"unenforcedDenials":["audio"]}`,
	} {
		raw, err := json.Marshal(For(proto).Capabilities(Grants{}))
		if err != nil {
			t.Fatal(err)
		}
		if string(raw) != want {
			t.Errorf("%s:\n got %s\nwant %s", proto, raw, want)
		}
	}
}
