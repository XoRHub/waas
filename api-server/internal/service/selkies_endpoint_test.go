package service

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"k8s.io/utils/ptr"
	"math/big"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/pkg/selkies"
)

func TestSelkiesEndpointRequiresLivePodAndProcessGeneration(t *testing.T) {
	now := time.Now()
	signer, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	spec := &x509.Certificate{SerialNumber: big.NewInt(2), IsCA: true, BasicConstraintsValid: true,
		NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour), KeyUsage: x509.KeyUsageCertSign}
	raw, err := x509.CreateCertificate(rand.Reader, spec, spec, signer.Public(), signer)
	if err != nil {
		t.Fatal(err)
	}
	root, err := x509.ParseCertificate(raw)
	if err != nil {
		t.Fatal(err)
	}
	ws := &waas.Workspace{ObjectMeta: metav1.ObjectMeta{Name: "desk", Namespace: "cr", UID: "workspace-uid"},
		Spec: waas.WorkspaceSpec{TargetNamespace: "workload", WorkloadName: "desktop"},
		Status: waas.WorkspaceStatus{Phase: waas.PhaseRunning, Selkies: &waas.SelkiesEndpointStatus{
			PodUID: "pod-a", PodIP: "10.1.2.3", ContainerID: "containerd://one", IdentitySecret: "desk-selkies-resolver",
		}}}
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "desktop", Namespace: "workload", UID: "pod-a",
		Labels: map[string]string{selkies.ManagedLabel: "true", "waas.xorhub.io/selkies-namespace-owner": "workspace-uid"}},
		Spec: corev1.PodSpec{AutomountServiceAccountToken: ptr.To(false), Containers: []corev1.Container{
			{Name: "desktop", Image: "pinned-xfce"}, {Name: selkies.Protocol, Image: "pinned-xfce"},
		}},
		Status: corev1.PodStatus{Phase: corev1.PodRunning, PodIP: "10.1.2.3", ContainerStatuses: []corev1.ContainerStatus{
			{Name: selkies.Protocol, Ready: true, ContainerID: "containerd://one"},
		}}}
	leaf, err := selkies.NewCredentials("workload", "streamer", "desktop.workload.svc.cluster.local", root, signer, now)
	if err != nil {
		t.Fatal(err)
	}
	leaf.Namespace, leaf.Name = "cr", "desk-selkies-resolver"
	leaf.Labels["waas.xorhub.io/selkies-namespace-owner"] = "workspace-uid"
	leaf.Annotations = map[string]string{"waas.xorhub.io/selkies-bound-pod": "pod-a"}
	delete(leaf.Data, "tls.key")
	scheme := runtime.NewScheme()
	if err := corev1.AddToScheme(scheme); err != nil {
		t.Fatal(err)
	}
	if err := waas.AddToScheme(scheme); err != nil {
		t.Fatal(err)
	}
	svc := &WorkspaceService{namespace: "cr", kube: fake.NewClientBuilder().WithScheme(scheme).WithObjects(ws, pod, leaf).Build()}
	tpl := &waas.WorkspaceTemplate{Spec: waas.WorkspaceTemplateSpec{Image: "pinned-xfce"}}
	u, dial, master, err := svc.resolveSelkiesEndpoint(context.Background(), ws, tpl)
	if err != nil || len(master) != 43 || u.String() != "https://desktop.workload.svc.cluster.local:8080" {
		t.Fatalf("unexpected endpoint: %v", err)
	}
	if conn, err := dial.DialContext(context.Background(), "tcp", "untrusted.test:8080"); conn != nil || err == nil {
		t.Fatal("transport must not dial anything except the pinned Pod")
	}
	certBlock, _ := pem.Decode(leaf.Data["tls.crt"])
	cert, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cert.Verify(x509.VerifyOptions{Roots: dial.TLSClientConfig.RootCAs,
		DNSName: dial.TLSClientConfig.ServerName}); err != nil {
		t.Fatalf("exact pinned leaf verifies: %v", err)
	}
	t.Run("template profile changes while the pod is running", func(t *testing.T) {
		nested := tpl.DeepCopy()
		nested.Annotations = map[string]string{selkies.NestedWaylandAnnotation: "true"}
		if _, _, _, err := svc.resolveSelkiesEndpoint(context.Background(), ws, nested); err == nil {
			t.Fatal("a live Pod must not be used by a different approved display profile")
		}
		if _, _, _, err := svc.resolveSelkiesEndpoint(context.Background(), ws, nil); err != nil {
			t.Fatalf("the old generation must still be reachable for revocation: %v", err)
		}
	})
	for name, edit := range map[string]func(*waas.Workspace){
		"wrong pod":       func(w *waas.Workspace) { w.Status.Selkies.PodUID = "pod-b" },
		"wrong process":   func(w *waas.Workspace) { w.Status.Selkies.ContainerID = "containerd://two" },
		"wrong address":   func(w *waas.Workspace) { w.Status.Selkies.PodIP = "192.0.2.40" },
		"borrowed secret": func(w *waas.Workspace) { w.Status.Selkies.IdentitySecret = "other" },
		"paused":          func(w *waas.Workspace) { w.Spec.Paused = true },
	} {
		t.Run(name, func(t *testing.T) {
			bad := ws.DeepCopy()
			edit(bad)
			if u, tr, token, err := svc.resolveSelkiesEndpoint(context.Background(), bad, tpl); err == nil || u != nil || tr != nil || token != "" {
				t.Fatal("invalid generation must not obtain a transport or credential")
			}
		})
	}
}
