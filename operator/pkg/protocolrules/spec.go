package protocolrules

import (
	"cmp"

	"k8s.io/apimachinery/pkg/api/equality"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/metakeys"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/schedule"
)

// ValidateSpec returns the first rule a template spec breaks, nil when it
// breaks none; old is the stored spec on update, nil otherwise. The rules
// about an update itself (HomeClaimUpdateViolation) stay with the callers.
func ValidateSpec(old, spec *waasv1alpha2.WorkspaceTemplateSpec) *Violation {
	// An unchanged spec is not judged again by the rules below that can
	// tighten after it was stored (protocols, the configurable metadata
	// denylist): it must stay updatable (finalizers, metadata).
	specChanged := old == nil || !equality.Semantic.DeepEqual(*old, *spec)
	if specChanged {
		if v := ValidateTemplate(spec); v != nil {
			return v
		}
	}
	if err := schedule.FromAPI(spec.Schedule).Validate(); err != nil {
		return violation("schedule: %v", err)
	}
	if p := spec.Placement; p != nil && p.Namespace != "" {
		// Static validation: unknown placeholders (typos) are rejected
		// here, never resolved to an empty string; the literal part of
		// the pattern is the admin's to get right.
		if err := naming.ValidatePattern(p.Namespace); err != nil {
			return violation("placement.namespace: %v", err)
		}
	}
	if spec.Workload != nil {
		if message := waasv1alpha2.WorkloadContainersViolation(spec); message != "" {
			return &Violation{Message: message}
		}
	}
	if message := waasv1alpha2.HomeClaimViolation(old, spec); message != "" {
		return &Violation{Message: message}
	}
	if specChanged {
		return reservedMetadataViolation(spec)
	}
	return nil
}

// reservedMetadataViolation names the first field setting a denylisted key.
func reservedMetadataViolation(spec *waasv1alpha2.WorkspaceTemplateSpec) *Violation {
	check := func(field string, meta map[string]string) *Violation {
		if err := metakeys.Check(meta); err != nil {
			return violation("%s: %v", field, err)
		}
		return nil
	}
	var namespaceLabels, namespaceAnnotations, labels, annotations map[string]string
	if p := spec.Placement; p != nil {
		namespaceLabels, namespaceAnnotations = p.NamespaceLabels, p.NamespaceAnnotations
	}
	if w := spec.Workload; w != nil {
		labels, annotations = w.Labels, w.Annotations
	}
	claim := spec.HomeClaimTemplate().Meta()
	return cmp.Or(
		check("placement.namespaceLabels", namespaceLabels),
		check("placement.namespaceAnnotations", namespaceAnnotations),
		check("workload.labels", labels),
		check("workload.annotations", annotations),
		check("homeVolume.volumeClaimTemplate.metadata.labels", claim.Labels),
		check("homeVolume.volumeClaimTemplate.metadata.annotations", claim.Annotations),
	)
}
