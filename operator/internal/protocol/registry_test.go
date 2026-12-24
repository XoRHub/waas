package protocol

import (
	"encoding/json"
	"strings"
	"testing"
)

// named is a Driver the registry can hold: it only ever asks for the name.
type named struct {
	Driver
	name string
}

func (n named) Name() string { return n.name }

func names(drivers []Driver) string {
	out := make([]string, 0, len(drivers))
	for _, d := range drivers {
		out = append(out, d.Name())
	}
	return strings.Join(out, ",")
}

func TestNewRegistryRefusals(t *testing.T) {
	for name, tc := range map[string]struct {
		drivers []Driver
		want    string
	}{
		"a name the shared registry does not know": {[]Driver{named{name: "telnet"}}, `"telnet" is not in the shared protocol registry`},
		// ssh only serves remote workspaces: the CRD enums do not carry
		// it, so the operator can never be asked to run it.
		"a remote-only protocol": {[]Driver{named{name: "ssh"}}, `"ssh" is not an in-cluster protocol`},
		"the same name twice":    {[]Driver{named{name: "vnc"}, named{name: "vnc"}}, `"vnc" is registered twice`},
	} {
		if _, err := NewRegistry(tc.drivers...); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: got %v, want an error containing %q", name, err, tc.want)
		}
	}
}

func TestRegistryGet(t *testing.T) {
	r, err := NewRegistry(named{name: "vnc"})
	if err != nil {
		t.Fatal(err)
	}
	if d, ok := r.Get("vnc"); !ok || d.Name() != "vnc" {
		t.Fatalf("Get(vnc) = %v, %v", d, ok)
	}
	if _, ok := r.Get("rdp"); ok {
		t.Fatal("Get(rdp) must not find an unregistered driver")
	}
}

// The order never depends on the registration order, and the exclusive
// protocol comes first: that is what lets "the first driver that
// generates a credential wins" reproduce the rule that kasmvnc's
// password beats the vnc/rdp one on a grandfathered mixed template.
func TestRegistryAllIsExclusiveFirstThenSharedOrder(t *testing.T) {
	for _, in := range [][]Driver{
		{named{name: "vnc"}, named{name: "rdp"}, named{name: "selkies"}, named{name: "kasmvnc"}},
		{named{name: "rdp"}, named{name: "kasmvnc"}, named{name: "vnc"}, named{name: "selkies"}},
	} {
		r, err := NewRegistry(in...)
		if err != nil {
			t.Fatal(err)
		}
		if got, want := names(r.All()), "kasmvnc,selkies,vnc,rdp"; got != want {
			t.Fatalf("All() = %s, want %s", got, want)
		}
	}
}

// The injection shape is shared with the pods already running: a
// different key or Secret name changes the pod template hash.
func TestCredentialEnv(t *testing.T) {
	got, err := json.Marshal(Credential{Generated: true, SecretName: "waas-kasm-dev", EnvName: "VNC_PW"}.Env("ws-dev"))
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"name":"VNC_PW","valueFrom":{"secretKeyRef":{"name":"ws-dev","key":"password"}}}`; string(got) != want {
		t.Fatalf("Env() = %s, want %s", got, want)
	}
}
