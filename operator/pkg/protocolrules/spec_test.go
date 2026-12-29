package protocolrules

import (
	"testing"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// A stored spec the denylist caught up with stays updatable while unchanged.
func TestValidateSpecGrandfathersAnUnchangedSpec(t *testing.T) {
	spec := linux(proto{Name: "vnc", Port: 5901})
	spec.Workload = &waasv1alpha2.WorkspaceWorkload{Labels: map[string]string{"waas.xorhub.io/retained": "true"}}
	if v := ValidateSpec(spec.DeepCopy(), spec); v != nil {
		t.Errorf("unchanged spec: got %v", v)
	}
	if v := ValidateSpec(nil, spec); v == nil {
		t.Error("no stored spec: the reserved label must be refused")
	}
}
