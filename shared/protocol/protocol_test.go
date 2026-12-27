package protocol

import (
	"slices"
	"testing"
)

// The order is a contract: GET /meta/protocols and the catalog's
// canonical protocol order both follow it.
func TestNamesKeepTheirOrder(t *testing.T) {
	if got, want := Names(), []string{"vnc", "rdp", "ssh", "kasmvnc", "selkies"}; !slices.Equal(got, want) {
		t.Fatalf("Names() = %v, want %v", got, want)
	}
}

func TestRegistryEntriesAreWellFormed(t *testing.T) {
	seen := map[string]bool{}
	for _, p := range All() {
		if p.Name == "" || seen[p.Name] {
			t.Errorf("protocol name %q is empty or declared twice", p.Name)
		}
		seen[p.Name] = true
		if p.Class != ClassGuacd && p.Class != ClassAnnex {
			t.Errorf("%s: unknown class %q", p.Name, p.Class)
		}
		for _, os := range p.InClusterOS {
			if os != OSLinux && os != OSWindows {
				t.Errorf("%s: unknown OS %q", p.Name, os)
			}
		}
		if !p.InCluster() && !p.RemoteAllowed {
			t.Errorf("%s: served neither in-cluster nor remotely", p.Name)
		}
		// Exclusive is a template rule (the template's only protocol):
		// it means nothing for a protocol no template can declare. It
		// also only exists for annex protocols — every guacd protocol
		// shares the one guacd stack, so they combine freely.
		if p.Exclusive && (!p.InCluster() || p.Class != ClassAnnex) {
			t.Errorf("%s: Exclusive only makes sense for an in-cluster annex protocol", p.Name)
		}
	}
}

// The rules themselves are cross-checked against their enforcers:
// TestTemplateWebhookFollowsTheSharedRegistry (operator webhook: OS and
// exclusivity), TestValidateRemoteProtocolNameFollowsTheRegistry
// (api-server: RemoteAllowed), TestCRDProtocolEnumsMatchTheRegistry
// (CRD enums: InCluster).

// ssh only serves remote workspaces: it is the one name the CRD enums
// leave out.
func TestInClusterNames(t *testing.T) {
	if got, want := InClusterNames(), []string{"vnc", "rdp", "kasmvnc", "selkies"}; !slices.Equal(got, want) {
		t.Fatalf("InClusterNames() = %v, want %v", got, want)
	}
}

// Today's image-profile users (ADR 0005 § 5), which lots 1-4 keep: rdp
// (a windows VM) and ssh (remote machines) have no fixed account.
func TestDefaultUsers(t *testing.T) {
	want := map[string]string{"vnc": "waas_user", "rdp": "", "ssh": "", "kasmvnc": "kasm_user", "selkies": "abc"}
	for _, p := range All() {
		if user, listed := want[p.Name]; !listed || p.DefaultUser != user {
			t.Errorf("%s: default user %q, want %q (listed: %t)", p.Name, p.DefaultUser, user, listed)
		}
	}
}

// Today's default ports, which the portal hard-coded before lot 4
// (TemplateDialog DEFAULT_PORTS, RemoteWorkspaceDialog REMOTE_DEFAULT_PORTS):
// vnc differs, the waas images serve display :1 (5901) while a remote
// machine's VNC server listens on the standard 5900. A port is set
// exactly where the protocol can be declared.
func TestDefaultPorts(t *testing.T) {
	want := map[string][2]int{"vnc": {5901, 5900}, "rdp": {3389, 3389}, "ssh": {0, 22}, "kasmvnc": {6901, 0}, "selkies": {3000, 0}}
	for _, p := range All() {
		if ports, listed := want[p.Name]; !listed || p.TemplateDefaultPort != ports[0] || p.RemoteDefaultPort != ports[1] {
			t.Errorf("%s: default ports %d/%d, want %v (listed: %t)", p.Name, p.TemplateDefaultPort, p.RemoteDefaultPort, ports, listed)
		}
		if (p.TemplateDefaultPort != 0) != p.InCluster() || (p.RemoteDefaultPort != 0) != p.RemoteAllowed {
			t.Errorf("%s: a default port must exist exactly where the protocol can be declared", p.Name)
		}
	}
}

// Only kasmvnc reads a config file of its own (kasmvnc.yaml) and a viewer
// option (its native sidebar, ADR 0005 § 6, Q7); the guacd protocols are
// tuned through params, selkies through the template's env.
func TestConfigAndOptionDeclarations(t *testing.T) {
	want := map[string][]string{"vnc": nil, "rdp": nil, "ssh": nil, "kasmvnc": {"showSidebar"}, "selkies": nil}
	for _, p := range All() {
		options, listed := want[p.Name]
		if !listed || p.ConfigAllowed != (p.Name == "kasmvnc") || !slices.Equal(p.OptionKeys, options) {
			t.Errorf("%s: configAllowed=%t optionKeys=%v, want options %v (listed: %t)", p.Name, p.ConfigAllowed, p.OptionKeys, options, listed)
		}
	}
}

// Only the waas-agent reads an image profile's uid/gid (its fallback
// identity); the template webhook refuses them elsewhere off this flag.
func TestReadsProfileIdentityDeclaration(t *testing.T) {
	for _, p := range All() {
		if p.ReadsProfileIdentity != (p.Name == "kasmvnc") {
			t.Errorf("%s: readsProfileIdentity=%t", p.Name, p.ReadsProfileIdentity)
		}
	}
}

// kasmvnc workloads get the waas-agent (file transfer and audio) by
// default; vnc gets its file transfer alone (guacd carries its sound),
// and only on declaration. The template webhook refuses an agent
// block elsewhere off this list.
func TestAgentFeatureDeclarations(t *testing.T) {
	for _, p := range All() {
		optIn := p.Name == "vnc"
		if p.HasAgent(AgentFiles) != (p.Name == "kasmvnc" || optIn) || p.HasAgent(AgentAudio) != (p.Name == "kasmvnc") || p.AgentOptIn != optIn {
			t.Errorf("%s: agentFeatures=%v optIn=%t", p.Name, p.AgentFeatures, p.AgentOptIn)
		}
	}
}

// The home of each protocol's in-cluster images, where a template's home
// volume lands by default; empty means the waas-core-images convention.
func TestHomeDirs(t *testing.T) {
	want := map[string]string{"vnc": "", "rdp": "", "ssh": "", "kasmvnc": "/home/kasm-user", "selkies": "/config"}
	for _, p := range All() {
		if home, listed := want[p.Name]; !listed || p.HomeDir != home {
			t.Errorf("%s: home %q, want %q (listed: %t)", p.Name, p.HomeDir, home, listed)
		}
	}
}

func TestLookup(t *testing.T) {
	if p, ok := Lookup("kasmvnc"); !ok || p.Name != "kasmvnc" || p.Class != ClassAnnex {
		t.Fatalf("Lookup(kasmvnc) = %+v, %v", p, ok)
	}
	if _, ok := Lookup("telnet"); ok {
		t.Fatal("Lookup(telnet) must not find anything")
	}
}

// The registry is read-only: what a caller does to a returned value must
// not reach the next caller.
func TestAccessorsReturnCopies(t *testing.T) {
	All()[0].Name = "mutated"
	All()[0].InClusterOS[0] = "mutated"
	Names()[0] = "mutated"
	p, _ := Lookup("vnc")
	p.InClusterOS[0] = "mutated"
	k, _ := Lookup("kasmvnc")
	k.OptionKeys[0] = "mutated"
	k.AgentFeatures[0] = "mutated"
	if k, _ := Lookup("kasmvnc"); k.OptionKeys[0] != "showSidebar" || k.AgentFeatures[0] != AgentFiles {
		t.Fatalf("a caller mutated the registry's option keys: %v", k.OptionKeys)
	}
	if p, ok := Lookup("vnc"); !ok || p.InClusterOS[0] != OSLinux || All()[0].Name != "vnc" || Names()[0] != "vnc" {
		t.Fatalf("a caller mutated the registry: %+v", All()[0])
	}
}
