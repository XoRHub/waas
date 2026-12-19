package selkies

import (
	"fmt"
	"maps"
	"slices"

	corev1 "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"
)

const ManagedLabel = "waas.xorhub.io/selkies-isolated"

// ExcludeFromLegacyIngress prevents Kubernetes' additive policies from exposing
// the streamer's port through the existing namespace-wide allow. Do not patch
// administrator-authored policies. Reconcile this exclusion first, before
// creating any Pod carrying ManagedLabel.
func ExcludeFromLegacyIngress(legacy netv1.NetworkPolicySpec) (netv1.NetworkPolicySpec, error) {
	// The default WaaS object can select egress too. Excluding a Pod from
	// that object would lift its egress restrictions. Reconcile a separate
	// equivalent egress policy first, then call this on ingress alone.
	if slices.Contains(legacy.PolicyTypes, netv1.PolicyTypeEgress) || len(legacy.Egress) != 0 {
		return legacy, fmt.Errorf("split legacy egress before excluding isolated selkies pods from ingress")
	}
	out := *legacy.DeepCopy()
	if _, ok := out.PodSelector.MatchLabels[ManagedLabel]; ok {
		return legacy, fmt.Errorf("selkies label already used by the legacy selector")
	}
	for _, entry := range out.PodSelector.MatchExpressions {
		if entry.Key == ManagedLabel {
			if entry.Operator == metav1.LabelSelectorOpDoesNotExist {
				return out, nil
			}
			return legacy, fmt.Errorf("selkies label already used by the legacy selector")
		}
	}
	out.PodSelector.MatchExpressions = append(out.PodSelector.MatchExpressions, metav1.LabelSelectorRequirement{
		Key: ManagedLabel, Operator: metav1.LabelSelectorOpDoesNotExist,
	})
	return out, nil
}

// IngressSpec is intentionally scoped to the one admitted workspace. There is
// no namespace-only or pod-only peer, and no empty port list. The operator
// must establish that another policy has not granted broader ingress.
func IngressSpec(workspaceLabels map[string]string, platformNamespace, release string, vncAudio bool) (netv1.NetworkPolicySpec, error) {
	if len(workspaceLabels) == 0 || platformNamespace == "" || release == "" {
		return netv1.NetworkPolicySpec{}, fmt.Errorf("selkies ingress requires workspace identity, platform namespace and release")
	}
	if v := workspaceLabels[ManagedLabel]; v != "" && v != "true" {
		return netv1.NetworkPolicySpec{}, fmt.Errorf("selkies managed label conflicts with workspace identity")
	}
	match := maps.Clone(workspaceLabels)
	match[ManagedLabel] = "true"
	peer := func(app string) netv1.NetworkPolicyPeer {
		return netv1.NetworkPolicyPeer{
			NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": platformNamespace}},
			PodSelector: &metav1.LabelSelector{MatchLabels: map[string]string{
				"app.kubernetes.io/name": app, "app.kubernetes.io/instance": release,
			}},
		}
	}
	port := func(value int) netv1.NetworkPolicyPort {
		return netv1.NetworkPolicyPort{Protocol: ptr.To(corev1.ProtocolTCP), Port: ptr.To(intstr.FromInt(value))}
	}
	legacyPorts := []netv1.NetworkPolicyPort{port(VNCPort)}
	if vncAudio {
		legacyPorts = append(legacyPorts, port(4713))
	}
	return netv1.NetworkPolicySpec{
		PodSelector: metav1.LabelSelector{MatchLabels: match},
		PolicyTypes: []netv1.PolicyType{netv1.PolicyTypeIngress},
		Ingress: []netv1.NetworkPolicyIngressRule{
			{From: []netv1.NetworkPolicyPeer{peer("waas-wwt"), peer("waas-api-server")}, Ports: []netv1.NetworkPolicyPort{port(Port)}},
			{From: []netv1.NetworkPolicyPeer{peer("waas-guacd")}, Ports: slices.Clone(legacyPorts)},
		},
	}, nil
}
