package protocol

import (
	"slices"
	"strings"
	"testing"
)

// The catalogue order is a contract: every protocol lists its
// capabilities in it, and GET /meta/protocols serves them that way.
func TestCapabilityNamesKeepTheirOrder(t *testing.T) {
	want := []CapabilityName{Clipboard, FileTransfer, Audio, KeyRemap, Resize, Watermark, Printing, ClipboardLimit, UploadLimit, IdleDisconnect}
	if got := CapabilityNames(); !slices.Equal(got, want) {
		t.Fatalf("CapabilityNames() = %v, want %v", got, want)
	}
}

// Every protocol declares every capability, once, in catalogue order,
// with values the API can serve as they are.
func TestEveryProtocolDeclaresEveryCapability(t *testing.T) {
	for _, p := range All() {
		got := make([]CapabilityName, 0, len(p.Capabilities))
		for _, c := range p.Capabilities {
			got = append(got, c.Name)
		}
		if want := CapabilityNames(); !slices.Equal(got, want) {
			t.Errorf("%s: capabilities %v, want %v", p.Name, got, want)
		}
	}
}

// The state, the handler, the reason and the enforcement must tell one
// story (ADR 0005 § 4.3-4.4): an unavailable capability says why and has
// no handler; an available one has a handler and no reason;
// enforced-by-policy means something actually applies the decision; a
// supported capability applies none (ungoverned, or a gap to surface).
func TestCapabilityEntriesAreConsistent(t *testing.T) {
	for _, p := range All() {
		for _, c := range p.Capabilities {
			where := p.Name + "/" + string(c.Name)
			switch c.State {
			case StateUnavailable:
				if c.Reason == "" || c.Handler != "" {
					t.Errorf("%s: unavailable needs a reason and no handler: %+v", where, c)
				}
				if !slices.Contains([]Enforcement{EnforcedByParam, EnforcementNone, EnforcementNotApplicable}, c.Enforcement) {
					t.Errorf("%s: unavailable cannot be enforced by %q", where, c.Enforcement)
				}
			case StateEnforcedByPolicy, StateSupported:
				if c.Reason != "" || (c.Handler != HandlerNative && c.Handler != HandlerWaaS) {
					t.Errorf("%s: an available capability needs a handler and no reason: %+v", where, c)
				}
				applied := []Enforcement{EnforcementNone, EnforcementNotApplicable}
				if c.State == StateEnforcedByPolicy {
					applied = []Enforcement{EnforcedByGateway, EnforcedByConfig, EnforcedByPortal}
				}
				if !slices.Contains(applied, c.Enforcement) {
					t.Errorf("%s: %s cannot be enforced by %q", where, c.State, c.Enforcement)
				}
			default:
				t.Errorf("%s: unknown state %q", where, c.State)
			}
			// Key remap and resize carry no policy decision: nothing to enforce.
			if (c.Name == KeyRemap || c.Name == Resize) && c.Enforcement != EnforcementNotApplicable {
				t.Errorf("%s: an ungoverned capability has nothing to enforce: %+v", where, c)
			}
		}
	}
}

// The policy decisions nothing applies today (ADR 0005 § Unenforced
// denials): lot 2b surfaces exactly these, so a new gap, or a closed one,
// must show up here and in the ADR together.
func TestUnenforcedDecisions(t *testing.T) {
	var got []string
	for _, p := range All() {
		for _, c := range p.Capabilities {
			if c.Enforcement == EnforcementNone {
				got = append(got, p.Name+"/"+string(c.Name))
			}
		}
	}
	want := []string{
		"vnc/watermark", "vnc/clipboardLimit",
		"rdp/watermark", "rdp/clipboardLimit", "rdp/uploadLimit",
		"ssh/watermark", "ssh/clipboardLimit",
		"selkies/watermark", "selkies/clipboardLimit", "selkies/uploadLimit",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("unenforced decisions = %v, want %v", got, want)
	}
}

// The website's support matrix prints these: none may be missing.
func TestEveryCapabilityIsDocumented(t *testing.T) {
	for _, n := range CapabilityNames() {
		if d := DocOf(n); d.Label == "" || d.Description == "" {
			t.Errorf("%s: no label or description", n)
		}
	}
}

// A supported cell nothing enforces must say the policy is not applied,
// before its caveat.
func TestNoteOfNamesTheUnenforcedPolicy(t *testing.T) {
	got := NoteOf("vnc", supported(Audio, HandlerNative, EnforcementNone))
	if !strings.HasPrefix(got, "the WorkspacePolicy's audio decision is not applied to this protocol; playback only") {
		t.Errorf("audio note = %q", got)
	}
	if got := NoteOf("vnc", guacdClipboard); got != "" {
		t.Errorf("clipboard note = %q, want none", got)
	}
}

func TestCapabilitiesAreCopies(t *testing.T) {
	All()[0].Capabilities[0].State = "mutated"
	p, _ := Lookup("vnc")
	p.Capabilities[0].State = "mutated"
	if All()[0].Capabilities[0].State == "mutated" {
		t.Fatal("a caller mutated the registry's capabilities")
	}
}

// The portal remaps keys where it sits on the keys' way out: in the guacd
// client, and in the wrapper page of a KasmVNC session. Selkies has no
// such place, and says so.
func TestKeyRemapIsThePortalsWhereItCanBe(t *testing.T) {
	for _, p := range All() {
		i := slices.IndexFunc(p.Capabilities, func(c Capability) bool { return c.Name == KeyRemap })
		c := p.Capabilities[i]
		if p.Name == "selkies" {
			if c.State != StateUnavailable {
				t.Errorf("selkies: key remap = %+v, want unavailable", c)
			}
			continue
		}
		if c != guacdKeyRemap {
			t.Errorf("%s: key remap = %+v, want %+v", p.Name, c, guacdKeyRemap)
		}
	}
}
