package driver

import (
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/api/resource"

	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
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
			got := For(proto).Capabilities(tc.grants, nil)
			g := tc.grants
			if got.ClipboardCopy != g.Clipboard.Copy || got.ClipboardPaste != g.Clipboard.Paste ||
				got.ClipboardCopyLock != tc.copyLock || got.ClipboardPasteLock != tc.pasteLock ||
				got.FileUpload != g.Files.Upload || got.FileDownload != g.Files.Download ||
				got.AudioPlayback != g.Audio.Playback || got.Microphone != g.Audio.Microphone ||
				got.Extras != nil {
				t.Errorf("%s on %s: got %+v", tc.name, proto, got)
			}
		}
	}
}

// The sidebar preference is kasmvnc's own extra, read off its own entry's
// options: no other protocol reads it. The contract is presence: the key
// is there on an opt-in, and no map at all otherwise (never a "false").
func TestExtras(t *testing.T) {
	for _, show := range []bool{true, false} {
		for _, proto := range everyProtocol() {
			tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: proto, Options: map[string]string{"showSidebar": strconv.FormatBool(show)}},
			}}}
			d := For(proto)
			caps := d.Capabilities(allGranted, nil)
			d.Extras(tpl, caps)
			var want map[string]string
			if show && proto == "kasmvnc" {
				want = map[string]string{"showSidebar": "true"}
			}
			if !maps.Equal(caps.Extras, want) || (want == nil) != (caps.Extras == nil) {
				t.Errorf("%s with showSidebar=%t: extras %v, want %v", proto, show, caps.Extras, want)
			}
		}
	}
}

// The kasmvnc extra reads the kasmvnc entry, not another entry of a
// (grandfathered) mixed template.
func TestExtrasReadTheKasmVNCEntry(t *testing.T) {
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{
		{Name: "vnc", Options: map[string]string{"showSidebar": "true"}},
		{Name: "kasmvnc"},
	}}}
	d := For("kasmvnc")
	caps := d.Capabilities(allGranted, nil)
	d.Extras(tpl, caps)
	if caps.Extras != nil {
		t.Fatalf("extras %v, want none", caps.Extras)
	}
}

// The operator-generated password of each protocol, under the name the
// operator's driver stores it: none where the operator generates none
// (ssh is remote-only; an unknown name).
func TestGeneratedSecretName(t *testing.T) {
	want := map[string]string{"vnc": "waas-desktop-marc", "rdp": "waas-desktop-marc", "ssh": "", "kasmvnc": "waas-kasm-marc", "selkies": "waas-selkies-marc", "telnet": ""}
	for _, proto := range everyProtocol() {
		if got, listed := For(proto).GeneratedSecretName("marc"), want[proto]; got != listed {
			t.Errorf("%s: generated secret %q, want %q", proto, got, listed)
		}
	}
}

// Only kasmvnc has an operator-rendered config to show.
func TestConfigMapKey(t *testing.T) {
	for _, proto := range everyProtocol() {
		want := ""
		if proto == "kasmvnc" {
			want = "kasmvnc.yaml"
		}
		if got := For(proto).ConfigMapKey(); got != want {
			t.Errorf("%s: config map key %q, want %q", proto, got, want)
		}
	}
}

// A denial nothing applies on the protocol is surfaced, never reported as
// protected (ADR 0005 § 4.2): the cells with enforcement "none", when the
// session's params leave the denied direction switched on. A granted
// right is never flagged, nor a denial a gateway, config or param cell
// applies.
func TestUnenforcedDenials(t *testing.T) {
	playbackOnly := Grants{Audio: auth.AudioGrant{Playback: true}}
	micOnly := Grants{Audio: auth.AudioGrant{Microphone: true}}
	audio := []string{"audio"}
	for _, tc := range []struct {
		name   string
		proto  string
		grants Grants
		params map[string]string
		want   []string
	}{
		// vnc plays sound only with enable-audio (default false).
		{"vnc, audio off by default", "vnc", Grants{}, map[string]string{}, nil},
		{"vnc, enable-audio=false", "vnc", Grants{}, map[string]string{"enable-audio": "false"}, nil},
		{"vnc, enable-audio=true", "vnc", Grants{}, map[string]string{"enable-audio": "true"}, audio},
		{"vnc, enable-audio unparseable", "vnc", Grants{}, map[string]string{"enable-audio": "yes"}, audio},
		// guacd's vnc has no microphone: that denial holds by construction.
		{"vnc has no microphone to deny", "vnc", playbackOnly, map[string]string{"enable-audio": "true", "enable-audio-input": "true"}, nil},
		// rdp plays sound unless disable-audio (default false).
		{"rdp, audio on by default", "rdp", micOnly, map[string]string{}, audio},
		{"rdp, disable-audio=false", "rdp", micOnly, map[string]string{"disable-audio": "false"}, audio},
		{"rdp, disable-audio=true", "rdp", micOnly, map[string]string{"disable-audio": "true"}, nil},
		{"rdp, disable-audio unparseable", "rdp", micOnly, map[string]string{"disable-audio": "yes"}, audio},
		// rdp's microphone needs enable-audio-input (default false).
		{"rdp, microphone off by default", "rdp", playbackOnly, map[string]string{}, nil},
		{"rdp, enable-audio-input=false", "rdp", playbackOnly, map[string]string{"enable-audio-input": "false"}, nil},
		{"rdp, enable-audio-input=true", "rdp", playbackOnly, map[string]string{"enable-audio-input": "true"}, audio},
		{"rdp, enable-audio-input unparseable", "rdp", playbackOnly, map[string]string{"enable-audio-input": "yes"}, audio},
		{"rdp, everything switched off", "rdp", Grants{}, map[string]string{"disable-audio": "true"}, nil},
		// Unresolved params (nil): every direction counts as switched on.
		{"vnc, params unresolved", "vnc", Grants{}, nil, audio},
		{"vnc, params unresolved, no microphone", "vnc", playbackOnly, nil, nil},
		{"rdp, params unresolved, playback denied", "rdp", micOnly, nil, audio},
		{"rdp, params unresolved, microphone denied", "rdp", playbackOnly, nil, audio},
		{"granted on vnc", "vnc", allGranted, map[string]string{"enable-audio": "true"}, nil},
		{"granted on rdp", "rdp", allGranted, map[string]string{"enable-audio-input": "true"}, nil},
		{"ssh carries no audio", "ssh", Grants{}, nil, nil},
		{"kasmvnc applies every denial", "kasmvnc", Grants{}, nil, nil},
		{"selkies applies every denial", "selkies", Grants{}, nil, nil},
		{"an unknown protocol claims nothing", "telnet", Grants{}, nil, nil},
	} {
		if got := For(tc.proto).Capabilities(tc.grants, tc.params).UnenforcedDenials; !slices.Equal(got, tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

// The rule follows the registry, cell by cell: with everything denied and
// the params unresolved, exactly the grant-backed "none" cells are
// flagged, in catalogue order.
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
		if got := For(p.Name).Capabilities(Grants{}, nil).UnenforcedDenials; !slices.Equal(got, want) {
			t.Errorf("%s: got %v, want %v", p.Name, got, want)
		}
		if got := For(p.Name).Capabilities(allGranted, nil).UnenforcedDenials; len(got) != 0 {
			t.Errorf("%s: a granted right is flagged: %v", p.Name, got)
		}
	}
}

// The policy's idle bound reaches the portal on every protocol, which
// applies it; a policy that declares none sends nothing.
func TestIdleDisconnectCapability(t *testing.T) {
	for _, proto := range []string{"vnc", "rdp", "ssh", "kasmvnc", "selkies"} {
		if got := For(proto).Capabilities(Grants{IdleDisconnectAfter: 15 * time.Minute}, nil).IdleDisconnectSeconds; got != 900 {
			t.Errorf("%s: got %d, want 900", proto, got)
		}
		if got := For(proto).Capabilities(Grants{}, nil).IdleDisconnectSeconds; got != 0 {
			t.Errorf("%s: no policy bound must stay absent, got %d", proto, got)
		}
	}
}

// The wire shape: the pre-existing fields keep their names, and the list
// is an array or absent, never null (the portal's types promise an array).
// extras is an object or absent, never null nor {}.
func TestCapabilitiesJSON(t *testing.T) {
	const denied = `{"clipboardCopy":false,"clipboardPaste":false,"clipboardCopyLock":"policy","clipboardPasteLock":"policy",` +
		`"fileUpload":false,"fileDownload":false,"audioPlayback":false,"microphone":false`
	for proto, want := range map[string]string{
		"kasmvnc": denied + `}`,
		"vnc":     denied + `,"unenforcedDenials":["audio"]}`,
	} {
		raw, err := json.Marshal(For(proto).Capabilities(Grants{}, nil))
		if err != nil {
			t.Fatal(err)
		}
		if string(raw) != want {
			t.Errorf("%s:\n got %s\nwant %s", proto, raw, want)
		}
	}

	sidebar := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{
		{Name: "kasmvnc", Options: map[string]string{"showSidebar": "true"}},
	}}}
	for _, tc := range []struct {
		name string
		set  func(*model.SessionCapabilities)
		want string
	}{
		{"kasmvnc sidebar", func(c *model.SessionCapabilities) { For("kasmvnc").Extras(sidebar, c) }, denied + `,"extras":{"showSidebar":"true"}}`},
		{"empty map", func(c *model.SessionCapabilities) { c.Extras = map[string]string{} }, denied + `}`},
	} {
		caps := For("kasmvnc").Capabilities(Grants{}, nil)
		tc.set(caps)
		raw, err := json.Marshal(caps)
		if err != nil {
			t.Fatal(err)
		}
		if string(raw) != tc.want {
			t.Errorf("%s:\n got %s\nwant %s", tc.name, raw, tc.want)
		}
	}
}

// The upload cap the portal shows is the one applied: on kasmvnc the
// smaller of the policy's (wwt) and the template's (the agent, 1Gi by
// default), nothing without the upload right; no other protocol applies
// the policy's.
func TestUploadCap(t *testing.T) {
	template := func(proto string, agent *waasv1alpha2.ProtocolAgent) *waasv1alpha2.WorkspaceTemplate {
		return &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: proto, Agent: agent}}}}
	}
	small := &waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: new(resource.MustParse("1Ki"))}}
	for _, tc := range []struct {
		name  string
		proto string
		files auth.FileTransferGrant
		agent *waasv1alpha2.ProtocolAgent
		want  int64
	}{
		{"policy under the template", "kasmvnc", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 2048}, nil, 2048},
		{"template under the policy", "kasmvnc", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 2048}, small, 1024},
		{"no policy cap", "kasmvnc", auth.FileTransferGrant{Upload: true}, nil, waasagent.DefaultMaxUploadBytes},
		{"upload denied", "kasmvnc", auth.FileTransferGrant{Download: true, MaxUploadBytes: 2048}, nil, 0},
		{"selkies", "selkies", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 2048}, nil, 0},
		{"vnc", "vnc", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 2048}, nil, 0},
	} {
		d := For(tc.proto)
		caps := d.Capabilities(Grants{Files: tc.files}, nil)
		d.Extras(template(tc.proto, tc.agent), caps)
		if caps.FileUploadMaxBytes != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, caps.FileUploadMaxBytes, tc.want)
		}
	}
}
