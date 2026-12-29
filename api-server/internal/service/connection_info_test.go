package service

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/k8s"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// newConnectionFixture wires the minimal WorkspaceService surface that
// ConnectionInfo needs: the kube client and the session repository.
func newConnectionFixture(t *testing.T) (*WorkspaceService, client.WithWatch, repository.SessionRepository) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "conn.db"))
	if err != nil {
		t.Fatalf("opening database: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	kube, err := k8s.NewClient(true)
	if err != nil {
		t.Fatalf("building fake kube client: %v", err)
	}
	// Sessions have a foreign key on users; seed the session's owner.
	users := repository.NewSQLUserRepository(db)
	now := time.Now().UTC()
	if err := users.Create(context.Background(), &model.User{
		ID: "u1", Username: "u1", Role: "user", Active: true, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatalf("seeding user: %v", err)
	}
	sessions := repository.NewSQLSessionRepository(db)
	return &WorkspaceService{kube: kube, namespace: testNS, sessions: sessions, sharedOrigin: true}, kube, sessions
}

// seedDesktopWorkspace creates a running workspace bound to the given
// template — status mirrors the template's protocols the way the
// operator publishes them — and an open session on the requested
// protocol.
func seedDesktopWorkspace(t *testing.T, kube client.WithWatch, sessions repository.SessionRepository,
	tpl *waasv1alpha2.WorkspaceTemplate, protocol string) *waasv1alpha2.Workspace {
	t.Helper()
	ctx := context.Background()
	if err := kube.Create(ctx, tpl); err != nil {
		t.Fatalf("seeding template: %v", err)
	}
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "marc", Namespace: testNS},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: tpl.Name, Owner: "u1"},
	}
	if err := kube.Create(ctx, ws); err != nil {
		t.Fatalf("seeding workspace: %v", err)
	}
	protocols := tpl.Spec.Protocols
	ws.Status = waasv1alpha2.WorkspaceStatus{
		Phase:    waasv1alpha2.PhaseRunning,
		Address:  "10.0.0.10",
		Protocol: protocols[0].Name,
		Port:     protocols[0].Port,
	}
	for i, p := range protocols {
		ws.Status.Protocols = append(ws.Status.Protocols, waasv1alpha2.WorkspaceProtocolStatus{Name: p.Name, Port: p.Port, Default: i == 0})
	}
	if err := kube.Status().Update(ctx, ws); err != nil {
		t.Fatalf("setting workspace status: %v", err)
	}
	if err := sessions.Create(ctx, &model.Session{
		ID: "s-" + protocol, UserID: "u1", WorkspaceID: string(ws.UID),
		WorkspaceName: ws.Name, Protocol: protocol, StartedAt: time.Now().UTC(),
		Kind: model.SessionKindWorkspace,
	}); err != nil {
		t.Fatalf("seeding session: %v", err)
	}
	return ws
}

// desktopServiceTemplate is a linux waas-workspace-images desktop: vnc, the only
// guacd protocol a linux template may declare.
func desktopServiceTemplate() *waasv1alpha2.WorkspaceTemplate {
	return &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			DisplayName: "XFCE",
			OS:          waasv1alpha2.OSLinux,
			Image:       "reg/xfce:1",
			Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: "vnc", Port: 5901, Default: true},
			},
		},
	}
}

// windowsServiceTemplate is a KubeVirt VM reached over rdp — the only
// in-cluster rdp there is.
func windowsServiceTemplate() *waasv1alpha2.WorkspaceTemplate {
	return &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "win", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			DisplayName: "Windows",
			OS:          waasv1alpha2.OSWindows,
			Image:       "reg/win:1",
			Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: "rdp", Port: 3389, Default: true},
			},
		},
	}
}

// The generated-password fallback: with no explicit source, vnc resolves
// the operator's waas-desktop-<name> Secret and defaults the username to
// the waas-core-images system account.
func TestConnectionInfoGeneratedDesktopPassword(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	ctx := context.Background()
	ws := seedDesktopWorkspace(t, kube, sessions, desktopServiceTemplate(), "vnc")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-desktop-" + ws.Name, Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("generated-pw")},
	}); err != nil {
		t.Fatal(err)
	}

	info, err := svc.ConnectionInfo(ctx, "s-vnc")
	if err != nil {
		t.Fatalf("resolving connection info: %v", err)
	}
	if info.Protocol != "vnc" {
		t.Fatalf("expected protocol vnc, got %s", info.Protocol)
	}
	if info.Password != "generated-pw" {
		t.Fatalf("password must come from the generated secret, got %q", info.Password)
	}
	if info.Username != "waas_user" {
		t.Fatalf("username must default to waas_user, got %q", info.Username)
	}
	if info.Agent {
		t.Fatal("a vnc desktop whose template declares no agent has no sidecar to relay to")
	}
}

// The gateway only relays a guacd session's file routes to the sidecar of
// a desktop marked here: one whose template declares the agent AND whose
// running pod carries the sidecar (a pod started before the declaration
// has something else, or nothing, on port 4800).
func TestConnectionInfoMarksTheAgent(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	ctx := context.Background()
	tpl := desktopServiceTemplate()
	tpl.Spec.Protocols[0].Agent = &waasv1alpha2.ProtocolAgent{}
	ws := seedDesktopWorkspace(t, kube, sessions, tpl, "vnc")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-desktop-" + ws.Name, Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("generated-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	if info, err := svc.ConnectionInfo(ctx, "s-vnc"); err != nil || info.Agent {
		t.Fatalf("no pod: the session must not be marked, got %+v (%v)", info, err)
	}
	seedPod(t, kube, ws.Name, corev1.PodRunning, "desktop", "waas-agent")
	if info, err := svc.ConnectionInfo(ctx, "s-vnc"); err != nil || !info.Agent {
		t.Fatalf("expected the session marked as served by the agent, got %+v (%v)", info, err)
	}
	// A second running pod without the sidecar (a rollout): fail closed.
	old := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "ws-old", Namespace: testNS, Labels: map[string]string{waasv1alpha2.LabelWorkspace: ws.Name}},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "desktop", Image: "reg/xfce:1"}}},
		Status:     corev1.PodStatus{Phase: corev1.PodRunning},
	}
	if err := kube.Create(ctx, old); err != nil {
		t.Fatal(err)
	}
	if info, err := svc.ConnectionInfo(ctx, "s-vnc"); err != nil || info.Agent {
		t.Fatalf("a running pod without the sidecar: the session must not be marked, got %+v (%v)", info, err)
	}
}

// When the operator generated a password, its Secret missing at connect
// time is a hard error — connecting with a password the pod does not
// run with would be worse than refusing.
func TestConnectionInfoMissingGeneratedSecretFails(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	seedDesktopWorkspace(t, kube, sessions, desktopServiceTemplate(), "vnc")

	if info, err := svc.ConnectionInfo(context.Background(), "s-vnc"); err == nil {
		t.Fatalf("expected a hard error on the missing generated Secret, got %+v", info)
	}
}

// A windows VM gets no generated password (the operator injects nothing
// into it), so an rdp entry without credentialsSecretRef must fail with
// an error that names the fix — not a bare NotFound on a Secret that was
// never going to exist.
func TestConnectionInfoWindowsRDPRequiresCredentialsSecret(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	seedDesktopWorkspace(t, kube, sessions, windowsServiceTemplate(), "rdp")

	info, err := svc.ConnectionInfo(context.Background(), "s-rdp")
	if err == nil {
		t.Fatalf("expected an error on a windows rdp template without credentialsSecretRef, got %+v", info)
	}
	if !apierror.IsConflict(err) || !strings.Contains(err.Error(), "credentialsSecretRef") {
		t.Fatalf("the error must tell the admin to name a credentialsSecretRef, got %v", err)
	}
}

// waas_user is the waas-core-images system account: a windows VM has no such
// user, so rdp never defaults the username — the credentials Secret is
// the only source, and an absent username stays absent. An imageProfile
// user (admitted for the template's vnc entry) does not reach rdp
// either: it replaces a default user, it never invents one.
func TestConnectionInfoWindowsRDPNeverDefaultsUsername(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	ctx := context.Background()
	tpl := windowsServiceTemplate()
	tpl.Spec.Protocols[0].CredentialsSecretRef = "vm-creds"
	tpl.Spec.Protocols = append(tpl.Spec.Protocols, waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901})
	tpl.Spec.ImageProfile = &waasv1alpha2.ImageProfile{User: "image-user"}
	seedDesktopWorkspace(t, kube, sessions, tpl, "rdp")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "vm-creds", Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("vm-pw")},
	}); err != nil {
		t.Fatal(err)
	}

	info, err := svc.ConnectionInfo(ctx, "s-rdp")
	if err != nil {
		t.Fatalf("resolving connection info: %v", err)
	}
	if info.Password != "vm-pw" || info.Username != "" {
		t.Fatalf("windows rdp must take the Secret as-is with no waas_user default, got %q/%q", info.Username, info.Password)
	}
}

// An explicit credentialsSecretRef wins: no generated fallback is read
// and no username defaulting overwrites the secret's own value.
func TestConnectionInfoExplicitSecretWins(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	ctx := context.Background()
	tpl := desktopServiceTemplate()
	tpl.Spec.Protocols[0].CredentialsSecretRef = "desk-creds"
	ws := seedDesktopWorkspace(t, kube, sessions, tpl, "vnc")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "desk-creds", Namespace: testNS},
		Data:       map[string][]byte{"username": []byte("alice"), "password": []byte("known-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	// A generated secret must NOT be consulted when the explicit one
	// resolved; plant a divergent one to catch any regression.
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-desktop-" + ws.Name, Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("wrong")},
	}); err != nil {
		t.Fatal(err)
	}

	info, err := svc.ConnectionInfo(ctx, "s-vnc")
	if err != nil {
		t.Fatalf("resolving connection info: %v", err)
	}
	if info.Username != "alice" || info.Password != "known-pw" {
		t.Fatalf("explicit credentials secret must win, got %q/%q", info.Username, info.Password)
	}
}

// Literal env passwords are dead on the platform: a template carrying
// WAAS_DESKTOP_PASSWORD as a literal is NOT read, and without any Secret the resolution
// fails hard instead of silently connecting with a legacy value.
func TestConnectionInfoIgnoresLiteralTemplateEnv(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	tpl := desktopServiceTemplate()
	tpl.Spec.Env = []corev1.EnvVar{{Name: "WAAS_DESKTOP_PASSWORD", Value: "legacy-literal"}}
	seedDesktopWorkspace(t, kube, sessions, tpl, "vnc")

	info, err := svc.ConnectionInfo(context.Background(), "s-vnc")
	if err == nil {
		t.Fatalf("literal template env must not resolve a connection, got %+v", info)
	}
}

// kasmvnc's sibling of the vnc default: the kasmweb images authenticate
// HTTP Basic as a fixed user, so only the generated password comes from
// the Secret; a credentials Secret naming a user still wins.
func TestConnectionInfoKasmVNCDefaultsUsername(t *testing.T) {
	kasmTemplate := func() *waasv1alpha2.WorkspaceTemplate {
		tpl := desktopServiceTemplate()
		tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}}
		return tpl
	}
	ctx := context.Background()

	svc, kube, sessions := newConnectionFixture(t)
	ws := seedDesktopWorkspace(t, kube, sessions, kasmTemplate(), "kasmvnc")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-kasm-" + ws.Name, Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("generated-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	info, err := svc.ConnectionInfo(ctx, "s-kasmvnc")
	if err != nil {
		t.Fatalf("resolving connection info: %v", err)
	}
	if info.Username != "kasm_user" || info.Password != "generated-pw" {
		t.Fatalf("kasmvnc must default to kasm_user with the generated password, got %q/%q", info.Username, info.Password)
	}

	svc, kube, sessions = newConnectionFixture(t)
	tpl := kasmTemplate()
	tpl.Spec.Protocols[0].CredentialsSecretRef = "kasm-creds"
	seedDesktopWorkspace(t, kube, sessions, tpl, "kasmvnc")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "kasm-creds", Namespace: testNS},
		Data:       map[string][]byte{"username": []byte("bob"), "password": []byte("known-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	info, err = svc.ConnectionInfo(ctx, "s-kasmvnc")
	if err != nil {
		t.Fatalf("resolving connection info: %v", err)
	}
	if info.Username != "bob" || info.Password != "known-pw" {
		t.Fatalf("an explicit username must win over the default, got %q/%q", info.Username, info.Password)
	}
}

// A session whose protocol the workspace no longer serves resolves to the
// status' one: a kasmvnc page reached that way is held to the origin too.
func TestConnectionInfoChecksTheResolvedOrigin(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	tpl := desktopServiceTemplate()
	tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}}
	ws := seedDesktopWorkspace(t, kube, sessions, tpl, "vnc")
	ctx := context.Background()
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-kasm-" + ws.Name, Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("generated-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	if info, err := svc.ConnectionInfo(ctx, "s-vnc"); err != nil || info.Protocol != "kasmvnc" {
		t.Fatalf("with the origin accepted the session must resolve to kasmvnc, got %+v (%v)", info, err)
	}
	svc.WithSharedOrigin(false)
	if info, err := svc.ConnectionInfo(ctx, "s-vnc"); !apierror.IsConflict(err) || !strings.Contains(err.Error(), "desktops.host") {
		t.Fatalf("want the origin conflict, got %+v (%v)", info, err)
	}
}

// selkies resolves like kasmvnc, from its own generated Secret: the
// linuxserver.io images' HTTP Basic user is abc.
func TestConnectionInfoSelkies(t *testing.T) {
	svc, kube, sessions := newConnectionFixture(t)
	tpl := desktopServiceTemplate()
	tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "selkies", Port: 3000, Default: true}}
	ws := seedDesktopWorkspace(t, kube, sessions, tpl, "selkies")
	ctx := context.Background()
	if info, err := svc.ConnectionInfo(ctx, "s-selkies"); err == nil {
		t.Fatalf("without the generated Secret the resolution must fail, got %+v", info)
	}
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-selkies-" + ws.Name, Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("generated-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	info, err := svc.ConnectionInfo(ctx, "s-selkies")
	if err != nil {
		t.Fatalf("resolving connection info: %v", err)
	}
	if info.Protocol != "selkies" || info.Port != 3000 || info.Username != "abc" || info.Password != "generated-pw" {
		t.Fatalf("selkies must default to abc with the generated password, got %+v", info)
	}
}

// The template's imageProfile.user replaces the protocol's default user
// (kasmvnc: the HTTP Basic user wwt injects; vnc: waas_user); a
// credentials Secret naming a user still wins.
func TestConnectionInfoImageProfileUser(t *testing.T) {
	ctx := context.Background()
	profiled := func(name string, port int32) *waasv1alpha2.WorkspaceTemplate {
		tpl := desktopServiceTemplate()
		tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: name, Port: port, Default: true}}
		tpl.Spec.ImageProfile = &waasv1alpha2.ImageProfile{User: "image-user"}
		return tpl
	}

	svc, kube, sessions := newConnectionFixture(t)
	ws := seedDesktopWorkspace(t, kube, sessions, profiled("kasmvnc", 6901), "kasmvnc")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-kasm-" + ws.Name, Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("generated-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	info, err := svc.ConnectionInfo(ctx, "s-kasmvnc")
	if err != nil {
		t.Fatalf("resolving connection info: %v", err)
	}
	if info.Username != "image-user" || info.Password != "generated-pw" {
		t.Fatalf("kasmvnc must use the profile user, got %q/%q", info.Username, info.Password)
	}

	svc, kube, sessions = newConnectionFixture(t)
	ws = seedDesktopWorkspace(t, kube, sessions, profiled("vnc", 5901), "vnc")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-desktop-" + ws.Name, Namespace: testNS},
		Data:       map[string][]byte{"password": []byte("generated-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	if info, err = svc.ConnectionInfo(ctx, "s-vnc"); err != nil || info.Username != "image-user" {
		t.Fatalf("vnc must use the profile user, got %+v %v", info, err)
	}

	svc, kube, sessions = newConnectionFixture(t)
	tpl := profiled("kasmvnc", 6901)
	tpl.Spec.Protocols[0].CredentialsSecretRef = "kasm-creds"
	seedDesktopWorkspace(t, kube, sessions, tpl, "kasmvnc")
	if err := kube.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "kasm-creds", Namespace: testNS},
		Data:       map[string][]byte{"username": []byte("bob"), "password": []byte("known-pw")},
	}); err != nil {
		t.Fatal(err)
	}
	if info, err = svc.ConnectionInfo(ctx, "s-kasmvnc"); err != nil || info.Username != "bob" {
		t.Fatalf("a Secret's username must win over the profile user, got %+v %v", info, err)
	}
}
