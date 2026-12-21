package protocoltest

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol"
)

// fake is a conformant driver; each knob breaks one rule of the contract.
type fake struct {
	name                 string
	off, offOnPolicy     bool
	calls                *int // set: Contribute differs from call to call
	mutates              bool
	strayEnv             bool
	laxConfig, laxEnv    bool
	rejectsAll, noConfig bool
	rejectsEntry         bool
	cred                 *protocol.Credential
	ports                []corev1.ServicePort
}

func (f fake) Name() string { return f.name }

// Enabled ignores the name, so that a row breaking a naming rule breaks
// only that one.
func (f fake) Enabled(tpl *waasv1alpha1.WorkspaceTemplate) bool {
	return !f.off && (!f.offOnPolicy || !strings.Contains(tpl.Spec.KasmVNCConfig, "policy_owned"))
}

func (f fake) ValidateEntry(*waasv1alpha1.WorkspaceTemplate, *waasv1alpha1.WorkspaceProtocol) error {
	if f.rejectsEntry {
		return errors.New("no")
	}
	return nil
}

func (f fake) Validate(tpl *waasv1alpha1.WorkspaceTemplate) error {
	if f.rejectsAll {
		return errors.New("no")
	}
	if !f.laxConfig && strings.Contains(tpl.Spec.KasmVNCConfig, "policy_owned") {
		return errors.New("config must not set policy_owned")
	}
	for _, e := range tpl.Spec.Env {
		if !f.laxEnv && e.Name == "FAKE_MANAGED" {
			return errors.New("env must not set FAKE_MANAGED")
		}
	}
	return nil
}

func (f fake) Credentials(*waasv1alpha1.Workspace, *waasv1alpha1.WorkspaceTemplate) protocol.Credential {
	if f.cred != nil {
		return *f.cred
	}
	return protocol.Credential{Generated: true, SecretName: "waas-fake-dev", EnvName: "FAKE_PW", Label: "fake"}
}

func (f fake) RenderConfig(tpl *waasv1alpha1.WorkspaceTemplate, _ protocol.PolicyDecision) (map[string]string, error) {
	if f.noConfig {
		return nil, nil
	}
	return map[string]string{"fake.conf": tpl.Spec.KasmVNCConfig}, nil
}

func (f fake) Contribute(in protocol.BuildInput) protocol.PodContribution {
	out := protocol.PodContribution{
		Volumes:     []corev1.Volume{{Name: "fake"}},
		Env:         []corev1.EnvVar{{Name: "FAKE_MANAGED", Value: "1"}},
		Annotations: map[string]string{"a": "1", "b": "2"},
	}
	if f.calls != nil {
		*f.calls++
		out.Annotations["a"] = fmt.Sprint(*f.calls)
	}
	if f.mutates {
		in.Mounts[0].MountPath = "/mutated"
	}
	if f.strayEnv {
		out.Env = append(out.Env, corev1.EnvVar{Name: "STRAY", Value: "1"})
	}
	return out
}

func (f fake) ServicePorts(*waasv1alpha1.Workspace, *waasv1alpha1.WorkspaceTemplate) []corev1.ServicePort {
	if f.ports == nil {
		return []corev1.ServicePort{{Name: "fake-extra", Port: 9000}}
	}
	return f.ports
}

func (f fake) ManagedEnv() []string { return []string{"FAKE_MANAGED"} }

func fakeTemplate(config string) *waasv1alpha1.WorkspaceTemplate {
	return &waasv1alpha1.WorkspaceTemplate{Spec: waasv1alpha1.WorkspaceTemplateSpec{
		Protocols:     []waasv1alpha1.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
		KasmVNCConfig: config,
	}}
}

func fakeFixture() Fixture {
	return Fixture{
		Inputs: []protocol.BuildInput{{
			Workspace:    &waasv1alpha1.Workspace{},
			Template:     fakeTemplate("quality: high"),
			WorkloadName: "ws-dev",
			Mounts:       []corev1.VolumeMount{{Name: protocol.HomeVolumeName, MountPath: "/home/waas_user"}},
		}},
		PolicyManaged: fakeTemplate("policy_owned: true"),
	}
}

type recorder struct{ failures []string }

func (r *recorder) Helper() {}
func (r *recorder) Errorf(format string, args ...any) {
	r.failures = append(r.failures, fmt.Sprintf(format, args...))
}

func TestConformancePassesAConformantDriver(t *testing.T) {
	Conformance(t, fake{name: "kasmvnc"}, fakeFixture())
}

// The suite is only worth something if it catches each breach: every row
// is a driver (or a fixture) that breaks exactly one rule, and the suite
// must report that one failure and nothing else.
func TestConformanceCatchesEachBreach(t *testing.T) {
	without := func(edit func(*Fixture)) Fixture {
		fx := fakeFixture()
		edit(&fx)
		return fx
	}
	port := func(name string, n int32) []corev1.ServicePort { return []corev1.ServicePort{{Name: name, Port: n}} }
	calls := 0
	for name, tc := range map[string]struct {
		driver fake
		fx     Fixture
		want   string
	}{
		"unknown protocol name":     {fake{name: "telnet"}, fakeFixture(), "not in the shared protocol registry"},
		"remote-only protocol name": {fake{name: "ssh"}, fakeFixture(), "not an in-cluster protocol"},
		"no input to exercise":      {fake{name: "kasmvnc"}, without(func(fx *Fixture) { fx.Inputs = nil }), "at least one BuildInput"},
		// An off driver renders nothing, so it needs no PolicyManaged.
		"input the driver is off for":               {fake{name: "kasmvnc", off: true}, without(func(fx *Fixture) { fx.PolicyManaged = nil }), "input 0: the driver is not Enabled"},
		"PolicyManaged the driver is off for":       {fake{name: "kasmvnc", offOnPolicy: true}, fakeFixture(), "not Enabled on Fixture.PolicyManaged"},
		"baseline template refused":                 {fake{name: "kasmvnc", rejectsAll: true}, fakeFixture(), "Validate refuses the baseline"},
		"baseline entry refused":                    {fake{name: "kasmvnc", rejectsEntry: true}, fakeFixture(), "ValidateEntry refuses the baseline"},
		"Contribute not deterministic":              {fake{name: "kasmvnc", calls: &calls}, fakeFixture(), "not deterministic"},
		"Contribute mutates its input":              {fake{name: "kasmvnc", mutates: true}, fakeFixture(), "modified its input"},
		"env outside ManagedEnv":                    {fake{name: "kasmvnc", strayEnv: true}, fakeFixture(), `env "STRAY" is not in ManagedEnv`},
		"managed env not refused":                   {fake{name: "kasmvnc", laxEnv: true}, fakeFixture(), `sets the managed env "FAKE_MANAGED"`},
		"generated credential without a Secret":     {fake{name: "kasmvnc", cred: &protocol.Credential{Generated: true, EnvName: "FAKE_PW", Label: "fake"}}, fakeFixture(), "incomplete generated Credential"},
		"generated credential without an env":       {fake{name: "kasmvnc", cred: &protocol.Credential{Generated: true, SecretName: "s", Label: "fake"}}, fakeFixture(), "incomplete generated Credential"},
		"generated credential without a label":      {fake{name: "kasmvnc", cred: &protocol.Credential{Generated: true, SecretName: "s", EnvName: "FAKE_PW"}}, fakeFixture(), "incomplete generated Credential"},
		"duplicate Service port name":               {fake{name: "kasmvnc", ports: append(port("x", 9000), port("x", 9001)...)}, fakeFixture(), `Service port "x" is declared twice`},
		"Service port named audio":                  {fake{name: "kasmvnc", ports: port("audio", 9000)}, fakeFixture(), `Service port "audio" is reserved`},
		"Service port named after a protocol":       {fake{name: "kasmvnc", ports: port("vnc", 9000)}, fakeFixture(), `Service port "vnc" is reserved`},
		"duplicate Service port number":             {fake{name: "kasmvnc", ports: append(port("x", 9000), port("y", 9000)...)}, fakeFixture(), "Service port number 9000 is taken"},
		"Service port on a protocol entry's port":   {fake{name: "kasmvnc", ports: port("x", 6901)}, fakeFixture(), "Service port number 6901 is taken"},
		"Service port on the PulseAudio port":       {fake{name: "kasmvnc", ports: port("x", waasv1alpha1.PulseAudioPort)}, fakeFixture(), "Service port number 4713 is taken"},
		"policy-managed config accepted":            {fake{name: "kasmvnc", laxConfig: true}, fakeFixture(), "policy-managed config"},
		"config rendered, no PolicyManaged fixture": {fake{name: "kasmvnc"}, without(func(fx *Fixture) { fx.PolicyManaged = nil }), "Fixture.PolicyManaged is required"},
	} {
		rec := &recorder{}
		Conformance(rec, tc.driver, tc.fx)
		if len(rec.failures) != 1 || !strings.Contains(rec.failures[0], tc.want) {
			t.Errorf("%s: failures %q, want exactly one containing %q", name, rec.failures, tc.want)
		}
	}

	// A driver without a config file needs no PolicyManaged fixture, and
	// one with no generated password reports an empty Credential.
	rec := &recorder{}
	Conformance(rec, fake{name: "kasmvnc", noConfig: true, cred: &protocol.Credential{}}, without(func(fx *Fixture) { fx.PolicyManaged = nil }))
	if len(rec.failures) != 0 {
		t.Errorf("config-less driver: unexpected failures %q", rec.failures)
	}
}
