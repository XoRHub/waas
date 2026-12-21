package protocoltest

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
)

// fake is a conformant driver; each knob breaks one rule of the contract.
type fake struct {
	name        string
	off         bool
	calls       *int // set: Contribute differs from call to call
	mutates     bool
	strayEnv    bool
	readsPolicy bool // Contribute reads the policy without declaring it
	configErr   bool
	unrefused   bool // ManagedEnv names an env admission accepts
	cred        *protocol.Credential
	ports       []corev1.ServicePort
}

func (f fake) Name() string { return f.name }

// Enabled ignores the name, so that a row breaking a naming rule breaks
// only that one.
func (f fake) Enabled(*waasv1alpha2.WorkspaceTemplate) bool { return !f.off }

func (f fake) NeedsPolicy() bool { return false }

func (f fake) Credentials(*waasv1alpha2.Workspace, *waasv1alpha2.WorkspaceTemplate) protocol.Credential {
	if f.cred != nil {
		return *f.cred
	}
	return protocol.Credential{Generated: true, SecretName: "waas-fake-dev", EnvName: "FAKE_PW", Label: "fake"}
}

func (f fake) RenderConfig(tpl *waasv1alpha2.WorkspaceTemplate, _ protocol.PolicyDecision) (map[string]string, error) {
	if f.configErr {
		return nil, errors.New("no")
	}
	return map[string]string{"fake.conf": tpl.Spec.KasmVNCConfig}, nil
}

func (f fake) Contribute(in protocol.BuildInput) protocol.PodContribution {
	out := protocol.PodContribution{
		Volumes:     []corev1.Volume{{Name: "fake"}},
		Env:         []corev1.EnvVar{{Name: "PULSE_SERVER", Value: "1"}},
		Annotations: map[string]string{"a": "1", "b": "2"},
	}
	if f.calls != nil {
		*f.calls++
		out.Annotations["a"] = fmt.Sprint(*f.calls)
	}
	if f.mutates {
		in.Mounts[0].MountPath = "/mutated"
	}
	if f.readsPolicy {
		out.Annotations["download"] = fmt.Sprint(in.Policy.Download)
	}
	if f.strayEnv {
		out.Env = append(out.Env, corev1.EnvVar{Name: "STRAY", Value: "1"})
	}
	return out
}

func (f fake) ServicePorts(*waasv1alpha2.Workspace, *waasv1alpha2.WorkspaceTemplate) []corev1.ServicePort {
	if f.ports == nil {
		return []corev1.ServicePort{{Name: "fake-extra", Port: 9000}}
	}
	return f.ports
}

// ManagedEnv names an env the kasmvnc admission refuses, as the
// contract requires.
func (f fake) ManagedEnv() []string {
	if f.unrefused {
		return []string{"PULSE_SERVER", "FAKE_MANAGED"}
	}
	return []string{"PULSE_SERVER"}
}

func fakeInput() protocol.BuildInput {
	return protocol.BuildInput{
		Workspace: &waasv1alpha2.Workspace{},
		Template: &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols:     []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
			KasmVNCConfig: "quality: high",
		}},
		WorkloadName: "ws-dev",
		Mounts:       []corev1.VolumeMount{{Name: protocol.HomeVolumeName, MountPath: "/home/waas_user"}},
	}
}

type recorder struct{ failures []string }

func (r *recorder) Helper() {}
func (r *recorder) Errorf(format string, args ...any) {
	r.failures = append(r.failures, fmt.Sprintf(format, args...))
}

func TestConformancePassesAConformantDriver(t *testing.T) {
	Conformance(t, fake{name: "kasmvnc"}, fakeInput())
}

// The suite is only worth something if it catches each breach: every row
// is a driver that breaks exactly one rule, and the suite must report
// that one failure and nothing else.
func TestConformanceCatchesEachBreach(t *testing.T) {
	port := func(name string, n int32) []corev1.ServicePort { return []corev1.ServicePort{{Name: name, Port: n}} }
	calls := 0
	for name, tc := range map[string]struct {
		driver fake
		want   string
	}{
		"unknown protocol name":                   {fake{name: "telnet"}, "not in the shared protocol registry"},
		"remote-only protocol name":               {fake{name: "ssh"}, "not an in-cluster protocol"},
		"input the driver is off for":             {fake{name: "kasmvnc", off: true}, "input 0: the driver is not Enabled"},
		"config that does not render":             {fake{name: "kasmvnc", configErr: true}, "input 0: RenderConfig: no"},
		"Contribute not deterministic":            {fake{name: "kasmvnc", calls: &calls}, "not deterministic"},
		"Contribute mutates its input":            {fake{name: "kasmvnc", mutates: true}, "modified its input"},
		"env outside ManagedEnv":                  {fake{name: "kasmvnc", strayEnv: true}, `env "STRAY" is not in ManagedEnv`},
		"policy read without NeedsPolicy":         {fake{name: "kasmvnc", readsPolicy: true}, "reads the policy although NeedsPolicy is false"},
		"generated credential without a Secret":   {fake{name: "kasmvnc", cred: &protocol.Credential{Generated: true, EnvName: "FAKE_PW", Label: "fake"}}, "incomplete generated Credential"},
		"generated credential without an env":     {fake{name: "kasmvnc", cred: &protocol.Credential{Generated: true, SecretName: "s", Label: "fake"}}, "incomplete generated Credential"},
		"generated credential without a label":    {fake{name: "kasmvnc", cred: &protocol.Credential{Generated: true, SecretName: "s", EnvName: "FAKE_PW"}}, "incomplete generated Credential"},
		"duplicate Service port name":             {fake{name: "kasmvnc", ports: append(port("x", 9000), port("x", 9001)...)}, `Service port "x" is declared twice`},
		"Service port named audio":                {fake{name: "kasmvnc", ports: port("audio", 9000)}, `Service port "audio" is reserved`},
		"Service port named after a protocol":     {fake{name: "kasmvnc", ports: port("vnc", 9000)}, `Service port "vnc" is reserved`},
		"duplicate Service port number":           {fake{name: "kasmvnc", ports: append(port("x", 9000), port("y", 9000)...)}, "Service port number 9000 is taken"},
		"Service port on a protocol entry's port": {fake{name: "kasmvnc", ports: port("x", 6901)}, "Service port number 6901 is taken"},
		"Service port on the PulseAudio port":     {fake{name: "kasmvnc", ports: port("x", waasv1alpha2.PulseAudioPort)}, "Service port number 4713 is taken"},
		"ManagedEnv name admission accepts":       {fake{name: "kasmvnc", unrefused: true}, `admission accepts a template setting its managed env "FAKE_MANAGED"`},
	} {
		rec := &recorder{}
		Conformance(rec, tc.driver, fakeInput())
		if len(rec.failures) != 1 || !strings.Contains(rec.failures[0], tc.want) {
			t.Errorf("%s: failures %q, want exactly one containing %q", name, rec.failures, tc.want)
		}
	}

	// An input admission refuses (a grandfathered template) is valid, but
	// cannot prove the ManagedEnv refusal: one input must be admitted.
	refused := fakeInput()
	refused.Template.Spec.Env = []corev1.EnvVar{{Name: "PULSE_SERVER", Value: "x"}}
	rec := &recorder{}
	Conformance(rec, fake{name: "kasmvnc"}, refused)
	if len(rec.failures) != 1 || !strings.Contains(rec.failures[0], "no input admission accepts") {
		t.Errorf("only inputs admission refuses: failures %q", rec.failures)
	}
	rec = &recorder{}
	Conformance(rec, fake{name: "kasmvnc"}, refused, fakeInput())
	if len(rec.failures) != 0 {
		t.Errorf("a refused input next to an admitted one: unexpected failures %q", rec.failures)
	}

	rec = &recorder{}
	Conformance(rec, fake{name: "kasmvnc"})
	if len(rec.failures) != 1 || !strings.Contains(rec.failures[0], "at least one BuildInput") {
		t.Errorf("no input to exercise: failures %q", rec.failures)
	}
	// A driver with no generated password reports an empty Credential.
	rec = &recorder{}
	Conformance(rec, fake{name: "kasmvnc", cred: &protocol.Credential{}}, fakeInput())
	if len(rec.failures) != 0 {
		t.Errorf("no generated password: unexpected failures %q", rec.failures)
	}
}
