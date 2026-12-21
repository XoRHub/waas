package protocol

import (
	"slices"
	"testing"
)

// The catalogue order is a contract: every protocol lists its
// capabilities in it, and GET /meta/protocols serves them that way.
func TestCapabilityNamesKeepTheirOrder(t *testing.T) {
	want := []CapabilityName{Clipboard, FileTransfer, Audio, KeyRemap, Resize, Watermark, Printing}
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
					applied = []Enforcement{EnforcedByGateway, EnforcedByConfig}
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
	want := []string{"vnc/audio", "vnc/watermark", "rdp/audio", "rdp/watermark", "ssh/watermark"}
	if !slices.Equal(got, want) {
		t.Fatalf("unenforced decisions = %v, want %v", got, want)
	}
}

// The verified cells (file:line evidence in the registry comments and
// the ADR's capability matrix).
func TestVerifiedCapabilityCells(t *testing.T) {
	for _, tc := range []struct {
		protocol string
		name     CapabilityName
		state    State
		handler  Handler
		enforced Enforcement
	}{
		{"vnc", Clipboard, StateEnforcedByPolicy, HandlerWaaS, EnforcedByGateway},
		{"vnc", FileTransfer, StateUnavailable, "", EnforcedByParam},
		{"vnc", Audio, StateSupported, HandlerNative, EnforcementNone},
		{"vnc", KeyRemap, StateSupported, HandlerWaaS, EnforcementNotApplicable},
		{"vnc", Resize, StateSupported, HandlerWaaS, EnforcementNotApplicable},
		{"rdp", Clipboard, StateEnforcedByPolicy, HandlerWaaS, EnforcedByGateway},
		{"rdp", Audio, StateSupported, HandlerNative, EnforcementNone},
		{"rdp", Resize, StateUnavailable, "", EnforcementNotApplicable},
		{"rdp", Printing, StateUnavailable, "", EnforcedByParam},
		{"ssh", Audio, StateUnavailable, "", EnforcementNotApplicable},
		{"ssh", FileTransfer, StateUnavailable, "", EnforcedByParam},
		{"kasmvnc", Clipboard, StateEnforcedByPolicy, HandlerNative, EnforcedByConfig},
		{"kasmvnc", FileTransfer, StateEnforcedByPolicy, HandlerWaaS, EnforcedByGateway},
		{"kasmvnc", Audio, StateEnforcedByPolicy, HandlerWaaS, EnforcedByGateway},
		{"kasmvnc", KeyRemap, StateUnavailable, "", EnforcementNotApplicable},
		{"kasmvnc", Resize, StateSupported, HandlerNative, EnforcementNotApplicable},
		{"kasmvnc", Watermark, StateEnforcedByPolicy, HandlerNative, EnforcedByConfig},
		{"kasmvnc", Printing, StateEnforcedByPolicy, HandlerNative, EnforcedByConfig},
	} {
		p, _ := Lookup(tc.protocol)
		i := slices.IndexFunc(p.Capabilities, func(c Capability) bool { return c.Name == tc.name })
		if i < 0 {
			t.Errorf("%s/%s: missing", tc.protocol, tc.name)
			continue
		}
		if c := p.Capabilities[i]; c.State != tc.state || c.Handler != tc.handler || c.Enforcement != tc.enforced {
			t.Errorf("%s/%s = %+v, want %s/%q/%s", tc.protocol, tc.name, c, tc.state, tc.handler, tc.enforced)
		}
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
