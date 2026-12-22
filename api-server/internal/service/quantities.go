package service

import (
	"fmt"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// Small helpers around resource.Quantity for the governance payloads.

func newQty() resource.Quantity { return resource.Quantity{} }

func parseQty(s string) (*resource.Quantity, error) {
	q, err := resource.ParseQuantity(s)
	if err != nil {
		return nil, err
	}
	return &q, nil
}

// requirementsFrom turns the user-chosen {"cpu","memory"} sizing into pod
// requirements with requests == limits: pkg/policy counts limits first and
// identical values give the pod Guaranteed QoS.
func requirementsFrom(m map[string]string) (*corev1.ResourceRequirements, error) {
	if len(m) == 0 {
		return nil, nil
	}
	rl := corev1.ResourceList{}
	for k, v := range m {
		var name corev1.ResourceName
		switch k {
		case "cpu":
			name = corev1.ResourceCPU
		case "memory":
			name = corev1.ResourceMemory
		default:
			return nil, apierror.BadRequest(fmt.Sprintf("resources: unknown key %q (cpu/memory)", k))
		}
		q, err := parseQty(v)
		if err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("resources.%s: invalid quantity %q", k, v))
		}
		rl[name] = *q
	}
	return &corev1.ResourceRequirements{Requests: rl.DeepCopy(), Limits: rl}, nil
}

// parseCaps parses a {"cpu": "2", "memory": "4Gi", ...} map into
// quantities, keeping the original keys for the caller to place. Strict:
// an empty value is an error, never a silently dropped cap.
func parseCaps(m map[string]string, field string) (map[string]*resource.Quantity, error) {
	if len(m) == 0 {
		return nil, nil
	}
	out := map[string]*resource.Quantity{}
	for k, v := range m {
		q, err := parseQty(v)
		if err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("limits.%s.%s: invalid quantity %q", field, k, v))
		}
		out[k] = q
	}
	return out, nil
}

// nonEmpty keeps the entries holding a value.
func nonEmpty(m map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range m {
		if v != "" {
			out[k] = v
		}
	}
	return out
}

// parsePerWorkspace turns the REST limits.perWorkspace block into the CR
// one; a block capping nothing is absent. Only here is an empty value an
// unset cap: the typed block's editor scaffold renders `cpu: ""`.
func parsePerWorkspace(in *model.PerWorkspaceModel) (*waasv1alpha2.PerWorkspaceCaps, error) {
	if in == nil {
		return nil, nil
	}
	caps, err := parseCaps(nonEmpty(map[string]string{"cpu": in.CPU, "memory": in.Memory, "home": in.Home}), "perWorkspace")
	if err != nil {
		return nil, err
	}
	const sidecarsField = "limits.perWorkspace.sidecars"
	sidecars, err := parseSize(nonEmpty(in.Sidecars), sidecarsField)
	if err != nil {
		return nil, err
	}
	if sidecars != nil {
		// A negative bound would deny every template, sidecars or not.
		for k, q := range map[string]*resource.Quantity{"cpu": sidecars.CPU, "memory": sidecars.Memory} {
			if q != nil && q.Sign() < 0 {
				return nil, apierror.BadRequest(fmt.Sprintf("%s.%s: must not be negative (got %q)", sidecarsField, k, q.String()))
			}
		}
	}
	out := waasv1alpha2.PerWorkspaceCaps{CPU: caps["cpu"], Memory: caps["memory"], Home: caps["home"], Sidecars: sidecars}
	if out == (waasv1alpha2.PerWorkspaceCaps{}) {
		return nil, nil
	}
	return &out, nil
}

// qtyString is a cap in REST form: "" when unset.
func qtyString(q *resource.Quantity) string {
	if q == nil {
		return ""
	}
	return q.String()
}
