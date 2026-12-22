package policy

import (
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/kasmvncsidecar"
)

func qty(s string) *resource.Quantity { q := resource.MustParse(s); return &q }

func pol(name string, prio int32, subjects ...waasv1alpha2.PolicySubject) waasv1alpha2.WorkspacePolicy {
	return waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: name},
		Spec:       waasv1alpha2.WorkspacePolicySpec{Priority: prio, Subjects: subjects},
	}
}

func group(name string) waasv1alpha2.PolicySubject {
	return waasv1alpha2.PolicySubject{Kind: waasv1alpha2.SubjectGroup, Name: name}
}

func user(name string) waasv1alpha2.PolicySubject {
	return waasv1alpha2.PolicySubject{Kind: waasv1alpha2.SubjectUser, Name: name}
}

func img(name, ref string, enabled bool, groups ...string) waasv1alpha2.WorkspaceImage {
	return waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: name},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			DisplayName:   name,
			Image:         ref,
			Protocols:     []waasv1alpha2.Protocol{waasv1alpha2.ProtocolVNC},
			Enabled:       enabled,
			AllowedGroups: groups,
		},
	}
}

func TestResolvePriorityWins(t *testing.T) {
	id := Identity{Owner: "u1", Username: "alice", Groups: []string{"nymphe:dev"}}
	policies := []waasv1alpha2.WorkspacePolicy{
		pol("default", 0),
		pol("power-user", 100, group("nymphe:dev")),
		pol("alice-exception", 1000, user("alice")),
	}
	got, warns, deny := Resolve(policies, id)
	if deny != nil {
		t.Fatalf("unexpected denial: %v", deny)
	}
	if got.Name != "alice-exception" {
		t.Fatalf("want alice-exception, got %s", got.Name)
	}
	if len(warns) != 0 {
		t.Fatalf("unexpected warnings: %v", warns)
	}
}

func TestResolveTieBreaksLexicographicWithWarning(t *testing.T) {
	id := Identity{Owner: "u1", Groups: []string{"a", "b"}}
	policies := []waasv1alpha2.WorkspacePolicy{
		pol("zeta", 100, group("a")),
		pol("alpha", 100, group("b")),
	}
	got, warns, deny := Resolve(policies, id)
	if deny != nil {
		t.Fatalf("unexpected denial: %v", deny)
	}
	if got.Name != "alpha" {
		t.Fatalf("tie-break should pick alpha, got %s", got.Name)
	}
	if len(warns) != 1 || !strings.Contains(warns[0], "distinct priorities") {
		t.Fatalf("expected ambiguity warning, got %v", warns)
	}
}

func TestResolveFailsClosed(t *testing.T) {
	id := Identity{Owner: "u1", Groups: []string{"nobody"}}
	policies := []waasv1alpha2.WorkspacePolicy{pol("dev-only", 100, group("nymphe:dev"))}
	_, _, deny := Resolve(policies, id)
	if deny == nil || deny.Reason != ReasonNoPolicy {
		t.Fatalf("expected NoPolicyMatches denial, got %v", deny)
	}
}

func TestResolveUserMatchesOwnerUUIDOrUsername(t *testing.T) {
	policies := []waasv1alpha2.WorkspacePolicy{pol("p", 10, user("uuid-42"))}
	if _, _, deny := Resolve(policies, Identity{Owner: "uuid-42"}); deny != nil {
		t.Fatalf("owner UUID should match: %v", deny)
	}
	policies = []waasv1alpha2.WorkspacePolicy{pol("p", 10, user("alice"))}
	if _, _, deny := Resolve(policies, Identity{Owner: "uuid-42", Username: "alice"}); deny != nil {
		t.Fatalf("username should match: %v", deny)
	}
}

func TestImageGates(t *testing.T) {
	id := Identity{Owner: "u1", Groups: []string{"staff"}}
	p := pol("p", 0)
	p.Spec.Images = []string{"firefox"}

	cases := []struct {
		name   string
		image  waasv1alpha2.WorkspaceImage
		reason Reason
	}{
		{"disabled", img("firefox", "r/ff:1", false), ReasonImageDisabled},
		{"wrong group", img("firefox", "r/ff:1", true, "nymphe:dev"), ReasonImageNotAllowed},
		{"outside policy subset", img("devtools", "r/dt:1", true), ReasonImageNotAllowed},
	}
	for _, tc := range cases {
		deny := ImageAllowed(&tc.image, &p, id)
		if deny == nil || deny.Reason != tc.reason {
			t.Errorf("%s: want %s, got %v", tc.name, tc.reason, deny)
		}
	}

	ok := img("firefox", "r/ff:1", true, "staff")
	if deny := ImageAllowed(&ok, &p, id); deny != nil {
		t.Fatalf("expected allowed, got %v", deny)
	}
}

func TestAllowedImagesFiltersCatalog(t *testing.T) {
	id := Identity{Owner: "u1", Groups: []string{"staff"}}
	p := pol("p", 0) // no image subset = whole catalog
	catalog := []waasv1alpha2.WorkspaceImage{
		img("a", "r/a:1", true),
		img("b", "r/b:1", false),
		img("c", "r/c:1", true, "other-group"),
	}
	got := AllowedImages(catalog, &p, id)
	if len(got) != 1 || got[0].Name != "a" {
		t.Fatalf("want [a], got %v", got)
	}
}

func TestLoadOfPrecedence(t *testing.T) {
	tpl := &waasv1alpha2.WorkspaceTemplate{
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Resources: corev1.ResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("500m"), corev1.ResourceMemory: resource.MustParse("1Gi")},
				Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("2"), corev1.ResourceMemory: resource.MustParse("4Gi")},
			},
		},
	}
	tpl.Spec.EnsureHomeClaimTemplate().Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("20Gi")}
	ws := &waasv1alpha2.Workspace{}

	load, ok := LoadOf(ws, tpl, nil)
	if !ok {
		t.Fatal("compute should be known from template limits")
	}
	if load.CPU.String() != "2" || load.Memory.String() != "4Gi" || load.Storage.String() != "20Gi" {
		t.Fatalf("limits should win: %+v", load)
	}

	// No template sizing at all: image default steps in.
	empty := &waasv1alpha2.WorkspaceTemplate{}
	image := img("x", "r/x:1", true)
	image.Spec.Resources = &waasv1alpha2.ImageResources{
		Default: &waasv1alpha2.ComputeSize{CPU: qty("1"), Memory: qty("2Gi")},
	}
	load, ok = LoadOf(ws, empty, &image)
	if !ok || load.CPU.String() != "1" || load.Storage.String() != waasv1alpha2.DefaultHomeSize {
		t.Fatalf("image default + default home expected: ok=%v %+v", ok, load)
	}

	// Nothing anywhere: compute unknown.
	if _, ok = LoadOf(ws, empty, nil); ok {
		t.Fatal("compute should be unknown")
	}
}

// A kasmvnc template's load must include the kasmvnc-sidecar's own
// footprint, not just the desktop container — otherwise the aggregate
// caps and the portal's "used" numbers undercount what the namespace
// ResourceQuota (derived from the same aggregate) actually sums across
// every container, letting the admission pre-check pass a workspace the
// cluster then rejects.
func TestLoadOfCountsKasmVNCSidecar(t *testing.T) {
	kasmTpl := &waasv1alpha2.WorkspaceTemplate{
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
			Resources: corev1.ResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("500m"), corev1.ResourceMemory: resource.MustParse("1Gi")},
			},
		},
	}
	ws := &waasv1alpha2.Workspace{}

	load, ok := LoadOf(ws, kasmTpl, nil)
	if !ok {
		t.Fatal("compute should be known from template requests")
	}
	wantCPU := resource.MustParse("500m")
	wantCPU.Add(resource.MustParse(kasmvncsidecar.SidecarCPULimit))
	wantMem := resource.MustParse("1Gi")
	wantMem.Add(resource.MustParse(kasmvncsidecar.SidecarMemoryLimit))
	if load.CPU.Cmp(wantCPU) != 0 {
		t.Fatalf("expected the desktop's cpu plus the sidecar's %s limit, got %s", kasmvncsidecar.SidecarCPULimit, &load.CPU)
	}
	if load.Memory.Cmp(wantMem) != 0 {
		t.Fatalf("expected the desktop's memory plus the sidecar's %s limit, got %s", kasmvncsidecar.SidecarMemoryLimit, &load.Memory)
	}

	// A non-kasmvnc template (e.g. guacd/vnc) never gets the sidecar.
	vncTpl := &waasv1alpha2.WorkspaceTemplate{
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Resources: corev1.ResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("500m"), corev1.ResourceMemory: resource.MustParse("1Gi")},
			},
		},
	}
	load, ok = LoadOf(ws, vncTpl, nil)
	if !ok || load.CPU.String() != "500m" || load.Memory.String() != "1Gi" {
		t.Fatalf("non-kasmvnc template must not carry the sidecar's footprint, got %+v", load)
	}
}

// Image min/max and perWorkspace size the desktop container (the portal
// slider's range); only the aggregate counts the sidecar on top.
func TestCheckLimitsKasmVNCBoundsDesktopOnly(t *testing.T) {
	image := img("x", "r/x:1", true)
	image.Spec.Resources = &waasv1alpha2.ImageResources{
		Min: &waasv1alpha2.ComputeSize{CPU: qty("250m"), Memory: qty("512Mi")},
		Max: &waasv1alpha2.ComputeSize{CPU: qty("2"), Memory: qty("4Gi")},
	}
	p := pol("quota", 0)
	p.Spec.Limits = waasv1alpha2.PolicyLimits{
		PerWorkspace: &waasv1alpha2.PerWorkspaceCaps{CPU: qty("2"), Memory: qty("4Gi")},
		Aggregate:    &waasv1alpha2.AggregateCaps{CPU: qty("2")},
	}
	kasmLoad := func(cpu, mem string) Load {
		tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
			Resources: corev1.ResourceRequirements{
				Limits: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse(cpu), corev1.ResourceMemory: resource.MustParse(mem)},
			},
		}}
		l, _ := LoadOf(&waasv1alpha2.Workspace{}, tpl, &image)
		return l
	}

	// Exactly at image.max / perWorkspace: allowed per-workspace, but the
	// pod total (2 + sidecar) trips the 2-cpu aggregate.
	atMax := kasmLoad("2", "4Gi")
	if d := CheckLimits(atMax, true, &image, &p, nil); d == nil || d.Reason != ReasonQuotaExceeded {
		t.Fatalf("aggregate must count the sidecar, got %v", d)
	}
	p.Spec.Limits.Aggregate = nil
	if d := CheckLimits(atMax, true, &image, &p, nil); d != nil {
		t.Fatalf("desktop at image.max/perWorkspace must pass: %v", d)
	}
	// The sidecar must not lift an undersized desktop over image.min.
	if d := CheckLimits(kasmLoad("200m", "1Gi"), true, &image, &p, nil); d == nil || d.Reason != ReasonResourcesInvalid {
		t.Fatalf("desktop below image.min must be denied, got %v", d)
	}
}

func TestCheckLimits(t *testing.T) {
	image := img("x", "r/x:1", true)
	image.Spec.Resources = &waasv1alpha2.ImageResources{
		Min: &waasv1alpha2.ComputeSize{Memory: qty("512Mi")},
		Max: &waasv1alpha2.ComputeSize{CPU: qty("2")},
	}
	p := pol("quota", 0)
	two := int32(2)
	p.Spec.Limits = waasv1alpha2.PolicyLimits{
		MaxWorkspaces: &two,
		PerWorkspace:  &waasv1alpha2.PerWorkspaceCaps{Memory: qty("4Gi"), Home: qty("20Gi")},
		Aggregate:     &waasv1alpha2.AggregateCaps{CPU: qty("3"), Storage: qty("30Gi")},
	}

	base := Load{CPU: resource.MustParse("1"), Memory: resource.MustParse("1Gi"), Storage: resource.MustParse("10Gi")}

	if d := CheckLimits(base, true, &image, &p, nil); d != nil {
		t.Fatalf("baseline should pass: %v", d)
	}

	cases := []struct {
		name   string
		load   Load
		known  bool
		others []Load
		reason Reason
	}{
		{"count quota", base, true, []Load{base, base}, ReasonQuotaExceeded},
		{"unknown compute with caps", base, false, nil, ReasonResourcesInvalid},
		{"below image min", Load{CPU: resource.MustParse("1"), Memory: resource.MustParse("128Mi"), Storage: resource.MustParse("1Gi")}, true, nil, ReasonResourcesInvalid},
		{"above image max cpu", Load{CPU: resource.MustParse("4"), Memory: resource.MustParse("1Gi"), Storage: resource.MustParse("1Gi")}, true, nil, ReasonResourcesInvalid},
		{"home too big", Load{CPU: resource.MustParse("1"), Memory: resource.MustParse("1Gi"), Storage: resource.MustParse("50Gi")}, true, nil, ReasonResourcesInvalid},
		{"aggregate cpu", Load{CPU: resource.MustParse("2"), Memory: resource.MustParse("1Gi"), Storage: resource.MustParse("1Gi")}, true, []Load{{CPU: resource.MustParse("2"), Memory: resource.MustParse("1Gi"), Storage: resource.MustParse("1Gi")}}, ReasonQuotaExceeded},
		{"aggregate storage", base, true, []Load{{CPU: resource.MustParse("1"), Memory: resource.MustParse("1Gi"), Storage: resource.MustParse("25Gi")}}, ReasonQuotaExceeded},
	}
	for _, tc := range cases {
		d := CheckLimits(tc.load, tc.known, &image, &p, tc.others)
		if d == nil || d.Reason != tc.reason {
			t.Errorf("%s: want %s, got %v", tc.name, tc.reason, d)
		}
	}

	// Paused workspaces release compute but keep storage.
	pausedOther := Load{CPU: resource.MustParse("2"), Memory: resource.MustParse("1Gi"), Storage: resource.MustParse("10Gi"), Paused: true}
	if d := CheckLimits(base, true, &image, &p, []Load{pausedOther}); d != nil {
		t.Fatalf("paused compute must not count toward cpu aggregate: %v", d)
	}
}

func TestCheckLimitsMaxRunning(t *testing.T) {
	image := img("x", "r/x:1", true)
	one, five := int32(1), int32(5)
	p := pol("running", 0)
	p.Spec.Limits = waasv1alpha2.PolicyLimits{
		MaxWorkspaces:        &five,
		MaxRunningWorkspaces: &one,
	}

	base := Load{CPU: resource.MustParse("1"), Memory: resource.MustParse("1Gi"), Storage: resource.MustParse("10Gi")}
	pausedLoad := base
	pausedLoad.Paused = true
	pausedOther := base
	pausedOther.Paused = true
	detachedOther := base
	detachedOther.Detached = true

	cases := []struct {
		name   string
		load   Load
		others []Load
		deny   bool
	}{
		{"below limit", base, nil, false},
		{"limit reached by running other", base, []Load{base}, true},
		{"paused other frees the slot", base, []Load{pausedOther}, false},
		{"detached volume does not count", base, []Load{detachedOther}, false},
		{"paused load exempt at limit", pausedLoad, []Load{base}, false},
	}
	for _, tc := range cases {
		d := CheckLimits(tc.load, true, &image, &p, tc.others)
		if tc.deny {
			if d == nil || d.Reason != ReasonQuotaExceeded || !strings.Contains(d.Message, "running workspace quota") {
				t.Errorf("%s: want running quota denial, got %v", tc.name, d)
			}
		} else if d != nil {
			t.Errorf("%s: want admit, got %v", tc.name, d)
		}
	}
}

func TestCheckProtocol(t *testing.T) {
	image := img("x", "r/x:1", true) // vnc only
	rdpTpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "win"},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSWindows,
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "rdp", Port: 3389}}},
	}
	if d := CheckProtocol(rdpTpl, &image); d == nil || d.Reason != ReasonProtocolMismatch {
		t.Fatalf("want protocol mismatch, got %v", d)
	}
	vncTpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSLinux,
		Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}}}}
	if d := CheckProtocol(vncTpl, &image); d != nil {
		t.Fatalf("vnc should pass: %v", d)
	}
	multiTpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "multi"},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			OS: waasv1alpha2.OSLinux,
			Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: "vnc", Port: 5901},
				{Name: "rdp", Port: 3389},
			},
		},
	}
	if d := CheckProtocol(multiTpl, &image); d == nil || d.Reason != ReasonProtocolMismatch {
		t.Fatalf("every declared protocol must be served by the image, got %v", d)
	}
}

func TestCheckOverrides(t *testing.T) {
	tpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce"},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			OS: waasv1alpha2.OSLinux,
			Overrides: &waasv1alpha2.TemplateOverrides{
				AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldEnv},
				Owner:         "alice",
			},
		},
	}
	envOnly := &waasv1alpha2.WorkspaceOverrides{Env: []corev1.EnvVar{{Name: "FOO", Value: "1"}}}
	withVolumes := &waasv1alpha2.WorkspaceOverrides{Volumes: []corev1.Volume{{Name: "scratch"}}}

	ws := func(ov *waasv1alpha2.WorkspaceOverrides, anns map[string]string) *waasv1alpha2.Workspace {
		return &waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "w", Annotations: anns},
			Spec:       waasv1alpha2.WorkspaceSpec{Overrides: ov},
		}
	}
	bob := Identity{Owner: "u1", Username: "bob"}

	if d := CheckOverrides(ws(nil, nil), tpl, nil, bob, ""); d != nil {
		t.Fatalf("no overrides must always pass: %v", d)
	}
	if d := CheckOverrides(ws(envOnly, nil), tpl, nil, bob, ""); d != nil {
		t.Fatalf("allowed field must pass: %v", d)
	}
	if d := CheckOverrides(ws(withVolumes, nil), tpl, nil, bob, ""); d == nil || d.Reason != ReasonOverrideNotAllowed {
		t.Fatalf("volumes are not allowed for bob, got %v", d)
	}
	if d := CheckOverrides(ws(withVolumes, nil), tpl, nil, Identity{Owner: "u2", Username: "alice"}, ""); d != nil {
		t.Fatalf("template owner may override anything the template locks: %v", d)
	}
	adminAnn := map[string]string{waasv1alpha2.AnnotationRole: "admin"}
	if d := CheckOverrides(ws(withVolumes, adminAnn), tpl, nil, bob, ""); d != nil {
		t.Fatalf("platform admin may override anything: %v", d)
	}
	badProto := &waasv1alpha2.WorkspaceOverrides{Protocol: "rdp"}
	tpl.Spec.Overrides.AllowedFields = append(tpl.Spec.Overrides.AllowedFields, waasv1alpha2.FieldProtocol)
	if d := CheckOverrides(ws(badProto, nil), tpl, nil, bob, ""); d == nil || d.Reason != ReasonProtocolMismatch {
		t.Fatalf("undeclared protocol must be rejected, got %v", d)
	}
}

// TestCheckOverridesPolicyRestriction covers the policy-level allow-list:
// the effective rights are the intersection of template and policy lists,
// the template owner stays subject to the policy, admins bypass both.
func TestCheckOverridesPolicyRestriction(t *testing.T) {
	tpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce"},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			OS: waasv1alpha2.OSLinux,
			Overrides: &waasv1alpha2.TemplateOverrides{
				AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldEnv, waasv1alpha2.FieldResources},
				Owner:         "alice",
			},
		},
	}
	envOnly := &waasv1alpha2.WorkspaceOverrides{Env: []corev1.EnvVar{{Name: "FOO", Value: "1"}}}
	ws := func(ov *waasv1alpha2.WorkspaceOverrides, anns map[string]string) *waasv1alpha2.Workspace {
		return &waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "w", Annotations: anns},
			Spec:       waasv1alpha2.WorkspaceSpec{Overrides: ov},
		}
	}
	bob := Identity{Owner: "u1", Username: "bob"}
	polWith := func(fields ...waasv1alpha2.OverridableField) *waasv1alpha2.WorkspacePolicy {
		return &waasv1alpha2.WorkspacePolicy{
			ObjectMeta: metav1.ObjectMeta{Name: "restricted"},
			Spec: waasv1alpha2.WorkspacePolicySpec{
				Overrides: &waasv1alpha2.PolicyOverrides{AllowedFields: fields},
			},
		}
	}

	// nil policy block = template list alone.
	noBlock := &waasv1alpha2.WorkspacePolicy{ObjectMeta: metav1.ObjectMeta{Name: "open"}}
	if d := CheckOverrides(ws(envOnly, nil), tpl, noBlock, bob, ""); d != nil {
		t.Fatalf("policy without overrides block must not restrict: %v", d)
	}
	// Field in both lists: allowed.
	if d := CheckOverrides(ws(envOnly, nil), tpl, polWith(waasv1alpha2.FieldEnv), bob, ""); d != nil {
		t.Fatalf("field in both lists must pass: %v", d)
	}
	// Template allows env, policy does not: denied.
	if d := CheckOverrides(ws(envOnly, nil), tpl, polWith(waasv1alpha2.FieldResources), bob, ""); d == nil || d.Reason != ReasonOverrideNotAllowed {
		t.Fatalf("policy restriction must deny env, got %v", d)
	}
	// Empty (non-nil) list = policy forbids every override.
	if d := CheckOverrides(ws(envOnly, nil), tpl, polWith(), bob, ""); d == nil || d.Reason != ReasonOverrideNotAllowed {
		t.Fatalf("empty policy list must deny all overrides, got %v", d)
	}
	// Template owner bypasses the template list but not the policy list.
	alice := Identity{Owner: "u2", Username: "alice"}
	volumes := &waasv1alpha2.WorkspaceOverrides{Volumes: []corev1.Volume{{Name: "scratch"}}}
	if d := CheckOverrides(ws(volumes, nil), tpl, polWith(waasv1alpha2.FieldVolumes), alice, ""); d != nil {
		t.Fatalf("owner + policy-allowed field must pass: %v", d)
	}
	if d := CheckOverrides(ws(volumes, nil), tpl, polWith(waasv1alpha2.FieldEnv), alice, ""); d == nil || d.Reason != ReasonOverrideNotAllowed {
		t.Fatalf("owner must stay subject to the policy list, got %v", d)
	}
	// Admin bypasses both.
	adminAnn := map[string]string{waasv1alpha2.AnnotationRole: "admin"}
	if d := CheckOverrides(ws(volumes, adminAnn), tpl, polWith(), bob, ""); d != nil {
		t.Fatalf("admin must bypass the policy list: %v", d)
	}
}
