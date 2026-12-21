package main

import (
	"fmt"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/client-go/discovery"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
)

// crdApplyHint is the documented CRD install/upgrade step: Helm installs
// crds/ once and never upgrades them.
const crdApplyHint = "kubectl apply --server-side --force-conflicts -f helm/waas/crds/ (make crds-apply)"

// requiredKinds are the WaaS kinds the operator watches or reads.
var requiredKinds = []string{"Workspace", "WorkspaceTemplate", "WorkspacePolicy", "WorkspaceImage"}

// checkCRDsServed fails when the cluster does not serve every WaaS kind at
// the operator's GroupVersion, instead of letting the manager die later on
// a cryptic "no matches for kind". Discovery needs no RBAC grant.
func checkCRDsServed(dc discovery.ServerResourcesInterface) error {
	gv := waasv1alpha1.GroupVersion.String()
	list, err := dc.ServerResourcesForGroupVersion(gv)
	if apierrors.IsNotFound(err) {
		return fmt.Errorf("API %s is not served: the WaaS CRDs are missing or too old; apply them with: %s", gv, crdApplyHint)
	}
	if err != nil {
		return fmt.Errorf("discovering API %s: %w", gv, err)
	}
	served := map[string]bool{}
	for _, r := range list.APIResources {
		served[r.Kind] = true
	}
	var missing []string
	for _, k := range requiredKinds {
		if !served[k] {
			missing = append(missing, k)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("API %s does not serve %v: the WaaS CRDs are too old; apply them with: %s", gv, missing, crdApplyHint)
	}
	return nil
}
