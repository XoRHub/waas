package main

import (
	"fmt"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/client-go/discovery"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// crdApplyHint is the documented CRD install/upgrade step: Helm installs
// crds/ once and never upgrades them.
const crdApplyHint = "kubectl apply --server-side --force-conflicts -f <chart>/crds/"

// legacyVersion is the pre-0.8 API version: probed only to tell its CRDs,
// which cannot be upgraded in place, apart from missing ones.
const legacyVersion = "v1alpha1"

// requiredKinds are the WaaS kinds the operator watches or reads.
var requiredKinds = []string{"Workspace", "WorkspaceTemplate", "WorkspacePolicy", "WorkspaceImage"}

// checkCRDsServed fails when the cluster does not serve every WaaS kind at
// the operator's GroupVersion, instead of letting the manager die later on
// a cryptic "no matches for kind". Discovery needs no RBAC grant.
func checkCRDsServed(dc interface {
	discovery.ServerResourcesInterface
	discovery.ServerGroupsInterface
}) error {
	gv := waasv1alpha2.GroupVersion.String()
	list, err := dc.ServerResourcesForGroupVersion(gv)
	if apierrors.IsNotFound(err) {
		if legacyServed(dc) {
			return errLegacyCRDs()
		}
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
		// Half-migrated: some CRDs recreated at v1alpha2, the others still legacy.
		if legacyServed(dc) {
			return errLegacyCRDs()
		}
		return fmt.Errorf("API %s does not serve %v: the WaaS CRDs are too old; apply them with: %s", gv, missing, crdApplyHint)
	}
	return nil
}

func errLegacyCRDs() error {
	return fmt.Errorf("old %s WaaS CRDs are installed: they cannot be upgraded in place; export, convert and delete the CRs, then recreate the CRDs (0.8 migration procedure)", legacyVersion)
}

// legacyServed reports whether the WaaS group still serves legacyVersion. A
// discovery error only refines the message, so it falls back to the generic one.
func legacyServed(dc discovery.ServerGroupsInterface) bool {
	groups, err := dc.ServerGroups()
	if err != nil {
		return false
	}
	for _, g := range groups.Groups {
		if g.Name != waasv1alpha2.GroupVersion.Group {
			continue
		}
		for _, v := range g.Versions {
			if v.Version == legacyVersion {
				return true
			}
		}
	}
	return false
}
