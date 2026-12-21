// Package protocoltest holds the conformance suite every operator
// protocol driver must pass (ADR 0005 § 9).
package protocoltest

import (
	"encoding/json"
	"slices"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol"
	sharedprotocol "github.com/xorhub/waas/shared/protocol"
)

// TB is the part of testing.TB the suite needs, so that the suite itself
// can be tested against drivers that must fail it.
type TB interface {
	Helper()
	Errorf(format string, args ...any)
}

// Fixture is what a driver's test hands the suite.
type Fixture struct {
	// Inputs are pod-build inputs the driver is Enabled on. The first
	// one's template is the baseline: Validate must accept it.
	Inputs []protocol.BuildInput
	// PolicyManaged is a template the driver is Enabled on whose protocol
	// config sets a key the policy owns. Required as soon as the driver
	// renders a config.
	PolicyManaged *waasv1alpha1.WorkspaceTemplate
}

// Conformance checks one driver against the contract.
func Conformance(t TB, d protocol.Driver, fx Fixture) {
	t.Helper()
	name := d.Name()
	// The registry's own rules: a known, in-cluster (CRD enum) name.
	if _, err := protocol.NewRegistry(d); err != nil {
		t.Errorf("%v", err)
	}
	if len(fx.Inputs) == 0 {
		t.Errorf("%s: the fixture needs at least one BuildInput", name)
		return
	}

	rendersConfig := false
	for i, in := range fx.Inputs {
		if !d.Enabled(in.Template) {
			t.Errorf("%s: input %d: the driver is not Enabled on its template", name, i)
			continue
		}
		before := marshal(t, in)
		first := marshal(t, d.Contribute(in))
		// More than two calls: a map iteration can repeat its order once.
		for range 9 {
			if marshal(t, d.Contribute(in)) != first {
				t.Errorf("%s: input %d: Contribute is not deterministic", name, i)
				break
			}
		}
		if marshal(t, in) != before {
			t.Errorf("%s: input %d: Contribute modified its input", name, i)
		}
		for _, e := range d.Contribute(in).Env {
			if !slices.Contains(d.ManagedEnv(), e.Name) {
				t.Errorf("%s: input %d: env %q is not in ManagedEnv", name, i, e.Name)
			}
		}
		// The controller names one port per protocol entry after the
		// protocol, and the PulseAudio port "audio"; their numbers are
		// taken too.
		reserved := append(sharedprotocol.Names(), protocol.AudioPortName)
		taken := map[int32]bool{waasv1alpha1.PulseAudioPort: true}
		for _, e := range in.Template.Spec.EffectiveProtocols() {
			taken[e.Port] = true
		}
		seen := map[string]bool{}
		for _, p := range d.ServicePorts(in.Workspace, in.Template) {
			if seen[p.Name] {
				t.Errorf("%s: input %d: Service port %q is declared twice", name, i, p.Name)
			}
			seen[p.Name] = true
			if slices.Contains(reserved, p.Name) {
				t.Errorf("%s: input %d: Service port %q is reserved", name, i, p.Name)
			}
			if taken[p.Port] {
				t.Errorf("%s: input %d: Service port number %d is taken", name, i, p.Port)
			}
			taken[p.Port] = true
		}
		// A generated password must say where it goes; Env is how the
		// builder injects it.
		if c := d.Credentials(in.Workspace, in.Template); c.Generated {
			e := c.Env(in.WorkloadName)
			if c.SecretName == "" || c.EnvName == "" || c.Label == "" ||
				e.Name != c.EnvName || e.ValueFrom.SecretKeyRef.Name != in.WorkloadName {
				t.Errorf("%s: input %d: incomplete generated Credential %+v", name, i, c)
			}
		}
		if data, _ := d.RenderConfig(in.Template, in.Policy); len(data) > 0 {
			rendersConfig = true
		}
	}

	// Without an accepted baseline, a driver that refuses everything
	// would pass the refusals below.
	baseline := fx.Inputs[0].Template
	for i := range baseline.Spec.Protocols {
		if entry := &baseline.Spec.Protocols[i]; entry.Name == name {
			if err := d.ValidateEntry(baseline, entry); err != nil {
				t.Errorf("%s: ValidateEntry refuses the baseline entry: %v", name, err)
				return
			}
		}
	}
	if err := d.Validate(baseline); err != nil {
		t.Errorf("%s: Validate refuses the baseline template: %v", name, err)
		return
	}
	for _, env := range d.ManagedEnv() {
		tpl := baseline.DeepCopy()
		tpl.Spec.Env = append(tpl.Spec.Env, corev1.EnvVar{Name: env, Value: "x"})
		if d.Validate(tpl) == nil {
			t.Errorf("%s: Validate accepts a template that sets the managed env %q", name, env)
		}
	}
	switch {
	case fx.PolicyManaged == nil && rendersConfig:
		t.Errorf("%s: the driver renders a config, so Fixture.PolicyManaged is required", name)
	// Validate only runs on templates the driver is Enabled on: a refusal
	// of any other template proves nothing.
	case fx.PolicyManaged != nil && !d.Enabled(fx.PolicyManaged):
		t.Errorf("%s: the driver is not Enabled on Fixture.PolicyManaged", name)
	case fx.PolicyManaged != nil && d.Validate(fx.PolicyManaged) == nil:
		t.Errorf("%s: Validate accepts a template that sets policy-managed config keys", name)
	}
}

func marshal(t TB, v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		t.Errorf("marshalling %T: %v", v, err)
	}
	return string(raw)
}
