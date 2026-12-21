package main

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	fakediscovery "k8s.io/client-go/discovery/fake"
	clienttesting "k8s.io/client-go/testing"
	"sigs.k8s.io/yaml"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func fakeDiscovery(kinds ...string) *fakediscovery.FakeDiscovery {
	list := &metav1.APIResourceList{GroupVersion: waasv1alpha2.GroupVersion.String()}
	for _, k := range kinds {
		list.APIResources = append(list.APIResources, metav1.APIResource{Kind: k})
	}
	return &fakediscovery.FakeDiscovery{Fake: &clienttesting.Fake{Resources: []*metav1.APIResourceList{list}}}
}

func TestCheckCRDsServed(t *testing.T) {
	gv := waasv1alpha2.GroupVersion.String()

	t.Run("all kinds served", func(t *testing.T) {
		if err := checkCRDsServed(fakeDiscovery(requiredKinds...)); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("group version missing", func(t *testing.T) {
		dc := &fakediscovery.FakeDiscovery{Fake: &clienttesting.Fake{}}
		err := checkCRDsServed(dc)
		if err == nil {
			t.Fatal("expected an error")
		}
		for _, want := range []string{gv, crdApplyHint} {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("error %q does not mention %q", err, want)
			}
		}
	})

	t.Run("old v1alpha1 CRDs installed", func(t *testing.T) {
		old := &metav1.APIResourceList{GroupVersion: waasv1alpha2.GroupVersion.Group + "/" + legacyVersion}
		for _, k := range requiredKinds {
			old.APIResources = append(old.APIResources, metav1.APIResource{Kind: k})
		}
		err := checkCRDsServed(&fakediscovery.FakeDiscovery{Fake: &clienttesting.Fake{Resources: []*metav1.APIResourceList{old}}})
		if err == nil {
			t.Fatal("expected an error")
		}
		if !strings.Contains(err.Error(), "old "+legacyVersion+" WaaS CRDs") {
			t.Errorf("error %q does not name the old CRDs", err)
		}
		// Applying the new CRDs over them fails (storedVersions), so the generic hint would mislead.
		if strings.Contains(err.Error(), crdApplyHint) {
			t.Errorf("error %q points at the in-place apply", err)
		}
	})

	t.Run("half-migrated CRDs: some kinds at v1alpha2, legacy still served", func(t *testing.T) {
		dc := fakeDiscovery(requiredKinds[0])
		dc.Resources = append(dc.Resources, &metav1.APIResourceList{GroupVersion: waasv1alpha2.GroupVersion.Group + "/" + legacyVersion})
		err := checkCRDsServed(dc)
		if err == nil {
			t.Fatal("expected an error")
		}
		if !strings.Contains(err.Error(), "old "+legacyVersion+" WaaS CRDs") {
			t.Errorf("error %q does not name the old CRDs", err)
		}
		if strings.Contains(err.Error(), crdApplyHint) {
			t.Errorf("error %q points at the in-place apply", err)
		}
	})

	t.Run("group discovery error falls back to the generic message", func(t *testing.T) {
		dc := &fakediscovery.FakeDiscovery{Fake: &clienttesting.Fake{}}
		dc.PrependReactor("get", "group", func(clienttesting.Action) (bool, runtime.Object, error) {
			return true, nil, errors.New("boom")
		})
		err := checkCRDsServed(dc)
		if err == nil || !strings.Contains(err.Error(), crdApplyHint) || strings.Contains(err.Error(), "old "+legacyVersion) {
			t.Fatalf("expected the generic message, got %v", err)
		}
	})

	for _, missing := range requiredKinds {
		t.Run("kind "+missing+" missing", func(t *testing.T) {
			var kinds []string
			for _, k := range requiredKinds {
				if k != missing {
					kinds = append(kinds, k)
				}
			}
			err := checkCRDsServed(fakeDiscovery(kinds...))
			if err == nil {
				t.Fatal("expected an error")
			}
			for _, want := range []string{gv, missing, crdApplyHint} {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("error %q does not mention %q", err, want)
				}
			}
		})
	}

	t.Run("discovery transport error is not reported as stale CRDs", func(t *testing.T) {
		dc := fakeDiscovery(requiredKinds...)
		boom := errors.New("connection refused")
		dc.PrependReactor("get", "resource", func(clienttesting.Action) (bool, runtime.Object, error) {
			return true, nil, boom
		})
		err := checkCRDsServed(dc)
		if !errors.Is(err, boom) {
			t.Fatalf("expected the transport error to be wrapped, got %v", err)
		}
		if strings.Contains(err.Error(), crdApplyHint) {
			t.Errorf("transport error misreported as missing CRDs: %q", err)
		}
	})
}

// TestRequiredKindsMatchShippedCRDs fails when a CRD is added to or removed
// from the chart without requiredKinds following (the scheme also holds
// List/meta kinds, so the shipped CRDs are the source of truth).
func TestRequiredKindsMatchShippedCRDs(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("..", "..", "helm", "waas", "crds", "*.yaml"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no CRD files found: %v", err)
	}
	var shipped []string
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var crd struct {
			Spec struct {
				Names struct {
					Kind string `json:"kind"`
				} `json:"names"`
			} `json:"spec"`
		}
		if err := yaml.Unmarshal(raw, &crd); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		shipped = append(shipped, crd.Spec.Names.Kind)
	}
	want, got := slices.Sorted(slices.Values(shipped)), slices.Sorted(slices.Values(requiredKinds))
	if !slices.Equal(want, got) {
		t.Errorf("requiredKinds %v != kinds shipped in helm/waas/crds %v", got, want)
	}
}

func TestRequiredKindsAreRegistered(t *testing.T) {
	known := scheme.KnownTypes(waasv1alpha2.GroupVersion)
	for _, k := range requiredKinds {
		if _, ok := known[k]; !ok {
			t.Errorf("required kind %q is not registered in the scheme for %s", k, waasv1alpha2.GroupVersion)
		}
	}
}
