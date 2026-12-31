package service

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/k8s"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// The connect-time forms label a param's "Default" with the value the
// session inherits (ConnectionInfo merges the template's locked params
// under the user's overrides): a workspace view must carry those params,
// or the portal shows the registry default while guacd gets the
// template's. Both shapes: provisioned (status protocols) and not yet.
func TestWorkspaceViewCarriesTheTemplateLockedParams(t *testing.T) {
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
		OS: waasv1alpha2.OSLinux,
		Protocols: []waasv1alpha2.WorkspaceProtocol{
			{Name: "vnc", Port: 5901, Params: map[string]string{"enable-audio": "true"}},
		},
	}}
	provisioned := &waasv1alpha2.Workspace{}
	provisioned.Status.Protocols = []waasv1alpha2.WorkspaceProtocolStatus{{Name: "vnc", Port: 5901, Default: true}}
	for name, ws := range map[string]*waasv1alpha2.Workspace{"provisioned": provisioned, "pending": {}} {
		m := workspaceToModel(ws, tpl, nil)
		if len(m.Protocols) != 1 || m.Protocols[0].Params["enable-audio"] != "true" {
			t.Errorf("%s: protocols = %+v, want vnc with the template's enable-audio=true", name, m.Protocols)
		}
	}
}

// The settable settings are the owner's, under the owner's policy: none
// while no policy matches (the operator renders none either).
func TestWorkspaceViewListsTheSettableSettings(t *testing.T) {
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
		Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, UserParams: []string{"encoding.max_frame_rate"}}},
		Overrides: &waasv1alpha2.TemplateOverrides{AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams}},
	}}
	ws := &waasv1alpha2.Workspace{}
	if got := workspaceToModel(ws, tpl, nil).SettableProtocolSettings; len(got) != 0 {
		t.Errorf("without a policy: got %v", got)
	}
	got := workspaceToModel(ws, tpl, []waasv1alpha2.WorkspacePolicy{{}}).SettableProtocolSettings
	if len(got) != 1 || got[0] != "encoding.max_frame_rate" {
		t.Errorf("with the right: got %v", got)
	}
}

// The offered connect params are what the owner may override: empty without
// the protocolParams right (which the template's owner holds without the
// template's field), nil when that cannot be known.
func TestWorkspaceViewOffersOnlyTheOverridableParams(t *testing.T) {
	granted := []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams}
	denying := []waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldEnv)}
	alice := &model.User{ID: "u1", Username: "alice"}
	for _, tc := range []struct {
		name      string
		overrides *waasv1alpha2.TemplateOverrides
		policies  []waasv1alpha2.WorkspacePolicy
		listErr   error
		owner     *model.User
		want      []string
	}{
		{"granted", &waasv1alpha2.TemplateOverrides{AllowedFields: granted}, nil, nil, alice, []string{"enable-audio"}},
		{"template denies", nil, nil, nil, alice, []string{}},
		{"template owner", &waasv1alpha2.TemplateOverrides{Owner: "alice"}, nil, nil, alice, []string{"enable-audio"}},
		{"template owner, policy denies", &waasv1alpha2.TemplateOverrides{Owner: "alice"}, denying, nil, alice, []string{}},
		{"policy denies", &waasv1alpha2.TemplateOverrides{AllowedFields: granted}, denying, nil, alice, []string{}},
		{"unknown owner", &waasv1alpha2.TemplateOverrides{AllowedFields: granted}, nil, nil, nil, nil},
		{"policy list failed", &waasv1alpha2.TemplateOverrides{AllowedFields: granted}, nil, errors.New("boom"), alice, nil},
	} {
		tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901, UserParams: []string{"enable-audio"}}},
			Overrides: tc.overrides,
		}}
		m := workspaceToModel(&waasv1alpha2.Workspace{}, tpl, tc.policies)
		offerUserParams(&m, tpl, paramRightsOf(tc.owner, tc.policies, tc.listErr))
		if got := m.Protocols[0].ResolvedUserParams; !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: offered %#v, want %#v", tc.name, got, tc.want)
		}
	}
}

// The views judge the owner's CURRENT groups, as /connect does, not the
// identity frozen on the workspace (none at all on a kubectl-created one).
func TestWorkspaceViewJudgesTheOwnersCurrentGroups(t *testing.T) {
	devs := restrictivePolicy(waasv1alpha2.FieldProtocolParams)
	devs.Name = "devs"
	devs.Spec.Subjects = []waasv1alpha2.PolicySubject{{Kind: "Group", Name: "devs"}}
	devs.Spec.Priority = 10
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice", Groups: []string{"devs"}}},
		[]waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldEnv), devs})
	runningWorkspace(t, f, "uid-1")
	actor := Actor{ID: "u1", Role: string(auth.RoleUser)}

	one, err := f.workspace.Get(context.Background(), actor, "uid-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(one.Protocols[0].ResolvedUserParams) == 0 {
		t.Fatal("Get: the owner's current groups grant protocolParams, nothing offered")
	}
	// The personal listing selects on the owner label, unset by the seed.
	all, err := f.workspace.List(context.Background(), actor, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(all[0].Protocols[0].ResolvedUserParams) == 0 {
		t.Fatal("List: the owner's current groups grant protocolParams, nothing offered")
	}
}

// TestOverridesSummaryIsAuditSafe pins the audit contract: field names
// and env var NAMES appear, env VALUES never do (they may carry
// credentials like WAAS_DESKTOP_PASSWORD).
func TestOverridesSummaryIsAuditSafe(t *testing.T) {
	if got := overridesSummary(nil); got != "" {
		t.Fatalf("nil overrides must produce no audit line, got %q", got)
	}
	if got := overridesSummary(&waasv1alpha2.WorkspaceOverrides{}); got != "" {
		t.Fatalf("empty overrides must produce no audit line, got %q", got)
	}

	ov := &waasv1alpha2.WorkspaceOverrides{
		Env: []corev1.EnvVar{
			{Name: "WAAS_DESKTOP_PASSWORD", Value: "super-secret"},
			{Name: "HTTP_PROXY", Value: "http://proxy:3128"},
		},
		Protocol:     "rdp",
		NodeSelector: map[string]string{"zone": "a"},
		Schedule:     &waasv1alpha2.WorkspaceSchedule{},
		Labels:       map[string]string{"team": "a"},
		Annotations:  map[string]string{"note": "b"},
	}
	got := overridesSummary(ov)
	for _, want := range []string{"env=WAAS_DESKTOP_PASSWORD,HTTP_PROXY", "protocol=rdp", "nodeSelector", "schedule", "labels", "annotations"} {
		if !strings.Contains(got, want) {
			t.Fatalf("summary %q must contain %q", got, want)
		}
	}
	if strings.Contains(got, "super-secret") || strings.Contains(got, "proxy:3128") {
		t.Fatalf("summary %q leaks env values", got)
	}
}

// TestEffectiveProtocolConfig pins the read path of a protocol's
// operator-materialized config (kasmvnc's kasmvnc.yaml): the ConfigMap is
// addressed via the CRD's own EffectiveWorkloadName/EffectiveTargetNamespace
// (never a re-derived naming convention), only the owner may read it — any
// other actor, admin included, gets the same 404 as Get (no existence
// leak) — and every "nothing to show" is one clean 404: a protocol the
// workspace's template does not declare, one with no config, a ConfigMap
// not reconciled yet.
func TestEffectiveProtocolConfig(t *testing.T) {
	kube, err := k8s.NewClient(true)
	if err != nil {
		t.Fatalf("building fake kube client: %v", err)
	}
	svc := &WorkspaceService{kube: kube, namespace: "waas"}
	ctx := context.Background()

	// The ConfigMap the operator would materialize: workload name, target
	// namespace, kasmvnc.yaml key.
	effective := "data_loss_prevention:\n  clipboard:\n    server_to_client:\n      enabled: false\n"
	for _, obj := range []client.Object{
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "kasm", Namespace: "waas"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Default: true}}},
		},
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: "waas"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Default: true}}},
		},
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "cad", Namespace: "waas", UID: "uid-cad"},
			Spec: waasv1alpha2.WorkspaceSpec{
				TemplateRef: "kasm", Owner: "u1",
				TargetNamespace: "waas-alice", WorkloadName: "cad-station",
			},
		},
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{Name: "cad-station", Namespace: "waas-alice"},
			Data:       map[string]string{"kasmvnc.yaml": effective},
		},
		// Not reconciled yet: no ConfigMap.
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "fresh", Namespace: "waas", UID: "uid-fresh"},
			Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "kasm", Owner: "u1"},
		},
		// A guacd workspace whose ConfigMap name carries a kasmvnc.yaml
		// all the same: it is not this workspace's to show.
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: "waas", UID: "uid-xfce"},
			Spec: waasv1alpha2.WorkspaceSpec{
				TemplateRef: "xfce", Owner: "u1",
				TargetNamespace: "waas-alice", WorkloadName: "xfce-station",
			},
		},
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{Name: "xfce-station", Namespace: "waas-alice"},
			Data:       map[string]string{"kasmvnc.yaml": effective},
		},
		// Its template is gone: nothing says which protocols it offers.
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "orphan", Namespace: "waas", UID: "uid-orphan"},
			Spec: waasv1alpha2.WorkspaceSpec{
				TemplateRef: "gone", Owner: "u1",
				TargetNamespace: "waas-alice", WorkloadName: "cad-station",
			},
		},
	} {
		if err := kube.Create(ctx, obj); err != nil {
			t.Fatal(err)
		}
	}

	owner := Actor{ID: "u1", Role: "user"}
	got, err := svc.EffectiveProtocolConfig(ctx, owner, "uid-cad", "kasmvnc")
	if err != nil || got != effective {
		t.Fatalf("owner must read the effective config, got %q, %v", got, err)
	}
	// Any other actor, admin included: same 404 as Get — ownership is
	// strict on every by-ID action, and never a 403 leaking existence.
	admin := Actor{ID: "root", Role: "admin"}
	if _, err = svc.EffectiveProtocolConfig(ctx, admin, "uid-cad", "kasmvnc"); !apierror.IsNotFound(err) ||
		!strings.Contains(err.Error(), "workspace not found") {
		t.Fatalf("non-owner admin must get not-found, got %v", err)
	}
	if _, err = svc.EffectiveProtocolConfig(ctx, Actor{ID: "u2", Role: "user"}, "uid-cad", "kasmvnc"); !apierror.IsNotFound(err) ||
		!strings.Contains(err.Error(), "workspace not found") {
		t.Fatalf("non-owner must get not-found, got %v", err)
	}

	// Nothing to show: one clean 404 naming the requested protocol, never
	// a 500 nor a hint at which case it is.
	for _, tc := range []struct{ name, id, protocol string }{
		{"not reconciled yet", "uid-fresh", "kasmvnc"},
		{"a protocol the template does not declare", "uid-cad", "vnc"},
		{"an unknown protocol", "uid-cad", "telnet"},
		{"a declared protocol with no config", "uid-xfce", "vnc"},
		{"kasmvnc on a guacd workspace", "uid-xfce", "kasmvnc"},
		{"template gone", "uid-orphan", "kasmvnc"},
	} {
		want := fmt.Sprintf("this workspace has no configuration for protocol %q", tc.protocol)
		if _, err = svc.EffectiveProtocolConfig(ctx, owner, tc.id, tc.protocol); !apierror.IsNotFound(err) ||
			!strings.Contains(err.Error(), want) {
			t.Errorf("%s: want a 404 %q, got %v", tc.name, want, err)
		}
	}
}

// TestResolveWorkloadName pins the naming contract of point "Deployment =
// workspace name": sanitized display name, deterministic suffix only on
// collision, and collisions scoped to the target namespace.
func TestResolveWorkloadName(t *testing.T) {
	kube, err := k8s.NewClient(true)
	if err != nil {
		t.Fatalf("building fake kube client: %v", err)
	}
	svc := &WorkspaceService{kube: kube, namespace: "waas"}
	ctx := context.Background()

	existing := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "cr1", Namespace: "waas"},
		Spec: waasv1alpha2.WorkspaceSpec{
			TemplateRef: "xfce", Owner: "u1",
			TargetNamespace: "waas-alice", WorkloadName: "cad-station",
		},
	}
	if err := kube.Create(ctx, existing); err != nil {
		t.Fatal(err)
	}

	// Accents fold, spaces dash: fresh name in a fresh namespace.
	got, err := svc.resolveWorkloadName(ctx, "cr2", "Zoé «Test»", "waas-zoe")
	if err != nil || got != "zoe-test" {
		t.Fatalf("got %q, %v", got, err)
	}
	// Collision in the same namespace gets the deterministic suffix.
	got, err = svc.resolveWorkloadName(ctx, "cr2", "CAD Station", "waas-alice")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(got, "cad-station-") || len(got) != len("cad-station")+6 {
		t.Fatalf("expected suffixed name, got %q", got)
	}
	// Same display name in ANOTHER namespace needs no suffix.
	got, err = svc.resolveWorkloadName(ctx, "cr3", "CAD Station", "waas-bob")
	if err != nil || got != "cad-station" {
		t.Fatalf("got %q, %v", got, err)
	}
	// Legacy names are protected too: "ws-<cr>" counts as taken.
	legacy := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "old", Namespace: "waas"},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1"},
	}
	if err := kube.Create(ctx, legacy); err != nil {
		t.Fatal(err)
	}
	got, err = svc.resolveWorkloadName(ctx, "cr4", "ws-old", "")
	if err != nil {
		t.Fatal(err)
	}
	if got == "ws-old" {
		t.Fatalf("legacy deployment name must not be reused, got %q", got)
	}
}

// seedOwnedWorkspace stamps a bare Workspace CR for a given owner (label
// + spec), enough for the List/ownership tests.
func seedOwnedWorkspace(t *testing.T, f *remoteFixture, name, owner string) {
	t.Helper()
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: testNS,
			UID:       types.UID("uid-" + name),
			Labels:    map[string]string{waasv1alpha2.LabelOwner: owner},
		},
		Spec: waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: owner},
	}
	if err := f.kube.Create(context.Background(), ws); err != nil {
		t.Fatalf("seeding workspace %s: %v", name, err)
	}
}

// TestListResolvesOwnerUsernamesForAdmins pins the two listing scopes.
// Fleet listing (all=true, /admin route): every workspace, OwnerUsername
// resolved per row (best-effort — a deleted owner leaves it empty
// without failing the List), OwnerDisplayName following it. Personal listing (all=false): the actor's
// OWN rows only — an admin's role never widens their "My Workspaces"
// page — and no owner-name enrichment.
func TestListResolvesOwnerUsernamesForAdmins(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "admin1", Username: "boss", Role: auth.RoleAdmin},
		{ID: "u1", Username: "alice", DisplayName: "Alice Martin"},
	}, nil)

	seedOwnedWorkspace(t, f, "ws-admin", "admin1")
	seedOwnedWorkspace(t, f, "ws-alice", "u1")
	// Owner deleted from the DB after the CR was created.
	seedOwnedWorkspace(t, f, "ws-orphan", "ghost")

	admin := Actor{ID: "admin1", Username: "boss", Role: string(auth.RoleAdmin)}
	rows, err := f.workspace.List(ctx, admin, true)
	if err != nil {
		t.Fatalf("admin List: %v", err)
	}
	if len(rows) != 3 {
		t.Fatalf("fleet listing must see all 3 workspaces, got %d", len(rows))
	}
	byName := map[string]model.Workspace{}
	for _, ws := range rows {
		byName[ws.Name] = ws
	}
	if got := byName["ws-alice"].OwnerUsername; got != "alice" {
		t.Fatalf("ws-alice owner username: want %q, got %q", "alice", got)
	}
	if got := byName["ws-alice"].OwnerDisplayName; got != "Alice Martin" {
		t.Fatalf("ws-alice owner display name: got %q", got)
	}
	if got := byName["ws-admin"].OwnerDisplayName; got != "" {
		t.Fatalf("owner without a display name must leave it empty, got %q", got)
	}
	if got := byName["ws-admin"].OwnerUsername; got != "boss" {
		t.Fatalf("ws-admin owner username: want %q, got %q", "boss", got)
	}
	if got := byName["ws-orphan"].OwnerUsername; got != "" {
		t.Fatalf("deleted owner must leave OwnerUsername empty, got %q", got)
	}
	if got := byName["ws-orphan"].OwnerDisplayName; got != "" {
		t.Fatalf("deleted owner must leave OwnerDisplayName empty, got %q", got)
	}

	// The remote-workspaces tab of the same fleet.
	if _, err := f.remote.Create(ctx, Actor{ID: "u1", Username: "alice", Role: string(auth.RoleAdmin)},
		RemoteWorkspaceInput{Name: "lab", Hostname: "10.0.0.5", Port: 22, Protocol: "ssh"}); err != nil {
		t.Fatalf("seeding remote workspace: %v", err)
	}
	remotes, err := f.remote.AdminList(ctx)
	if err != nil || len(remotes) != 1 || remotes[0].OwnerUsername != "alice" ||
		remotes[0].OwnerDisplayName != "Alice Martin" {
		t.Fatalf("remote AdminList owner names: %+v, %v", remotes, err)
	}

	// The ADMIN's personal listing: own rows only — the fix's core
	// visibility contract for the "My Workspaces" page.
	rows, err = f.workspace.List(ctx, admin, false)
	if err != nil {
		t.Fatalf("admin personal List: %v", err)
	}
	if len(rows) != 1 || rows[0].Name != "ws-admin" {
		t.Fatalf("admin's personal listing must only carry their own workspace, got %+v", rows)
	}
	if rows[0].OwnerUsername != "" || rows[0].OwnerDisplayName != "" {
		t.Fatalf("admin's personal rows must not carry owner names, got %+v", rows[0])
	}

	// Non-admin: own rows only, no owner-name enrichment (the caller knows
	// their own name; skipping the lookup is deliberate).
	alice := Actor{ID: "u1", Username: "alice", Role: "user"}
	rows, err = f.workspace.List(ctx, alice, false)
	if err != nil {
		t.Fatalf("user List: %v", err)
	}
	if len(rows) != 1 || rows[0].Name != "ws-alice" {
		t.Fatalf("alice must see only her workspace, got %+v", rows)
	}
	if rows[0].OwnerUsername != "" || rows[0].OwnerDisplayName != "" {
		t.Fatalf("personal rows must not carry owner names, got %+v", rows[0])
	}
}

// TestByIDActionsAreStrictlyOwnerOnly pins the security core of the fix:
// every action routed through fetchByID (Get, pause, delete via the user
// route — and with them connect, overrides, reload, resize, events,
// protocol config) answers 404 to ANY non-owner, admin included. Fleet
// management goes through the dedicated /admin routes, never through an
// ownership bypass.
func TestByIDActionsAreStrictlyOwnerOnly(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "admin1", Username: "boss", Role: auth.RoleAdmin},
		{ID: "u1", Username: "alice"},
	}, nil)
	seedOwnedWorkspace(t, f, "mine", "admin1")
	seedOwnedWorkspace(t, f, "alices", "u1")
	admin := Actor{ID: "admin1", Username: "boss", Role: string(auth.RoleAdmin)}

	// Another user's workspace: same 404 as for a plain non-owner.
	if _, err := f.workspace.Get(ctx, admin, "uid-alices"); err == nil ||
		!strings.Contains(err.Error(), "not found") {
		t.Fatalf("admin Get on another user's workspace must be not-found, got %v", err)
	}
	if _, err := f.workspace.SetPaused(ctx, admin, "uid-alices", true); err == nil ||
		!strings.Contains(err.Error(), "not found") {
		t.Fatalf("admin pause on another user's workspace must be not-found, got %v", err)
	}
	if err := f.workspace.Delete(ctx, admin, "uid-alices", true, false); err == nil ||
		!strings.Contains(err.Error(), "not found") {
		t.Fatalf("admin delete via the USER route must be not-found, got %v", err)
	}

	// Their own workspace keeps working — the role loses nothing there.
	if _, err := f.workspace.Get(ctx, admin, "uid-mine"); err != nil {
		t.Fatalf("admin Get on their own workspace: %v", err)
	}
	if _, err := f.workspace.SetPaused(ctx, admin, "uid-mine", true); err != nil {
		t.Fatalf("admin pause on their own workspace: %v", err)
	}
}

// TestRefreshConnectionToken pins the kasmvnc cookie-refresh contract: the
// owner gets a fresh token for their open session with the grants
// re-resolved (a policy change lands on the next refresh), anyone else
// — admin included — gets not-found, a session of another workspace too,
// and an ended session is a conflict.
func TestRefreshConnectionToken(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "admin1", Username: "boss", Role: auth.RoleAdmin},
		{ID: "u1", Username: "alice"},
	}, []waasv1alpha2.WorkspacePolicy{{
		ObjectMeta: metav1.ObjectMeta{Name: "default"},
		Spec:       waasv1alpha2.WorkspacePolicySpec{FileTransfer: &waasv1alpha2.FileTransferPolicy{Upload: true}},
	}})
	seedOwnedWorkspace(t, f, "alices", "u1")
	seedOwnedWorkspace(t, f, "other", "u1")
	seedPod(t, f.kube, "alices", corev1.PodRunning, "desktop", "waas-agent")
	// A resolvable template: without one the grants fail closed.
	tpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec:       waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Default: true}}},
	}
	if err := f.kube.Create(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	for _, s := range []*model.Session{
		{ID: "sess-1", UserID: "u1", WorkspaceID: "uid-alices", Protocol: "kasmvnc", StartedAt: now},
		{ID: "sess-other", UserID: "u1", WorkspaceID: "uid-other", Protocol: "kasmvnc", StartedAt: now},
	} {
		if err := f.sessionsDB.Create(ctx, s); err != nil {
			t.Fatal(err)
		}
	}
	alice := Actor{ID: "u1", Username: "alice", Role: string(auth.RoleUser)}

	got, err := f.workspace.RefreshConnectionToken(ctx, alice, "uid-alices", "sess-1")
	if err != nil {
		t.Fatalf("owner refresh: %v", err)
	}
	claims, err := auth.VerifyConnectionToken(got.ConnectionToken, "waas-test", f.signer.Public())
	if err != nil || claims.SessionID != "sess-1" || claims.WorkspaceID != "uid-alices" {
		t.Fatalf("expected a token for sess-1 on uid-alices, got %+v, %v", claims, err)
	}
	if !claims.FileTransfer.Upload || claims.FileTransfer.Download || !got.Capabilities.FileUpload || got.Capabilities.FileDownload {
		t.Fatalf("expected the policy's upload-only grant, got %+v / %+v", claims.FileTransfer, got.Capabilities)
	}

	if got.Capabilities.Extras != nil {
		t.Fatal("expected the native sidebar to remain hidden by default")
	}
	tpl.Spec.Protocols[0].Options = map[string]string{"showSidebar": "true"}
	if err := f.kube.Update(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	withSidebar, err := f.workspace.RefreshConnectionToken(ctx, alice, "uid-alices", "sess-1")
	if err != nil {
		t.Fatalf("refresh with sidebar: %v", err)
	}
	if withSidebar.Capabilities.Extras["showSidebar"] != "true" ||
		withSidebar.Capabilities.ClipboardCopy != got.Capabilities.ClipboardCopy ||
		withSidebar.Capabilities.ClipboardPaste != got.Capabilities.ClipboardPaste ||
		withSidebar.Capabilities.FileUpload != got.Capabilities.FileUpload ||
		withSidebar.Capabilities.FileDownload != got.Capabilities.FileDownload {
		t.Fatalf("sidebar must not alter policy grants: before %+v, after %+v", got.Capabilities, withSidebar.Capabilities)
	}

	// The policy changes mid-session: the next refresh carries it.
	pol := &waasv1alpha2.WorkspacePolicy{}
	if err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "default"}, pol); err != nil {
		t.Fatal(err)
	}
	pol.Spec.FileTransfer.Download = true
	if err := f.kube.Update(ctx, pol); err != nil {
		t.Fatal(err)
	}
	got, err = f.workspace.RefreshConnectionToken(ctx, alice, "uid-alices", "sess-1")
	if err != nil {
		t.Fatalf("refresh after policy change: %v", err)
	}
	claims, _ = auth.VerifyConnectionToken(got.ConnectionToken, "waas-test", f.signer.Public())
	if !claims.FileTransfer.Download {
		t.Fatalf("a policy change must apply on refresh, got %+v", claims.FileTransfer)
	}

	// Not the owner (admin included), or a session of another workspace:
	// not-found, never a 403 confirming the id.
	admin := Actor{ID: "admin1", Username: "boss", Role: string(auth.RoleAdmin)}
	if _, err := f.workspace.RefreshConnectionToken(ctx, admin, "uid-alices", "sess-1"); err == nil ||
		!strings.Contains(err.Error(), "not found") {
		t.Fatalf("admin refresh on another user's session must be not-found, got %v", err)
	}
	if _, err := f.workspace.RefreshConnectionToken(ctx, alice, "uid-alices", "sess-other"); err == nil ||
		!strings.Contains(err.Error(), "not found") {
		t.Fatalf("another workspace's session must be not-found, got %v", err)
	}
	if _, err := f.workspace.RefreshConnectionToken(ctx, alice, "uid-alices", "nope"); err == nil ||
		!strings.Contains(err.Error(), "not found") {
		t.Fatalf("an unknown session must be not-found, got %v", err)
	}

	// Ended: conflict, like ConnectionInfo.
	if err := f.sessionsDB.End(ctx, "sess-1", now); err != nil {
		t.Fatal(err)
	}
	if _, err := f.workspace.RefreshConnectionToken(ctx, alice, "uid-alices", "sess-1"); err == nil ||
		!strings.Contains(err.Error(), "already ended") {
		t.Fatalf("an ended session must be a conflict, got %v", err)
	}
}

// TestAdminDeleteWorksAcrossOwners pins the fleet-delete path: asAdmin
// skips the ownership check (the route middleware guarantees the role),
// keepVolume=true never stamps the delete-home opt-in, and the audit
// line records the real owner with via=admin.
func TestAdminDeleteWorksAcrossOwners(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "admin1", Username: "boss", Role: auth.RoleAdmin},
		{ID: "u1", Username: "alice"},
	}, nil)
	seedOwnedWorkspace(t, f, "alices", "u1")
	holdDeleted(t, f, "alices")
	admin := Actor{ID: "admin1", Username: "boss", Role: string(auth.RoleAdmin)}

	if err := f.workspace.Delete(ctx, admin, "uid-alices", true, true); err != nil {
		t.Fatalf("admin fleet delete: %v", err)
	}
	if deletedWorkspace(t, f, "alices").Annotations[waasv1alpha2.AnnotationDeleteHome] == "true" {
		t.Fatalf("keepVolume=true must never stamp the delete-home opt-in")
	}
	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "workspace.deleted"}, 1, 10)
	if err != nil || len(logs) != 1 {
		t.Fatalf("expected one workspace.deleted audit line, got %d, %v", len(logs), err)
	}
	for _, want := range []string{"keepVolume=true", "owner=u1", "via=admin"} {
		if !strings.Contains(logs[0].Detail, want) {
			t.Fatalf("audit detail %q must contain %q", logs[0].Detail, want)
		}
	}
}

// TestListRetainedVolumesResolvesOwnerUsernamesForAdmins mirrors the
// workspace-list contract on the volumes side of the fleet: the admin
// listing (all=true) carries the owner names best-effort, the personal
// listing never pays the lookup.
func TestListRetainedVolumesResolvesOwnerUsernamesForAdmins(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{
		{ID: "admin1", Username: "boss", Role: auth.RoleAdmin},
		{ID: "u1", Username: "alice", DisplayName: "Alice Martin"},
	}, nil)

	seed := func(name, owner string) {
		pvc := &corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{
				Name:      name,
				Namespace: testNS,
				Labels: map[string]string{
					waasv1alpha2.LabelRetained: "true",
					waasv1alpha2.LabelOwner:    owner,
				},
			},
		}
		if err := f.kube.Create(ctx, pvc); err != nil {
			t.Fatalf("seeding pvc %s: %v", name, err)
		}
	}
	seed("home-alice", "u1")
	// Owner deleted from the DB after the volume was retained.
	seed("home-orphan", "ghost")

	admin := Actor{ID: "admin1", Username: "boss", Role: string(auth.RoleAdmin)}
	rows, err := f.workspace.ListRetainedVolumes(ctx, admin, true)
	if err != nil {
		t.Fatalf("admin ListRetainedVolumes: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("admin must see both volumes, got %d", len(rows))
	}
	byName := map[string]model.RetainedVolume{}
	for _, v := range rows {
		byName[v.Name] = v
	}
	if got := byName["home-alice"].OwnerUsername; got != "alice" {
		t.Fatalf("home-alice owner username: want %q, got %q", "alice", got)
	}
	if got := byName["home-alice"].OwnerDisplayName; got != "Alice Martin" {
		t.Fatalf("home-alice owner display name: got %q", got)
	}
	if got := byName["home-orphan"].OwnerUsername; got != "" {
		t.Fatalf("deleted owner must leave OwnerUsername empty, got %q", got)
	}
	if got := byName["home-orphan"].OwnerDisplayName; got != "" {
		t.Fatalf("deleted owner must leave OwnerDisplayName empty, got %q", got)
	}

	// Personal listing: own volumes only, no owner-name enrichment.
	alice := Actor{ID: "u1", Username: "alice", Role: "user"}
	rows, err = f.workspace.ListRetainedVolumes(ctx, alice, false)
	if err != nil {
		t.Fatalf("user ListRetainedVolumes: %v", err)
	}
	if len(rows) != 1 || rows[0].Name != "home-alice" {
		t.Fatalf("alice must see only her volume, got %+v", rows)
	}
	if rows[0].OwnerUsername != "" || rows[0].OwnerDisplayName != "" {
		t.Fatalf("personal rows must not carry owner names, got %+v", rows[0])
	}
}

// spec.paused is an intent: the view says paused only while the pause
// holds, not once a schedule started the workspace again.
func TestWorkspaceViewPausedOnlyWhileThePauseHolds(t *testing.T) {
	now := time.Now().UTC()
	up := now.Add(-time.Hour)
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{Schedule: &waasv1alpha2.WorkspaceSchedule{
		Timezone: "UTC", Uptime: []string{fmt.Sprintf("%d %d * * *", up.Minute(), up.Hour())},
	}}}
	ws := func(stampedAgo time.Duration, phase waasv1alpha2.WorkspacePhase) *waasv1alpha2.Workspace {
		w := &waasv1alpha2.Workspace{Spec: waasv1alpha2.WorkspaceSpec{Paused: true}}
		w.Annotations = map[string]string{waasv1alpha2.AnnotationManualStateAt: now.Add(-stampedAgo).Format(time.RFC3339)}
		w.Status.Phase = phase
		return w
	}
	for name, tc := range map[string]struct {
		ws   *waasv1alpha2.Workspace
		want bool
	}{
		"started again by its schedule": {ws(5*time.Hour, waasv1alpha2.PhaseRunning), false},
		"scheduled start refused":       {ws(5*time.Hour, waasv1alpha2.PhasePaused), true},
		"pausing":                       {ws(time.Minute, waasv1alpha2.PhaseRunning), true},
	} {
		if got := workspaceToModel(tc.ws, tpl, nil).Paused; got != tc.want {
			t.Errorf("%s: paused = %v, want %v", name, got, tc.want)
		}
	}
}
