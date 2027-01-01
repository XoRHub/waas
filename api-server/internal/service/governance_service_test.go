package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/k8s"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/shared/auth"
)

const testNS = "test-ns"

// newGovernanceFixture wires a GovernanceService against SQLite + the fake
// cluster, seeded with the given users and policies. This is the
// integration layer the unit tests in operator/pkg/policy cannot cover:
// identity comes from the DB group mirror, exactly like production.
func newGovernanceFixture(t *testing.T, usersIn []model.User, policies []waasv1alpha2.WorkspacePolicy) *GovernanceService {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "gov.db"))
	if err != nil {
		t.Fatalf("opening database: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	users := repository.NewSQLUserRepository(db)
	now := time.Now().UTC()
	for i := range usersIn {
		u := usersIn[i]
		u.Role, u.Active, u.CreatedAt, u.UpdatedAt = auth.RoleUser, true, now, now
		if err := users.Create(context.Background(), &u); err != nil {
			t.Fatalf("seeding user %s: %v", u.Username, err)
		}
	}

	kube, err := k8s.NewClient(true)
	if err != nil {
		t.Fatalf("building fake kube client: %v", err)
	}
	for i := range policies {
		p := policies[i]
		p.Namespace = testNS
		if err := kube.Create(context.Background(), &p); err != nil {
			t.Fatalf("seeding policy %s: %v", p.Name, err)
		}
	}

	audit := NewAuditService(repository.NewSQLAuditRepository(db))
	catalogRepo := repository.NewSQLCatalogRepository(db)
	return NewGovernanceService(kube, testNS, users, audit, catalogRepo)
}

func pol(name string, priority int32, maxWS int32, subjects ...waasv1alpha2.PolicySubject) waasv1alpha2.WorkspacePolicy {
	return waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: name},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			Priority: priority,
			Subjects: subjects,
			Limits:   waasv1alpha2.PolicyLimits{MaxWorkspaces: &maxWS},
		},
	}
}

func group(name string) waasv1alpha2.PolicySubject {
	return waasv1alpha2.PolicySubject{Kind: waasv1alpha2.SubjectGroup, Name: name}
}

func userSubject(name string) waasv1alpha2.PolicySubject {
	return waasv1alpha2.PolicySubject{Kind: waasv1alpha2.SubjectUser, Name: name}
}

// TestEffectivePolicyResolutionMatrix covers the DB-identity → policy
// resolution chain for every class of user the platform knows.
func TestEffectivePolicyResolutionMatrix(t *testing.T) {
	policies := []waasv1alpha2.WorkspacePolicy{
		pol("default", 0, 1),
		pol("power-user", 100, 5, group("nymphe:dev"), group("nymphe:ops")),
		pol("data-team", 200, 8, group("nymphe:data")),
		pol("vip-marc", 1000, 20, userSubject("marc")),
	}
	users := []model.User{
		{ID: "u-none", Username: "nobody", Groups: nil},
		{ID: "u-dev", Username: "devuser", Groups: []string{"nymphe:dev"}},
		{ID: "u-multi", Username: "multi", Groups: []string{"nymphe:dev", "nymphe:data"}},
		{ID: "u-marc", Username: "marc", Groups: []string{"nymphe:dev"}},
	}
	svc := newGovernanceFixture(t, users, policies)
	ctx := context.Background()

	cases := []struct {
		userID   string
		expected string
		via      string
	}{
		// No groups: only the subjects-less default matches.
		{"u-none", "default", "*"},
		// One group: the group policy outranks default.
		{"u-dev", "power-user", "Group:nymphe:dev"},
		// Several groups matching several policies: highest priority wins
		// as a whole, no field merging.
		{"u-multi", "data-team", "Group:nymphe:data"},
		// Nominative User subject outranks every group policy.
		{"u-marc", "vip-marc", "User:marc"},
	}
	for _, tc := range cases {
		report, err := svc.AdminEffectivePolicy(ctx, tc.userID)
		if err != nil {
			t.Fatalf("%s: %v", tc.userID, err)
		}
		if report.Effective == nil || report.Effective.Name != tc.expected {
			t.Fatalf("%s: expected policy %q, got %+v (denial=%q)", tc.userID, tc.expected, report.Effective, report.Denial)
		}
		var selected *model.EvaluatedPolicy
		for i := range report.Evaluated {
			if report.Evaluated[i].Selected {
				selected = &report.Evaluated[i]
			}
		}
		if selected == nil || selected.Name != tc.expected {
			t.Fatalf("%s: evaluated list does not flag %q as selected: %+v", tc.userID, tc.expected, report.Evaluated)
		}
		if selected.Via != tc.via {
			t.Fatalf("%s: expected via %q, got %q", tc.userID, tc.via, selected.Via)
		}
		if len(report.Evaluated) != len(policies) {
			t.Fatalf("%s: expected %d evaluated policies, got %d", tc.userID, len(policies), len(report.Evaluated))
		}
	}
}

// TestCatalogListsTemplatesOfEveryProtocol is the non-regression test for
// "SSH templates invisible at workspace creation": the portal derives its
// template list from Catalog().Templates, so every protocol's template must
// surface there as long as the policy allows the image — and a policy that
// omits an image must be the ONLY thing that hides its templates.
func TestCatalogListsTemplatesOfEveryProtocol(t *testing.T) {
	openPolicy := waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default"},
		// Images empty = whole catalog.
		Spec: waasv1alpha2.WorkspacePolicySpec{Priority: 0},
	}
	svc := newGovernanceFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{openPolicy})
	ctx := context.Background()

	seed := []struct {
		name      string
		image     string
		protocols []waasv1alpha2.Protocol
	}{
		{"img-vnc", "reg/xfce:1", []waasv1alpha2.Protocol{waasv1alpha2.ProtocolVNC, waasv1alpha2.ProtocolRDP}},
		{"img-rdp", "reg/win:1", []waasv1alpha2.Protocol{waasv1alpha2.ProtocolRDP}},
		{"img-kasm", "reg/kasm-terminal:1", []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC}},
	}
	for _, s := range seed {
		img := &waasv1alpha2.WorkspaceImage{
			ObjectMeta: metav1.ObjectMeta{Name: s.name, Namespace: testNS},
			Spec: waasv1alpha2.WorkspaceImageSpec{
				DisplayName: s.name, Image: s.image, Protocols: s.protocols, Enabled: true,
			},
		}
		if err := svc.kube.Create(ctx, img); err != nil {
			t.Fatalf("seeding image %s: %v", s.name, err)
		}
	}
	templates := []struct {
		name     string
		image    string
		protocol string
		port     int32
	}{
		{"tpl-vnc", "reg/xfce:1", "vnc", 5901},
		{"tpl-rdp", "reg/win:1", "rdp", 3389},
		{"tpl-kasm", "reg/kasm-terminal:1", "kasmvnc", 6901},
	}
	for _, tc := range templates {
		os := waasv1alpha2.OSLinux
		if tc.protocol == "rdp" {
			os = waasv1alpha2.OSWindows
		}
		tpl := &waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: tc.name, Namespace: testNS},
			Spec: waasv1alpha2.WorkspaceTemplateSpec{
				DisplayName: tc.name, OS: os, Image: tc.image,
				Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: tc.protocol, Port: tc.port, Default: true}},
			},
		}
		if err := svc.kube.Create(ctx, tpl); err != nil {
			t.Fatalf("seeding template %s: %v", tc.name, err)
		}
	}

	catalog, err := svc.Catalog(ctx, Actor{ID: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	attached := map[string]bool{}
	for _, img := range catalog {
		for _, name := range img.Templates {
			attached[name] = true
		}
	}
	for _, tc := range templates {
		if !attached[tc.name] {
			t.Fatalf("template %s (protocol %s) missing from the catalog projection: %+v", tc.name, tc.protocol, catalog)
		}
	}

	// The inverse mechanism (how the bug happened): a policy whose images
	// list omits the kasm image hides its template from the projection.
	restrictive := &waasv1alpha2.WorkspacePolicy{}
	if err := svc.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "default"}, restrictive); err != nil {
		t.Fatal(err)
	}
	restrictive.Spec.Images = []string{"img-vnc", "img-rdp"}
	if err := svc.kube.Update(ctx, restrictive); err != nil {
		t.Fatal(err)
	}
	catalog, err = svc.Catalog(ctx, Actor{ID: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	for _, img := range catalog {
		if img.Name == "img-kasm" {
			t.Fatalf("policy restriction must exclude img-kasm, got %+v", catalog)
		}
	}
}

func TestEffectivePolicyPriorityTieWarns(t *testing.T) {
	policies := []waasv1alpha2.WorkspacePolicy{
		pol("aaa-team", 100, 3, group("g1")),
		pol("bbb-team", 100, 4, group("g1")),
	}
	svc := newGovernanceFixture(t, []model.User{{ID: "u1", Username: "u1", Groups: []string{"g1"}}}, policies)

	report, err := svc.AdminEffectivePolicy(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	if report.Effective == nil || report.Effective.Name != "aaa-team" {
		t.Fatalf("tie must break on the lexicographically smallest name, got %+v", report.Effective)
	}
	if len(report.Warnings) == 0 || !strings.Contains(report.Warnings[0], "priority") {
		t.Fatalf("expected a same-priority warning, got %v", report.Warnings)
	}
}

func TestEffectivePolicyFailsClosedWithoutAnyMatch(t *testing.T) {
	// No subjects-less default: a user with no matching group must be
	// denied, and the report must say so instead of inventing a policy.
	policies := []waasv1alpha2.WorkspacePolicy{
		pol("power-user", 100, 5, group("nymphe:dev")),
	}
	svc := newGovernanceFixture(t, []model.User{{ID: "u1", Username: "u1", Groups: []string{"other"}}}, policies)

	report, err := svc.AdminEffectivePolicy(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	if report.Effective != nil {
		t.Fatalf("expected no effective policy, got %q", report.Effective.Name)
	}
	if report.Denial == "" {
		t.Fatal("expected an explicit fail-closed denial message")
	}

	// And the user-facing quota view degrades the same way.
	quota, err := svc.Quota(context.Background(), Actor{ID: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if quota.Policy != "" {
		t.Fatalf("quota must reflect the fail-closed state, got policy %q", quota.Policy)
	}
}

// The admin usage rows carry the same limits as GET /me/quota, and none
// for a user no policy matches.
func TestAdminUsageLimitsMatchQuota(t *testing.T) {
	p := pol("dev", 100, 5, group("dev"))
	maxRunning := int32(2)
	p.Spec.Limits.MaxRunningWorkspaces = &maxRunning
	cpu := resource.MustParse("8")
	p.Spec.Limits.Aggregate = &waasv1alpha2.AggregateCaps{CPU: &cpu}
	svc := newGovernanceFixture(t, []model.User{
		{ID: "u1", Username: "u1", Groups: []string{"dev"}},
		{ID: "u2", Username: "u2"},
		{ID: "idle", Username: "idle", Groups: []string{"dev"}},
	}, []waasv1alpha2.WorkspacePolicy{p})
	ctx := context.Background()
	// u1 also has a paused workspace; "idle" owns nothing; "deleted" has no
	// user record left.
	for _, w := range []struct {
		name, owner string
		paused      bool
	}{{"ws-u1", "u1", false}, {"ws-u1-paused", "u1", true}, {"ws-u2", "u2", false}, {"ws-deleted", "deleted", false}} {
		ws := &waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: w.name, Namespace: testNS},
			Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "gone", Owner: w.owner, Paused: w.paused},
		}
		if err := svc.kube.Create(ctx, ws); err != nil {
			t.Fatal(err)
		}
	}

	rows, err := svc.AdminUsage(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 4 {
		t.Fatalf("expected a row per account and one for the deleted owner, got %+v", rows)
	}
	for _, row := range rows {
		// An account that owns nothing is listed, under its policy.
		if row.UserID == "idle" {
			if row.Username != "idle" || row.Policy != "dev" || row.MaxWorkspaces == nil ||
				row.Workspaces != 0 || row.RunningWorkspaces != 0 {
				t.Fatalf("unexpected row of an account without workspace %+v", row)
			}
			continue
		}
		// Quota 404s on a deleted owner: nothing to compare with.
		if row.UserID == "deleted" {
			if row.Username != "" || row.Policy != "" || row.MaxWorkspaces != nil || row.Workspaces != 1 {
				t.Fatalf("unexpected deleted-owner row %+v", row)
			}
			continue
		}
		q, err := svc.Quota(ctx, Actor{ID: row.UserID})
		if err != nil {
			t.Fatal(err)
		}
		if row.Policy != q.Policy || !reflect.DeepEqual(row.MaxWorkspaces, q.MaxWorkspaces) ||
			!reflect.DeepEqual(row.MaxRunningWorkspaces, q.MaxRunningWorkspaces) || !maps.Equal(row.Limits, q.Limits) {
			t.Fatalf("%s: usage %+v diverges from quota %+v", row.UserID, row, q)
		}
		total := 1
		if row.UserID == "u1" {
			total = 2
		}
		if row.Workspaces != total || row.RunningWorkspaces != 1 {
			t.Fatalf("%s: unexpected counts %+v", row.UserID, row)
		}
		// Quota reports no usage at all when no policy matches.
		if q.Policy != "" && (row.Workspaces != q.UsedWorkspaces || row.RunningWorkspaces != q.RunningWorkspaces) {
			t.Fatalf("%s: counts %+v diverge from quota %+v", row.UserID, row, q)
		}
		if matched := row.UserID == "u1"; matched != (row.MaxWorkspaces != nil && row.MaxRunningWorkspaces != nil && row.Limits != nil) {
			t.Fatalf("%s: unexpected limits %+v", row.UserID, row)
		}
	}

	// No per-account lookup for listed accounts: only the other owner is
	// looked up, and a failure other than "not found" surfaces.
	boom := errors.New("db down")
	repo := svc.users
	svc.users = failingUsers{UserRepository: repo, find: boom, only: "deleted"}
	if _, err := svc.AdminUsage(ctx); !errors.Is(err, boom) {
		t.Fatalf("expected the lookup error, got %v", err)
	}
	for _, id := range []string{"u1", "u2", "idle"} {
		svc.users = failingUsers{UserRepository: repo, find: boom, only: id}
		if _, err := svc.AdminUsage(ctx); err != nil {
			t.Fatalf("listed account %s was looked up: %v", id, err)
		}
	}
	// An account the pages skipped is not a deleted one.
	svc.users = failingUsers{UserRepository: repo, skip: "u1"}
	again, err := svc.AdminUsage(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(again, func(r model.UserUsage) bool {
		return r.UserID == "u1" && r.Username == "u1" && r.Policy == "dev"
	}) {
		t.Fatalf("skipped account lost its identity: %+v", again)
	}
	// A failed read must surface: it would resolve limits without groups.
	svc.users = failingUsers{UserRepository: repo, list: boom}
	if _, err := svc.AdminUsage(ctx); !errors.Is(err, boom) {
		t.Fatalf("expected the listing error, got %v", err)
	}
}

// failingUsers fails the reads given an error (find: of one account only),
// and leaves the skipped account out of the list.
type failingUsers struct {
	repository.UserRepository
	find, list error
	only, skip string
}

func (f failingUsers) FindByID(ctx context.Context, id string) (*model.User, error) {
	if f.find != nil && id == f.only {
		return nil, f.find
	}
	return f.UserRepository.FindByID(ctx, id)
}

func (f failingUsers) List(ctx context.Context, page, pageSize int) ([]model.User, int, error) {
	if f.list != nil {
		return nil, 0, f.list
	}
	users, total, err := f.UserRepository.List(ctx, page, pageSize)
	return slices.DeleteFunc(users, func(u model.User) bool { return u.ID == f.skip }), total, err
}

// TestQuotaFollowsGroupMirror is the regression test for the original bug:
// stale/empty groups silently downgraded everyone to the default policy.
// Updating the mirror (as SSO login or the admin editor does) must change
// the resolved policy immediately.
func TestQuotaFollowsGroupMirror(t *testing.T) {
	policies := []waasv1alpha2.WorkspacePolicy{
		pol("default", 0, 1),
		pol("power-user", 100, 5, group("nymphe:ops")),
	}
	svc := newGovernanceFixture(t, []model.User{{ID: "u1", Username: "admin1"}}, policies)
	ctx := context.Background()

	quota, err := svc.Quota(ctx, Actor{ID: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if quota.Policy != "default" {
		t.Fatalf("without groups the default policy must apply, got %q", quota.Policy)
	}

	// Mirror refresh (what OIDC login / the admin group editor performs).
	user, err := svc.users.FindByID(ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	user.Groups = []string{"nymphe:ops"}
	if err := svc.users.Update(ctx, user); err != nil {
		t.Fatal(err)
	}

	quota, err = svc.Quota(ctx, Actor{ID: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if quota.Policy != "power-user" {
		t.Fatalf("after the group mirror refresh the group policy must apply, got %q", quota.Policy)
	}
	if quota.MaxWorkspaces == nil || *quota.MaxWorkspaces != 5 {
		t.Fatalf("expected power-user limits to apply, got %+v", quota.MaxWorkspaces)
	}
}

// TestQuotaCountsRunningWorkspaces: paused workspaces keep an ownership
// slot (usedWorkspaces) but free a running slot (runningWorkspaces).
func TestQuotaCountsRunningWorkspaces(t *testing.T) {
	p := pol("default", 0, 5)
	three := int32(3)
	p.Spec.Limits.MaxRunningWorkspaces = &three
	svc := newGovernanceFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{p})
	ctx := context.Background()

	for _, ws := range []struct {
		name   string
		paused bool
	}{{"w-run-1", false}, {"w-run-2", false}, {"w-paused", true}} {
		obj := &waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: ws.name, Namespace: testNS},
			Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1", Paused: ws.paused},
		}
		if err := svc.kube.Create(ctx, obj); err != nil {
			t.Fatalf("seeding workspace %s: %v", ws.name, err)
		}
	}

	quota, err := svc.Quota(ctx, Actor{ID: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if quota.MaxRunningWorkspaces == nil || *quota.MaxRunningWorkspaces != 3 {
		t.Fatalf("expected maxRunningWorkspaces=3, got %+v", quota.MaxRunningWorkspaces)
	}
	if quota.UsedWorkspaces != 3 {
		t.Fatalf("paused workspaces must keep an ownership slot: got %d", quota.UsedWorkspaces)
	}
	if quota.RunningWorkspaces != 2 {
		t.Fatalf("paused workspaces must not count as running: got %d", quota.RunningWorkspaces)
	}
	// Moved to each template's own sidecarOverhead (it depends on the
	// template's sidecars): the quota view no longer carries one.
	if raw, err := json.Marshal(quota); err != nil || strings.Contains(string(raw), "sidecarOverhead") {
		t.Fatalf("the quota view must not carry sidecarOverhead, got %s (%v)", raw, err)
	}
}

// The quota views weigh an attached volume at its real size, and each
// owner's retained volumes on that owner alone.
func TestUsageWeighsAttachedAndRetainedVolumes(t *testing.T) {
	svc := newGovernanceFixture(t, []model.User{{ID: "u1", Username: "u1"}, {ID: "u2", Username: "u2"}},
		[]waasv1alpha2.WorkspacePolicy{pol("default", 0, 5)})
	ctx := context.Background()

	volume := func(name, owner, size string, retained bool) *corev1.PersistentVolumeClaim {
		pvc := &corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: testNS, Labels: map[string]string{waasv1alpha2.LabelOwner: owner}},
			Spec: corev1.PersistentVolumeClaimSpec{Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)},
			}},
		}
		if retained {
			pvc.Labels[waasv1alpha2.LabelRetained] = "true"
		}
		return pvc
	}
	workspace := func(name, owner, volume string) *waasv1alpha2.Workspace {
		return &waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: testNS},
			Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: owner, HomeVolumeName: volume},
		}
	}
	for _, obj := range []client.Object{
		// The template's claim defaults to 10Gi.
		&waasv1alpha2.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS}},
		workspace("w-attached", "u1", "old-home"),
		workspace("w-plain", "u2", ""),
		volume("old-home", "u1", "50Gi", false),
		volume("kept", "u1", "5Gi", true),
		volume("kept-u2", "u2", "1Gi", true),
	} {
		if err := svc.kube.Create(ctx, obj); err != nil {
			t.Fatalf("seeding %s: %v", obj.GetName(), err)
		}
	}

	quota, err := svc.Quota(ctx, Actor{ID: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if quota.Used["storage"] != "55Gi" {
		t.Fatalf("u1 holds a 50Gi attached and a 5Gi retained volume, got %v", quota.Used)
	}

	rows, err := svc.AdminUsage(ctx)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, row := range rows {
		got[row.UserID] = row.Used["storage"]
	}
	if want := map[string]string{"u1": "55Gi", "u2": "11Gi"}; !maps.Equal(got, want) {
		t.Fatalf("admin usage: got %v, want %v", got, want)
	}
}

// limits.perWorkspace follows the CR: the three desktop keys with the same
// names and values as before it became a typed block (the JSON key order
// differs: cpu, memory, home), plus the nested sidecars cap.
func TestUpsertPolicyPerWorkspace(t *testing.T) {
	svc := newGovernanceFixture(t, nil, nil)
	ctx := context.Background()
	upsert := func(body string) (*model.PolicyModel, error) {
		var in UpsertPolicyInput
		if err := json.Unmarshal([]byte(body), &in); err != nil {
			t.Fatalf("decoding %s: %v", body, err)
		}
		return svc.AdminUpsertPolicy(ctx, Actor{ID: "admin"}, "p1", in)
	}
	wire := func(m *model.PolicyModel) string {
		raw, err := json.Marshal(m.Limits)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	stored := func() *waasv1alpha2.PerWorkspaceCaps {
		pol := &waasv1alpha2.WorkspacePolicy{}
		if err := svc.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "p1"}, pol); err != nil {
			t.Fatal(err)
		}
		return pol.Spec.Limits.PerWorkspace
	}

	// The struct's key order, not the former map's sorted one.
	const desktopOnly = `{"perWorkspace":{"cpu":"2","memory":"4Gi","home":"10Gi"}}`
	m, err := upsert(`{"limits":` + desktopOnly + `}`)
	if err != nil || wire(m) != desktopOnly {
		t.Fatalf("the existing keys must keep their names and values, got %s, %v", wire(m), err)
	}
	if pw := stored(); pw == nil || pw.CPU.String() != "2" || pw.Home.String() != "10Gi" || pw.Sidecars != nil {
		t.Fatalf("stored caps = %+v", pw)
	}

	const withSidecars = `{"perWorkspace":{"cpu":"2","sidecars":{"cpu":"500m","memory":"256Mi"}}}`
	m, err = upsert(`{"limits":` + withSidecars + `}`)
	if err != nil || wire(m) != withSidecars {
		t.Fatalf("sidecars must round-trip nested, got %s, %v", wire(m), err)
	}
	if pw := stored(); pw.Sidecars == nil || pw.Sidecars.CPU.String() != "500m" || pw.Sidecars.Memory.String() != "256Mi" || pw.Memory != nil {
		t.Fatalf("stored caps = %+v", pw)
	}
	// A cpu-only sidecars cap leaves memory open.
	if _, err = upsert(`{"limits":{"perWorkspace":{"sidecars":{"cpu":"1"}}}}`); err != nil {
		t.Fatal(err)
	}
	if pw := stored(); pw.Sidecars == nil || pw.Sidecars.CPU == nil || pw.Sidecars.Memory != nil || pw.CPU != nil {
		t.Fatalf("stored caps = %+v", pw)
	}

	// A zero cap is a cap (no template sidecar with cpu > 0), not "unset".
	if _, err = upsert(`{"limits":{"perWorkspace":{"sidecars":{"cpu":"0"}}}}`); err != nil {
		t.Fatal(err)
	}
	if pw := stored(); pw == nil || pw.Sidecars == nil || pw.Sidecars.CPU == nil || !pw.Sidecars.CPU.IsZero() {
		t.Fatalf("a zero sidecars cap must be stored, got %+v", pw)
	}

	// The editor scaffold's untouched block caps nothing: stored absent,
	// and omitted from the response like the CR's empty block always was.
	for _, body := range []string{
		`{"limits":{"perWorkspace":{"cpu":"","memory":"","home":""}}}`,
		`{"limits":{"perWorkspace":{"cpu":"","memory":"","home":"","sidecars":{"cpu":"","memory":""}}}}`,
	} {
		if m, err = upsert(body); err != nil || stored() != nil || wire(m) != `{}` {
			t.Fatalf("%s: an empty block must be stored absent, got %+v, %v", body, stored(), err)
		}
	}
	// An empty value next to a real one is just that cap left unset.
	if _, err = upsert(`{"limits":{"perWorkspace":{"cpu":"","memory":"4Gi","home":""}}}`); err != nil {
		t.Fatal(err)
	}
	if pw := stored(); pw == nil || pw.CPU != nil || pw.Home != nil || pw.Memory.String() != "4Gi" {
		t.Fatalf("stored caps = %+v", pw)
	}
	// A CR block holding only an empty sidecars one reads back as no block.
	if got := policyToModel(&waasv1alpha2.WorkspacePolicy{Spec: waasv1alpha2.WorkspacePolicySpec{Limits: waasv1alpha2.PolicyLimits{
		PerWorkspace: &waasv1alpha2.PerWorkspaceCaps{Sidecars: &waasv1alpha2.ComputeSize{}},
	}}}); got.Limits.PerWorkspace != nil {
		t.Fatalf("an empty CR block must be omitted, got %+v", got.Limits.PerWorkspace)
	}

	for body, want := range map[string]string{
		`{"limits":{"perWorkspace":{"sidecars":{"cpu":"lots"}}}}`: "limits.perWorkspace.sidecars.cpu",
		`{"limits":{"perWorkspace":{"sidecars":{"home":"1Gi"}}}}`: "limits.perWorkspace.sidecars: unknown key",
		`{"limits":{"perWorkspace":{"memory":"lots"}}}`:           "limits.perWorkspace.memory",
		// A negative sidecars cap would deny every template.
		`{"limits":{"perWorkspace":{"sidecars":{"cpu":"-1"}}}}`:       "limits.perWorkspace.sidecars.cpu: must not be negative",
		`{"limits":{"perWorkspace":{"sidecars":{"memory":"-64Mi"}}}}`: "limits.perWorkspace.sidecars.memory: must not be negative",
		// The aggregate stays strict: an empty cap (YAML `cpu:`) is not
		// silently dropped.
		`{"limits":{"aggregate":{"cpu":""}}}`: `limits.aggregate.cpu: invalid quantity ""`,
	} {
		if _, err := upsert(body); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: want a 400 naming %q, got %v", body, want, err)
		}
	}
}

// TestUpsertPolicyRoundTripsMaxRunning pins the admin editor mapping in
// both directions (model → CR spec → model).
func TestUpsertPolicyRoundTripsMaxRunning(t *testing.T) {
	svc := newGovernanceFixture(t, nil, nil)
	two := int32(2)
	m, err := svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{
		Limits: model.PolicyLimitsModel{MaxRunningWorkspaces: &two},
	})
	if err != nil {
		t.Fatal(err)
	}
	if m.Limits.MaxRunningWorkspaces == nil || *m.Limits.MaxRunningWorkspaces != 2 {
		t.Fatalf("maxRunningWorkspaces must round-trip through the admin editor, got %+v", m.Limits.MaxRunningWorkspaces)
	}
}

// TestUpsertPolicyRoundTripsFileTransferAndWatermark pins the editor
// mapping of the kasmvnc policy gates, and the watermark refusals that
// mirror the CRD markers as 400s.
func TestUpsertPolicyRoundTripsFileTransferAndWatermark(t *testing.T) {
	svc := newGovernanceFixture(t, nil, nil)
	m, err := svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{
		FileTransfer: &model.FileTransferPolicyModel{Download: true},
		Audio:        &model.AudioPolicyModel{Playback: true},
		Watermark:    "{user} %H:%M",
	})
	if err != nil {
		t.Fatal(err)
	}
	if m.FileTransfer == nil || m.FileTransfer.Upload || !m.FileTransfer.Download || m.Watermark != "{user} %H:%M" {
		t.Fatalf("fileTransfer/watermark must round-trip through the admin editor, got %+v / %q", m.FileTransfer, m.Watermark)
	}
	if m.Audio == nil || !m.Audio.Playback || m.Audio.Microphone {
		t.Fatalf("audio must round-trip through the admin editor, got %+v", m.Audio)
	}
	for _, bad := range []string{"it's", "${VNC_PW}", "a\nb", strings.Repeat("x", 201)} {
		_, err = svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{Watermark: bad})
		if err == nil || !strings.Contains(err.Error(), "watermark:") {
			t.Fatalf("watermark %q must be a 400, got %v", bad, err)
		}
	}
}

// The clipboard size limits round-trip through the editor; 0 (no limit
// is the absent field) and anything over an int32 are a 400, mirroring
// the CRD Minimum and Maximum.
func TestUpsertPolicyClipboardLimits(t *testing.T) {
	svc := newGovernanceFixture(t, nil, nil)
	limit := int64(math.MaxInt32)
	m, err := svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{
		Clipboard: &model.ClipboardPolicyModel{MaxCopyBytes: &limit},
	})
	if err != nil {
		t.Fatal(err)
	}
	if m.Clipboard == nil || m.Clipboard.MaxCopyBytes == nil || *m.Clipboard.MaxCopyBytes != limit || m.Clipboard.MaxPasteBytes != nil {
		t.Fatalf("clipboard limits must round-trip through the admin editor, got %+v", m.Clipboard)
	}
	for _, bad := range []int64{0, math.MaxInt32 + 1} {
		_, err = svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{
			Clipboard: &model.ClipboardPolicyModel{MaxPasteBytes: &bad},
		})
		if err == nil || !strings.Contains(err.Error(), "clipboard.maxPasteBytes:") {
			t.Fatalf("maxPasteBytes %d must be a 400, got %v", bad, err)
		}
	}
}

// The upload cap round-trips through the editor; under 1024 is a 400,
// mirroring the CRD Minimum.
func TestUpsertPolicyUploadLimit(t *testing.T) {
	svc := newGovernanceFixture(t, nil, nil)
	limit := int64(1024)
	m, err := svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{
		FileTransfer: &model.FileTransferPolicyModel{Upload: true, MaxUploadBytes: &limit},
	})
	if err != nil {
		t.Fatal(err)
	}
	if m.FileTransfer == nil || m.FileTransfer.MaxUploadBytes == nil || *m.FileTransfer.MaxUploadBytes != limit {
		t.Fatalf("the upload cap must round-trip through the admin editor, got %+v", m.FileTransfer)
	}
	for _, bad := range []int64{0, 1023} {
		_, err = svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{
			FileTransfer: &model.FileTransferPolicyModel{Upload: true, MaxUploadBytes: &bad},
		})
		if err == nil || !strings.Contains(err.Error(), "fileTransfer.maxUploadBytes:") {
			t.Fatalf("maxUploadBytes %d must be a 400, got %v", bad, err)
		}
	}
}

// The idle disconnect round-trips through the editor; under 2m is a 400,
// mirroring the CRD rule.
func TestUpsertPolicyIdleDisconnect(t *testing.T) {
	svc := newGovernanceFixture(t, nil, nil)
	m, err := svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{
		Lifecycle: map[string]string{"idleDisconnectAfter": "15m"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if m.Lifecycle["idleDisconnectAfter"] != "15m0s" {
		t.Fatalf("idleDisconnectAfter must round-trip through the admin editor, got %+v", m.Lifecycle)
	}
	for _, bad := range []string{"1m59s", "soon"} {
		_, err = svc.AdminUpsertPolicy(context.Background(), Actor{ID: "admin"}, "p1", UpsertPolicyInput{
			Lifecycle: map[string]string{"idleDisconnectAfter": bad},
		})
		if err == nil || !strings.Contains(err.Error(), "lifecycle.idleDisconnectAfter:") {
			t.Fatalf("idleDisconnectAfter %q must be a 400, got %v", bad, err)
		}
	}
}

// registryImageInput is a minimal valid registry-mode upsert payload
// carrying the given catalog block.
func registryImageInput(catalog *model.CatalogSourceModel) UpsertImageInput {
	return UpsertImageInput{
		DisplayName: "XorHub images",
		Registry:    "ghcr.io/xorhub/waas-workspace-images",
		Protocols:   []string{"vnc"},
		Catalog:     catalog,
	}
}

// TestUpsertImageCatalogValidation mirrors the CRD's XValidations at
// the API layer: exactly one from source, auth only with from.url —
// plus the normalization contract (an all-empty block, the untouched
// scaffold, means "no catalog").
func TestUpsertImageCatalogValidation(t *testing.T) {
	cases := []struct {
		name    string
		catalog *model.CatalogSourceModel
		wantErr string // substring of the BadRequest message; "" = accepted
	}{
		{"absent catalog is accepted", nil, ""},
		{"all-empty block (untouched scaffold) is accepted as no catalog",
			&model.CatalogSourceModel{
				From: model.CatalogSourceFrom{
					ConfigMapKeyRef: &model.CatalogConfigMapRef{},
					SecretKeyRef:    &model.CatalogSecretRef{},
					RegistryAPI:     &model.CatalogRegistryAPI{},
				},
				Auth: &model.CatalogSourceAuth{BearerToken: &model.CatalogBearerToken{}},
			}, ""},
		{"url source is accepted",
			&model.CatalogSourceModel{From: model.CatalogSourceFrom{URL: "https://example.com/catalog.yaml"}}, ""},
		{"auth with url is accepted",
			&model.CatalogSourceModel{
				From: model.CatalogSourceFrom{URL: "https://example.com/catalog.yaml"},
				Auth: &model.CatalogSourceAuth{BearerToken: &model.CatalogBearerToken{SecretRef: "catalog-token"}},
			}, ""},
		{"two sources are rejected",
			&model.CatalogSourceModel{From: model.CatalogSourceFrom{
				URL:             "https://example.com/catalog.yaml",
				ConfigMapKeyRef: &model.CatalogConfigMapRef{Name: "cm"},
			}}, "exactly one of url, configMapKeyRef, secretKeyRef, or registryAPI"},
		{"registryAPI source is accepted",
			&model.CatalogSourceModel{From: model.CatalogSourceFrom{RegistryAPI: &model.CatalogRegistryAPI{Type: "kasm"}}}, ""},
		{"linuxserver registryAPI source is accepted",
			&model.CatalogSourceModel{From: model.CatalogSourceFrom{RegistryAPI: &model.CatalogRegistryAPI{Type: "linuxserver"}}}, ""},
		{"registryAPI with an unknown type is rejected",
			&model.CatalogSourceModel{From: model.CatalogSourceFrom{RegistryAPI: &model.CatalogRegistryAPI{Type: "harbor"}}},
			"registryAPI.type must be one of kasm, linuxserver"},
		{"registryAPI without a type is rejected, not dropped",
			&model.CatalogSourceModel{From: model.CatalogSourceFrom{RegistryAPI: &model.CatalogRegistryAPI{Channel: "1.19.0"}}},
			"registryAPI.type must be one of kasm"},
		{"registryAPI with another source is rejected",
			&model.CatalogSourceModel{From: model.CatalogSourceFrom{
				URL:         "https://example.com/catalog.yaml",
				RegistryAPI: &model.CatalogRegistryAPI{Type: "kasm"},
			}}, "exactly one of url, configMapKeyRef, secretKeyRef, or registryAPI"},
		{"auth with registryAPI is rejected",
			&model.CatalogSourceModel{
				From: model.CatalogSourceFrom{RegistryAPI: &model.CatalogRegistryAPI{Type: "kasm"}},
				Auth: &model.CatalogSourceAuth{BearerToken: &model.CatalogBearerToken{SecretRef: "catalog-token"}},
			}, "only meaningful when catalog.from.url is set"},
		{"auth without any source is rejected",
			&model.CatalogSourceModel{
				Auth: &model.CatalogSourceAuth{BearerToken: &model.CatalogBearerToken{SecretRef: "catalog-token"}},
			}, "only meaningful when catalog.from.url is set"},
		{"auth with a non-url source is rejected",
			&model.CatalogSourceModel{
				From: model.CatalogSourceFrom{ConfigMapKeyRef: &model.CatalogConfigMapRef{Name: "cm"}},
				Auth: &model.CatalogSourceAuth{BearerToken: &model.CatalogBearerToken{SecretRef: "catalog-token"}},
			}, "only meaningful when catalog.from.url is set"},
		{"secretKeyRef without key is rejected",
			&model.CatalogSourceModel{
				From: model.CatalogSourceFrom{SecretKeyRef: &model.CatalogSecretRef{Name: "manifest"}},
			}, "secretKeyRef.key is required"},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := newGovernanceFixture(t, nil, nil)
			name := fmt.Sprintf("img-%d", i)
			m, err := svc.AdminUpsertImage(context.Background(), Actor{ID: "admin"}, name, registryImageInput(tc.catalog))
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("expected success, got %v", err)
				}
				return
			}
			if m != nil || err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("expected BadRequest containing %q, got (%+v, %v)", tc.wantErr, m, err)
			}
		})
	}
}

// TestUpsertImageRejectsNonClusterProtocols pins the api-server's early
// 400 for the protocols the WorkspaceImage CRD enum does not accept.
// ssh is a KNOWN protocol (remote workspaces speak it) and the message
// must say so rather than call it unknown; an unknown name never
// reaches the CR either.
func TestUpsertImageRejectsNonClusterProtocols(t *testing.T) {
	svc := newGovernanceFixture(t, nil, nil)
	ctx := context.Background()
	for proto, want := range map[string]string{
		"ssh":    `protocol "ssh" only serves remote workspaces`,
		"telnet": `unknown protocol "telnet"`,
	} {
		in := registryImageInput(nil)
		in.Protocols = []string{"vnc", proto}
		m, err := svc.AdminUpsertImage(ctx, Actor{ID: "admin"}, "img-"+proto, in)
		if m != nil || err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("%s: expected a BadRequest containing %q, got (%+v, %v)", proto, want, m, err)
		}
		if !strings.Contains(err.Error(), "[vnc rdp kasmvnc selkies]") {
			t.Fatalf("%s: the message must list the in-cluster protocols, got %v", proto, err)
		}
	}
	for _, proto := range []string{"vnc", "rdp", "kasmvnc", "selkies"} {
		in := registryImageInput(nil)
		in.Protocols = []string{proto}
		if _, err := svc.AdminUpsertImage(ctx, Actor{ID: "admin"}, "img-ok-"+proto, in); err != nil {
			t.Fatalf("%s: in-cluster protocol must be accepted: %v", proto, err)
		}
	}
}

// TestUpsertImageCatalogRoundTrips pins the editor contract in both
// directions: the created spec.catalog is echoed back as catalogSource,
// and an update whose payload carries catalog (as the editor's rename
// guarantees) keeps spec.catalog populated — no silent wipe.
func TestUpsertImageCatalogRoundTrips(t *testing.T) {
	svc := newGovernanceFixture(t, nil, nil)
	ctx := context.Background()
	in := registryImageInput(&model.CatalogSourceModel{
		From: model.CatalogSourceFrom{URL: "https://example.com/catalog.yaml"},
		Auth: &model.CatalogSourceAuth{BearerToken: &model.CatalogBearerToken{SecretRef: "catalog-token"}},
	})

	m, err := svc.AdminUpsertImage(ctx, Actor{ID: "admin"}, "xorhub", in)
	if err != nil {
		t.Fatal(err)
	}
	if m.CatalogSource == nil || m.CatalogSource.From.URL != "https://example.com/catalog.yaml" ||
		m.CatalogSource.Auth == nil || m.CatalogSource.Auth.BearerToken == nil ||
		m.CatalogSource.Auth.BearerToken.SecretRef != "catalog-token" {
		t.Fatalf("spec.catalog must be echoed back as catalogSource, got %+v", m.CatalogSource)
	}
	// The read-only status projection stays gated by spec.catalog too.
	if m.Catalog == nil {
		t.Fatalf("catalog status stub must be present when spec.catalog is set")
	}

	// Update carrying the echoed source under the payload key: the CR
	// keeps its sync source (the full-spec kube.Update must not wipe it).
	in.Catalog = m.CatalogSource
	in.Description = "edited"
	if _, err := svc.AdminUpsertImage(ctx, Actor{ID: "admin"}, "xorhub", in); err != nil {
		t.Fatal(err)
	}
	img := &waasv1alpha2.WorkspaceImage{}
	if err := svc.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "xorhub"}, img); err != nil {
		t.Fatal(err)
	}
	if img.Spec.Description != "edited" {
		t.Fatalf("update must apply, got %+v", img.Spec)
	}
	if img.Spec.Catalog == nil || img.Spec.Catalog.From.URL != "https://example.com/catalog.yaml" ||
		img.Spec.Catalog.Auth == nil || img.Spec.Catalog.Auth.BearerToken == nil ||
		img.Spec.Catalog.Auth.BearerToken.SecretRef != "catalog-token" {
		t.Fatalf("an update carrying catalog must keep spec.catalog populated, got %+v", img.Spec.Catalog)
	}

	// A ConfigMap source round-trips the same way (key default left to
	// the reader: stored verbatim).
	cmIn := registryImageInput(&model.CatalogSourceModel{
		From: model.CatalogSourceFrom{ConfigMapKeyRef: &model.CatalogConfigMapRef{Name: "waas-catalog"}},
	})
	m, err = svc.AdminUpsertImage(ctx, Actor{ID: "admin"}, "static", cmIn)
	if err != nil {
		t.Fatal(err)
	}
	if m.CatalogSource == nil || m.CatalogSource.From.ConfigMapKeyRef == nil ||
		m.CatalogSource.From.ConfigMapKeyRef.Name != "waas-catalog" {
		t.Fatalf("configMapKeyRef source must round-trip, got %+v", m.CatalogSource)
	}

	// So does a registry API source, channel included.
	regIn := registryImageInput(&model.CatalogSourceModel{
		From: model.CatalogSourceFrom{RegistryAPI: &model.CatalogRegistryAPI{Type: "kasm", Channel: "1.19.0-rolling-weekly"}},
	})
	m, err = svc.AdminUpsertImage(ctx, Actor{ID: "admin"}, "kasm", regIn)
	if err != nil {
		t.Fatal(err)
	}
	if m.CatalogSource == nil || m.CatalogSource.From.RegistryAPI == nil ||
		*m.CatalogSource.From.RegistryAPI != *regIn.Catalog.From.RegistryAPI {
		t.Fatalf("registryAPI source must round-trip, got %+v", m.CatalogSource)
	}
}

// TestCatalogSurfacesDiscoveredEntries: the discovered entries of a
// registry-mode image (catalog_entries, written by CatalogSyncWorker)
// ride on the SAME visibility gate as the CatalogImage itself
// (policy.AllowedImages) — nested under the image, no separate list,
// no separate filter.
func TestCatalogSurfacesDiscoveredEntries(t *testing.T) {
	openPolicy := waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default"},
		Spec:       waasv1alpha2.WorkspacePolicySpec{Priority: 0},
	}
	svc := newGovernanceFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{openPolicy})
	ctx := context.Background()

	visible := &waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: "waas-images", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			DisplayName: "XorHub images", Registry: "ghcr.io/xorhub/waas-workspace-images",
			Protocols: []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC}, Enabled: true,
		},
		Status: waasv1alpha2.WorkspaceImageStatus{
			Catalog: &waasv1alpha2.ImageCatalogStatus{Source: "Fetched"},
		},
	}
	// Same catalog data on a group-restricted image the user is NOT in:
	// its discovered entries must vanish with the image itself.
	hidden := visible.DeepCopy()
	hidden.Name = "restricted-images"
	hidden.Spec.AllowedGroups = []string{"ops-only"}
	for _, img := range []*waasv1alpha2.WorkspaceImage{visible, hidden} {
		if err := svc.kube.Create(ctx, img); err != nil {
			t.Fatalf("seeding image %s: %v", img.Name, err)
		}
		entry := []repository.CatalogEntry{{
			Image: "ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def",
			OS:    "linux", App: "firefox", Icon: "firefox", SyncedAt: time.Now(),
			Profile:     "hardened",
			Recommended: json.RawMessage(`{"podSecurityContext":{"runAsUser":1000},"env":[{"name":"WAAS_AUDIO_ENABLED","protocols":["vnc"]}]}`),
			KasmVNC:     json.RawMessage(`{"version":"1.5.1","defaults":"---\ndesktop:\n  allow_resize: true\n"}`),
		}}
		if err := svc.catalog.ReplaceEntries(ctx, img.Name, entry); err != nil {
			t.Fatalf("seeding catalog entries of %s: %v", img.Name, err)
		}
	}

	catalog, err := svc.Catalog(ctx, Actor{ID: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog) != 1 || catalog[0].Name != "waas-images" {
		t.Fatalf("expected only the unrestricted image, got %+v", catalog)
	}
	got := catalog[0].Discovered
	if len(got) != 1 || got[0].Icon != "firefox" || got[0].OS != "linux" {
		t.Fatalf("discovered entries not surfaced verbatim: %+v", got)
	}
	if got[0].Profile != "hardened" || got[0].Recommended == nil ||
		got[0].Recommended.PodSecurityContext == nil || got[0].Recommended.PodSecurityContext.RunAsUser == nil || *got[0].Recommended.PodSecurityContext.RunAsUser != 1000 {
		t.Fatalf("profile/recommended not surfaced: %+v", got[0])
	}
	// The KasmVNC defaults only serve the admin template editor: the
	// admin listing carries them, the end-user catalog is stripped.
	if got[0].KasmVNC != nil {
		t.Fatalf("end-user catalog must not carry the kasmvnc defaults: %+v", got[0].KasmVNC)
	}
	admin, err := svc.AdminListImages(ctx)
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(admin, func(m model.CatalogImage) bool { return m.Name == "waas-images" })
	if i < 0 || len(admin[i].Discovered) != 1 {
		t.Fatalf("admin listing lost the image or its entries: %+v", admin)
	}
	if k := admin[i].Discovered[0].KasmVNC; k == nil || k.Version != "1.5.1" || k.Defaults != "---\ndesktop:\n  allow_resize: true\n" {
		t.Fatalf("kasmvnc not surfaced on the admin listing: %+v", k)
	}
	// Per-image protocols derive from the hint tags (vnc here), not the
	// parent entry's list (kasmvnc) — the single-app-image fix.
	if !slices.Equal(got[0].Protocols, []string{"vnc"}) {
		t.Fatalf("per-image protocols must derive from env-hint tags, got %v", got[0].Protocols)
	}
}

// TestCatalogProjectsVersionMetadata: the per-version rows surface
// their display metadata, and Compatible is the catalog's `waas` range
// evaluated against the platform version — nil (unknown) whenever
// either side is missing or unparseable, never an error.
func TestCatalogProjectsVersionMetadata(t *testing.T) {
	entries := []repository.CatalogEntry{
		{Image: "a-compatible", WaasRange: ">=0.8 <1.0", Channel: "stable", ReleasedAt: "2026-12-01", DefaultImage: "a-compatible"},
		{Image: "b-incompatible", WaasRange: ">=1.0", Channel: "edge", DefaultImage: "a-compatible"},
		{Image: "c-invalid-range", WaasRange: "whenever", DefaultImage: "a-compatible"},
		{Image: "d-empty-range", Deprecated: true, DefaultImage: "a-compatible"},
		{Image: "e-no-versions"},
	}
	project := func(t *testing.T, platform string) []model.DiscoveredImage {
		t.Helper()
		svc := newGovernanceFixture(t, nil, nil).WithWaaSVersion(platform)
		ctx := context.Background()
		img := &waasv1alpha2.WorkspaceImage{
			ObjectMeta: metav1.ObjectMeta{Name: "waas-images", Namespace: testNS},
			Spec: waasv1alpha2.WorkspaceImageSpec{
				DisplayName: "XorHub images", Registry: "ghcr.io/xorhub/waas-workspace-images",
				Protocols: []waasv1alpha2.Protocol{waasv1alpha2.ProtocolVNC}, Enabled: true,
			},
		}
		if err := svc.kube.Create(ctx, img); err != nil {
			t.Fatalf("seeding image: %v", err)
		}
		for i := range entries {
			entries[i].SyncedAt = time.Now()
		}
		if err := svc.catalog.ReplaceEntries(ctx, img.Name, entries); err != nil {
			t.Fatalf("seeding catalog entries: %v", err)
		}
		admin, err := svc.AdminListImages(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(admin) != 1 || len(admin[0].Discovered) != len(entries) {
			t.Fatalf("admin listing lost the image or its entries: %+v", admin)
		}
		return admin[0].Discovered
	}
	compat := func(d model.DiscoveredImage) string {
		if d.Compatible == nil {
			return "unknown"
		}
		return fmt.Sprint(*d.Compatible)
	}

	t.Run("platform version known", func(t *testing.T) {
		got := project(t, "0.9.0")
		a, b, c, d, e := got[0], got[1], got[2], got[3], got[4]
		if a.Waas != ">=0.8 <1.0" || a.Compatible == nil || !*a.Compatible {
			t.Errorf("compatible entry: waas=%q compatible=%s", a.Waas, compat(a))
		}
		if a.Channel != "stable" || a.ReleasedAt != "2026-12-01" || a.DefaultImage != a.Image || a.Deprecated {
			t.Errorf("version metadata not surfaced: %+v", a)
		}
		if b.Waas != ">=1.0" || b.Compatible == nil || *b.Compatible || b.Channel != "edge" || b.DefaultImage != "a-compatible" {
			t.Errorf("incompatible entry: %+v compatible=%s", b, compat(b))
		}
		// The raw range still rides along so the UI can show it.
		if c.Waas != "whenever" || c.Compatible != nil {
			t.Errorf("invalid range must be unknown: waas=%q compatible=%s", c.Waas, compat(c))
		}
		if d.Waas != "" || d.Compatible != nil || !d.Deprecated {
			t.Errorf("empty range must be unknown, deprecated carried: %+v compatible=%s", d, compat(d))
		}
		if e.DefaultImage != "" || e.Channel != "" || e.Compatible != nil || e.Deprecated {
			t.Errorf("entry without versions must carry no version metadata: %+v", e)
		}
	})

	t.Run("platform version empty", func(t *testing.T) {
		for _, d := range project(t, "") {
			if d.Compatible != nil {
				t.Errorf("%s: compatible=%s, want unknown without a platform version", d.Image, compat(d))
			}
		}
	})
}

// TestDeriveProtocols: a discovered image's protocol surface is the
// canonical-order (shared registry order) union of its env hints' protocol
// tags. No tagged hints (nil recommendation, hint-less recommendation,
// or only unscoped hints) derives to EMPTY here — the server never
// invents the parent list; the frontend applies the entry-level
// fallback. kasmvnc never derives (entry-level only, by nature) — that
// fallback is how a kasmvnc image reaches the prefill.
func TestDeriveProtocols(t *testing.T) {
	rec := func(protos ...[]string) *model.DeploymentRecommendation {
		r := &model.DeploymentRecommendation{}
		for _, p := range protos {
			r.Env = append(r.Env, model.RecommendedEnvVar{Name: "E", Protocols: p})
		}
		return r
	}
	cases := []struct {
		name string
		rec  *model.DeploymentRecommendation
		want []string
	}{
		{"nil recommendation derives empty", nil, nil},
		{"hint-less recommendation derives empty", rec(), nil},
		{"unscoped-only hints derive empty", rec(nil), nil},
		{"vnc-only hints (hermes-agent shape)", rec([]string{"vnc"}), []string{"vnc"}},
		{"vnc + rdp across two hints", rec([]string{"vnc"}, []string{"rdp"}), []string{"vnc", "rdp"}},
		{"vnc + rdp on one multi-tagged hint", rec([]string{"vnc", "rdp"}), []string{"vnc", "rdp"}},
		{"duplicate tags dedupe, order canonical", rec([]string{"rdp", "vnc"}, []string{"rdp", "vnc"}), []string{"vnc", "rdp"}},
		{"kasmvnc tags never derive", rec([]string{"kasmvnc"}), nil},
		{"kasmvnc dropped from a mixed hint", rec([]string{"vnc", "kasmvnc"}), []string{"vnc"}},
		{"ssh tags never derive (remote-only protocol)", rec([]string{"ssh"}), nil},
		{"ssh dropped from a mixed hint (sshd baked into a desktop image)", rec([]string{"vnc", "ssh"}), []string{"vnc"}},
		{"unknown tags kept deterministically last", rec([]string{"zz", "vnc", "aa"}), []string{"vnc", "aa", "zz"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := deriveProtocols(tc.rec); !slices.Equal(got, tc.want) {
				t.Fatalf("deriveProtocols() = %v, want %v", got, tc.want)
			}
		})
	}
}

// A group no account can be given is not offered for one.
func TestKnownGroupsLeaveOutNamesContainingAComma(t *testing.T) {
	gov := newGovernanceFixture(t,
		[]model.User{{ID: "u1", Username: "u1", Groups: []string{"devs"}}},
		[]waasv1alpha2.WorkspacePolicy{pol("p", 1, 1, group("ops"), group("CN=ops,OU=teams"))})
	got, err := gov.AdminKnownGroups(context.Background())
	if err != nil || !slices.Equal(got, []string{"devs", "ops"}) {
		t.Fatalf("known groups: %v (%v)", got, err)
	}
}
