// Package protocoltest holds the conformance suite every operator
// protocol driver must pass (ADR 0005 § 9).
package protocoltest

import (
	"encoding/json"
	"maps"
	"slices"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/protocolrules"
	sharedprotocol "github.com/xorhub/waas/shared/protocol"
)

// TB is the part of testing.TB the suite needs, so that the suite itself
// can be tested against drivers that must fail it.
type TB interface {
	Helper()
	Errorf(format string, args ...any)
}

// Conformance checks one driver against the contract, on pod-build
// inputs the driver is Enabled on. The suite fills each input's Config
// with the driver's own RenderConfig output, as the controller does.
func Conformance(t TB, d protocol.Driver, inputs ...protocol.BuildInput) {
	t.Helper()
	name := d.Name()
	// The registry's own rules: a known, in-cluster (CRD enum) name.
	if _, err := protocol.NewRegistry(d); err != nil {
		t.Errorf("%v", err)
	}
	if len(inputs) == 0 {
		t.Errorf("%s: the suite needs at least one BuildInput", name)
		return
	}

	enabled, admitted := 0, 0
	for i, in := range inputs {
		if !d.Enabled(in.Template) {
			t.Errorf("%s: input %d: the driver is not Enabled on its template", name, i)
			continue
		}
		enabled++
		// Admission must refuse every env the driver owns (ManagedEnv
		// contract). Only an input admission accepts proves it, else the
		// refusal could come from another rule; a refused input is still
		// a valid one (a grandfathered template the operator reconciles).
		if protocolrules.ValidateTemplate(&in.Template.Spec) == nil {
			admitted++
			for _, env := range d.ManagedEnv() {
				spec := in.Template.Spec.DeepCopy()
				spec.Env = append(spec.Env, corev1.EnvVar{Name: env, Value: "x"})
				if protocolrules.ValidateTemplate(spec) == nil {
					t.Errorf("%s: input %d: admission accepts a template setting its managed env %q", name, i, env)
				}
			}
		}
		config, err := d.RenderConfig(in.Template, in.Policy)
		if err != nil {
			t.Errorf("%s: input %d: RenderConfig: %v", name, i, err)
			continue
		}
		in.Config = config
		before := marshal(t, in)
		first := marshal(t, d.Contribute(in))
		// More than two calls: a map iteration can repeat its order once.
		deterministic := true
		for range 9 {
			if marshal(t, d.Contribute(in)) != first {
				t.Errorf("%s: input %d: Contribute is not deterministic", name, i)
				deterministic = false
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
		taken := map[int32]bool{waasv1alpha2.PulseAudioPort: true}
		for _, e := range in.Template.Spec.Protocols {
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
		// The controller skips the policy resolution on this driver's word
		// (a driver that already differs from call to call proves nothing).
		if !d.NeedsPolicy() && deterministic {
			other := in
			other.Policy = protocol.PolicyDecision{
				ClipboardCopy:  !in.Policy.ClipboardCopy,
				ClipboardPaste: !in.Policy.ClipboardPaste,
				MaxCopyBytes:   in.Policy.MaxCopyBytes + 1,
				MaxPasteBytes:  in.Policy.MaxPasteBytes + 1,
				Upload:         !in.Policy.Upload,
				Download:       !in.Policy.Download,
				AudioPlayback:  !in.Policy.AudioPlayback,
				Microphone:     !in.Policy.Microphone,
				Watermark:      in.Policy.Watermark + "{user}",
				Username:       in.Policy.Username + "x",
			}
			otherConfig, _ := d.RenderConfig(other.Template, other.Policy)
			if marshal(t, d.Contribute(other)) != first || marshal(t, otherConfig) != marshal(t, config) {
				t.Errorf("%s: input %d: the driver reads the policy although NeedsPolicy is false", name, i)
			}
		}
	}
	// No Enabled input is already a failure of its own.
	if enabled > 0 && admitted == 0 {
		t.Errorf("%s: no input admission accepts: the ManagedEnv refusal goes unchecked", name)
	}
}

// Catalogue checks a driver against its lines of the settings catalogue:
// every policy setting has its conversion and nothing else does, and each
// stamped env (one per policy tried) holds every forced and policy env, in
// table order: a value that is not a string would be skipped.
func Catalogue[V any](t TB, name string, policyValues map[string]V, stamped ...[]corev1.EnvVar) {
	t.Helper()
	var policy, env []string
	for _, target := range []params.Target{params.TargetConfig, params.TargetEnv} {
		for _, s := range params.SettingsFor(name, target) {
			if s.Status == params.StatusPolicy {
				policy = append(policy, s.Name)
			}
			if target == params.TargetEnv && (s.Status == params.StatusPolicy || s.Status == params.StatusForced) {
				env = append(env, s.Name)
			}
		}
	}
	slices.Sort(policy)
	if got := slices.Sorted(maps.Keys(policyValues)); !slices.Equal(got, policy) {
		t.Errorf("%s: policyValues = %v, the catalogue's policy settings = %v", name, got, policy)
	}
	for i, vars := range stamped {
		var got []string
		for _, e := range vars {
			got = append(got, e.Name)
		}
		if !slices.Equal(got, env) {
			t.Errorf("%s: env %d: stamped %v, want %v", name, i, got, env)
		}
	}
}

func marshal(t TB, v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		t.Errorf("marshalling %T: %v", v, err)
	}
	return string(raw)
}
