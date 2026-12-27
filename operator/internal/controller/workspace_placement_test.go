package controller

// Placement tests: workloads land in the frozen spec.targetNamespace with
// the operator-created namespace bootstrap (ownership + Pod Security
// labels, policy-derived ResourceQuota, default-deny ingress), are torn
// down through the finalizer at deletion (owner references cannot cross
// namespaces), and the namespace cleanup policy is honored — Retain by
// default, DeleteWhenEmpty only when no waas object (home PVC included)
// remains.

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/shared/waasagent"
)

// placedWorkspace mirrors what the api-server produces: the target
// namespace resolved from the precedence chain (here the built-in
// per-user default) and the trusted username annotation — the governance
// re-check recomputes the default from BOTH, so they must be consistent
// or the deviation counts as a "placement" override.
func placedWorkspace() *waasv1alpha2.Workspace {
	ws := workspace()
	ws.Annotations = map[string]string{waasv1alpha2.AnnotationUsername: "alice"}
	ws.Spec.TargetNamespace = "waas-alice"
	ws.Spec.WorkloadName = "cad-station"
	return ws
}

func TestPlacedWorkspaceProvisionsInTargetNamespace(t *testing.T) {
	ws := placedWorkspace()
	r, c := newFixture(t, linuxTemplate(), ws)
	r.PlatformNamespace = "waas-platform" // where guacd/wwt run
	ctx := context.Background()

	reconcile(t, r, ws)

	// The namespace was bootstrapped with ownership + Pod Security labels.
	ns := &corev1.Namespace{}
	if err := c.Get(ctx, types.NamespacedName{Name: "waas-alice"}, ns); err != nil {
		t.Fatalf("expected bootstrapped namespace: %v", err)
	}
	if ns.Labels[labelOwner] != ws.Spec.Owner || ns.Labels[labelManagedBy] != managerName {
		t.Fatalf("namespace must carry ownership labels, got %v", ns.Labels)
	}
	if ns.Labels["pod-security.kubernetes.io/enforce"] != "baseline" {
		t.Fatalf("namespace must carry PSA labels, got %v", ns.Labels)
	}
	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "waas-alice", Name: "waas-default-ingress"}, netpol); err != nil {
		t.Fatalf("expected default ingress networkpolicy: %v", err)
	}
	// guacd/wwt run in the platform (release) namespace, which may differ
	// from the CR namespace: BOTH must be allowed in or placed desktops
	// become unreachable through the proxy.
	var allowed []string
	for _, peer := range netpol.Spec.Ingress[0].From {
		allowed = append(allowed, peer.NamespaceSelector.MatchLabels["kubernetes.io/metadata.name"])
	}
	if len(allowed) != 2 || allowed[0] != "default" || allowed[1] != "waas-platform" {
		t.Fatalf("netpol must admit the CR namespace and the platform namespace, got %v", allowed)
	}
	// Egress toggle off (fixture default): the policy must stay
	// ingress-only, exactly the pre-egress behavior.
	if len(netpol.Spec.PolicyTypes) != 1 || netpol.Spec.PolicyTypes[0] != networkingv1.PolicyTypeIngress {
		t.Fatalf("egress-disabled policy must be ingress-only, got %v", netpol.Spec.PolicyTypes)
	}
	if len(netpol.Spec.Egress) != 0 {
		t.Fatalf("egress-disabled policy must carry no egress rules, got %v", netpol.Spec.Egress)
	}

	// Workload, service and PVC are named after the workspace and live in
	// the target namespace, without cross-namespace owner references.
	dep := &appsv1.Deployment{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "waas-alice", Name: "cad-station"}, dep); err != nil {
		t.Fatalf("expected deployment in target namespace: %v", err)
	}
	if len(dep.OwnerReferences) != 0 {
		t.Fatalf("cross-namespace deployment must not carry an owner reference")
	}
	if dep.Labels[labelWorkspaceNS] != "default" || dep.Labels[labelWorkspace] != "marc" {
		t.Fatalf("deployment must map back to its CR through labels, got %v", dep.Labels)
	}
	pvc := &corev1.PersistentVolumeClaim{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "waas-alice", Name: "cad-station-home"}, pvc); err != nil {
		t.Fatalf("expected home PVC in target namespace: %v", err)
	}

	// The CR gained the teardown finalizer and advertises the placed DNS name.
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "marc"}, got); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, f := range got.Finalizers {
		found = found || f == finalizerTeardown
	}
	if !found {
		t.Fatalf("placed workspace must carry the teardown finalizer, got %v", got.Finalizers)
	}
	if got.Status.Address != "cad-station.waas-alice.svc.cluster.local" {
		t.Fatalf("status address must point at the target namespace, got %q", got.Status.Address)
	}
}

// staleIngressPolicy reproduces what an operator deployed WITHOUT its
// platform namespace stamped into placed namespaces: only the CR
// namespace admitted, guacd (platform namespace) rejected — the exact
// shape of the VNC/RDP "connection closed" regression.
func staleIngressPolicy(labels map[string]string) *networkingv1.NetworkPolicy {
	return &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{Namespace: "waas-alice", Name: netpolName, Labels: labels},
		Spec: networkingv1.NetworkPolicySpec{
			PodSelector: metav1.LabelSelector{},
			PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeIngress},
			Ingress: []networkingv1.NetworkPolicyIngressRule{{From: []networkingv1.NetworkPolicyPeer{{
				NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{
					"kubernetes.io/metadata.name": "default",
				}},
			}}}},
		},
	}
}

func TestStaleIngressPolicyIsHealed(t *testing.T) {
	ws := placedWorkspace()
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:   "waas-alice",
		Labels: map[string]string{labelManagedBy: managerName},
	}}
	r, c := newFixture(t, linuxTemplate(), ws, ns, staleIngressPolicy(map[string]string{labelManagedBy: managerName}))
	r.PlatformNamespace = "waas-platform"

	reconcile(t, r, ws)

	// The bootstrap is create-only for admin tunables (PSA labels), but the
	// operator-owned ingress policy (and quota, see the quota tests) must
	// converge even when the namespace pre-exists: create-only left guacd
	// locked out forever.
	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, netpol); err != nil {
		t.Fatal(err)
	}
	var allowed []string
	for _, peer := range netpol.Spec.Ingress[0].From {
		allowed = append(allowed, peer.NamespaceSelector.MatchLabels["kubernetes.io/metadata.name"])
	}
	if len(allowed) != 2 || allowed[0] != "default" || allowed[1] != "waas-platform" {
		t.Fatalf("stale ingress policy must be healed to admit the platform namespace, got %v", allowed)
	}
	// A policy stamped before the ports were scoped converges too.
	if got := ingressPorts(t, c, "waas-alice"); !slices.Equal(got, []int32{5901}) {
		t.Fatalf("stale ingress policy must be healed to the workspace ports, got %v", got)
	}
}

// defaultEgressConfig mirrors what DesktopEgressFromEnv yields without
// any env set: the hardened default posture.
func defaultEgressConfig() DesktopEgressConfig {
	return DesktopEgressConfig{
		Enabled:       true,
		AllowInternet: true,
		BlockedCIDRs:  DefaultBlockedEgressCIDRs(),
	}
}

// assertDesktopEgress checks the full DEFAULT egress shape of the
// namespace policy: DNS to any resolver (UDP+TCP 53) and internet minus
// the IMDS /32 and the RFC1918 ranges, with the ingress side untouched.
func assertDesktopEgress(t *testing.T, netpol *networkingv1.NetworkPolicy) {
	t.Helper()
	if len(netpol.Spec.PolicyTypes) != 2 ||
		netpol.Spec.PolicyTypes[0] != networkingv1.PolicyTypeIngress ||
		netpol.Spec.PolicyTypes[1] != networkingv1.PolicyTypeEgress {
		t.Fatalf("policy must declare Ingress AND Egress, got %v", netpol.Spec.PolicyTypes)
	}
	if len(netpol.Spec.Egress) != 2 {
		t.Fatalf("expected DNS + internet egress rules, got %v", netpol.Spec.Egress)
	}
	// DNS: port 53 to ANY destination (empty To), both protocols. Pinning
	// the resolver would assume a DNS topology we do not control
	// (NodeLocal DNSCache, openshift-dns, node-IP resolvers) and a desktop
	// that cannot resolve is a broken desktop.
	dns := netpol.Spec.Egress[0]
	if len(dns.To) != 0 {
		t.Fatalf("DNS rule must not pin a destination, got %v", dns.To)
	}
	protos := map[corev1.Protocol]bool{}
	for _, p := range dns.Ports {
		if p.Port.IntValue() != 53 {
			t.Fatalf("DNS rule must target port 53, got %v", p.Port)
		}
		protos[*p.Protocol] = true
	}
	if !protos[corev1.ProtocolUDP] || !protos[corev1.ProtocolTCP] {
		t.Fatalf("DNS rule must allow UDP and TCP, got %v", dns.Ports)
	}
	// Internet: 0.0.0.0/0 minus the IMDS /32 and the RFC1918 ranges. The
	// carve-out must be the /32, NOT 169.254.0.0/16 — blocking the whole
	// link-local range would break NodeLocal DNSCache resolution.
	inet := netpol.Spec.Egress[1]
	if len(inet.To) != 1 || inet.To[0].IPBlock == nil || inet.To[0].IPBlock.CIDR != "0.0.0.0/0" {
		t.Fatalf("second egress rule must allow 0.0.0.0/0 with excepts, got %v", inet.To)
	}
	except := map[string]bool{}
	for _, c := range inet.To[0].IPBlock.Except {
		except[c] = true
	}
	for _, want := range []string{"169.254.169.254/32", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"} {
		if !except[want] {
			t.Fatalf("egress must block %s, got excepts %v", want, inet.To[0].IPBlock.Except)
		}
	}
	if except["169.254.0.0/16"] || len(inet.To[0].IPBlock.Except) != 4 {
		t.Fatalf("egress must block exactly the IMDS /32 + RFC1918 (NodeLocal DNS must stay reachable), got %v",
			inet.To[0].IPBlock.Except)
	}
	// Ingress regression guard: the egress feature must not touch the
	// default-deny ingress (CR namespace + platform namespace admitted).
	var allowed []string
	for _, peer := range netpol.Spec.Ingress[0].From {
		allowed = append(allowed, peer.NamespaceSelector.MatchLabels["kubernetes.io/metadata.name"])
	}
	if len(allowed) != 2 || allowed[0] != "default" || allowed[1] != "waas-platform" {
		t.Fatalf("ingress peers must be unchanged by the egress feature, got %v", allowed)
	}
}

func TestDesktopEgressPolicyStamped(t *testing.T) {
	ws := placedWorkspace()
	r, c := newFixture(t, linuxTemplate(), ws)
	r.PlatformNamespace = "waas-platform"
	r.DesktopEgress = defaultEgressConfig()

	reconcile(t, r, ws)

	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, netpol); err != nil {
		t.Fatal(err)
	}
	assertDesktopEgress(t, netpol)
}

// TestIngressOnlyPolicyHealedToEgress: namespaces provisioned before the
// egress feature carry an ingress-only policy — the every-reconcile sync
// must converge them to ingress+egress once the toggle is on.
func TestIngressOnlyPolicyHealedToEgress(t *testing.T) {
	ws := placedWorkspace()
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:   "waas-alice",
		Labels: map[string]string{labelManagedBy: managerName},
	}}
	r, c := newFixture(t, linuxTemplate(), ws, ns, staleIngressPolicy(map[string]string{labelManagedBy: managerName}))
	r.PlatformNamespace = "waas-platform"
	r.DesktopEgress = defaultEgressConfig()

	reconcile(t, r, ws)

	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, netpol); err != nil {
		t.Fatal(err)
	}
	assertDesktopEgress(t, netpol)
}

// TestDesktopEgressCustomConfig: the stamped rules reflect the operator's
// configuration exactly — custom blocked CIDRs land verbatim in the
// except list, and every extra allowed CIDR gets its own dedicated rule
// (which re-opens the range even when the blocked list covers it).
func TestDesktopEgressCustomConfig(t *testing.T) {
	ws := placedWorkspace()
	r, c := newFixture(t, linuxTemplate(), ws)
	r.PlatformNamespace = "waas-platform"
	r.DesktopEgress = DesktopEgressConfig{
		Enabled:       true,
		AllowInternet: true,
		// An operator without NodeLocal DNSCache MAY block the whole
		// link-local range: the except must mirror the config, not the
		// built-in default.
		BlockedCIDRs:      []string{"169.254.0.0/16", "10.0.0.0/8"},
		ExtraAllowedCIDRs: []string{"10.0.5.0/24"},
	}

	reconcile(t, r, ws)

	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, netpol); err != nil {
		t.Fatal(err)
	}
	if len(netpol.Spec.Egress) != 3 {
		t.Fatalf("expected DNS + internet + 1 extra rule, got %v", netpol.Spec.Egress)
	}
	inet := netpol.Spec.Egress[1].To[0].IPBlock
	if inet == nil || inet.CIDR != "0.0.0.0/0" ||
		len(inet.Except) != 2 || inet.Except[0] != "169.254.0.0/16" || inet.Except[1] != "10.0.0.0/8" {
		t.Fatalf("except list must mirror the configured blocked CIDRs exactly, got %v", inet)
	}
	extra := netpol.Spec.Egress[2].To[0].IPBlock
	if extra == nil || extra.CIDR != "10.0.5.0/24" || len(extra.Except) != 0 {
		t.Fatalf("each extra allowed CIDR must get a dedicated except-free rule, got %v", extra)
	}
}

// TestDesktopEgressNoInternet: allowInternet=false restricts desktops to
// DNS plus the extra allowed CIDRs — no 0.0.0.0/0 rule anywhere.
func TestDesktopEgressNoInternet(t *testing.T) {
	ws := placedWorkspace()
	r, c := newFixture(t, linuxTemplate(), ws)
	r.PlatformNamespace = "waas-platform"
	cfg := defaultEgressConfig()
	cfg.AllowInternet = false
	cfg.ExtraAllowedCIDRs = []string{"203.0.113.0/24"}
	r.DesktopEgress = cfg

	reconcile(t, r, ws)

	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, netpol); err != nil {
		t.Fatal(err)
	}
	if len(netpol.Spec.Egress) != 2 {
		t.Fatalf("expected DNS + extra rules only, got %v", netpol.Spec.Egress)
	}
	for _, rule := range netpol.Spec.Egress {
		for _, to := range rule.To {
			if to.IPBlock != nil && to.IPBlock.CIDR == "0.0.0.0/0" {
				t.Fatalf("allowInternet=false must not emit any 0.0.0.0/0 rule, got %v", netpol.Spec.Egress)
			}
		}
	}
	if ipb := netpol.Spec.Egress[1].To[0].IPBlock; ipb == nil || ipb.CIDR != "203.0.113.0/24" {
		t.Fatalf("extra allowed CIDR must be present without internet, got %v", netpol.Spec.Egress[1].To)
	}
	// The locked-down posture is exactly where a pinned resolver would
	// have killed name resolution: no 0.0.0.0/0 rule left to fall through.
	if dns := netpol.Spec.Egress[0]; len(dns.To) != 0 || len(dns.Ports) != 2 {
		t.Fatalf("DNS must stay open to any resolver without internet, got %v", dns)
	}
}

// TestEgressPolicyHealedBackToIngressOnly: turning the toggle off must
// converge existing ingress+egress policies back to the ingress-only
// shape (a CNI change or an operator taking over egress management).
func TestEgressPolicyHealedBackToIngressOnly(t *testing.T) {
	ws := placedWorkspace()
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:   "waas-alice",
		Labels: map[string]string{labelManagedBy: managerName},
	}}
	withEgress := staleIngressPolicy(map[string]string{labelManagedBy: managerName})
	withEgress.Spec.PolicyTypes = append(withEgress.Spec.PolicyTypes, networkingv1.PolicyTypeEgress)
	withEgress.Spec.Egress = desktopEgressRules(defaultEgressConfig())
	r, c := newFixture(t, linuxTemplate(), ws, ns, withEgress)
	r.PlatformNamespace = "waas-platform"
	// The master toggle wins over everything else in the config.
	cfg := defaultEgressConfig()
	cfg.Enabled = false
	r.DesktopEgress = cfg

	reconcile(t, r, ws)

	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, netpol); err != nil {
		t.Fatal(err)
	}
	if len(netpol.Spec.PolicyTypes) != 1 || netpol.Spec.PolicyTypes[0] != networkingv1.PolicyTypeIngress {
		t.Fatalf("disabling the toggle must heal the policy back to ingress-only, got %v", netpol.Spec.PolicyTypes)
	}
	if len(netpol.Spec.Egress) != 0 {
		t.Fatalf("disabled egress must remove the egress rules, got %v", netpol.Spec.Egress)
	}
	// The ingress side must have been healed too (stale peers converged).
	var allowed []string
	for _, peer := range netpol.Spec.Ingress[0].From {
		allowed = append(allowed, peer.NamespaceSelector.MatchLabels["kubernetes.io/metadata.name"])
	}
	if len(allowed) != 2 || allowed[0] != "default" || allowed[1] != "waas-platform" {
		t.Fatalf("ingress must stay default-deny with both peers, got %v", allowed)
	}
}

func TestAdminOwnedIngressPolicyIsLeftAlone(t *testing.T) {
	ws := placedWorkspace()
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:   "waas-alice",
		Labels: map[string]string{labelManagedBy: managerName},
	}}
	// No managed-by label: an admin replaced the policy on purpose.
	r, c := newFixture(t, linuxTemplate(), ws, ns, staleIngressPolicy(nil))
	r.PlatformNamespace = "waas-platform"

	reconcile(t, r, ws)

	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, netpol); err != nil {
		t.Fatal(err)
	}
	if len(netpol.Spec.Ingress[0].From) != 1 {
		t.Fatalf("an admin-owned ingress policy must never be rewritten, got %v", netpol.Spec.Ingress[0].From)
	}
}

// ingressPorts reads the TCP ports the namespace policy admits, failing
// on anything that would widen them: a second rule, a port-less rule
// (NetworkPolicy reads that as "every port") or a non-TCP port.
func ingressPorts(t *testing.T, c client.Client, namespace string) []int32 {
	t.Helper()
	netpol := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: namespace, Name: netpolName}, netpol); err != nil {
		t.Fatal(err)
	}
	if len(netpol.Spec.Ingress) != 1 || len(netpol.Spec.Ingress[0].Ports) == 0 {
		t.Fatalf("ingress must be one port-scoped rule, got %v", netpol.Spec.Ingress)
	}
	var ports []int32
	for _, p := range netpol.Spec.Ingress[0].Ports {
		if p.Protocol == nil || *p.Protocol != corev1.ProtocolTCP || p.Port == nil || p.EndPort != nil {
			t.Fatalf("ingress ports must be single explicit TCP ports, got %v", p)
		}
		ports = append(ports, p.Port.IntVal)
	}
	return ports
}

// TestNamespacePolicyScopesIngressPorts: the admitted namespaces only
// reach the ports the workspace's Service exposes, in ascending order.
func TestNamespacePolicyScopesIngressPorts(t *testing.T) {
	vnc := func(audio bool) *waasv1alpha2.WorkspaceTemplate {
		tpl := linuxTemplate()
		tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901, Default: true, ExposeAudioPort: audio}}
		return tpl
	}
	vncAgent := vnc(false)
	vncAgent.Spec.Protocols[0].Agent = &waasv1alpha2.ProtocolAgent{}
	for name, tc := range map[string]struct {
		tpl     *waasv1alpha2.WorkspaceTemplate
		sidecar bool
		want    []int32
	}{
		"vnc":                     {tpl: vnc(false), want: []int32{5901}},
		"vnc with the audio port": {tpl: vnc(true), want: []int32{waasv1alpha2.PulseAudioPort, 5901}},
		"kasmvnc":                 {tpl: kasmTemplate(), want: []int32{6901}},
		"kasmvnc with sidecar":    {tpl: kasmTemplate(), sidecar: true, want: []int32{waasagent.Port, 6901}},
		// On vnc the agent's port only opens with the declared sidecar.
		"vnc, agent image alone": {tpl: vnc(false), sidecar: true, want: []int32{5901}},
		"vnc with the agent":     {tpl: vncAgent, sidecar: true, want: []int32{waasagent.Port, 5901}},
	} {
		t.Run(name, func(t *testing.T) {
			ws := placedWorkspace()
			ws.Spec.TemplateRef = tc.tpl.Name
			r, c := newFixture(t, tc.tpl, ws)
			r.PlatformNamespace = "waas-platform"
			if tc.sidecar {
				r.Agent = testAgent
			}

			reconcile(t, r, ws)

			if got := ingressPorts(t, c, "waas-alice"); !slices.Equal(got, tc.want) {
				t.Fatalf("ingress ports = %v, want %v", got, tc.want)
			}
		})
	}
}

// TestNamespacePolicyPortsCoverEveryWorkspace: the policy is per
// namespace, so it admits the ports of every workspace living there, and
// whichever workspace reconciles writes the same policy (no ping-pong).
func TestNamespacePolicyPortsCoverEveryWorkspace(t *testing.T) {
	vncTpl := linuxTemplate()
	vncTpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901, Default: true, ExposeAudioPort: true}}
	vncWS := placedWorkspace()
	kasmWS := placedWorkspace()
	kasmWS.Name, kasmWS.Spec.WorkloadName, kasmWS.Spec.TemplateRef = "browser", "browser", kasmTemplate().Name
	r, c := newFixture(t, vncTpl, kasmTemplate(), vncWS, kasmWS)
	r.PlatformNamespace = "waas-platform"
	want := []int32{waasv1alpha2.PulseAudioPort, 5901, 6901}

	reconcile(t, r, vncWS)
	reconcile(t, r, kasmWS)
	if got := ingressPorts(t, c, "waas-alice"); !slices.Equal(got, want) {
		t.Fatalf("ingress ports = %v, want %v", got, want)
	}
	settled := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, settled); err != nil {
		t.Fatal(err)
	}

	reconcile(t, r, vncWS)
	reconcile(t, r, kasmWS)
	again := &networkingv1.NetworkPolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: netpolName}, again); err != nil {
		t.Fatal(err)
	}
	if again.ResourceVersion != settled.ResourceVersion {
		t.Fatalf("a settled policy must not be rewritten, resourceVersion %s -> %s", settled.ResourceVersion, again.ResourceVersion)
	}
	if got := ingressPorts(t, c, "waas-alice"); !slices.Equal(got, want) {
		t.Fatalf("ingress ports after re-reconcile = %v, want %v", got, want)
	}
}

// aggregatePolicy declares aggregate caps so the bootstrap derives a
// namespace quota from them.
func aggregatePolicy(cpu, mem resource.Quantity) *waasv1alpha2.WorkspacePolicy {
	return &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: "default"},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			Limits: waasv1alpha2.PolicyLimits{
				Aggregate: &waasv1alpha2.AggregateCaps{CPU: &cpu, Memory: &mem},
			},
		},
	}
}

func xfceCatalogImage() *waasv1alpha2.WorkspaceImage {
	return &waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: "default"},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			Image:     "ghcr.io/xorhub/waas/desktop-xfce:latest",
			Enabled:   true,
			Protocols: []waasv1alpha2.Protocol{"vnc"},
		},
	}
}

// TestPlacedNamespaceQuotaFromPolicy: NOMINAL case — the template has no
// placement, the workspace carries the per-user namespace the built-in
// default resolves to. The bootstrapped namespace is personal: ownership
// label AND policy-derived quota.
func TestPlacedNamespaceQuotaFromPolicy(t *testing.T) {
	cpu, mem := resource.MustParse("8"), resource.MustParse("32Gi")
	tpl := linuxTemplate()
	tpl.Spec.Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("2Gi")},
		Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("2Gi")},
	}
	ws := placedWorkspace()
	r, c := newFixture(t, tpl, ws, aggregatePolicy(cpu, mem), xfceCatalogImage())

	reconcile(t, r, ws)

	ns := &corev1.Namespace{}
	if err := c.Get(context.Background(), types.NamespacedName{Name: "waas-alice"}, ns); err != nil {
		t.Fatalf("expected bootstrapped namespace: %v", err)
	}
	if ns.Labels[labelOwner] != ws.Spec.Owner {
		t.Fatalf("per-user default namespace must carry the ownership label, got %v", ns.Labels)
	}
	quota := &corev1.ResourceQuota{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: "waas-quota"}, quota); err != nil {
		t.Fatalf("expected policy-derived quota: %v", err)
	}
	if quota.Spec.Hard["limits.cpu"] != cpu || quota.Spec.Hard["requests.memory"] != mem {
		t.Fatalf("quota must mirror the aggregate caps, got %v", quota.Spec.Hard)
	}
}

// TestSharedNamespaceGetsNoOwnershipNorQuota: the explicit shared opt-in
// (an admin pins a literal pattern) must bootstrap WITHOUT ownership
// label and WITHOUT auto-quota — several owners share it, and a quota
// derived from one user's caps would throttle the whole group.
func TestSharedNamespaceGetsNoOwnershipNorQuota(t *testing.T) {
	tpl := linuxTemplate()
	tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{Namespace: "waas-workspaces"}
	// The policy caps compute: the template must declare its sizing or
	// governance denies before any namespace is bootstrapped.
	tpl.Spec.Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("2Gi")},
		Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("2Gi")},
	}
	ws := placedWorkspace()
	ws.Spec.TargetNamespace = "waas-workspaces"
	r, c := newFixture(t, tpl, ws,
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")), xfceCatalogImage())

	reconcile(t, r, ws)

	ns := &corev1.Namespace{}
	if err := c.Get(context.Background(), types.NamespacedName{Name: "waas-workspaces"}, ns); err != nil {
		t.Fatalf("expected bootstrapped namespace: %v", err)
	}
	if ns.Labels[labelManagedBy] != managerName {
		t.Fatalf("shared namespace must still be operator-managed, got %v", ns.Labels)
	}
	if _, found := ns.Labels[labelOwner]; found {
		t.Fatalf("shared namespace must not carry an ownership label, got %v", ns.Labels)
	}
	err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-workspaces", Name: "waas-quota"}, &corev1.ResourceQuota{})
	if !apierrors.IsNotFound(err) {
		t.Fatalf("shared namespace must not receive an auto-quota, got %v", err)
	}
}

// TestTruncatedPerUserNamespaceStaysPersonal: a username long enough to
// overflow the token budget resolves to a TRUNCATED, hash-suffixed
// namespace. Recomputing "waas-"+Sanitize(user) here would produce a
// different string, and the user's own namespace would be treated as
// shared — no ownership label, no quota, exactly the protections the
// per-user default exists for.
func TestTruncatedPerUserNamespaceStaysPersonal(t *testing.T) {
	longUser := strings.Repeat("engineering-platform", 5)
	target := naming.PersonalNamespace(longUser, "")
	if target == "waas-"+naming.Sanitize(longUser) {
		t.Fatalf("fixture is not exercising truncation: %q", target)
	}

	tpl := linuxTemplate()
	tpl.Spec.Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("2Gi")},
		Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("2Gi")},
	}
	ws := placedWorkspace()
	ws.Annotations[waasv1alpha2.AnnotationUsername] = longUser
	ws.Spec.TargetNamespace = target
	r, c := newFixture(t, tpl, ws,
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")), xfceCatalogImage())

	reconcile(t, r, ws)

	ns := &corev1.Namespace{}
	if err := c.Get(context.Background(), types.NamespacedName{Name: target}, ns); err != nil {
		t.Fatalf("expected bootstrapped namespace: %v", err)
	}
	if ns.Labels[labelOwner] != ws.Spec.Owner {
		t.Fatalf("truncated per-user namespace must carry the ownership label, got %v", ns.Labels)
	}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: target, Name: "waas-quota"}, &corev1.ResourceQuota{}); err != nil {
		t.Fatalf("truncated per-user namespace must receive the policy quota: %v", err)
	}
}

func TestPlacedWorkspaceTeardownKeepsPVCAndNamespace(t *testing.T) {
	ws := placedWorkspace()
	r, c := newFixture(t, linuxTemplate(), ws)
	ctx := context.Background()

	reconcile(t, r, ws)
	if err := c.Delete(ctx, &waasv1alpha2.Workspace{ObjectMeta: metav1.ObjectMeta{Namespace: "default", Name: "marc"}}); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws) // finalizer path

	// CR fully gone (finalizer removed), compute and service deleted.
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "marc"}, &waasv1alpha2.Workspace{}); !apierrors.IsNotFound(err) {
		t.Fatalf("workspace must be gone after teardown, got %v", err)
	}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "waas-alice", Name: "cad-station"}, &appsv1.Deployment{}); !apierrors.IsNotFound(err) {
		t.Fatalf("deployment must be torn down, got %v", err)
	}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "waas-alice", Name: "cad-station"}, &corev1.Service{}); !apierrors.IsNotFound(err) {
		t.Fatalf("service must be torn down, got %v", err)
	}
	// User state and (Retain default) the namespace survive.
	if err := c.Get(ctx, types.NamespacedName{Namespace: "waas-alice", Name: "cad-station-home"}, &corev1.PersistentVolumeClaim{}); err != nil {
		t.Fatalf("home PVC must survive deletion: %v", err)
	}
	if err := c.Get(ctx, types.NamespacedName{Name: "waas-alice"}, &corev1.Namespace{}); err != nil {
		t.Fatalf("Retain policy must keep the namespace: %v", err)
	}
}

// reconcileNS drives the janitor over one namespace.
func reconcileNS(t *testing.T, j *NamespaceJanitor, name string) {
	t.Helper()
	if _, err := j.Reconcile(context.Background(), ctrl.Request{NamespacedName: types.NamespacedName{Name: name}}); err != nil {
		t.Fatalf("janitor reconcile: %v", err)
	}
}

// TestPlacedNamespaceDeleteWhenEmpty exercises the REAL deletion order: the
// home PVC stays Terminating under kubernetes.io/pvc-protection while the
// finalizer runs (simulated with a test finalizer), so the namespace must
// survive the workspace deletion and only be reclaimed by the janitor once
// the PVC is actually gone. The previous version of this test deleted the
// PVC synchronously before the CR, which masked exactly that bug.
func TestPlacedNamespaceDeleteWhenEmpty(t *testing.T) {
	tpl := linuxTemplate()
	tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{
		Namespace: "waas-{user}",
		Cleanup:   waasv1alpha2.CleanupDeleteWhenEmpty,
	}
	ws := placedWorkspace()
	// The user chose to delete the home volume with the workspace.
	ws.Annotations[waasv1alpha2.AnnotationDeleteHome] = "true"
	r, c := newFixture(t, tpl, ws)
	j := &NamespaceJanitor{Client: c}
	ctx := context.Background()

	reconcile(t, r, ws)

	// The namespace froze the cleanup policy at creation.
	ns := &corev1.Namespace{}
	if err := c.Get(ctx, types.NamespacedName{Name: "waas-alice"}, ns); err != nil {
		t.Fatal(err)
	}
	if ns.Labels[waasv1alpha2.LabelCleanup] != string(waasv1alpha2.CleanupDeleteWhenEmpty) {
		t.Fatalf("namespace must freeze the cleanup policy label, got %v", ns.Labels)
	}

	// Pin the PVC in Terminating, like pvc-protection does while the
	// desktop pod drains.
	pvc := &corev1.PersistentVolumeClaim{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "waas-alice", Name: "cad-station-home"}, pvc); err != nil {
		t.Fatal(err)
	}
	pvc.Finalizers = append(pvc.Finalizers, "kubernetes.io/pvc-protection")
	if err := c.Update(ctx, pvc); err != nil {
		t.Fatal(err)
	}

	if err := c.Delete(ctx, &waasv1alpha2.Workspace{ObjectMeta: metav1.ObjectMeta{Namespace: "default", Name: "marc"}}); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws) // finalizer path: deletes content, CR goes away

	// PVC still Terminating: the janitor must NOT reclaim the namespace yet.
	reconcileNS(t, j, "waas-alice")
	if err := c.Get(ctx, types.NamespacedName{Name: "waas-alice"}, &corev1.Namespace{}); err != nil {
		t.Fatalf("namespace must survive while the PVC is still terminating: %v", err)
	}

	// pvc-protection resolves (pod gone): the PVC disappears for real,
	// which in production re-triggers the janitor through its watch.
	if err := c.Get(ctx, types.NamespacedName{Namespace: "waas-alice", Name: "cad-station-home"}, pvc); err != nil {
		t.Fatal(err)
	}
	pvc.Finalizers = nil
	if err := c.Update(ctx, pvc); err != nil {
		t.Fatal(err)
	}
	reconcileNS(t, j, "waas-alice")

	if err := c.Get(ctx, types.NamespacedName{Name: "waas-alice"}, &corev1.Namespace{}); !apierrors.IsNotFound(err) {
		t.Fatalf("empty DeleteWhenEmpty namespace must be reclaimed once the PVC is gone, got %v", err)
	}
}

// TestDeleteWhenEmptyKeepsNamespaceHoldingUserState: a retained home
// volume holds the namespace open; deleting that volume later (volumes
// API) must finally reclaim it — without any workspace CR involved.
func TestDeleteWhenEmptyKeepsNamespaceHoldingUserState(t *testing.T) {
	tpl := linuxTemplate()
	tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{
		Namespace: "waas-{user}",
		Cleanup:   waasv1alpha2.CleanupDeleteWhenEmpty,
	}
	ws := placedWorkspace()
	r, c := newFixture(t, tpl, ws)
	j := &NamespaceJanitor{Client: c}
	ctx := context.Background()

	reconcile(t, r, ws)
	if err := c.Delete(ctx, &waasv1alpha2.Workspace{ObjectMeta: metav1.ObjectMeta{Namespace: "default", Name: "marc"}}); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)

	// The retained home PVC is user state: the namespace must NOT be
	// deleted even under DeleteWhenEmpty.
	reconcileNS(t, j, "waas-alice")
	if err := c.Get(ctx, types.NamespacedName{Name: "waas-alice"}, &corev1.Namespace{}); err != nil {
		t.Fatalf("namespace holding a retained volume must be kept: %v", err)
	}

	// The user deletes the retained volume weeks later: the janitor is
	// re-triggered by the PVC deletion event and reclaims the namespace.
	if err := c.Delete(ctx, &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Namespace: "waas-alice", Name: "cad-station-home"}}); err != nil {
		t.Fatal(err)
	}
	reconcileNS(t, j, "waas-alice")
	if err := c.Get(ctx, types.NamespacedName{Name: "waas-alice"}, &corev1.Namespace{}); !apierrors.IsNotFound(err) {
		t.Fatalf("namespace must be reclaimed once the retained volume is deleted, got %v", err)
	}
}

// TestJanitorNeverGuessesPolicy: managed namespaces without the frozen
// cleanup label (pre-migration) and unmanaged namespaces are never
// deleted, however empty they are.
func TestJanitorNeverGuessesPolicy(t *testing.T) {
	legacy := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:   "waas-legacy",
		Labels: map[string]string{labelManagedBy: managerName},
	}}
	foreign := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name: "team-prod",
		Labels: map[string]string{
			waasv1alpha2.LabelCleanup: string(waasv1alpha2.CleanupDeleteWhenEmpty),
		},
	}}
	retain := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name: "waas-retain",
		Labels: map[string]string{
			labelManagedBy:            managerName,
			waasv1alpha2.LabelCleanup: string(waasv1alpha2.CleanupRetain),
		},
	}}
	_, c := newFixture(t, legacy, foreign, retain)
	j := &NamespaceJanitor{Client: c}
	for _, name := range []string{"waas-legacy", "team-prod", "waas-retain"} {
		reconcileNS(t, j, name)
		if err := c.Get(context.Background(), types.NamespacedName{Name: name}, &corev1.Namespace{}); err != nil {
			t.Fatalf("namespace %s must never be deleted by the janitor: %v", name, err)
		}
	}
}

// TestJanitorKeepsNamespaceOfPendingWorkspace: a workspace targeting the
// namespace holds it open even before any compute exists (Pending /
// governance-denied workspaces must not lose their namespace under them).
func TestJanitorKeepsNamespaceOfPendingWorkspace(t *testing.T) {
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name: "waas-alice",
		Labels: map[string]string{
			labelManagedBy:            managerName,
			waasv1alpha2.LabelCleanup: string(waasv1alpha2.CleanupDeleteWhenEmpty),
		},
	}}
	ws := placedWorkspace()
	_, c := newFixture(t, ns, ws)
	j := &NamespaceJanitor{Client: c}

	reconcileNS(t, j, "waas-alice")
	if err := c.Get(context.Background(), types.NamespacedName{Name: "waas-alice"}, &corev1.Namespace{}); err != nil {
		t.Fatalf("namespace targeted by a live workspace must be kept: %v", err)
	}
}

func TestCustomWorkloadMetadataPlatformWins(t *testing.T) {
	tpl := linuxTemplate()
	tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
		Labels:      map[string]string{"team": "cad"},
		Annotations: map[string]string{"example.com/note": "template"},
	}
	ws := workspace()
	ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{
		Labels: map[string]string{
			"cost-center":               "42",
			waasv1alpha2.LabelWorkspace: "spoofed", // must never override the selector label
		},
	}
	r, c := newFixture(t, tpl, ws)

	reconcile(t, r, ws)

	dep := &appsv1.Deployment{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	for _, obj := range []map[string]string{dep.Labels, dep.Spec.Template.Labels} {
		if obj["team"] != "cad" || obj["cost-center"] != "42" {
			t.Fatalf("custom labels must reach workload and pod template, got %v", obj)
		}
		if obj[labelWorkspace] != "marc" {
			t.Fatalf("platform label must win over a spoofed override, got %v", obj)
		}
	}
	if dep.Annotations["example.com/note"] != "template" {
		t.Fatalf("template annotations must reach the workload, got %v", dep.Annotations)
	}
}

// quotaTemplate declares its sizing so governance admits the workspace
// under the aggregate caps used below.
func quotaTemplate() *waasv1alpha2.WorkspaceTemplate {
	tpl := linuxTemplate()
	tpl.Spec.Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("2Gi")},
		Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("2Gi")},
	}
	return tpl
}

// quotaFixture counts quota Updates and can make the policy List fail.
func quotaFixture(t *testing.T, objs ...client.Object) (r *WorkspaceReconciler, c client.Client, rec *record.FakeRecorder, updates *int, failPolicyList *bool) {
	t.Helper()
	updates, failPolicyList = new(int), new(bool)
	c = fake.NewClientBuilder().
		WithScheme(newScheme(t)).
		WithObjects(objs...).
		WithStatusSubresource(&waasv1alpha2.Workspace{}, &appsv1.Deployment{}, &appsv1.StatefulSet{}, &corev1.Pod{}).
		WithInterceptorFuncs(interceptor.Funcs{
			Update: func(ctx context.Context, cl client.WithWatch, obj client.Object, opts ...client.UpdateOption) error {
				if _, ok := obj.(*corev1.ResourceQuota); ok {
					*updates++
				}
				return cl.Update(ctx, obj, opts...)
			},
			List: func(ctx context.Context, cl client.WithWatch, list client.ObjectList, opts ...client.ListOption) error {
				if _, ok := list.(*waasv1alpha2.WorkspacePolicyList); ok && *failPolicyList {
					return errors.New("policy list unavailable")
				}
				return cl.List(ctx, list, opts...)
			},
		}).
		Build()
	rec = record.NewFakeRecorder(64)
	return &WorkspaceReconciler{Client: c, Recorder: rec, Probe: func(string) error { return nil }}, c, rec, updates, failPolicyList
}

func getQuota(t *testing.T, c client.Client) (*corev1.ResourceQuota, error) {
	t.Helper()
	q := &corev1.ResourceQuota{}
	err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: "waas-quota"}, q)
	return q, err
}

// setAggregate rewrites the caps of the policy created by aggregatePolicy
// (nil = the policy drops its aggregate block).
func setAggregate(t *testing.T, c client.Client, cpu, mem *resource.Quantity) {
	t.Helper()
	pol := &waasv1alpha2.WorkspacePolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "default"}, pol); err != nil {
		t.Fatal(err)
	}
	pol.Spec.Limits.Aggregate = nil
	if cpu != nil || mem != nil {
		pol.Spec.Limits.Aggregate = &waasv1alpha2.AggregateCaps{CPU: cpu, Memory: mem}
	}
	if err := c.Update(context.Background(), pol); err != nil {
		t.Fatal(err)
	}
}

func wantHard(t *testing.T, c client.Client, cpu, mem string) {
	t.Helper()
	q, err := getQuota(t, c)
	if err != nil {
		t.Fatalf("expected quota: %v", err)
	}
	if got := q.Spec.Hard["limits.cpu"]; got.Cmp(resource.MustParse(cpu)) != 0 {
		t.Fatalf("limits.cpu = %s, want %s", got.String(), cpu)
	}
	if got := q.Spec.Hard["requests.memory"]; got.Cmp(resource.MustParse(mem)) != 0 {
		t.Fatalf("requests.memory = %s, want %s", got.String(), mem)
	}
}

// ownedQuota is a quota as the operator would have stamped it earlier.
func ownedQuota(labels map[string]string, cpu, mem string) *corev1.ResourceQuota {
	return &corev1.ResourceQuota{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-quota", Namespace: "waas-alice", Labels: labels},
		Spec: corev1.ResourceQuotaSpec{Hard: corev1.ResourceList{
			"limits.cpu": resource.MustParse(cpu), "requests.cpu": resource.MustParse(cpu),
			"limits.memory": resource.MustParse(mem), "requests.memory": resource.MustParse(mem),
		}},
	}
}

func aliceNamespace() *corev1.Namespace {
	return &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:   "waas-alice",
		Labels: map[string]string{labelManagedBy: managerName},
	}}
}

func TestQuotaFollowsAnIncreasedPolicy(t *testing.T) {
	ws := placedWorkspace()
	r, c, _, _, _ := quotaFixture(t, quotaTemplate(), ws, xfceCatalogImage(),
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")))
	reconcile(t, r, ws)
	wantHard(t, c, "8", "32Gi")

	cpu, mem := resource.MustParse("16"), resource.MustParse("64Gi")
	setAggregate(t, c, &cpu, &mem)
	reconcile(t, r, ws)

	wantHard(t, c, "16", "64Gi")
}

func TestQuotaFollowsADecreasedPolicy(t *testing.T) {
	ws := placedWorkspace()
	r, c, rec, _, _ := quotaFixture(t, quotaTemplate(), ws, xfceCatalogImage(),
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")))
	reconcile(t, r, ws)

	cpu, mem := resource.MustParse("4"), resource.MustParse("16Gi")
	setAggregate(t, c, &cpu, &mem)
	reconcile(t, r, ws)

	wantHard(t, c, "4", "16Gi")
	events := drainEvents(rec)
	if !strings.Contains(events, "NamespaceQuotaSynced") ||
		!strings.Contains(events, "limits.cpu=4, limits.memory=16Gi, requests.cpu=4, requests.memory=16Gi") {
		t.Fatalf("expected a NamespaceQuotaSynced event naming the sorted new limits, got %q", events)
	}
	if strings.Contains(events, "NamespaceQuotaBelowUsage") {
		t.Fatalf("no usage is recorded, so no below-usage warning is due, got %q", events)
	}
}

func TestQuotaRemovedWhenPolicyDropsItsAggregateCaps(t *testing.T) {
	ws := placedWorkspace()
	r, c, rec, _, _ := quotaFixture(t, quotaTemplate(), ws, xfceCatalogImage(),
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")))
	reconcile(t, r, ws)

	setAggregate(t, c, nil, nil)
	reconcile(t, r, ws)

	if _, err := getQuota(t, c); !apierrors.IsNotFound(err) {
		t.Fatalf("quota must be deleted once the policy has no caps, got %v", err)
	}
	if !eventSeen(rec, "NamespaceQuotaRemoved") {
		t.Fatal("expected a NamespaceQuotaRemoved event")
	}
}

func TestAdminOwnedQuotaIsLeftAlone(t *testing.T) {
	ws := placedWorkspace()
	// No managed-by label: an admin (or GitOps) took the quota over.
	r, c, _, updates, _ := quotaFixture(t, quotaTemplate(), ws, xfceCatalogImage(), aliceNamespace(),
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")), ownedQuota(nil, "2", "4Gi"))

	reconcile(t, r, ws)
	setAggregate(t, c, nil, nil)
	reconcile(t, r, ws)

	wantHard(t, c, "2", "4Gi")
	if *updates != 0 {
		t.Fatalf("an unlabeled quota must never be written, got %d updates", *updates)
	}
}

func TestQuotaUntouchedWhenPolicyLookupFails(t *testing.T) {
	ws := placedWorkspace()
	r, c, _, updates, failPolicyList := quotaFixture(t, quotaTemplate(), ws, aliceNamespace(),
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")),
		ownedQuota(workspaceOwnerLabels(ws), "2", "4Gi"))
	*failPolicyList = true

	if err := r.ensureNamespaceQuota(context.Background(), ws, "waas-alice"); err != nil {
		t.Fatal(err)
	}

	wantHard(t, c, "2", "4Gi")
	if *updates != 0 {
		t.Fatalf("an unknown policy must not rewrite the quota, got %d updates", *updates)
	}
}

func TestQuotaUntouchedOnPolicyDenial(t *testing.T) {
	ws := placedWorkspace()
	pol := aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi"))
	pol.Spec.Subjects = []waasv1alpha2.PolicySubject{{Kind: waasv1alpha2.SubjectUser, Name: "someone-else"}}
	r, c, _, updates, _ := quotaFixture(t, quotaTemplate(), ws, aliceNamespace(), pol,
		ownedQuota(workspaceOwnerLabels(ws), "2", "4Gi"))

	if err := r.ensureNamespaceQuota(context.Background(), ws, "waas-alice"); err != nil {
		t.Fatal(err)
	}

	wantHard(t, c, "2", "4Gi")
	if *updates != 0 {
		t.Fatalf("a denied owner must not rewrite or delete the quota, got %d updates", *updates)
	}
}

func TestSettledQuotaIsNotRewritten(t *testing.T) {
	ws := placedWorkspace()
	r, c, _, updates, _ := quotaFixture(t, quotaTemplate(), ws, xfceCatalogImage(),
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")))
	reconcile(t, r, ws)
	settled, err := getQuota(t, c)
	if err != nil {
		t.Fatal(err)
	}

	reconcile(t, r, ws)

	again, err := getQuota(t, c)
	if err != nil {
		t.Fatal(err)
	}
	if *updates != 0 || again.ResourceVersion != settled.ResourceVersion {
		t.Fatalf("a settled quota must not be rewritten, %d updates, resourceVersion %s -> %s",
			*updates, settled.ResourceVersion, again.ResourceVersion)
	}
}

// Lowering below current usage is applied (Kubernetes keeps the running
// pods and refuses new ones); the owner just gets warned.
func TestQuotaLoweredBelowUsageIsAppliedAndWarned(t *testing.T) {
	ws := placedWorkspace()
	q := ownedQuota(workspaceOwnerLabels(ws), "16", "64Gi")
	q.Status.Used = corev1.ResourceList{"limits.memory": resource.MustParse("40Gi"), "limits.cpu": resource.MustParse("2")}
	r, c, rec, _, _ := quotaFixture(t, quotaTemplate(), ws, xfceCatalogImage(), aliceNamespace(), q,
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")))

	reconcile(t, r, ws)

	wantHard(t, c, "8", "32Gi")
	// Only limits.memory is over: limits.cpu (used 2) is under the new 8.
	events := drainEvents(rec)
	want := "limits.memory 32Gi is below current usage 40Gi; running workloads are kept, new ones are refused until usage drops"
	if !strings.Contains(events, "NamespaceQuotaBelowUsage") || !strings.Contains(events, want) || strings.Contains(events, "limits.cpu 8") {
		t.Fatalf("expected a below-usage warning naming only limits.memory, got %q", events)
	}
}

func TestQuotaCreatedInAnExistingNamespaceWithoutOne(t *testing.T) {
	ws := placedWorkspace()
	r, c, _, _, _ := quotaFixture(t, quotaTemplate(), ws, xfceCatalogImage(), aliceNamespace(),
		aggregatePolicy(resource.MustParse("8"), resource.MustParse("32Gi")))

	reconcile(t, r, ws)

	wantHard(t, c, "8", "32Gi")
}

// twinWorkspace is a second workspace of alice in her personal namespace
// whose frozen groups differ, so it resolves another policy.
func twinWorkspace(name, groups string, created time.Time) *waasv1alpha2.Workspace {
	ws := placedWorkspace()
	ws.Name = name
	ws.Annotations[waasv1alpha2.AnnotationGroups] = groups
	ws.CreationTimestamp = metav1.NewTime(created)
	return ws
}

func groupPolicy(group string, cpu, mem string) *waasv1alpha2.WorkspacePolicy {
	pol := aggregatePolicy(resource.MustParse(cpu), resource.MustParse(mem))
	pol.Name = group
	pol.Spec.Subjects = []waasv1alpha2.PolicySubject{{Kind: waasv1alpha2.SubjectGroup, Name: group}}
	return pol
}

func ensureQuota(t *testing.T, r *WorkspaceReconciler, ws *waasv1alpha2.Workspace) {
	t.Helper()
	if err := r.ensureNamespaceQuota(context.Background(), ws, "waas-alice"); err != nil {
		t.Fatal(err)
	}
}

// Frozen groups differ per workspace, so each resolves its own policy: only
// the oldest workspace may drive the quota or it would flap forever.
func TestOnlyTheOldestWorkspaceDrivesTheQuota(t *testing.T) {
	now := time.Now()
	older, newer := twinWorkspace("older", "dev", now.Add(-time.Hour)), twinWorkspace("newer", "ops", now)
	r, c, _, updates, _ := quotaFixture(t, older, newer, aliceNamespace(),
		groupPolicy("dev", "8", "32Gi"), groupPolicy("ops", "4", "16Gi"))

	for _, ws := range []*waasv1alpha2.Workspace{older, newer, older, newer} {
		ensureQuota(t, r, ws)
	}

	wantHard(t, c, "8", "32Gi")
	if *updates != 0 {
		t.Fatalf("the quota must not flap between workspaces, got %d updates", *updates)
	}
}

func TestNextWorkspaceTakesOverWhenTheOldestIsDeleting(t *testing.T) {
	now := time.Now()
	older, newer := twinWorkspace("older", "dev", now.Add(-time.Hour)), twinWorkspace("newer", "ops", now)
	older.Finalizers = []string{"test/hold"}
	r, c, _, _, _ := quotaFixture(t, older, newer, aliceNamespace(),
		groupPolicy("dev", "8", "32Gi"), groupPolicy("ops", "4", "16Gi"),
		ownedQuota(workspaceOwnerLabels(older), "8", "32Gi"))
	if err := c.Delete(context.Background(), older); err != nil {
		t.Fatal(err)
	}

	ensureQuota(t, r, newer)

	wantHard(t, c, "4", "16Gi")
}

func TestNewerWorkspaceNeverCreatesNorDeletesTheQuota(t *testing.T) {
	now := time.Now()
	older, newer := twinWorkspace("older", "dev", now.Add(-time.Hour)), twinWorkspace("newer", "ops", now)
	r, c, _, _, _ := quotaFixture(t, older, newer, aliceNamespace(), groupPolicy("dev", "8", "32Gi"),
		groupPolicy("ops", "4", "16Gi"))

	ensureQuota(t, r, newer)
	if _, err := getQuota(t, c); !apierrors.IsNotFound(err) {
		t.Fatalf("a non-oldest workspace must not create the quota, got %v", err)
	}

	if err := c.Create(context.Background(), ownedQuota(workspaceOwnerLabels(newer), "8", "32Gi")); err != nil {
		t.Fatal(err)
	}
	pol := &waasv1alpha2.WorkspacePolicy{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ops"}, pol); err != nil {
		t.Fatal(err)
	}
	pol.Spec.Limits.Aggregate = nil
	if err := c.Update(context.Background(), pol); err != nil {
		t.Fatal(err)
	}
	ensureQuota(t, r, newer)
	wantHard(t, c, "8", "32Gi")
}

// The Pod Security labels of a FRESH namespace follow the chain template
// > platform default > built-in; a level nobody sets yields no label.
func TestNamespacePodSecurityLabels(t *testing.T) {
	type spec = waasv1alpha2.PodSecuritySpec
	const prefix = "pod-security.kubernetes.io/"
	cases := []struct {
		name                 string
		template             *spec
		platform             spec
		enforce, warn, audit string
	}{
		{name: "no podSecurity keeps the built-in", enforce: "baseline", warn: "restricted"},
		{name: "template enforce", template: &spec{Enforce: "restricted"}, enforce: "restricted", warn: "restricted"},
		{name: "template audit", template: &spec{Audit: "restricted"}, enforce: "baseline", warn: "restricted", audit: "restricted"},
		{name: "platform default overridden", platform: spec{Enforce: "privileged", Warn: "baseline", Audit: "baseline"},
			enforce: "privileged", warn: "baseline", audit: "baseline"},
		{name: "template over platform default", template: &spec{Enforce: "restricted"}, platform: spec{Enforce: "privileged"},
			enforce: "restricted", warn: "restricted"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tpl := linuxTemplate()
			if tc.template != nil {
				tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{PodSecurity: tc.template}
			}
			ws := placedWorkspace()
			r, c := newFixture(t, tpl, ws)
			r.DefaultPodSecurity = tc.platform
			reconcile(t, r, ws)

			ns := &corev1.Namespace{}
			if err := c.Get(context.Background(), types.NamespacedName{Name: "waas-alice"}, ns); err != nil {
				t.Fatalf("expected bootstrapped namespace: %v", err)
			}
			for mode, want := range map[string]string{"enforce": tc.enforce, "warn": tc.warn, "audit": tc.audit} {
				got, present := ns.Labels[prefix+mode]
				if got != want || present != (want != "") {
					t.Errorf("%s label = %q (present %v), want %q", mode, got, present, want)
				}
			}
		})
	}
}

// Create-only: an existing namespace keeps its Pod Security labels,
// whatever the template or the platform default say today. No explicit
// enforce: the namespace check would fail the workspace before
// ensureNamespace runs.
func TestExistingNamespacePodSecurityLabelsUntouched(t *testing.T) {
	tpl := linuxTemplate()
	tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{
		PodSecurity: &waasv1alpha2.PodSecuritySpec{Audit: "restricted"},
	}
	existing := aliceNamespace()
	existing.Labels["pod-security.kubernetes.io/enforce"] = "privileged"
	ws := placedWorkspace()
	r, c := newFixture(t, tpl, ws, existing)
	reconcile(t, r, ws)

	ns := &corev1.Namespace{}
	if err := c.Get(context.Background(), types.NamespacedName{Name: "waas-alice"}, ns); err != nil {
		t.Fatal(err)
	}
	if _, audit := ns.Labels["pod-security.kubernetes.io/audit"]; audit || ns.Labels["pod-security.kubernetes.io/enforce"] != "privileged" {
		t.Fatalf("an existing namespace must keep its PSA labels, got %v", ns.Labels)
	}
}

// metaTemplate is linuxTemplate renamed, declaring namespace metadata.
func metaTemplate(name string, labels, annotations map[string]string) *waasv1alpha2.WorkspaceTemplate {
	tpl := linuxTemplate()
	tpl.Name = name
	tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{NamespaceLabels: labels, NamespaceAnnotations: annotations}
	return tpl
}

func getAliceNamespace(t *testing.T, c client.Client) *corev1.Namespace {
	t.Helper()
	ns := &corev1.Namespace{}
	if err := c.Get(context.Background(), types.NamespacedName{Name: "waas-alice"}, ns); err != nil {
		t.Fatal(err)
	}
	return ns
}

func setNamespaceMeta(t *testing.T, c client.Client, name string, labels, annotations map[string]string) {
	t.Helper()
	tpl := &waasv1alpha2.WorkspaceTemplate{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: name}, tpl); err != nil {
		t.Fatal(err)
	}
	tpl.Spec.Placement.NamespaceLabels, tpl.Spec.Placement.NamespaceAnnotations = labels, annotations
	if err := c.Update(context.Background(), tpl); err != nil {
		t.Fatal(err)
	}
}

// Template edits (add, change, removal) reach the namespace the operator
// created; admin keys and Pod Security labels stay as they are.
func TestNamespaceMetaFollowsTheTemplate(t *testing.T) {
	tpl := metaTemplate("xfce", map[string]string{"team": "blue", "tier": "gold"}, map[string]string{"backup/policy": "daily"})
	ws := placedWorkspace()
	r, c := newFixture(t, tpl, ws)
	rec := record.NewFakeRecorder(50)
	r.Recorder = rec
	reconcile(t, r, ws)

	ns := getAliceNamespace(t, c)
	ns.Labels["admin"] = "mine"
	ns.Labels["pod-security.kubernetes.io/enforce"] = "privileged"
	if err := c.Update(context.Background(), ns); err != nil {
		t.Fatal(err)
	}
	drainEvents(rec)
	setNamespaceMeta(t, c, "xfce", map[string]string{"team": "red", "env": "prod"}, nil)
	reconcile(t, r, ws)

	ns = getAliceNamespace(t, c)
	for key, want := range map[string]string{"team": "red", "env": "prod", "admin": "mine",
		"pod-security.kubernetes.io/enforce": "privileged", labelManagedBy: managerName} {
		if ns.Labels[key] != want {
			t.Errorf("label %s = %q, want %q", key, ns.Labels[key], want)
		}
	}
	if _, ok := ns.Labels["tier"]; ok {
		t.Errorf("removed template label must go, got %v", ns.Labels)
	}
	if _, ok := ns.Annotations["backup/policy"]; ok {
		t.Errorf("removed template annotation must go, got %v", ns.Annotations)
	}
	if events := drainEvents(rec); !strings.Contains(events, "NamespaceMetaSynced") {
		t.Errorf("expected a NamespaceMetaSynced event, got %q", events)
	}

	reconcile(t, r, ws)
	if events := drainEvents(rec); strings.Contains(events, "NamespaceMetaSynced") {
		t.Errorf("a settled namespace must not be rewritten, got %q", events)
	}
}

func TestUnmanagedNamespaceMetaUntouched(t *testing.T) {
	existing := aliceNamespace()
	existing.Labels = map[string]string{"team": "admin"}
	ws := placedWorkspace()
	r, c := newFixture(t, metaTemplate("xfce", map[string]string{"team": "blue"}, map[string]string{"backup/policy": "daily"}), ws, existing)
	reconcile(t, r, ws)

	ns := getAliceNamespace(t, c)
	if len(ns.Labels) != 1 || ns.Labels["team"] != "admin" || len(ns.Annotations) != 0 {
		t.Fatalf("an unmanaged namespace must not be written, got %v %v", ns.Labels, ns.Annotations)
	}
}

// All owners together: only the oldest live workspace's template writes,
// and the next one takes over once it is being deleted.
func TestOnlyTheOldestWorkspaceDrivesNamespaceMeta(t *testing.T) {
	now := time.Now()
	older, newer := twinWorkspace("older", "dev", now.Add(-time.Hour)), twinWorkspace("newer", "dev", now)
	older.Finalizers = []string{"test/hold"}
	newer.Spec.Owner, newer.Spec.TemplateRef = "someone-else", "other"
	r, c := newFixture(t, metaTemplate("xfce", map[string]string{"team": "blue"}, nil),
		metaTemplate("other", map[string]string{"team": "red"}, nil), older, newer, aliceNamespace())
	ensure := func(ws *waasv1alpha2.Workspace) {
		t.Helper()
		tpl := &waasv1alpha2.WorkspaceTemplate{}
		if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: ws.Spec.TemplateRef}, tpl); err != nil {
			t.Fatal(err)
		}
		if err := r.syncNamespaceMeta(context.Background(), ws, tpl, getAliceNamespace(t, c)); err != nil {
			t.Fatal(err)
		}
	}

	ensure(newer)
	if got, ok := getAliceNamespace(t, c).Labels["team"]; ok {
		t.Fatalf("a non-oldest workspace must not write, got %q", got)
	}
	ensure(older)
	ensure(newer)
	if got := getAliceNamespace(t, c).Labels["team"]; got != "blue" {
		t.Fatalf("team = %q, want the oldest workspace's blue", got)
	}

	if err := c.Delete(context.Background(), older); err != nil {
		t.Fatal(err)
	}
	ensure(newer)
	if got := getAliceNamespace(t, c).Labels["team"]; got != "red" {
		t.Fatalf("team = %q, want red after takeover", got)
	}
}

func TestRejectedNamespaceMetaDoesNotStopTheReconcile(t *testing.T) {
	ws := placedWorkspace()
	c := fake.NewClientBuilder().
		WithScheme(newScheme(t)).
		WithObjects(metaTemplate("xfce", map[string]string{"team": "blue team"}, nil), ws, aliceNamespace()).
		WithStatusSubresource(&waasv1alpha2.Workspace{}, &appsv1.Deployment{}).
		WithInterceptorFuncs(interceptor.Funcs{
			Update: func(ctx context.Context, cl client.WithWatch, obj client.Object, opts ...client.UpdateOption) error {
				if _, ok := obj.(*corev1.Namespace); ok {
					return apierrors.NewInvalid(corev1.SchemeGroupVersion.WithKind("Namespace").GroupKind(), obj.GetName(), nil)
				}
				return cl.Update(ctx, obj, opts...)
			},
		}).
		Build()
	rec := record.NewFakeRecorder(50)
	r := &WorkspaceReconciler{Client: c, Recorder: rec, Probe: func(string) error { return nil }}
	reconcile(t, r, ws)

	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "waas-alice", Name: "cad-station"}, &appsv1.Deployment{}); err != nil {
		t.Fatalf("the workload must still be reconciled: %v", err)
	}
	if events := drainEvents(rec); !strings.Contains(events, "NamespaceMetaRejected") {
		t.Errorf("expected a NamespaceMetaRejected event, got %q", events)
	}
}

func TestFailedWorkspaceListWritesNoNamespaceMeta(t *testing.T) {
	c := fake.NewClientBuilder().
		WithScheme(newScheme(t)).
		WithObjects(aliceNamespace()).
		WithInterceptorFuncs(interceptor.Funcs{
			List: func(context.Context, client.WithWatch, client.ObjectList, ...client.ListOption) error {
				return errors.New("workspace list unavailable")
			},
		}).
		Build()
	ns := getAliceNamespace(t, c)
	ns.Labels[waasv1alpha2.LabelCleanup] = "Retain" // nothing to back-fill
	if err := c.Update(context.Background(), ns); err != nil {
		t.Fatal(err)
	}
	before := getAliceNamespace(t, c)

	r := &WorkspaceReconciler{Client: c}
	tpl := metaTemplate("xfce", map[string]string{"team": "blue"}, map[string]string{"backup/policy": "daily"})
	if err := r.syncNamespaceMeta(context.Background(), placedWorkspace(), tpl, getAliceNamespace(t, c)); err != nil {
		t.Fatal(err)
	}
	if after := getAliceNamespace(t, c); after.ResourceVersion != before.ResourceVersion {
		t.Fatalf("namespace must not be written, got %v %v", after.Labels, after.Annotations)
	}
}

func drainEvents(rec *record.FakeRecorder) string {
	var events []string
	for len(rec.Events) > 0 {
		events = append(events, <-rec.Events)
	}
	return strings.Join(events, "\n")
}
