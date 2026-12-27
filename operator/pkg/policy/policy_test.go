package policy

import (
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/waasagent"
)

func qty(s string) *resource.Quantity { q := resource.MustParse(s); return &q }

// limits is a container's resources with both limits set.
func limits(cpu, mem string) corev1.ResourceRequirements {
	return corev1.ResourceRequirements{Limits: corev1.ResourceList{
		corev1.ResourceCPU: resource.MustParse(cpu), corev1.ResourceMemory: resource.MustParse(mem),
	}}
}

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

func TestTemplateAllowed(t *testing.T) {
	tpl := func(groups ...string) *waasv1alpha2.WorkspaceTemplate {
		return &waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "xfce"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{AllowedGroups: groups},
		}
	}
	p := pol("p", 0)
	cases := []struct {
		name       string
		imgGroups  []string
		tplGroups  []string
		userGroups []string
		allowed    bool
	}{
		{"empty + empty", nil, nil, nil, true},
		{"template empty, user in image group", []string{"dev"}, nil, []string{"dev"}, true},
		{"single match", nil, []string{"team-a"}, []string{"team-a"}, true},
		{"no match", nil, []string{"team-a"}, []string{"team-b"}, false},
		{"no groups at all", nil, []string{"team-a"}, nil, false},
		{"case-sensitive", nil, []string{"team-a"}, []string{"Team-A"}, false},
		{"OR within the template list", nil, []string{"team-a", "team-b"}, []string{"team-b"}, true},
		{"AND: both pass", []string{"dev", "ops"}, []string{"team-a"}, []string{"ops", "team-a"}, true},
		{"AND: template fails", []string{"dev", "ops"}, []string{"team-a"}, []string{"dev"}, false},
		{"AND: image fails", []string{"dev", "ops"}, []string{"team-a"}, []string{"team-a"}, false},
	}
	for _, tc := range cases {
		id := Identity{Owner: "u1", Username: "alice", Groups: tc.userGroups}
		image := img("firefox", "r/ff:1", true, tc.imgGroups...)
		// Callers run ImageAllowed then TemplateAllowed; both must pass.
		deny := ImageAllowed(&image, &p, id)
		if deny == nil {
			deny = TemplateAllowed(tpl(tc.tplGroups...), id)
		}
		if (deny == nil) != tc.allowed {
			t.Errorf("%s: allowed=%v, got %v", tc.name, tc.allowed, deny)
		}
		if deny != nil && deny.Reason != ReasonImageNotAllowed {
			t.Errorf("%s: reason %s", tc.name, deny.Reason)
		}
	}
	if d := TemplateAllowed(tpl("a", "b"), Identity{Username: "alice", Groups: []string{"z"}}); d == nil ||
		!strings.Contains(d.Message, `template "xfce" is restricted to groups [a, b]; user "alice" is in [z]`) {
		t.Errorf("unexpected message: %v", d)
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

// A kasmvnc template's load must include the waas-agent's own
// footprint, not just the desktop container — otherwise the aggregate
// caps and the portal's "used" numbers undercount what the namespace
// ResourceQuota (derived from the same aggregate) actually sums across
// every container, letting the admission pre-check pass a workspace the
// cluster then rejects.
func TestLoadOfCountsAgent(t *testing.T) {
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
	wantCPU.Add(resource.MustParse(waasagent.CPULimit))
	wantMem := resource.MustParse("1Gi")
	wantMem.Add(resource.MustParse(waasagent.MemoryLimit))
	if load.CPU.Cmp(wantCPU) != 0 {
		t.Fatalf("expected the desktop's cpu plus the sidecar's %s limit, got %s", waasagent.CPULimit, &load.CPU)
	}
	if load.Memory.Cmp(wantMem) != 0 {
		t.Fatalf("expected the desktop's memory plus the sidecar's %s limit, got %s", waasagent.MemoryLimit, &load.Memory)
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

// Template sidecars and init containers weigh in the pod total the way
// Kubernetes sizes a pod, and never in the desktop sizing.
func TestLoadOfCountsTemplateContainers(t *testing.T) {
	always := corev1.ContainerRestartPolicyAlways
	tpl := func(sidecars, inits []corev1.Container) *waasv1alpha2.WorkspaceTemplate {
		return &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
			Resources: limits("1", "1Gi"),
			Workload:  &waasv1alpha2.WorkspaceWorkload{Sidecars: sidecars, InitContainers: inits},
		}}
	}
	// The waas-agent (500m / 128Mi) is part of every case's sum.
	cases := []struct {
		name             string
		sidecars, inits  []corev1.Container
		cpu, mem         string
		sideCPU, sideMem string
		unbounded        string
	}{
		{name: "sidecars are summed",
			sidecars: []corev1.Container{{Name: "a", Resources: limits("250m", "64Mi")}, {Name: "b", Resources: limits("250m", "64Mi")}},
			cpu:      "2", mem: "1280Mi", sideCPU: "1", sideMem: "256Mi"},
		{name: "a small init container is free",
			inits: []corev1.Container{{Name: "i", Resources: limits("1", "512Mi")}},
			cpu:   "1500m", mem: "1152Mi", sideCPU: "500m", sideMem: "128Mi"},
		{name: "the largest init container wins over the running sum, per resource",
			inits: []corev1.Container{{Name: "i", Resources: limits("4", "512Mi")}, {Name: "j", Resources: limits("2", "256Mi")}},
			cpu:   "4", mem: "1152Mi", sideCPU: "3", sideMem: "128Mi"},
		{name: "a restartable init container runs along",
			inits: []corev1.Container{{Name: "i", RestartPolicy: &always, Resources: limits("500m", "128Mi")}},
			cpu:   "2", mem: "1280Mi", sideCPU: "1", sideMem: "256Mi"},
		{name: "a container without both limits is named",
			sidecars: []corev1.Container{{Name: "a", Resources: limits("250m", "64Mi")}},
			inits: []corev1.Container{{Name: "nolimit", Resources: corev1.ResourceRequirements{
				Limits: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("100m")}}}},
			cpu: "1750m", mem: "1216Mi", sideCPU: "750m", sideMem: "192Mi", unbounded: "nolimit"},
	}
	for _, tc := range cases {
		load, ok := LoadOf(&waasv1alpha2.Workspace{}, tpl(tc.sidecars, tc.inits), nil)
		if !ok {
			t.Fatalf("%s: compute must be known", tc.name)
		}
		for what, pair := range map[string][2]resource.Quantity{
			"cpu": {load.CPU, resource.MustParse(tc.cpu)}, "memory": {load.Memory, resource.MustParse(tc.mem)},
			"sidecar cpu": {load.SidecarCPU, resource.MustParse(tc.sideCPU)}, "sidecar memory": {load.SidecarMemory, resource.MustParse(tc.sideMem)},
		} {
			if pair[0].Cmp(pair[1]) != 0 {
				t.Errorf("%s: %s = %s, want %s", tc.name, what, &pair[0], &pair[1])
			}
		}
		if load.UnboundedContainer != tc.unbounded {
			t.Errorf("%s: unbounded container = %q, want %q", tc.name, load.UnboundedContainer, tc.unbounded)
		}
	}
}

func TestCheckLimitsTemplateContainers(t *testing.T) {
	image := img("x", "r/x:1", true)
	image.Spec.Resources = &waasv1alpha2.ImageResources{Max: &waasv1alpha2.ComputeSize{CPU: qty("2"), Memory: qty("4Gi")}}
	p := pol("quota", 0)
	p.Spec.Limits = waasv1alpha2.PolicyLimits{
		PerWorkspace: &waasv1alpha2.PerWorkspaceCaps{CPU: qty("2"), Memory: qty("4Gi")},
		Aggregate:    &waasv1alpha2.AggregateCaps{CPU: qty("3")},
	}
	load := func(sidecar corev1.ResourceRequirements) Load {
		l, _ := LoadOf(&waasv1alpha2.Workspace{}, &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Resources: limits("2", "4Gi"),
			Workload:  &waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{{Name: "proxy", Resources: sidecar}}},
		}}, &image)
		return l
	}
	bounded := func(cpu string) corev1.ResourceRequirements { return limits(cpu, "64Mi") }

	// The desktop sits at image.max / perWorkspace: the sidecar is not
	// held against them, only against the aggregate.
	if d := CheckLimits(load(bounded("1")), true, &image, &p, nil); d != nil {
		t.Fatalf("a sidecar must not count in the desktop sizing: %v", d)
	}
	if d := CheckLimits(load(bounded("1500m")), true, &image, &p, nil); d == nil || d.Reason != ReasonQuotaExceeded {
		t.Fatalf("the aggregate must count the sidecar, got %v", d)
	}

	// Limits are required under an aggregate compute cap only.
	d := CheckLimits(load(corev1.ResourceRequirements{}), true, &image, &p, nil)
	if d == nil || d.Reason != ReasonResourcesInvalid || !strings.Contains(d.Message, `"proxy"`) {
		t.Fatalf("a sidecar without limits must be denied by name under an aggregate, got %v", d)
	}
	// A paused workspace has no pod: nothing to refuse until it resumes.
	paused := load(corev1.ResourceRequirements{})
	paused.Paused = true
	if d := CheckLimits(paused, true, &image, &p, nil); d != nil {
		t.Fatalf("a paused workspace must not be denied for a sidecar without limits: %v", d)
	}
	// A memory cap alone requires both limits too (cpu here is missing).
	p.Spec.Limits.Aggregate = &waasv1alpha2.AggregateCaps{Memory: qty("64Gi")}
	memOnly := corev1.ResourceRequirements{Limits: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("64Mi")}}
	if d := CheckLimits(load(memOnly), true, &image, &p, nil); d == nil || d.Reason != ReasonResourcesInvalid {
		t.Fatalf("a memory-only aggregate must still require both limits, got %v", d)
	}
	if d := CheckLimits(load(bounded("1")), true, &image, &p, nil); d != nil {
		t.Fatalf("a bounded sidecar must pass a memory-only aggregate: %v", d)
	}
	p.Spec.Limits.Aggregate = &waasv1alpha2.AggregateCaps{Storage: qty("50Gi")}
	if d := CheckLimits(load(corev1.ResourceRequirements{}), true, &image, &p, nil); d != nil {
		t.Fatalf("no aggregate compute cap, no limits requirement: %v", d)
	}
}

// limits.perWorkspace.sidecars bounds max(Steady, PeakInit) of the
// template's own containers: no desktop, no waas-agent in it.
func TestCheckLimitsSidecarsBound(t *testing.T) {
	image := img("x", "r/x:1", true)
	always := corev1.ContainerRestartPolicyAlways
	sidecar := corev1.Container{Name: "proxy", Resources: limits("400m", "64Mi")}
	initOf := func(cpu, mem string) corev1.Container {
		return corev1.Container{Name: "seed", Resources: limits(cpu, mem)}
	}
	check := func(bound *waasv1alpha2.ComputeSize, desktopCPU string, paused bool, sidecars, inits []corev1.Container) *Denial {
		p := pol("quota", 0)
		p.Spec.Limits.PerWorkspace = &waasv1alpha2.PerWorkspaceCaps{Sidecars: bound}
		load, ok := LoadOf(&waasv1alpha2.Workspace{Spec: waasv1alpha2.WorkspaceSpec{Paused: paused}},
			&waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
				// kasmvnc: its 500m / 128Mi sidecar must never count here.
				Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
				Resources: limits(desktopCPU, "1Gi"),
				Workload:  &waasv1alpha2.WorkspaceWorkload{Sidecars: sidecars, InitContainers: inits},
			}}, &image)
		return CheckLimits(load, ok, &image, &p, nil)
	}
	both := &waasv1alpha2.ComputeSize{CPU: qty("500m"), Memory: qty("128Mi")}
	one := []corev1.Container{sidecar}

	cases := []struct {
		name            string
		bound           *waasv1alpha2.ComputeSize
		desktop         string
		paused          bool
		sidecars, inits []corev1.Container
		deny            string // "" = admitted
	}{
		{name: "within the bound, waas-agent not counted", bound: both, desktop: "1", sidecars: one},
		{name: "the desktop's size does not matter", bound: both, desktop: "16", sidecars: one},
		{name: "sidecars are summed", bound: both, desktop: "1", sidecars: []corev1.Container{sidecar, {Name: "b", Resources: limits("200m", "16Mi")}},
			deny: `policy "quota" caps sidecars cpu at 500m per workspace (got 600m)`},
		{name: "memory is bound too", bound: both, desktop: "1", sidecars: []corev1.Container{{Name: "b", Resources: limits("100m", "256Mi")}},
			deny: `policy "quota" caps sidecars memory at 128Mi per workspace (got 256Mi)`},
		{name: "a larger init container dominates", bound: both, desktop: "1", sidecars: one, inits: []corev1.Container{initOf("800m", "64Mi")},
			deny: `policy "quota" caps sidecars cpu at 500m per workspace (got 800m)`},
		{name: "a smaller init container is free (never summed)", bound: both, desktop: "1", sidecars: one, inits: []corev1.Container{initOf("300m", "64Mi")}},
		{name: "a restartable init container runs along", bound: both, desktop: "1", sidecars: one,
			inits: []corev1.Container{{Name: "seed", RestartPolicy: &always, Resources: limits("300m", "16Mi")}},
			deny:  `policy "quota" caps sidecars cpu at 500m per workspace (got 700m)`},
		{name: "absent bound: no cap", bound: nil, desktop: "1", sidecars: []corev1.Container{{Name: "b", Resources: limits("64", "512Gi")}}},
		{name: "cpu-only bound leaves memory open", bound: &waasv1alpha2.ComputeSize{CPU: qty("500m")}, desktop: "1",
			sidecars: []corev1.Container{{Name: "b", Resources: limits("100m", "512Gi")}}},
		{name: "a paused workspace has no pod", bound: both, desktop: "1", paused: true, sidecars: one, inits: []corev1.Container{initOf("800m", "64Mi")}},
		{name: "a container of unknown weight cannot be held", bound: both, desktop: "1", sidecars: []corev1.Container{{Name: "nolimit"}},
			deny: `policy "quota" caps sidecars compute but the template's container "nolimit" does not set both cpu and memory limits`},
		// Both limits are required whichever resource the bound caps.
		{name: "cpu-only bound still requires the memory limit", bound: &waasv1alpha2.ComputeSize{CPU: qty("500m")}, desktop: "1",
			sidecars: []corev1.Container{{Name: "cpuonly", Resources: corev1.ResourceRequirements{
				Limits: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("100m")}}}},
			deny: `policy "quota" caps sidecars compute but the template's container "cpuonly" does not set both cpu and memory limits`},
		// A zero cap is a cap: no template container with cpu > 0.
		{name: "zero cap denies any sidecar cpu", bound: &waasv1alpha2.ComputeSize{CPU: qty("0")}, desktop: "1", sidecars: one,
			deny: `policy "quota" caps sidecars cpu at 0 per workspace (got 400m)`},
		{name: "zero cap admits a template without sidecars", bound: &waasv1alpha2.ComputeSize{CPU: qty("0")}, desktop: "1"},
	}
	for _, tc := range cases {
		d := check(tc.bound, tc.desktop, tc.paused, tc.sidecars, tc.inits)
		switch {
		case tc.deny == "" && d != nil:
			t.Errorf("%s: must be admitted, got %v", tc.name, d)
		case tc.deny != "" && (d == nil || d.Reason != ReasonResourcesInvalid || !strings.HasPrefix(d.Message, tc.deny)):
			t.Errorf("%s: want ResourcesInvalid %q, got %v", tc.name, tc.deny, d)
		}
	}

	// The bound holds even when the desktop's own compute is unknown.
	p := pol("quota", 0)
	p.Spec.Limits.PerWorkspace = &waasv1alpha2.PerWorkspaceCaps{Sidecars: both}
	load, ok := LoadOf(&waasv1alpha2.Workspace{}, &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
		Workload: &waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{{Name: "big", Resources: limits("2", "64Mi")}}},
	}}, &image)
	if d := CheckLimits(load, ok, &image, &p, nil); ok || d == nil || !strings.Contains(d.Message, "caps sidecars cpu") {
		t.Fatalf("a size-less desktop must not evade the sidecars bound, got ok=%v %v", ok, d)
	}
}

func TestSidecarFootprintOverheadIncludesAgent(t *testing.T) {
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
		Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
		Workload:  &waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{{Name: "a", Resources: limits("250m", "64Mi")}}},
	}}
	f := SidecarFootprintOf(tpl)
	cpu, mem := f.Overhead()
	if cpu.String() != "750m" || mem.String() != "192Mi" {
		t.Fatalf("overhead = waas-agent + template sidecars, got %s / %s", &cpu, &mem)
	}
	if cpu, mem := f.Declared(); cpu.String() != "250m" || mem.String() != "64Mi" {
		t.Fatalf("declared leaves the waas-agent out, got %s / %s", &cpu, &mem)
	}
}

// The agent follows the template: disabled it weighs nothing; sized by
// the template (agent.resources) its merged limits weigh in the pod total
// AND in what limits.perWorkspace.sidecars bounds.
func TestSidecarFootprintFollowsTheAgentBlock(t *testing.T) {
	footprint := func(agent *waasv1alpha2.ProtocolAgent) SidecarFootprint {
		return SidecarFootprintOf(&waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true, Agent: agent}},
			Workload:  &waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{{Name: "a", Resources: limits("250m", "64Mi")}}},
		}})
	}
	shape := func(f SidecarFootprint) string {
		cpu, mem := f.Overhead()
		dcpu, dmem := f.Declared()
		return cpu.String() + "/" + mem.String() + " declared " + dcpu.String() + "/" + dmem.String()
	}
	off := false
	sized := corev1.ResourceRequirements{Limits: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1")}}
	for name, tc := range map[string]struct {
		agent *waasv1alpha2.ProtocolAgent
		want  string
	}{
		"disabled":                {&waasv1alpha2.ProtocolAgent{Enabled: &off}, "250m/64Mi declared 250m/64Mi"},
		"disabled, though sized":  {&waasv1alpha2.ProtocolAgent{Enabled: &off, Resources: &sized}, "250m/64Mi declared 250m/64Mi"},
		"block without resources": {&waasv1alpha2.ProtocolAgent{Resources: &corev1.ResourceRequirements{}}, "750m/192Mi declared 250m/64Mi"},
		// The cpu limit is the template's, the memory limit the default's.
		"sized by the template": {&waasv1alpha2.ProtocolAgent{Resources: &sized}, "1250m/192Mi declared 1250m/192Mi"},
	} {
		if got := shape(footprint(tc.agent)); got != tc.want {
			t.Errorf("%s: got %s, want %s", name, got, tc.want)
		}
	}
}

// On vnc the agent weighs in the quota math only once declared.
func TestSidecarFootprintOnVNCFollowsTheDeclaration(t *testing.T) {
	off := false
	for name, tc := range map[string]struct {
		agent *waasv1alpha2.ProtocolAgent
		want  string
	}{
		"undeclared":   {nil, "0/0"},
		"declared":     {&waasv1alpha2.ProtocolAgent{}, "500m/128Mi"},
		"declared off": {&waasv1alpha2.ProtocolAgent{Enabled: &off}, "0/0"},
	} {
		cpu, mem := SidecarFootprintOf(&waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901, Default: true, Agent: tc.agent}},
		}}).Overhead()
		if got := cpu.String() + "/" + mem.String(); got != tc.want {
			t.Errorf("%s: got %s, want %s", name, got, tc.want)
		}
	}
}

func TestLoadOfCountsNoStorageWithoutAPersistentHome(t *testing.T) {
	off := false
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
		HomeVolume: &waasv1alpha2.WorkspaceHomeVolume{Enabled: &off},
	}}
	load, _ := LoadOf(&waasv1alpha2.Workspace{}, tpl, nil)
	if !load.Storage.IsZero() {
		t.Fatalf("an emptyDir home must not weigh on storage, got %s", load.Storage.String())
	}
}

// overrides.protocolSettings: the catalogue holds for everyone, the
// protocolParams right and the template's userParams for everyone but an
// admin and the template's owner; the render keeps what is still admitted.
func TestProtocolSettings(t *testing.T) {
	const fps, raw = "encoding.max_frame_rate", "keyboard.raw_keyboard"
	const lowest, highest = "encoding.rect_encoding_mode.min_quality", "encoding.rect_encoding_mode.max_quality"
	tpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "kasm"},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, UserParams: []string{fps, lowest}}},
			Overrides: &waasv1alpha2.TemplateOverrides{
				Owner: "alice", AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams},
			},
		},
	}
	ws := func(role string, settings map[string]string) *waasv1alpha2.Workspace {
		return &waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{
				waasv1alpha2.AnnotationRole: role, waasv1alpha2.AnnotationUsername: "bob",
			}},
			Spec: waasv1alpha2.WorkspaceSpec{Overrides: &waasv1alpha2.WorkspaceOverrides{ProtocolSettings: settings}},
		}
	}
	bob, alice := Identity{Username: "bob"}, Identity{Username: "alice"}
	for _, tc := range []struct {
		name          string
		ws            *waasv1alpha2.Workspace
		id            Identity
		catalogueOnly bool
		wantDeny      string
	}{
		{"delegated", ws("user", map[string]string{fps: "30"}), bob, false, ""},
		{"not delegated", ws("user", map[string]string{raw: "true"}), bob, false, "not user-configurable"},
		{"not delegated, admin", ws("admin", map[string]string{raw: "true"}), bob, false, ""},
		{"not delegated, template owner", ws("user", map[string]string{raw: "true"}), alice, false, ""},
		{"not delegated, catalogue only", ws("user", map[string]string{raw: "true"}), Identity{}, true, ""},
		{"out of bounds", ws("user", map[string]string{fps: "0"}), bob, false, "must be >= 1"},
		{"out of bounds, admin", ws("admin", map[string]string{fps: "121"}), bob, false, "must be <= 120"},
		{"out of bounds, catalogue only", ws("user", map[string]string{fps: "0"}), Identity{}, true, "must be >= 1"},
		{"unknown key, admin", ws("admin", map[string]string{"network.protocol": "http"}), bob, false, "not a registered kasmvnc parameter"},
		{"first in name order", ws("user", map[string]string{raw: "true", fps: "0"}), bob, false, `"encoding.max_frame_rate"`},
		{"none", ws("user", nil), bob, false, ""},
		// The image's max_quality is 8: a min above it is a quality above it.
		{"min at the image's max", ws("user", map[string]string{lowest: "8"}), bob, false, ""},
		{"min above the image's max", ws("user", map[string]string{lowest: "9"}), bob, false, "must be <= 8, the max_quality in force"},
		{"min above the image's max, admin", ws("admin", map[string]string{lowest: "9"}), bob, false, "must be <= 8"},
		{"min under their own max", ws("admin", map[string]string{lowest: "9", highest: "9"}), bob, false, ""},
		{"min above their own max", ws("admin", map[string]string{lowest: "7", highest: "3"}), bob, false, "must be <= 3"},
	} {
		d := CheckProtocolSettings(tc.ws, tpl, nil, tc.id, tc.catalogueOnly)
		if (d == nil) != (tc.wantDeny == "") || d != nil && (d.Reason != ReasonOverrideNotAllowed || !strings.Contains(d.Message, tc.wantDeny)) {
			t.Errorf("%s: got %v", tc.name, d)
		}
	}
	guacd := tpl.DeepCopy()
	guacd.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}}
	if d := CheckProtocolSettings(ws("admin", map[string]string{fps: "30"}), guacd, nil, bob, false); d == nil {
		t.Error("settings on a template without a protocol that has any must be refused")
	}
	// The template's own max_quality is the ceiling of a user's min.
	capped := tpl.DeepCopy()
	capped.Spec.Protocols[0].Config = "encoding: {rect_encoding_mode: {max_quality: 5}}"
	if d := CheckProtocolSettings(ws("user", map[string]string{lowest: "6"}), capped, nil, bob, false); d == nil || !strings.Contains(d.Message, "must be <= 5") {
		t.Errorf("min above the template's max: got %v", d)
	}

	// The right: the template's allowedFields (but for its owner) and the
	// policy's, whatever the userParams say; not asked on the catalogue.
	noRight := tpl.DeepCopy()
	noRight.Spec.Overrides.AllowedFields = nil
	denying := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "strict"},
		Spec:       waasv1alpha2.WorkspacePolicySpec{Overrides: &waasv1alpha2.PolicyOverrides{}},
	}
	delegated := map[string]string{fps: "30"}
	for _, tc := range []struct {
		name          string
		role          string
		tpl           *waasv1alpha2.WorkspaceTemplate
		pol           *waasv1alpha2.WorkspacePolicy
		id            Identity
		catalogueOnly bool
		wantDeny      string
	}{
		{"template without the right", "user", noRight, nil, bob, false, `template "kasm" does not allow overriding "protocolParams"`},
		{"template without the right, its owner", "user", noRight, nil, alice, false, ""},
		{"template without the right, admin", "admin", noRight, nil, bob, false, ""},
		{"template without the right, catalogue only", "user", noRight, nil, Identity{}, true, ""},
		{"policy without the right", "user", tpl, denying, bob, false, `policy "strict" does not allow overriding "protocolParams"`},
		{"policy without the right, template owner", "user", tpl, denying, alice, false, `policy "strict"`},
		{"policy without the right, admin", "admin", tpl, denying, bob, false, ""},
	} {
		w := ws(tc.role, delegated)
		d := CheckProtocolSettings(w, tc.tpl, tc.pol, tc.id, tc.catalogueOnly)
		if (d == nil) != (tc.wantDeny == "") || d != nil && !strings.Contains(d.Message, tc.wantDeny) {
			t.Errorf("%s: got %v", tc.name, d)
		}
		// Stored, the same settings are left out and block nothing.
		if !tc.catalogueOnly && tc.id.Username == "bob" {
			if d := CheckOverrides(w, tc.tpl, tc.pol, tc.id, ""); d != nil {
				t.Errorf("%s: stored settings must not deny the workspace: %v", tc.name, d)
			}
			if got := AdmittedProtocolSettings(w, tc.tpl, tc.pol); (len(got) == 0) != (tc.wantDeny != "") {
				t.Errorf("%s: admitted %v", tc.name, got)
			}
		}
	}

	// The render: a stored value the template no longer admits is left
	// out, an out-of-bounds one too, without an error.
	stored := map[string]string{fps: "30", raw: "true", "desktop.resolution.width": "1", lowest: "9"}
	if got := AdmittedProtocolSettings(ws("user", stored), tpl, nil); len(got) != 1 || got[fps] != "30" {
		t.Errorf("user: admitted %v", got)
	}
	if got := AdmittedProtocolSettings(ws("admin", stored), tpl, nil); len(got) != 2 || got[raw] != "true" {
		t.Errorf("admin: admitted %v", got)
	}
	if got := AdmittedProtocolSettings(&waasv1alpha2.Workspace{}, tpl, nil); len(got) != 0 {
		t.Errorf("no overrides: admitted %v", got)
	}
}

// What the portal offers follows the rule that judges the request: the
// userParams with the right, every delegable setting for an admin-created
// workspace and the template's owner, nothing without the right.
func TestSettableProtocolSettings(t *testing.T) {
	const fps = "encoding.max_frame_rate"
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
		Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, UserParams: []string{fps}}},
		Overrides: &waasv1alpha2.TemplateOverrides{
			Owner: "alice", AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams},
		},
	}}
	noRight := tpl.DeepCopy()
	noRight.Spec.Overrides.AllowedFields = nil
	denying := &waasv1alpha2.WorkspacePolicy{Spec: waasv1alpha2.WorkspacePolicySpec{Overrides: &waasv1alpha2.PolicyOverrides{}}}
	all := len(SettableProtocolSettings(&waasv1alpha2.Workspace{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{waasv1alpha2.AnnotationRole: "admin"}}}, tpl, nil))
	if all < 2 {
		t.Fatalf("an admin-created workspace must get every delegable setting, got %d", all)
	}
	for _, tc := range []struct {
		name, role, username string
		tpl                  *waasv1alpha2.WorkspaceTemplate
		pol                  *waasv1alpha2.WorkspacePolicy
		want                 int
	}{
		{"user", "user", "bob", tpl, nil, 1},
		{"admin-created", "admin", "bob", noRight, denying, all},
		{"template owner", "user", "alice", noRight, nil, all},
		{"template owner, policy without the right", "user", "alice", tpl, denying, 0},
		{"template without the right", "user", "bob", noRight, nil, 0},
		{"policy without the right", "user", "bob", tpl, denying, 0},
	} {
		ws := &waasv1alpha2.Workspace{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{
			waasv1alpha2.AnnotationRole: tc.role, waasv1alpha2.AnnotationUsername: tc.username,
		}}}
		if got := SettableProtocolSettings(ws, tc.tpl, tc.pol); len(got) != tc.want {
			t.Errorf("%s: got %v, want %d names", tc.name, got, tc.want)
		}
	}
}
