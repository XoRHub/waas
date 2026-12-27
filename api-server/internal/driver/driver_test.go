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
			got := For(proto).Capabilities(tc.grants)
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
			caps := d.Capabilities(allGranted)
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
	caps := d.Capabilities(allGranted)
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
// protected (ADR 0005 § 4.2). The rule follows the registry, cell by cell:
// with everything denied, exactly the grant-backed "none" cells are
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
		if got := For(p.Name).Capabilities(Grants{}).UnenforcedDenials; !slices.Equal(got, want) {
			t.Errorf("%s: got %v, want %v", p.Name, got, want)
		}
		if got := For(p.Name).Capabilities(allGranted).UnenforcedDenials; len(got) != 0 {
			t.Errorf("%s: a granted right is flagged: %v", p.Name, got)
		}
	}
}

// The policy's idle bound reaches the portal on every protocol, which
// applies it; a policy that declares none sends nothing.
func TestIdleDisconnectCapability(t *testing.T) {
	for _, proto := range []string{"vnc", "rdp", "ssh", "kasmvnc", "selkies"} {
		if got := For(proto).Capabilities(Grants{IdleDisconnectAfter: 15 * time.Minute}).IdleDisconnectSeconds; got != 900 {
			t.Errorf("%s: got %d, want 900", proto, got)
		}
		if got := For(proto).Capabilities(Grants{}).IdleDisconnectSeconds; got != 0 {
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
		"vnc":     denied + `}`,
	} {
		raw, err := json.Marshal(For(proto).Capabilities(Grants{}))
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
		caps := For("kasmvnc").Capabilities(Grants{})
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

// The upload cap the portal shows is the one applied: where the
// waas-agent serves the files (kasmvnc; vnc once its template declares
// the agent), the smaller of the policy's (wwt) and the template's (the
// agent, 1Gi by default), nothing without the upload right; no other
// protocol applies the policy's.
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
		{"vnc, agent not declared", "vnc", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 2048}, nil, 0},
		{"vnc, agent declared", "vnc", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 2048}, &waasv1alpha2.ProtocolAgent{}, 2048},
		{"vnc, template under the policy", "vnc", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 2048}, small, 1024},
	} {
		d := For(tc.proto)
		tpl := template(tc.proto, tc.agent)
		// As the service does: the grants a session without the agent
		// cannot use are dropped first.
		caps := d.Capabilities(Grants{Files: tc.files}.WithoutAgent(&tpl.Spec.Protocols[0], tpl.Spec.AgentServes(tc.proto)))
		d.Extras(tpl, caps)
		if caps.FileUploadMaxBytes != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, caps.FileUploadMaxBytes, tc.want)
		}
	}
}

// The rights only the waas-agent serves follow it: files and audio on
// kasmvnc; on vnc the files alone (guacd carries its sound), and only
// once its entry declares the agent. Never on rdp nor on a windows VM.
func TestWithoutAgent(t *testing.T) {
	off := &waasv1alpha2.ProtocolAgent{Enabled: new(false)}
	declared := &waasv1alpha2.ProtocolAgent{}
	entry := func(name string, agent *waasv1alpha2.ProtocolAgent) waasv1alpha2.WorkspaceProtocol {
		return waasv1alpha2.WorkspaceProtocol{Name: name, Agent: agent}
	}
	for _, tc := range []struct {
		name         string
		os           waasv1alpha2.OSType
		protocols    []waasv1alpha2.WorkspaceProtocol
		session      int
		files, audio bool
	}{
		{"kasmvnc", waasv1alpha2.OSLinux, []waasv1alpha2.WorkspaceProtocol{entry("kasmvnc", nil)}, 0, true, true},
		{"kasmvnc off", waasv1alpha2.OSLinux, []waasv1alpha2.WorkspaceProtocol{entry("kasmvnc", off)}, 0, false, false},
		{"selkies", waasv1alpha2.OSLinux, []waasv1alpha2.WorkspaceProtocol{entry("selkies", nil)}, 0, true, true},
		{"vnc undeclared", waasv1alpha2.OSLinux, []waasv1alpha2.WorkspaceProtocol{entry("vnc", nil)}, 0, false, true},
		{"vnc declared", waasv1alpha2.OSLinux, []waasv1alpha2.WorkspaceProtocol{entry("vnc", declared)}, 0, true, true},
		{"vnc declared off", waasv1alpha2.OSLinux, []waasv1alpha2.WorkspaceProtocol{entry("vnc", off)}, 0, false, true},
		// rdp has no agent feature to drop: its grants are left as they are.
		{"rdp session, vnc declares", waasv1alpha2.OSLinux, []waasv1alpha2.WorkspaceProtocol{entry("vnc", declared), entry("rdp", nil)}, 1, true, true},
		{"windows vnc declared", waasv1alpha2.OSWindows, []waasv1alpha2.WorkspaceProtocol{entry("vnc", declared)}, 0, false, true},
	} {
		spec := &waasv1alpha2.WorkspaceTemplateSpec{OS: tc.os, Protocols: tc.protocols}
		got := allGranted.WithoutAgent(&spec.Protocols[tc.session], spec.AgentServes(spec.Protocols[tc.session].Name))
		if (got.Files != auth.FileTransferGrant{}) != tc.files || (got.Audio != auth.AudioGrant{}) != tc.audio || got.Clipboard != allGranted.Clipboard {
			t.Errorf("%s: got files %+v audio %+v", tc.name, got.Files, got.Audio)
		}
	}
	if got := allGranted.WithoutAgent(nil, false); got != allGranted {
		t.Errorf("no entry: the caller drops the rights itself, got %+v", got)
	}
}
