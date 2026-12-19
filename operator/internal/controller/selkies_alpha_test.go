package controller

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"math/big"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	apiequality "k8s.io/apimachinery/pkg/api/equality"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/pkg/selkies"
)

func selkiesResourceSet(cpu, memory string) corev1.ResourceRequirements {
	r := corev1.ResourceList{corev1.ResourceCPU: resource.MustParse(cpu), corev1.ResourceMemory: resource.MustParse(memory)}
	return corev1.ResourceRequirements{Requests: r, Limits: r.DeepCopy()}
}

func testSelkiesCA(t *testing.T, now time.Time) *corev1.Secret {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	spec := &x509.Certificate{SerialNumber: big.NewInt(4), IsCA: true, BasicConstraintsValid: true,
		NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour), KeyUsage: x509.KeyUsageCertSign}
	cert, err := x509.CreateCertificate(rand.Reader, spec, spec, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "alpha-ca", Namespace: "platform"},
		Data: map[string][]byte{"tls.crt": pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert}),
			"tls.key": pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: raw})}}
}

func TestManagedSelkiesPodCreatesIsolatedIdentityAndFencesGeneration(t *testing.T) {
	ws, tpl := workspace(), linuxTemplate()
	ws.UID = "workspace-uid"
	ws.Spec.TargetNamespace = "isolated"
	ws.Spec.WorkloadName = "desk"
	tpl.Spec.Image = "noble@sha256:" + strings.Repeat("a", 64)
	tpl.Spec.Protocols = []waas.WorkspaceProtocol{{Name: selkies.Protocol, Port: 8080}, {Name: "vnc", Port: 5901}}
	tpl.Spec.Resources = selkiesResourceSet("4", "4Gi")
	tpl.Spec.Workload = &waas.WorkspaceWorkload{Kind: waas.WorkloadPod,
		PodSecurityContext: &corev1.PodSecurityContext{FSGroup: ptr.To(int64(1000))},
		SecurityContext: &corev1.SecurityContext{RunAsUser: ptr.To(int64(1000)), AllowPrivilegeEscalation: ptr.To(false),
			ReadOnlyRootFilesystem: ptr.To(true), Capabilities: &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}}}}
	image := &waas.WorkspaceImage{ObjectMeta: metav1.ObjectMeta{Name: "exact-image", Namespace: ws.Namespace},
		Spec: waas.WorkspaceImageSpec{Image: tpl.Spec.Image, Enabled: true, Protocols: []waas.Protocol{waas.ProtocolSelkies, waas.ProtocolVNC}}}
	now := time.Now()
	r, c := newFixture(t, ws, tpl, image, testSelkiesCA(t, now))
	r.APIReader, r.PlatformNamespace, r.DesktopEgress.Enabled = c, "platform", true
	r.Now = func() time.Time { return now }
	ctx := context.Background()
	if err := r.validateSelkies(ctx, ws, tpl); err == nil {
		t.Fatal("the default-disabled operator must not provision")
	}
	r.Selkies = SelkiesAlpha{Enabled: true, Release: "lab", CASecret: "alpha-ca", Resources: selkiesResourceSet("1", "512Mi")}
	if err := r.validateSelkies(ctx, ws, tpl); err != nil {
		t.Fatal(err)
	}
	if err := r.ensureSelkiesBoundary(ctx, ws, tpl); err != nil {
		t.Fatal(err)
	}
	foreign := &netv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{Namespace: "isolated", Name: "foreign"}}
	if err := c.Create(ctx, foreign); err != nil {
		t.Fatal(err)
	}
	if err := r.ensureSelkiesBoundary(ctx, ws, tpl); err == nil {
		t.Fatal("an additive foreign policy must block provisioning")
	}
	if err := c.Delete(ctx, foreign); err != nil {
		t.Fatal(err)
	}
	nextUID := types.UID("pod-one")
	r.Client = interceptor.NewClient(c.(client.WithWatch), interceptor.Funcs{
		Create: func(ctx context.Context, wrapped client.WithWatch, obj client.Object, opts ...client.CreateOption) error {
			if _, ok := obj.(*corev1.Pod); ok {
				obj.SetUID(nextUID)
			}
			return wrapped.Create(ctx, obj, opts...)
		},
	})
	if _, _, _, err := r.ensurePod(ctx, ws, tpl, "home", false); err != nil {
		t.Fatal(err)
	}
	p := &corev1.Pod{}
	if err := c.Get(ctx, computeKey(ws), p); err != nil {
		t.Fatal(err)
	}
	cpu := p.Spec.Containers[0].Resources.Requests[corev1.ResourceCPU]
	if len(p.Spec.Containers) != 2 || cpu.Cmp(resource.MustParse("3")) != 0 ||
		p.Labels[selkies.ManagedLabel] != "true" || p.Spec.Containers[1].Name != selkies.Protocol {
		t.Fatal("reconciler did not attach the isolated sidecar within the workspace budget")
	}
	readSecret := func() *corev1.Secret {
		s := &corev1.Secret{}
		if err := c.Get(ctx, types.NamespacedName{Namespace: "isolated", Name: "desk" + selkiesIdentitySuffix}, s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	first := readSecret()
	if first.Annotations[selkiesBoundPod] != "pod-one" || !*first.Immutable {
		t.Fatal("first credential is not fenced to the actual Pod")
	}
	p.Status.PodIP = "10.1.2.3"
	p.Status.Phase = corev1.PodRunning
	p.Status.ContainerStatuses = []corev1.ContainerStatus{{Name: selkies.Protocol, Ready: true, ContainerID: "containerd://test"}}
	p.Status.Conditions = []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}
	if err := c.Status().Update(ctx, p); err != nil {
		t.Fatal(err)
	}
	resolver := &corev1.Secret{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: ws.Namespace, Name: selkiesResolverSecretName(ws)}, resolver); err != nil {
		t.Fatal(err)
	}
	if len(resolver.Data["tls.key"]) != 0 || resolver.Annotations[selkiesBoundPod] != "pod-one" ||
		len(resolver.Data["master-token"]) != 43 {
		t.Fatal("only the Pod-bound resolver material belongs in the API namespace")
	}
	if got := r.selkiesObservation(ctx, ws); got == nil || got.PodUID != "pod-one" || got.PodIP != "10.1.2.3" {
		t.Fatalf("unexpected live endpoint: %+v", got)
	}
	r.Probe = func(addr string) error {
		t.Fatalf("the isolated Pod must not depend on an operator TCP probe: %s", addr)
		return nil
	}
	def := effectiveProtocol(ws, tpl)
	if ready, reason, _, got := r.desktopConnection(ctx, ws, tpl, def, true); !ready || reason != "DesktopListening" || got == nil || got.PodUID != string(p.UID) {
		t.Fatalf("expected the ready Pod-bound streamer without a service probe; ready=%v reason=%s endpoint=%+v", ready, reason, got)
	}
	if ready, _, _, got := r.desktopConnection(ctx, ws, tpl, def, false); ready || got != nil {
		t.Fatal("an unready managed workload must not publish the streamer")
	}
	if err := r.disableSelkies(ctx, ws, tpl); err != nil {
		t.Fatal(err)
	}
	status := &waas.Workspace{}
	if err := c.Get(ctx, client.ObjectKeyFromObject(ws), status); err != nil {
		t.Fatal(err)
	}
	if status.Status.Selkies != nil || status.Status.Protocol != "vnc" || status.Status.Port != 5901 {
		t.Fatal("disabling alpha must leave only VNC advertised")
	}
	network := &netv1.NetworkPolicy{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "isolated", Name: netpolName}, network); err != nil {
		t.Fatal(err)
	}
	if len(network.Spec.Ingress) != 1 || len(network.Spec.Egress) == 0 ||
		network.Spec.Ingress[0].Ports[0].Port.IntVal != 5901 {
		t.Fatal("disabling alpha must remove 8080 without broadening the egress or VNC policy")
	}
	if err := r.ensureSelkiesBoundary(ctx, ws, tpl); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := r.ensurePod(ctx, ws, tpl, "home", true); err != nil {
		t.Fatal(err)
	}
	if got := r.selkiesObservation(ctx, ws); got != nil {
		t.Fatal("paused/deleted pod still appears as ready")
	}
	if ready, reason, _, got := r.desktopConnection(ctx, ws, tpl, def, true); ready || reason != "SelkiesIdentityPending" || got != nil {
		t.Fatalf("cached readiness without the live Pod must not publish the streamer; ready=%v reason=%s endpoint=%+v", ready, reason, got)
	}
	r.Selkies.ClipboardEnabled = true
	clipboardPolicy := &waas.WorkspacePolicy{ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: ws.Namespace},
		Spec: waas.WorkspacePolicySpec{Clipboard: &waas.ClipboardPolicy{CopyFromWorkspace: ptr.To(true)}}}
	if err := c.Create(ctx, clipboardPolicy); err != nil {
		t.Fatal(err)
	}
	nextUID = "pod-two"
	if _, _, _, err := r.ensurePod(ctx, ws, tpl, "home", false); err != nil {
		t.Fatal(err)
	}
	if err := c.Get(ctx, computeKey(ws), p); err != nil {
		t.Fatal(err)
	}
	if mode, err := selkies.ClipboardFromPod(p); err != nil || mode != selkies.ClipboardFromDesktop {
		t.Fatalf("the new managed generation did not get exactly the explicit copy grant: %v %v", mode, err)
	}
	for _, e := range p.Spec.Containers[0].Env {
		if e.Name == selkies.ClipboardEnv {
			t.Fatal("clipboard policy leaked into the workspace desktop's environment")
		}
	}
	second := readSecret()
	if string(first.Data["master-token"]) == string(second.Data["master-token"]) ||
		second.Annotations[selkiesBoundPod] != "pod-two" {
		t.Fatal("the new generation reused an old credential")
	}
}

func TestSelkiesOnlyReplacementAfterStreamerRestart(t *testing.T) {
	for _, tc := range []struct {
		name, marker  string
		exists, ready bool
		restarts      int32
		want          bool
	}{
		{"initial binding", "", true, true, 0, false},
		{"initial restart before any grant", "", true, true, 2, false},
		{"same stream", "containerd://new", true, true, 0, false},
		{"process changed and node lost counters", "containerd://old", true, true, 0, true},
		{"legacy pod already restarted", "", false, true, 1, true},
		{"do not obscure startup crash", "containerd://old", true, false, 3, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			ws := workspace()
			ws.UID = "workspace-uid"
			obj := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
				Name: selkiesResolverSecretName(ws), Namespace: ws.Namespace,
				Labels:      map[string]string{selkiesOwner: string(ws.UID)},
				Annotations: map[string]string{selkiesBoundPod: "bound-pod"},
			}}
			if tc.exists {
				obj.Annotations[selkiesPublishedProcess] = tc.marker
			}
			r, c := newFixture(t, ws, obj)
			r.APIReader = c
			p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{UID: "bound-pod"}}
			p.Status.Phase = corev1.PodRunning
			p.Status.Conditions = []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}
			p.Status.ContainerStatuses = []corev1.ContainerStatus{
				{Name: selkies.Protocol, Ready: tc.ready, ContainerID: "containerd://new", RestartCount: tc.restarts},
			}
			got, err := r.observeSelkiesProcess(ctx, ws, p)
			if err != nil || got != tc.want {
				t.Fatalf("replace = %v, want %v; err = %v", got, tc.want, err)
			}
			if !got && tc.ready {
				fresh := &corev1.Secret{}
				if err := c.Get(ctx, client.ObjectKeyFromObject(obj), fresh); err != nil {
					t.Fatal(err)
				}
				if fresh.Annotations[selkiesPublishedProcess] != "containerd://new" {
					t.Fatal("no durable generation anchor")
				}
			}
		})
	}
}

func TestSplitSelkiesResourcesPreservesAdmittedBudget(t *testing.T) {
	streamer := corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("150m"), corev1.ResourceMemory: resource.MustParse("64Mi")},
		Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("256Mi")},
	}
	originalStreamer := streamer.DeepCopy()
	for _, tc := range []struct {
		name, cpuRequest, memRequest, cpuLimit, memLimit string
		wantStreamerCPU, wantStreamerMemory              string
	}{
		{"portal with equal requests and limits", "2", "2Gi", "2", "2Gi", "1", "256Mi"},
		{"template with enough headroom", "700m", "768Mi", "3", "3Gi", "150m", "64Mi"},
		{"partially rebalance the two resource requests", "1750m", "960Mi", "2", "1Gi", "750m", "192Mi"},
		{"reject budget without CPU for the desktop", "1", "2Gi", "1", "2Gi", "", ""},
		{"reject budget without memory for the desktop", "2", "256Mi", "2", "256Mi", "", ""},
		{"reject a request above the pod limit", "3", "2Gi", "2", "2Gi", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			total := corev1.ResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse(tc.cpuRequest), corev1.ResourceMemory: resource.MustParse(tc.memRequest)},
				Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse(tc.cpuLimit), corev1.ResourceMemory: resource.MustParse(tc.memLimit)},
			}
			originalTotal := total.DeepCopy()
			desktop, sidecar, err := splitSelkiesResources(total, streamer)
			if tc.wantStreamerCPU == "" {
				if err == nil {
					t.Fatal("expected invalid budget to be rejected")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			for name, want := range map[corev1.ResourceName]string{corev1.ResourceCPU: tc.wantStreamerCPU, corev1.ResourceMemory: tc.wantStreamerMemory} {
				sideRequest, sideLimit := sidecar.Requests[name], sidecar.Limits[name]
				deskRequest, deskLimit := desktop.Requests[name], desktop.Limits[name]
				configuredLimit := originalStreamer.Limits[name]
				if sideRequest.Cmp(resource.MustParse(want)) != 0 || sideLimit.Cmp(configuredLimit) != 0 || sideRequest.Cmp(sideLimit) > 0 || deskRequest.Sign() <= 0 || deskRequest.Cmp(deskLimit) > 0 {
					t.Fatalf("%s: invalid split, desktop=%v streamer=%v", name, desktop, sidecar)
				}
				deskRequest.Add(sideRequest)
				deskLimit.Add(sideLimit)
				if deskRequest.Cmp(total.Requests[name]) != 0 || deskLimit.Cmp(total.Limits[name]) != 0 {
					t.Fatalf("%s: split changed the admitted total", name)
				}
			}
			if !apiequality.Semantic.DeepEqual(originalTotal, &total) || !apiequality.Semantic.DeepEqual(originalStreamer, &streamer) {
				t.Fatal("resource budgets were mutated")
			}
		})
	}
}
