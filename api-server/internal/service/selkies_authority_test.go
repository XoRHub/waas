package service

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"k8s.io/utils/ptr"
	"math/big"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/k8s"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	profile "github.com/xorhub/waas/operator/pkg/selkies"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/selkies"
)

func TestSelkiesAuthorityConnectBootstrapAndRevocation(t *testing.T) {
	ctx := context.Background()
	now := time.Now().UTC()
	db, err := database.Open(filepath.Join(t.TempDir(), "authority.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	k, err := k8s.NewClient(true)
	if err != nil {
		t.Fatal(err)
	}
	namespace := "authority"
	owner := "viewer-owner"
	users := repository.NewSQLUserRepository(db)
	if err := users.Create(ctx, &model.User{ID: owner, Username: owner, Role: auth.RoleUser, Active: true, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	claims := repository.NewSelkiesClaims(db)
	sessions := repository.NewSQLSessionRepository(db)
	audit := NewAuditService(repository.NewSQLAuditRepository(db))
	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatal(err)
	}
	svc := NewWorkspaceService(k, namespace, users, sessions, audit, signer, "test", time.Minute)
	ref := "reg/xfce@sha256:" + strings.Repeat("a", 64)
	objs := []client.Object{
		&waas.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: namespace}, Spec: waas.WorkspaceTemplateSpec{OS: waas.OSLinux, Image: ref, Protocols: []waas.WorkspaceProtocol{{Name: profile.Protocol, Port: 8080}, {Name: "vnc", Port: 5901, Default: true}}}},
		&waas.WorkspaceImage{ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: namespace}, Spec: waas.WorkspaceImageSpec{Image: ref, Enabled: true, Protocols: []waas.Protocol{waas.ProtocolSelkies, waas.ProtocolVNC}}},
		&waas.WorkspacePolicy{ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: namespace}},
	}
	ws := &waas.Workspace{ObjectMeta: metav1.ObjectMeta{Name: "desk", Namespace: namespace, UID: "workspace-uid"},
		Spec: waas.WorkspaceSpec{Owner: owner, TemplateRef: "xfce", TargetNamespace: "workload", WorkloadName: "desktop"},
		Status: waas.WorkspaceStatus{Phase: waas.PhaseRunning, Protocol: "vnc", Address: "desktop.workload", Port: 5901,
			Selkies: &waas.SelkiesEndpointStatus{PodUID: "pod-a", PodIP: "10.1.2.3", ContainerID: "containerd://one", IdentitySecret: "desk-selkies-resolver"}}}
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "desktop", Namespace: "workload", UID: "pod-a",
		Labels: map[string]string{profile.ManagedLabel: "true", "waas.xorhub.io/selkies-namespace-owner": "workspace-uid"}},
		Spec: corev1.PodSpec{AutomountServiceAccountToken: ptr.To(false), Containers: []corev1.Container{
			{Name: "desktop", Image: ref}, {Name: profile.Protocol, Image: ref},
		}},
		Status: corev1.PodStatus{Phase: corev1.PodRunning, PodIP: "10.1.2.3", ContainerStatuses: []corev1.ContainerStatus{
			{Name: profile.Protocol, Ready: true, ContainerID: "containerd://one"},
		}}}
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	root := &x509.Certificate{SerialNumber: big.NewInt(1), IsCA: true, BasicConstraintsValid: true,
		NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour), KeyUsage: x509.KeyUsageCertSign}
	der, err := x509.CreateCertificate(rand.Reader, root, root, priv.Public(), priv)
	if err != nil {
		t.Fatal(err)
	}
	root, err = x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	secret, err := profile.NewCredentials("workload", "desk-selkies-resolver", "desktop.workload.svc.cluster.local", root, priv, now)
	if err != nil {
		t.Fatal(err)
	}
	delete(secret.Data, "tls.key")
	secret.Namespace = namespace
	secret.Labels["waas.xorhub.io/selkies-namespace-owner"] = "workspace-uid"
	secret.Annotations = map[string]string{"waas.xorhub.io/selkies-bound-pod": "pod-a"}
	for _, o := range append(objs, ws, pod, secret) {
		if err := k.Create(ctx, o); err != nil {
			t.Fatal(err)
		}
	}
	actor := Actor{ID: owner, AuthIssuedAt: now, AuthExpiresAt: now.Add(time.Hour)}
	selected := ConnectInput{Protocol: profile.Protocol}
	if result, err := svc.Connect(ctx, actor, string(ws.UID), selected); err == nil || result != nil {
		t.Fatal("default gate is open")
	}
	key, err := selkies.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.EnableSelkiesViewer(claims, "https://stream.example.test", "https://portal.example.test", key); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	tokenTable := ""
	writes := 0
	svc.selkies.writeController = func(_ context.Context, _ http.RoundTripper, u *url.URL, master, viewer string) error {
		mu.Lock()
		defer mu.Unlock()
		if u.Host != "desktop.workload.svc.cluster.local:8080" || master != string(secret.Data["master-token"]) || master == viewer {
			t.Error("wrong master or endpoint used")
		}
		tokenTable = viewer
		writes++
		return nil
	}
	if out, err := svc.Connect(ctx, Actor{ID: "other", AuthIssuedAt: now}, string(ws.UID), selected); err == nil || out != nil {
		t.Fatal("non-owner connected")
	}
	if fallback, err := svc.Connect(ctx, actor, string(ws.UID), ConnectInput{}); err != nil || fallback.Protocol != "vnc" || fallback.ConnectionToken == "" {
		t.Fatalf("VNC changed: %v", err)
	}
	// The fallback must not become a way around conditional policy.
	pol := &waas.WorkspacePolicy{}
	polKey := client.ObjectKey{Namespace: namespace, Name: "default"}
	if err := k.Get(ctx, polKey, pol); err != nil {
		t.Fatal(err)
	}
	pol.Spec.Watermark = "private"
	if err := k.Update(ctx, pol); err != nil {
		t.Fatal(err)
	}
	for _, req := range []ConnectInput{{Protocol: "vnc"}, selected} {
		if result, err := svc.Connect(ctx, actor, string(ws.UID), req); err == nil || result != nil {
			t.Fatalf("managed protocol bypassed watermark requirement: %q", req.Protocol)
		}
	}
	pol.Spec.Watermark = ""
	if err := k.Update(ctx, pol); err != nil {
		t.Fatal(err)
	}
	// The live runtime can only serve directions explicitly allowed by the
	// policy, and cannot activate them unless the platform gate agrees.
	pod.Spec.Containers[1].Env = []corev1.EnvVar{{Name: profile.ClipboardEnv, Value: string(profile.ClipboardIntoDesktop)}}
	if err := k.Update(ctx, pod); err != nil {
		t.Fatal(err)
	}
	pol.Spec.Clipboard = &waas.ClipboardPolicy{PasteToWorkspace: ptr.To(true)}
	if err := k.Update(ctx, pol); err != nil {
		t.Fatal(err)
	}
	if result, err := svc.Connect(ctx, actor, string(ws.UID), selected); err == nil || result != nil {
		t.Fatal("clipboard-capable Pod launched with the opt-in still off")
	}
	svc.EnableSelkiesPolicyClipboard(true)
	var wg sync.WaitGroup
	winners := make(chan *ConnectResult, 6)
	for range 6 {
		wg.Go(func() {
			if result, err := svc.Connect(ctx, actor, string(ws.UID), selected); err == nil {
				winners <- result
			}
		})
	}
	wg.Wait()
	if len(winners) != 1 || writes != 1 {
		t.Fatalf("writers: %d / %d", len(winners), writes)
	}
	out := <-winners
	if out.Capabilities == nil || !out.Capabilities.ClipboardPaste || out.Capabilities.ClipboardCopy {
		t.Fatal("the portal received rights not enforced on the matched Pod")
	}

	if out.Selkies == nil || out.ConnectionToken != "" || out.Selkies.Grant == tokenTable {
		t.Fatal("legacy or upstream credential escaped connect")
	}
	host := out.SessionID + ".stream.example.test"
	if got := out.Selkies.BootstrapURL; got != "https://"+host+"/selkies/"+out.SessionID+"/bootstrap" {
		t.Fatal("wrong viewer authority")
	}
	q := selkies.ViewerRequest{Host: host, Credential: out.Selkies.Grant}
	if _, err := svc.AuthorizeSelkies(ctx, out.SessionID, q); err == nil {
		t.Fatal("bootstrap grant worked as a gateway cookie")
	}
	if _, err := svc.ConsumeSelkiesBootstrap(ctx, out.SessionID, selkies.ViewerRequest{Host: "other.example.test", Credential: q.Credential}); err == nil {
		t.Fatal("other host consumed")
	}
	boot, err := svc.ConsumeSelkiesBootstrap(ctx, out.SessionID, q)
	if err != nil || boot.ViewerToken != tokenTable || boot.ViewerToken == boot.GatewayCredential {
		t.Fatalf("bootstrap not tied to registered token: %v", err)
	}
	if _, err := svc.ConsumeSelkiesBootstrap(ctx, out.SessionID, q); err == nil {
		t.Fatal("replay accepted")
	}
	q.Credential = boot.GatewayCredential
	access, err := svc.AuthorizeSelkies(ctx, out.SessionID, q)
	if err != nil || access.Endpoint.IP != pod.Status.PodIP || len(access.Generation) != 64 {
		t.Fatalf("invalid pinned endpoint: %v", err)
	}
	q.Generation = strings.Repeat("0", 64)
	if _, err := svc.AuthorizeSelkies(ctx, out.SessionID, q); err == nil {
		t.Fatal("different process generation authorized")
	}
	q.Generation = access.Generation
	pol.Spec.Clipboard.PasteToWorkspace = ptr.To(false)
	if err := k.Update(ctx, pol); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AuthorizeSelkies(ctx, out.SessionID, q); err == nil {
		t.Fatal("an existing clipboard-capable connection survived a policy downgrade")
	}
	pol.Spec.Clipboard.PasteToWorkspace = ptr.To(true)
	if err := k.Update(ctx, pol); err != nil {
		t.Fatal(err)
	}

	if _, err := svc.ConnectionInfo(ctx, out.SessionID); err == nil {
		t.Fatal("legacy route resolves a Selkies session")
	}
	if _, err := svc.RefreshConnectionToken(ctx, actor, string(ws.UID), out.SessionID); err == nil {
		t.Fatal("legacy JWT minted for Selkies")
	}
	if err := svc.EndOwnedSelkies(ctx, Actor{ID: "other"}, string(ws.UID), out.SessionID); err == nil {
		t.Fatal("non-owner closed session")
	}
	if err := svc.EndOwnedSelkies(ctx, actor, string(ws.UID), out.SessionID); err != nil {
		t.Fatal(err)
	}
	if writes != 2 || tokenTable != "" {
		t.Fatal("upstream token table not cleared")
	}
	if _, err := svc.AuthorizeSelkies(ctx, out.SessionID, q); err == nil {
		t.Fatal("revoked session reused its cookie")
	}
	second, err := svc.Connect(ctx, actor, string(ws.UID), selected)
	if err != nil {
		t.Fatal(err)
	}
	q = selkies.ViewerRequest{Host: second.SessionID + ".stream.example.test", Credential: second.Selkies.Grant}
	fresh, err := svc.ConsumeSelkiesBootstrap(ctx, second.SessionID, q)
	if err != nil {
		t.Fatal(err)
	}
	q.Credential = fresh.GatewayCredential
	if err := users.SetTokensValidAfter(ctx, owner, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AuthorizeSelkies(ctx, second.SessionID, q); err == nil {
		t.Fatal("logout did not stop the live session")
	}
	svc.sweepSelkies(ctx)
	if writes != 4 || tokenTable != "" {
		t.Fatal("cleanup failed to clear the logged-out controller")
	}
}
