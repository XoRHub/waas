package controller

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"math/big"
	"testing"
	"time"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	corev1 "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/utils/ptr"
)

func testDockerSecret(t *testing.T, ws *waas.Workspace, expiry time.Time) *corev1.Secret {
	t.Helper()
	now := time.Now()
	ca := testSelkiesCA(t, now)
	caDER, _ := pem.Decode(ca.Data["tls.crt"])
	caKeyDER, _ := pem.Decode(ca.Data["tls.key"])
	issuer, err := x509.ParseCertificate(caDER.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	issuerKey, err := x509.ParsePKCS8PrivateKey(caKeyDER.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leaf := &x509.Certificate{SerialNumber: big.NewInt(9), NotBefore: now.Add(-time.Hour), NotAfter: expiry,
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}
	crt, err := x509.CreateCertificate(rand.Reader, leaf, issuer, k.Public(), issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		t.Fatal(err)
	}
	return &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: runnerSecret, Namespace: computeNamespace(ws), UID: "binding-1",
			Labels: map[string]string{selkiesOwner: string(ws.UID)}, Annotations: map[string]string{runnerIPAnnotation: "10.12.3.4"}},
		Immutable: ptr.To(true), Data: map[string][]byte{"ca.pem": ca.Data["tls.crt"],
			"cert.pem": pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: crt}),
			"key.pem":  pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})},
	}
}

func TestDockerRunnerBindingRejectsBorrowedAndUnsafeBindings(t *testing.T) {
	ws := workspace()
	ws.UID, ws.Spec.TargetNamespace = "workspace-one", "isolated"
	cfg := DesktopEgressConfig{Enabled: true, AllowInternet: true, BlockedCIDRs: DefaultBlockedEgressCIDRs()}
	valid := testDockerSecret(t, ws, time.Now().Add(20*time.Minute))
	if validatedDockerRunner(ws, valid, cfg) == nil {
		t.Fatal("valid dedicated runner rejected")
	}
	for name, change := range map[string]func(*corev1.Secret){
		"borrowed":           func(s *corev1.Secret) { s.Labels[selkiesOwner] = "workspace-two" },
		"other namespace":    func(s *corev1.Secret) { s.Namespace = "other" },
		"old published name": func(s *corev1.Secret) { s.Name = "other" },
		"mutable":            func(s *corev1.Secret) { s.Immutable = ptr.To(false) },
		"public IP":          func(s *corev1.Secret) { s.Annotations[runnerIPAnnotation] = "8.8.8.8" },
		"metadata IP":        func(s *corev1.Secret) { s.Annotations[runnerIPAnnotation] = "169.254.169.254" },
		"unpaired key":       func(s *corev1.Secret) { s.Data["key.pem"] = []byte("not a certificate key") },
	} {
		t.Run(name, func(t *testing.T) {
			s := valid.DeepCopy()
			change(s)
			if validatedDockerRunner(ws, s, cfg) != nil {
				t.Fatal("invalid binding accepted")
			}
		})
	}
	expired := testDockerSecret(t, ws, time.Now().Add(-time.Minute))
	if validatedDockerRunner(ws, expired, cfg) != nil {
		t.Fatal("expired binding accepted")
	}
	cfg.ExtraAllowedCIDRs = []string{"10.12.0.0/16"}
	if validatedDockerRunner(ws, valid, cfg) != nil {
		t.Fatal("cannot rely on removal of an egress rule for an already reachable address")
	}
}

func TestDockerRunnerIsScopedAndRemovedFromPolicy(t *testing.T) {
	ws, tpl := workspace(), linuxTemplate()
	ws.UID, ws.Spec.TargetNamespace = "workspace-one", "isolated"
	valid := testDockerSecret(t, ws, time.Now().Add(20*time.Minute))
	r, c := newFixture(t, ws, tpl, valid)
	r.APIReader, r.PlatformNamespace = c, "platform"
	r.Selkies.Release = "lab"
	r.DesktopEgress = DesktopEgressConfig{Enabled: true}
	ctx := context.Background()
	if err := r.ensureSelkiesBoundary(ctx, ws, tpl); err != nil {
		t.Fatal(err)
	}
	var net netv1.NetworkPolicy
	key := types.NamespacedName{Namespace: "isolated", Name: netpolName}
	if err := c.Get(ctx, key, &net); err != nil {
		t.Fatal(err)
	}
	if len(net.Spec.Egress) != 2 || net.Spec.Egress[1].To[0].IPBlock.CIDR != "10.12.3.4/32" ||
		len(net.Spec.Egress[1].Ports) != 1 || net.Spec.Egress[1].Ports[0].Port.IntVal != 2376 ||
		*net.Spec.Egress[1].Ports[0].Protocol != corev1.ProtocolTCP {
		t.Fatalf("incorrect runner policy: %+v", net.Spec.Egress)
	}
	b, err := r.dockerRunner(ctx, ws)
	if err != nil || b == nil {
		t.Fatalf("binding unavailable: %v", err)
	}
	template := &corev1.PodTemplateSpec{Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "desktop"}, {Name: "selkies"}}}}
	if err := b.mount(template); err != nil {
		t.Fatal(err)
	}
	if template.Annotations[runnerUIDAnnotation] != "binding-1" || len(template.Spec.Containers[1].VolumeMounts) != 0 ||
		len(template.Spec.Containers[1].Env) != 0 || !template.Spec.Containers[0].VolumeMounts[0].ReadOnly ||
		template.Spec.Containers[0].Env[0].Value != "10.12.3.4" {
		t.Fatal("only the unprivileged desktop should gain the mTLS projection")
	}
	if b.mount(template) == nil {
		t.Fatal("reserved volume collisions must be rejected")
	}
	if err := c.Delete(ctx, valid); err != nil {
		t.Fatal(err)
	}
	if err := r.ensureSelkiesBoundary(ctx, ws, tpl); err != nil {
		t.Fatal(err)
	}
	if err := c.Get(ctx, key, &net); err != nil {
		t.Fatal(err)
	}
	if len(net.Spec.Egress) != 1 {
		t.Fatal("deleted binding retained egress exception")
	}
}

func TestDockerRunnerVNCTerminalDoesNotNeedASelkiesSidecar(t *testing.T) {
	ws, tpl := workspace(), linuxTemplate()
	ws.UID, ws.Spec.TargetNamespace = "workspace-one", "isolated"
	tpl.Annotations = map[string]string{dockerTerminalProfile: "dedicated"}
	tpl.Spec.Image = "noble@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	tpl.Spec.Protocols = []waas.WorkspaceProtocol{{Name: "vnc", Port: 5901}}
	tpl.Spec.Workload = &waas.WorkspaceWorkload{Kind: waas.WorkloadPod,
		PodSecurityContext: &corev1.PodSecurityContext{FSGroup: ptr.To(int64(1000))},
		SecurityContext: &corev1.SecurityContext{RunAsUser: ptr.To(int64(1000)), AllowPrivilegeEscalation: ptr.To(false),
			ReadOnlyRootFilesystem: ptr.To(true), Capabilities: &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}}}}
	img := &waas.WorkspaceImage{ObjectMeta: metav1.ObjectMeta{Namespace: ws.Namespace, Name: "docker-terminal"},
		Spec: waas.WorkspaceImageSpec{Image: tpl.Spec.Image, Enabled: true, Protocols: []waas.Protocol{waas.ProtocolVNC}}}
	r, c := newFixture(t, ws, tpl, img, testDockerSecret(t, ws, time.Now().Add(20*time.Minute)))
	r.APIReader, r.PlatformNamespace, r.Selkies.Release = c, "platform", "lab"
	r.DesktopEgress = DesktopEgressConfig{Enabled: true}
	ctx := context.Background()
	if err := r.validateDockerTerminal(ctx, ws, tpl); err != nil {
		t.Fatal(err)
	}
	if err := r.ensureIsolatedDesktopBoundary(ctx, ws, tpl, false); err != nil {
		t.Fatal(err)
	}
	var policy netv1.NetworkPolicy
	if err := c.Get(ctx, types.NamespacedName{Namespace: "isolated", Name: netpolName}, &policy); err != nil {
		t.Fatal(err)
	}
	if len(policy.Spec.Ingress) != 1 || policy.Spec.Ingress[0].Ports[0].Port.IntVal != 5901 {
		t.Fatalf("Docker VNC profile opened another ingress: %+v", policy.Spec.Ingress)
	}
	if _, _, _, err := r.ensurePod(ctx, ws, tpl, "home", false); err != nil {
		t.Fatal(err)
	}
	var p corev1.Pod
	if err := c.Get(ctx, computeKey(ws), &p); err != nil {
		t.Fatal(err)
	}
	if len(p.Spec.Containers) != 1 || p.Labels[selkiesOwner] != string(ws.UID) ||
		p.Annotations[runnerUIDAnnotation] != "binding-1" {
		t.Fatal("Docker access must be bound to the single owner desktop, without starting Selkies")
	}
	if err := r.ensureNamespace(ctx, ws, tpl); err == nil {
		t.Fatal("legacy placement must not adopt a dedicated Docker workspace namespace")
	}
}
