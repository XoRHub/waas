package service

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// onWindows turns a linux input into a KubeVirt VM one — the only OS
// where rdp is admitted, so every multi-guacd-protocol case lives there.
func onWindows(in TemplateInput) TemplateInput {
	in.OS = "windows"
	return in
}

// specFromInput mirrors the admission webhook's exposeAudioPort gates
// with 400s: vnc-only, and no protocol may squat the PulseAudio port.
func TestTemplateInputValidatesExposeAudioPort(t *testing.T) {
	base := func(protocols ...TemplateProtocolInput) TemplateInput {
		return TemplateInput{
			Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
			Protocols: protocols,
		}
	}

	cases := []struct {
		name    string
		in      TemplateInput
		wantErr string
	}{
		{
			"audio port on vnc",
			base(TemplateProtocolInput{Name: "vnc", Port: 5901, ExposeAudioPort: true}),
			"",
		},
		{
			"audio port on kasmvnc",
			base(TemplateProtocolInput{Name: "kasmvnc", Port: 6901, ExposeAudioPort: true}),
			"only the vnc protocol",
		},
		{
			"audio port colliding with a protocol port",
			onWindows(base(
				TemplateProtocolInput{Name: "vnc", Port: 5901, ExposeAudioPort: true},
				TemplateProtocolInput{Name: "rdp", Port: 4713},
			)),
			"collides with the exposed PulseAudio port",
		},
	}
	for _, tc := range cases {
		spec, err := specFromInput(tc.in)
		if tc.wantErr == "" {
			if err != nil {
				t.Errorf("%s: unexpected error: %v", tc.name, err)
			} else if !spec.Protocols[0].ExposeAudioPort {
				t.Errorf("%s: exposeAudioPort must reach the CR spec", tc.name)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("%s: expected error containing %q, got %v", tc.name, tc.wantErr, err)
		}
	}
}

// specFromInput mirrors the admission webhook's structural protocol
// gates with 400s: no duplicate declaration, kasmvnc is exclusive (it
// bypasses guacd and must be the template's only protocol), rdp is
// windows-only (in-cluster RDP is the KubeVirt VM path) and kasmvnc is
// linux-only (a VM runs no kasmweb image).
func TestTemplateInputValidatesProtocolCombinations(t *testing.T) {
	base := func(protocols ...TemplateProtocolInput) TemplateInput {
		return TemplateInput{
			Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
			Protocols: protocols,
		}
	}
	kasm := TemplateProtocolInput{Name: "kasmvnc", Port: 6901}
	vnc := TemplateProtocolInput{Name: "vnc", Port: 5901}
	rdp := TemplateProtocolInput{Name: "rdp", Port: 3389}

	cases := []struct {
		name    string
		in      TemplateInput
		wantErr string
	}{
		{"kasmvnc alone", base(kasm), ""},
		{"vnc alone", base(vnc), ""},
		{"rdp on windows", onWindows(base(rdp)), ""},
		{"vnc+rdp on windows", onWindows(base(vnc, rdp)), ""},
		{"rdp on linux", base(rdp), "only available on windows"},
		{"kasmvnc on windows", onWindows(base(kasm)), "not available on windows"},
		{"vnc+rdp on linux", base(vnc, rdp), "only available on windows"},
		{"kasmvnc with vnc", base(kasm, vnc), "cannot be combined"},
		{"vnc with kasmvnc", base(vnc, kasm), "cannot be combined"},
		{"protocol declared twice", base(vnc, vnc), "declared twice"},
	}
	for _, tc := range cases {
		_, err := specFromInput(tc.in)
		if tc.wantErr == "" {
			if err != nil {
				t.Errorf("%s: unexpected error: %v", tc.name, err)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("%s: expected error containing %q, got %v", tc.name, tc.wantErr, err)
		}
	}
}

// A template breaking two rules gets the reason the admission webhook
// would give first, because both call operator/pkg/protocolrules.
func TestTemplateInputReportsTheWebhooksFirstRule(t *testing.T) {
	base := func(os string, protocols ...TemplateProtocolInput) TemplateInput {
		return TemplateInput{Name: "t", DisplayName: "T", OS: os, Image: "img:1", Protocols: protocols}
	}
	vnc := TemplateProtocolInput{Name: "vnc", Port: 5901}
	cases := []struct {
		name    string
		in      TemplateInput
		wantErr string
	}{
		{
			"audio collision and two defaults",
			base("windows",
				TemplateProtocolInput{Name: "vnc", Port: 5901, ExposeAudioPort: true, Default: true},
				TemplateProtocolInput{Name: "rdp", Port: 4713, Default: true}),
			"Bad Request: protocols[rdp].port: 4713 collides with the exposed PulseAudio port",
		},
		{
			"audio collision and kasmvnc exclusivity",
			base("linux",
				TemplateProtocolInput{Name: "kasmvnc", Port: 4713},
				TemplateProtocolInput{Name: "vnc", Port: 5901, ExposeAudioPort: true}),
			"Bad Request: protocols[kasmvnc].port: 4713 collides with the exposed PulseAudio port",
		},
		{
			"duplicate protocol and a later entry without name or port",
			base("linux", vnc, vnc, TemplateProtocolInput{}),
			"Bad Request: each protocol needs a name and a port",
		},
	}
	for _, tc := range cases {
		if _, err := specFromInput(tc.in); err == nil || err.Error() != tc.wantErr {
			t.Errorf("%s: got %v, want %q", tc.name, err, tc.wantErr)
		}
	}
}

// The protocol config and options gates are shared with the admission
// webhook through operator/pkg/protocolrules and surface as 400s (the
// api-server validates before submitting to k8s so the admin sees the
// reason, not a wrapped admission 500).
func TestTemplateInputValidatesProtocolConfig(t *testing.T) {
	sidebar := func(in TemplateInput) TemplateInput {
		for i := range in.Protocols {
			in.Protocols[i].Options = map[string]string{"showSidebar": "true"}
		}
		return in
	}

	// config on every entry given.
	base := func(config string, protocols ...TemplateProtocolInput) TemplateInput {
		protocols = slices.Clone(protocols)
		for i := range protocols {
			protocols[i].Config = config
		}
		return TemplateInput{
			Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
			Protocols: protocols,
		}
	}
	kasm := TemplateProtocolInput{Name: "kasmvnc", Port: 6901, Default: true}
	vnc := TemplateProtocolInput{Name: "vnc", Port: 5901, Default: true}
	withEnv := func(in TemplateInput, name string) TemplateInput {
		in.Env = []corev1.EnvVar{{Name: name, Value: "1"}}
		return in
	}

	cases := []struct {
		name    string
		in      TemplateInput
		wantErr string
	}{
		{"benign config with kasmvnc", base("desktop:\n  resolution:\n    width: 800\n", kasm), ""},
		{"empty config", base("", kasm), ""},
		{"sidebar with kasmvnc", sidebar(base("", kasm)), ""},
		{"sidebar on vnc", sidebar(base("", vnc)), `protocols[vnc].options: unknown option "showSidebar"`},
		{"config on vnc", base("desktop: {}", vnc), "protocols[vnc].config: the vnc protocol reads no config file"},
		{
			"config setting a policy-managed clipboard key",
			base("data_loss_prevention:\n  clipboard:\n    server_to_client:\n      enabled: true\n", kasm),
			"derived from the WorkspacePolicy",
		},
		{
			"config with the client-override flag",
			base("runtime_configuration:\n  allow_client_to_override_kasm_server_settings: true\n", kasm),
			"derived from the WorkspacePolicy",
		},
		{"config with an unmanaged clipboard sub-key", base("data_loss_prevention:\n  clipboard:\n    server_to_client:\n      size: unlimited\n", kasm), ""},
		{
			"config setting the policy-managed watermark text",
			base("data_loss_prevention:\n  watermark:\n    text:\n      template: hello\n", kasm),
			"derived from the WorkspacePolicy",
		},
		{"config with an unmanaged watermark sub-key", base("data_loss_prevention:\n  watermark:\n    text:\n      font_size: 24\n", kasm), ""},
		{"invalid YAML", base("data_loss_prevention: [unterminated\n", kasm), "not valid YAML"},
		{"env setting an operator-owned side-service toggle", withEnv(base("", kasm), "KASM_SVC_AUDIO"), "must not set KASM_SVC_AUDIO"},
		{"env setting the operator-owned PULSE_SERVER", withEnv(base("", kasm), "PULSE_SERVER"), "must not set PULSE_SERVER"},
		{"kasmweb toggle on a vnc template", withEnv(base("", vnc), "KASM_SVC_AUDIO"), ""},
	}
	for _, tc := range cases {
		_, err := specFromInput(tc.in)
		if tc.wantErr == "" {
			if err != nil {
				t.Errorf("%s: unexpected error: %v", tc.name, err)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("%s: expected error containing %q, got %v", tc.name, tc.wantErr, err)
		}
	}
}

// The pre-v1alpha2 top-level KasmVNC fields are refused with their new
// place when they carry data, rather than silently dropped. Their empty
// values (absent, null, "", false) are accepted: a tab still running the
// pre-upgrade frontend sends them on every save, even without kasmvnc.
func TestTemplateInputRefusesTheMovedKasmVNCFields(t *testing.T) {
	const entry = `"protocols":[{"name":"kasmvnc","port":6901}]`
	const base = `{"displayName":"T","os":"linux","image":"img:1",`
	const configMoved = "Bad Request: kasmvncConfig moved to protocols[].config: set it as the config of the kasmvnc protocol entry"
	const sidebarMoved = `Bad Request: kasmvncShowSidebar moved to protocols[].options: set options.showSidebar ("true" or "false") on the kasmvnc protocol entry`
	cases := []struct {
		name, body, wantErr string
	}{
		{"neither", base + entry + `}`, ""},
		{"kasmvncConfig", base + `"kasmvncConfig":"desktop: {}",` + entry + `}`, configMoved},
		{"empty kasmvncConfig", base + `"kasmvncConfig":"",` + entry + `}`, ""},
		{"null kasmvncConfig", base + `"kasmvncConfig":null,` + entry + `}`, ""},
		{"non-string kasmvncConfig", base + `"kasmvncConfig":{"desktop":{}},` + entry + `}`, configMoved},
		{"false-valued kasmvncConfig", base + `"kasmvncConfig":false,` + entry + `}`, configMoved},
		{"kasmvncShowSidebar", base + `"kasmvncShowSidebar":true,` + entry + `}`, sidebarMoved},
		{"false kasmvncShowSidebar", base + `"kasmvncShowSidebar":false,` + entry + `}`, ""},
		{"null kasmvncShowSidebar", base + `"kasmvncShowSidebar":null,` + entry + `}`, ""},
		{"string kasmvncShowSidebar", base + `"kasmvncShowSidebar":"false",` + entry + `}`, sidebarMoved},
		{"empty-string kasmvncShowSidebar", base + `"kasmvncShowSidebar":"",` + entry + `}`, sidebarMoved},
		{"vnc-only template with the old empty fields", base + `"kasmvncConfig":"","kasmvncShowSidebar":false,"protocols":[{"name":"vnc","port":5901}]}`, ""},
		// The moved-field error comes first, before unrelated validation.
		{"kasmvncConfig with no displayName", `{"os":"linux","image":"img:1","kasmvncConfig":"desktop: {}",` + entry + `}`, configMoved},
		{"kasmvncShowSidebar with no os", `{"displayName":"T","image":"img:1","kasmvncShowSidebar":true,` + entry + `}`, sidebarMoved},
	}
	for _, tc := range cases {
		var in TemplateInput
		if err := json.Unmarshal([]byte(tc.body), &in); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		_, err := specFromInput(in)
		if tc.wantErr == "" && err != nil || tc.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tc.wantErr)) {
			t.Errorf("%s: got %v, want %q", tc.name, err, tc.wantErr)
		}
	}
}

// config and options round-trip: input entry, CR entry, template view.
func TestTemplateProtocolConfigRoundTrip(t *testing.T) {
	options := map[string]string{"showSidebar": "true"}
	spec, err := specFromInput(TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
		Protocols: []TemplateProtocolInput{{Name: "kasmvnc", Port: 6901, Config: "desktop: {}\n", Options: options}}})
	if err != nil {
		t.Fatal(err)
	}
	if got := spec.Protocols[0]; got.Config != "desktop: {}\n" || !maps.Equal(got.Options, options) {
		t.Fatalf("CR entry %+v", got)
	}
	m := templateToModel(&waasv1alpha2.WorkspaceTemplate{Spec: *spec})
	if got := m.Protocols[0]; got.Config != "desktop: {}\n" || !maps.Equal(got.Options, options) {
		t.Fatalf("template view entry %+v", got)
	}
}

// specFromInput mirrors the admission webhook's metadata denylist on the
// homeVolume block with 400s, and passes clean metadata to the CR spec
// verbatim. Create and Update both funnel through specFromInput, so this
// covers template creation AND edition through the API.
func TestTemplateInputValidatesHomeVolumeMetadata(t *testing.T) {
	base := func() TemplateInput {
		return TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1"}
	}

	good := base()
	good.HomeVolume = &waasv1alpha2.HomeVolumeMetadata{Labels: map[string]string{
		"recurring-job.longhorn.io/source": "enabled",
	}}
	spec, err := specFromInput(good)
	if err != nil {
		t.Fatalf("Longhorn backup label must pass: %v", err)
	}
	if got := spec.HomeClaimTemplate().Metadata.Labels["recurring-job.longhorn.io/source"]; got != "enabled" {
		t.Fatalf("homeVolume must reach the CR's claim metadata verbatim, got %+v", spec.HomeVolume)
	}

	badLabel := base()
	badLabel.HomeVolume = &waasv1alpha2.HomeVolumeMetadata{Labels: map[string]string{
		"waas.xorhub.io/retained": "true",
	}}
	if _, err := specFromInput(badLabel); err == nil || !strings.Contains(err.Error(), "homeVolume.labels") {
		t.Fatalf("reserved label must be a 400 naming the field, got %v", err)
	}

	badAnnotation := base()
	badAnnotation.HomeVolume = &waasv1alpha2.HomeVolumeMetadata{Annotations: map[string]string{
		"kubernetes.io/change-cause": "x",
	}}
	if _, err := specFromInput(badAnnotation); err == nil || !strings.Contains(err.Error(), "homeVolume.annotations") {
		t.Fatalf("reserved annotation must be a 400 naming the field, got %v", err)
	}
}

// The REST shape stays flat (homeSize, homeMountPath, storageClassName,
// homeVolume{labels,annotations}) over the CR's nested homeVolume block:
// input -> CR spec -> template view round-trips.
func TestTemplateHomeVolumeFlatRoundTrip(t *testing.T) {
	in := TemplateInput{
		Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
		HomeSize: "20Gi", HomeMountPath: "/data", StorageClassName: "longhorn",
		HomeVolume: &waasv1alpha2.HomeVolumeMetadata{Labels: map[string]string{"a.example.com/b": "c"}},
	}
	spec, err := specFromInput(in)
	if err != nil {
		t.Fatal(err)
	}
	claim := spec.HomeClaimTemplate()
	size := claim.Spec.Resources.Requests[corev1.ResourceStorage]
	if spec.HomeVolume.MountPath != "/data" || size.String() != "20Gi" ||
		claim.Spec.StorageClassName == nil || *claim.Spec.StorageClassName != "longhorn" ||
		claim.Metadata.Labels["a.example.com/b"] != "c" {
		t.Fatalf("flat input must land in the CR's homeVolume block, got %+v", spec.HomeVolume)
	}
	m := templateToModel(&waasv1alpha2.WorkspaceTemplate{Spec: *spec})
	if m.HomeSize != in.HomeSize || m.HomeMountPath != in.HomeMountPath || m.StorageClassName != in.StorageClassName ||
		m.HomeVolume == nil || !maps.Equal(m.HomeVolume.Labels, in.HomeVolume.Labels) {
		t.Fatalf("template view must carry the flat fields back, got %+v", m)
	}

	// Nothing set: no homeVolume block on the CR, nothing in the view
	// (defaults are the operator's, never written back).
	bare, err := specFromInput(TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1"})
	if err != nil {
		t.Fatal(err)
	}
	if bare.HomeVolume != nil {
		t.Fatalf("an input without home settings must leave homeVolume unset, got %+v", bare.HomeVolume)
	}
	m = templateToModel(&waasv1alpha2.WorkspaceTemplate{Spec: *bare})
	if m.HomeSize != "" || m.HomeMountPath != "" || m.StorageClassName != "" || m.HomeVolume != nil {
		t.Fatalf("the view must not invent home settings, got %+v", m)
	}
}

// A portal edit must not drop the claim fields the flat REST shape
// cannot express (set through kubectl/GitOps), and gets the webhook's
// home-claim update refusals as 400s.
func TestTemplateUpdateKeepsUnexpressedClaimFields(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}

	stored := &waasv1alpha2.WorkspaceTemplate{}
	if err := gov.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "tpl-a"}, stored); err != nil {
		t.Fatal(err)
	}
	claim := stored.Spec.EnsureHomeClaimTemplate()
	claim.Spec.AccessModes = []corev1.PersistentVolumeAccessMode{corev1.ReadWriteMany}
	claim.Spec.VolumeName = "pv-42"
	claim.Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("20Gi")}
	if err := gov.kube.Update(ctx, stored); err != nil {
		t.Fatal(err)
	}

	in := TemplateInput{DisplayName: "A", OS: "linux", Image: stored.Spec.Image, HomeSize: "30Gi", StorageClassName: "longhorn"}
	if _, err := svc.Update(ctx, admin, "tpl-a", in); err != nil {
		t.Fatalf("growing the size and pinning the class must pass: %v", err)
	}
	if err := gov.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "tpl-a"}, stored); err != nil {
		t.Fatal(err)
	}
	got := stored.Spec.HomeClaimTemplate().Spec
	size := got.Resources.Requests[corev1.ResourceStorage]
	if len(got.AccessModes) != 1 || got.AccessModes[0] != corev1.ReadWriteMany || got.VolumeName != "pv-42" {
		t.Fatalf("the edit dropped claim fields REST cannot express: %+v", got)
	}
	if size.String() != "30Gi" || got.StorageClassName == nil || *got.StorageClassName != "longhorn" {
		t.Fatalf("the flat fields must overlay the stored claim: %+v", got)
	}

	in.HomeSize = "10Gi"
	if _, err := svc.Update(ctx, admin, "tpl-a", in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "may only grow") {
		t.Fatalf("shrinking the home size must be a 400, got %v", err)
	}
	in.HomeSize, in.StorageClassName = "30Gi", "ceph"
	if _, err := svc.Update(ctx, admin, "tpl-a", in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("changing the storage class must be a 400, got %v", err)
	}
}

// The flat view cannot tell an explicit `storageClassName: ""` (set
// through kubectl: no dynamic provisioning) from no class at all: saving
// the view back unchanged must pass and leave the stored class as is.
func TestTemplateUpdateKeepsAnExplicitEmptyStorageClass(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	key := client.ObjectKey{Namespace: testNS, Name: "tpl-a"}

	stored := &waasv1alpha2.WorkspaceTemplate{}
	if err := gov.kube.Get(ctx, key, stored); err != nil {
		t.Fatal(err)
	}
	empty := ""
	stored.Spec.EnsureHomeClaimTemplate().Spec.StorageClassName = &empty
	if err := gov.kube.Update(ctx, stored); err != nil {
		t.Fatal(err)
	}

	// What the portal sends for a rename: the view's own fields back.
	view := templateToModel(stored)
	in := TemplateInput{
		DisplayName: "Renamed", OS: "linux", Image: view.Image,
		HomeSize: view.HomeSize, StorageClassName: view.StorageClassName,
	}
	if _, err := svc.Update(ctx, admin, "tpl-a", in); err != nil {
		t.Fatalf("an unchanged edit of a template with an explicit empty class must pass: %v", err)
	}
	if err := gov.kube.Get(ctx, key, stored); err != nil {
		t.Fatal(err)
	}
	if got := stored.Spec.HomeClaimTemplate().Spec.StorageClassName; got == nil || *got != "" {
		t.Fatalf("the explicit empty class must survive the edit, got %v", got)
	}
	if stored.Spec.DisplayName != "Renamed" {
		t.Fatalf("the edit itself must land, got %q", stored.Spec.DisplayName)
	}

	in.StorageClassName = "longhorn"
	if _, err := svc.Update(ctx, admin, "tpl-a", in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("a real class change from the portal must stay a 400, got %v", err)
	}
}

// A stored Block claim (applied with the webhook off) is carried into a
// portal save as an unexpressed field: the webhook's refusal, as a 400.
func TestTemplateUpdateRefusesAStoredBlockHomeClaim(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()

	stored := &waasv1alpha2.WorkspaceTemplate{}
	if err := gov.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "tpl-a"}, stored); err != nil {
		t.Fatal(err)
	}
	mode := corev1.PersistentVolumeBlock
	stored.Spec.EnsureHomeClaimTemplate().Spec.VolumeMode = &mode
	if err := gov.kube.Update(ctx, stored); err != nil {
		t.Fatal(err)
	}

	in := TemplateInput{DisplayName: "A", OS: "linux", Image: stored.Spec.Image}
	_, err := svc.Update(ctx, Actor{ID: "admin1", Role: string(auth.RoleAdmin)}, "tpl-a", in)
	if !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "only Filesystem is supported") {
		t.Fatalf("saving a template whose home claim is Block must be a 400, got %v", err)
	}
}

// The image profile round-trips verbatim (input -> CR spec -> template
// view) and gets the admission webhook's refusals as 400s.
func TestTemplateInputImageProfile(t *testing.T) {
	uid, gid := int64(1500), int64(1600)
	in := TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
		Protocols:    []TemplateProtocolInput{{Name: "kasmvnc", Port: 6901, Default: true}},
		ImageProfile: &waasv1alpha2.ImageProfile{User: "kasm-admin", UID: &uid, GID: &gid}}
	spec, err := specFromInput(in)
	if err != nil {
		t.Fatalf("a kasmvnc image profile must pass: %v", err)
	}
	if p := spec.ImageProfile; p == nil || p.User != "kasm-admin" || *p.UID != 1500 || *p.GID != 1600 {
		t.Fatalf("imageProfile must reach the CR spec verbatim, got %+v", spec.ImageProfile)
	}
	if p := templateToModel(&waasv1alpha2.WorkspaceTemplate{Spec: *spec}).ImageProfile; p == nil || p.User != "kasm-admin" || *p.UID != 1500 || *p.GID != 1600 {
		t.Fatalf("the template view must carry the imageProfile, got %+v", p)
	}

	in.Protocols[0].Name = "vnc"
	_, err = specFromInput(in)
	if err == nil || !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "imageProfile.uid/gid: only the kasmvnc sidecar reads them") {
		t.Fatalf("uid/gid without kasmvnc must be a 400 naming the field, got %v", err)
	}
}

// templateVisibilityFixture: alice's policy allows img-a only (a registry
// entry, so tpl-a is approved by prefix), bob matches no policy, and alice
// still owns a workspace created from tpl-old back when its image (img-b)
// was allowed. Someone else's workspace references tpl-b: it must not make
// tpl-b visible to alice.
func templateVisibilityFixture(t *testing.T) *GovernanceService {
	t.Helper()
	restricted := pol("alice-only", 10, 5, userSubject("alice"))
	restricted.Spec.Images = []string{"img-a"}
	gov := newGovernanceFixture(t,
		[]model.User{{ID: "u-alice", Username: "alice"}, {ID: "u-bob", Username: "bob"}},
		[]waasv1alpha2.WorkspacePolicy{restricted})
	objs := []client.Object{
		&waasv1alpha2.WorkspaceImage{
			ObjectMeta: metav1.ObjectMeta{Name: "img-a"},
			Spec:       waasv1alpha2.WorkspaceImageSpec{DisplayName: "A", Registry: "reg/a/", Enabled: true},
		},
		&waasv1alpha2.WorkspaceImage{
			ObjectMeta: metav1.ObjectMeta{Name: "img-b"},
			Spec:       waasv1alpha2.WorkspaceImageSpec{DisplayName: "B", Image: "reg/b:1", Enabled: true},
		},
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "tpl-a"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{DisplayName: "A", Image: "reg/a/xfce:1"},
		},
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "tpl-b"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{DisplayName: "B", Image: "reg/b:1"},
		},
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "tpl-old"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{DisplayName: "Old", Image: "reg/b:1"},
		},
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "ws-alice", Labels: map[string]string{ownerLabel: "u-alice"}},
			Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "tpl-old"},
		},
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "ws-carol", Labels: map[string]string{ownerLabel: "u-carol"}},
			Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "tpl-b"},
		},
	}
	for _, o := range objs {
		o.SetNamespace(testNS)
		if err := gov.kube.Create(context.Background(), o); err != nil {
			t.Fatalf("seeding %s: %v", o.GetName(), err)
		}
	}
	return gov
}

func templateNames(tpls []model.WorkspaceTemplate) []string {
	names := make([]string, 0, len(tpls))
	for _, tpl := range tpls {
		names = append(names, tpl.Name)
	}
	slices.Sort(names)
	return names
}

// Before #342 List/Get returned every template to any caller (this test
// started as that characterization: 3 templates, Get tpl-b OK). Now the
// list is scoped to what the caller's policy allows.
func TestTemplateVisibility(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	alice := Actor{ID: "u-alice", Role: string(auth.RoleUser)}
	bob := Actor{ID: "u-bob", Role: string(auth.RoleUser)}

	lists := []struct {
		who   string
		actor Actor
		want  []string
	}{
		{"admin sees everything", admin, []string{"tpl-a", "tpl-b", "tpl-old"}},
		// tpl-old's image is no longer allowed, but alice's workspace
		// still references it.
		{"user sees allowed + referenced", alice, []string{"tpl-a", "tpl-old"}},
		{"user without policy sees nothing", bob, []string{}},
	}
	for _, tc := range lists {
		got, err := svc.List(ctx, tc.actor)
		if err != nil {
			t.Fatalf("%s: %v", tc.who, err)
		}
		if names := templateNames(got); !slices.Equal(names, tc.want) {
			t.Errorf("%s: got %v, want %v", tc.who, names, tc.want)
		}
	}

	gets := []struct {
		actor   Actor
		name    string
		visible bool
	}{
		{admin, "tpl-b", true},
		{alice, "tpl-a", true},
		{alice, "tpl-old", true},
		{alice, "tpl-b", false},
		{bob, "tpl-a", false},
	}
	for _, tc := range gets {
		_, err := svc.Get(ctx, tc.actor, tc.name)
		if tc.visible {
			if err != nil {
				t.Errorf("%s get %s: %v", tc.actor.ID, tc.name, err)
			}
			continue
		}
		// 404 like a template that does not exist: no existence leak.
		if !apierror.IsNotFound(err) {
			t.Errorf("%s get %s: want 404, got %v", tc.actor.ID, tc.name, err)
		}
	}
}

// Every endpoint taking a template name answers a hidden template exactly
// like a missing one: the namespace preview and workspace creation must
// not turn into an existence oracle for the templates List/Get hide.
func TestWorkspaceEndpointsHideTemplates(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewWorkspaceService(gov.kube, testNS, gov.users, nil, gov.audit, nil,
		NewTemplateService(gov.kube, testNS, gov.audit, gov), "waas-test", 0)
	ctx := context.Background()
	alice := Actor{ID: "u-alice", Role: string(auth.RoleUser)}
	// sameAsMissing: same status and, name aside, the same message.
	sameAsMissing := func(hidden, missing error, is func(error) bool) bool {
		return is(hidden) && is(missing) &&
			strings.ReplaceAll(hidden.Error(), "tpl-b", "nope") == missing.Error()
	}

	_, missing := svc.NamespacePreview(ctx, alice, "nope", "")
	_, hidden := svc.NamespacePreview(ctx, alice, "tpl-b", "")
	if !sameAsMissing(hidden, missing, apierror.IsNotFound) {
		t.Errorf("preview: hidden must answer like missing, got %v / %v", hidden, missing)
	}
	if ns, err := svc.NamespacePreview(ctx, alice, "tpl-a", ""); err != nil || ns == "" {
		t.Errorf("preview of a visible template: %q, %v", ns, err)
	}
	// The preview resolves for the caller, so the admin must be a real user.
	if _, err := svc.NamespacePreview(ctx, Actor{ID: "u-bob", Role: string(auth.RoleAdmin)}, "tpl-b", ""); err != nil {
		t.Errorf("admin preview of any template: %v", err)
	}

	_, missing = svc.Create(ctx, alice, CreateWorkspaceInput{TemplateRef: "nope"})
	_, hidden = svc.Create(ctx, alice, CreateWorkspaceInput{TemplateRef: "tpl-b"})
	if !sameAsMissing(hidden, missing, apierror.IsBadRequest) {
		t.Errorf("create: hidden must answer like missing, got %v / %v", hidden, missing)
	}
	if _, err := svc.Create(ctx, alice, CreateWorkspaceInput{TemplateRef: "tpl-a"}); err != nil {
		t.Errorf("create from a visible template: %v", err)
	}
	// Visible only through her old workspace: creation still reaches the
	// admission webhook (absent here), which keeps its own policy denial.
	if _, err := svc.Create(ctx, alice, CreateWorkspaceInput{TemplateRef: "tpl-old"}); err != nil {
		t.Errorf("create from a referenced template must reach the webhook: %v", err)
	}
}
