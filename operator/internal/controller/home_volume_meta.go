package controller

// Template-driven metadata on the home PVC
// (spec.homeVolume.volumeClaimTemplate.metadata), on placed namespaces
// (spec.placement.namespaceLabels/Annotations) and on the Deployment or
// StatefulSet object (spec.workload.labels/annotations plus the
// workspace's overrides): stamped at creation, re-synced on every
// reconcile so template edits — including key REMOVALS — reach existing objects. The driving PVC use case is
// Longhorn recurring-job enrollment, which is driven by labels on the
// PVC. Deliberately outside the pod-template fingerprint: enabling a
// backup never rolls a desktop.

import (
	"encoding/json"
	"sort"

	corev1 "k8s.io/api/core/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/metakeys"
)

// templateMetaLedger is the JSON shape of AnnotationTemplateMeta: the
// keys the operator stamped from the template, i.e. the only keys it is
// allowed to remove later. Admin-set keys never appear here.
type templateMetaLedger struct {
	Labels      []string `json:"labels,omitempty"`
	Annotations []string `json:"annotations,omitempty"`
}

// syncHomeVolumeMeta converges the home PVC's template-driven metadata.
// Returns true when the PVC changed and needs an Update.
func syncHomeVolumeMeta(pvc *corev1.PersistentVolumeClaim, tpl *waasv1alpha2.WorkspaceTemplate) bool {
	var desired waasv1alpha2.HomeVolumeMetadata
	if tpl != nil {
		desired = tpl.Spec.HomeClaimTemplate().Meta()
	}
	return syncTemplateMeta(pvc, desired.Labels, desired.Annotations)
}

// syncTemplateMeta converges obj's template-driven metadata: desired keys
// are stamped (denylist-filtered — platform keys can never be overwritten
// since the platform domain itself is denied), keys recorded in the ledger
// but absent from the template are removed, and the ledger annotation is
// rewritten (dropped when empty). Keys the template never declared are
// not in the ledger and are left alone. Returns true when obj changed and needs an Update.
func syncTemplateMeta(obj client.Object, desiredLabels, desiredAnnotations map[string]string) bool {
	labels, annotations := obj.GetLabels(), obj.GetAnnotations()
	// Absent or invalid JSON = empty ledger: a corrupted ledger must
	// never fail the reconcile — it repairs itself when rewritten below.
	var ledger templateMetaLedger
	if raw, ok := annotations[waasv1alpha2.AnnotationTemplateMeta]; ok {
		_ = json.Unmarshal([]byte(raw), &ledger)
	}

	changed := false
	labels, ledger.Labels, changed = syncMetaSide(labels, desiredLabels, ledger.Labels, changed)
	annotations, ledger.Annotations, changed = syncMetaSide(annotations, desiredAnnotations, ledger.Annotations, changed)

	prev, hadLedger := annotations[waasv1alpha2.AnnotationTemplateMeta]
	if len(ledger.Labels) == 0 && len(ledger.Annotations) == 0 {
		if hadLedger {
			delete(annotations, waasv1alpha2.AnnotationTemplateMeta)
			changed = true
		}
	} else if next, _ := json.Marshal(ledger); !hadLedger || prev != string(next) {
		if annotations == nil {
			annotations = map[string]string{}
		}
		annotations[waasv1alpha2.AnnotationTemplateMeta] = string(next)
		changed = true
	}
	obj.SetLabels(labels)
	obj.SetAnnotations(annotations)
	return changed
}

// syncMetaSide converges one metadata map (labels or annotations):
// ledgered keys gone from desired are removed, desired keys are
// stamped, and the new ledger (sorted, for a deterministic annotation)
// lists exactly what was stamped. Both directions re-filter through the
// denylist: a desired key the webhook should have refused is skipped,
// and a ledger entry naming a platform key (corrupted or hand-edited
// ledger) must never delete platform metadata.
func syncMetaSide(current, desired map[string]string, ledgered []string, changed bool) (map[string]string, []string, bool) {
	for _, key := range ledgered {
		if metakeys.CheckKey(key) != nil {
			continue
		}
		if _, still := desired[key]; still {
			continue
		}
		if _, present := current[key]; present {
			delete(current, key)
			changed = true
		}
	}
	stamped := make([]string, 0, len(desired))
	for key, value := range desired {
		if metakeys.CheckKey(key) != nil {
			continue
		}
		stamped = append(stamped, key)
		if cur, ok := current[key]; ok && cur == value {
			continue
		}
		if current == nil {
			current = map[string]string{}
		}
		current[key] = value
		changed = true
	}
	sort.Strings(stamped)
	return current, stamped, changed
}
