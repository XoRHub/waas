package main

import (
	"errors"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	fakediscovery "k8s.io/client-go/discovery/fake"
	clienttesting "k8s.io/client-go/testing"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
)

func fakeDiscovery(kinds ...string) *fakediscovery.FakeDiscovery {
	list := &metav1.APIResourceList{GroupVersion: waasv1alpha1.GroupVersion.String()}
	for _, k := range kinds {
		list.APIResources = append(list.APIResources, metav1.APIResource{Kind: k})
	}
	return &fakediscovery.FakeDiscovery{Fake: &clienttesting.Fake{Resources: []*metav1.APIResourceList{list}}}
}

func TestCheckCRDsServed(t *testing.T) {
	gv := waasv1alpha1.GroupVersion.String()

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

func TestRequiredKindsAreRegistered(t *testing.T) {
	known := scheme.KnownTypes(waasv1alpha1.GroupVersion)
	for _, k := range requiredKinds {
		if _, ok := known[k]; !ok {
			t.Errorf("required kind %q is not registered in the scheme for %s", k, waasv1alpha1.GroupVersion)
		}
	}
}
