package selkies

import (
	"testing"

	netv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
)

func TestIngressDoesNotAddToBroadLegacyAllows(t *testing.T) {
	legacy := netv1.NetworkPolicySpec{Ingress: []netv1.NetworkPolicyIngressRule{{}}}
	excluded, err := ExcludeFromLegacyIngress(legacy)
	if err != nil {
		t.Fatal(err)
	}
	sel, err := metav1.LabelSelectorAsSelector(&excluded.PodSelector)
	if err != nil || sel.Matches(labels.Set{ManagedLabel: "true"}) ||
		!sel.Matches(labels.Set{"role": "legacy"}) || len(legacy.PodSelector.MatchExpressions) != 0 {
		t.Fatal("legacy allowances must no longer apply to isolated pods; old pods stay selected")
	}
	again, err := ExcludeFromLegacyIngress(excluded)
	if err != nil || len(again.PodSelector.MatchExpressions) != 1 {
		t.Fatal("legacy exclusion must be idempotent")
	}
}

func TestIngressSpecRestrictsBothNamespaceAndComponent(t *testing.T) {
	spec, err := IngressSpec(map[string]string{"workspace": "one"}, "waas-platform", "waas-a", true)
	if err != nil || len(spec.Ingress) != 2 || spec.PodSelector.MatchLabels[ManagedLabel] != "true" {
		t.Fatalf("unexpected policy: %v", err)
	}
	stream, vnc := spec.Ingress[0], spec.Ingress[1]
	if len(stream.From) != 2 || len(stream.Ports) != 1 || stream.Ports[0].Port.IntVal != Port ||
		len(vnc.From) != 1 || len(vnc.Ports) != 2 || vnc.Ports[0].Port.IntVal != VNCPort {
		t.Fatal("the gateway/admin port and legacy VNC/audio ports must not mix")
	}
	for _, rule := range spec.Ingress {
		for _, peer := range rule.From {
			if peer.NamespaceSelector == nil || peer.PodSelector == nil ||
				peer.NamespaceSelector.MatchLabels["kubernetes.io/metadata.name"] != "waas-platform" ||
				peer.PodSelector.MatchLabels["app.kubernetes.io/instance"] != "waas-a" {
				t.Fatal("peer must match both the chosen namespace and release")
			}
		}
	}
	for _, peer := range stream.From {
		if peer.PodSelector.MatchLabels["app.kubernetes.io/name"] == "waas-guacd" {
			t.Fatal("guacd must not be a Selkies peer")
		}
	}
	if _, err := IngressSpec(map[string]string{"workspace": "one"}, "", "waas-a", false); err == nil {
		t.Fatal("never widen ingress on incomplete configuration")
	}
}

func TestIngressExclusionDoesNotRemoveEgressIsolation(t *testing.T) {
	legacy := netv1.NetworkPolicySpec{PolicyTypes: []netv1.PolicyType{netv1.PolicyTypeIngress, netv1.PolicyTypeEgress}}
	if _, err := ExcludeFromLegacyIngress(legacy); err == nil {
		t.Fatal("refuse to change selector on a combined policy")
	}
}
