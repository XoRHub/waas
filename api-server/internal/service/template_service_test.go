package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apiequality "k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// The protocols of a template whose test is not about them: as a REST
// input, as the leading fields of a JSON body, and on the CR.
var (
	vncOnly      = []TemplateProtocolInput{{Name: "vnc", Port: 5901}}
	vncProtocols = []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}}
)

const plainJSON = `{"name":"t","displayName":"T","os":"linux","image":"img:1","protocols":[{"name":"vnc","port":5901}],`

// onWindows turns a linux input into a KubeVirt VM one — the only OS
// where rdp is admitted, so every multi-guacd-protocol case lives there.
func onWindows(in TemplateInput) TemplateInput {
	in.OS = "windows"
	return in
}

// The agent block is the CR field verbatim: it reaches the spec, comes
// back on the read model, and is refused where admission refuses it.
func TestTemplateInputCarriesTheAgentBlock(t *testing.T) {
	in := TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1"}
	if err := json.Unmarshal([]byte(`{"protocols":[{"name":"kasmvnc","port":6901,"agent":{"enabled":false,"resources":{"limits":{"memory":"256Mi"}},"files":{"maxUploadSize":"2Gi"}}}]}`), &in); err != nil {
		t.Fatal(err)
	}
	spec, err := specFromInput(in)
	if err != nil {
		t.Fatal(err)
	}
	agent := spec.Protocols[0].Agent
	if agent.IsEnabled() || agent.MaxUploadBytes() != 2<<30 || agent.Resources.Limits.Memory().String() != "256Mi" {
		t.Fatalf("the agent block must reach the CR spec, got %+v", agent)
	}
	if got := templateToModel(&waasv1alpha2.WorkspaceTemplate{Spec: *spec}).Protocols[0].Agent; got != agent {
		t.Fatalf("the read model must carry the agent block, got %+v", got)
	}

	in.Protocols[0].Name, in.Protocols[0].Port = "selkies", 3000
	if _, err := specFromInput(in); err == nil || !strings.Contains(err.Error(), "the selkies protocol has no waas-agent") {
		t.Fatalf("an agent block on selkies must be refused, got %v", err)
	}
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
// would give first, because both call protocolrules.ValidateSpec.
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
		{
			"reserved claim label and rdp on linux",
			func() TemplateInput {
				in := homeClaimInput(waasv1alpha2.HomeVolumeClaimTemplate{Metadata: &waasv1alpha2.HomeVolumeMetadata{
					Labels: map[string]string{"waas.xorhub.io/retained": "true"}}})
				in.Protocols = []TemplateProtocolInput{{Name: "rdp", Port: 3389}}
				return in
			}(),
			"Bad Request: protocol rdp is only available on windows templates: in-cluster RDP is served by KubeVirt Windows VMs, linux templates use vnc, kasmvnc or selkies",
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
// reason alone).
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
			"protocols[kasmvnc].config must not set ",
		},
		{
			"config with the client-override flag",
			base("runtime_configuration:\n  allow_client_to_override_kasm_server_settings: true\n", kasm),
			"protocols[kasmvnc].config must not set ",
		},
		{"config with an unmanaged clipboard sub-key", base("data_loss_prevention:\n  clipboard:\n    server_to_client:\n      primary_clipboard_enabled: true\n", kasm), ""},
		{
			"config setting the policy-managed watermark text",
			base("data_loss_prevention:\n  watermark:\n    text:\n      template: hello\n", kasm),
			"protocols[kasmvnc].config must not set ",
		},
		{"config with an unmanaged watermark sub-key", base("data_loss_prevention:\n  watermark:\n    text:\n      font: auto\n", kasm), ""},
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

// homeClaimInput is a template input whose homeVolume carries only a
// claim template.
func homeClaimInput(claim waasv1alpha2.HomeVolumeClaimTemplate) TemplateInput {
	return TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly,
		HomeVolume: &waasv1alpha2.WorkspaceHomeVolume{VolumeClaimTemplate: &claim}}
}

// specFromInput mirrors the admission webhook's metadata denylist on the
// home claim metadata with 400s, and passes clean metadata to the CR spec
// verbatim. Create and Update both funnel through specFromInput, so this
// covers template creation AND edition through the API.
func TestTemplateInputValidatesHomeVolumeMetadata(t *testing.T) {
	withLabels := func(labels map[string]string) TemplateInput {
		return homeClaimInput(waasv1alpha2.HomeVolumeClaimTemplate{Metadata: &waasv1alpha2.HomeVolumeMetadata{Labels: labels}})
	}

	spec, err := specFromInput(withLabels(map[string]string{"recurring-job.longhorn.io/source": "enabled"}))
	if err != nil {
		t.Fatalf("Longhorn backup label must pass: %v", err)
	}
	if got := spec.HomeClaimTemplate().Meta().Labels["recurring-job.longhorn.io/source"]; got != "enabled" {
		t.Fatalf("homeVolume must reach the CR's claim metadata verbatim, got %+v", spec.HomeVolume)
	}

	_, err = specFromInput(withLabels(map[string]string{"waas.xorhub.io/retained": "true"}))
	if err == nil || !strings.Contains(err.Error(), "homeVolume.volumeClaimTemplate.metadata.labels") {
		t.Fatalf("reserved label must be a 400 naming the field, got %v", err)
	}

	badAnnotation := homeClaimInput(waasv1alpha2.HomeVolumeClaimTemplate{Metadata: &waasv1alpha2.HomeVolumeMetadata{
		Annotations: map[string]string{"kubernetes.io/change-cause": "x"},
	}})
	if _, err := specFromInput(badAnnotation); err == nil || !strings.Contains(err.Error(), "homeVolume.volumeClaimTemplate.metadata.annotations") {
		t.Fatalf("reserved annotation must be a 400 naming the field, got %v", err)
	}
}

// The REST homeVolume is the CR block: a JSON body lands in the CR spec
// verbatim and the template view carries it back.
func TestTemplateHomeVolumeFollowsTheCRShape(t *testing.T) {
	var in TemplateInput
	body := plainJSON + `"homeVolume":{
		"mountPath":"/data",
		"volumeClaimTemplate":{
			"metadata":{"labels":{"a.example.com/b":"c"}},
			"spec":{"accessModes":["ReadWriteMany"],"storageClassName":"longhorn","resources":{"requests":{"storage":"20Gi"}}}}}}`
	if err := json.Unmarshal([]byte(body), &in); err != nil {
		t.Fatal(err)
	}
	spec, err := specFromInput(in)
	if err != nil {
		t.Fatal(err)
	}
	claim := spec.HomeClaimTemplate()
	size := claim.Spec.Resources.Requests[corev1.ResourceStorage]
	if spec.HomeVolume.MountPath != "/data" || size.String() != "20Gi" ||
		claim.Spec.StorageClassName == nil || *claim.Spec.StorageClassName != "longhorn" ||
		len(claim.Spec.AccessModes) != 1 || claim.Spec.AccessModes[0] != corev1.ReadWriteMany ||
		claim.Meta().Labels["a.example.com/b"] != "c" {
		t.Fatalf("the homeVolume input must land in the CR as is, got %+v", spec.HomeVolume)
	}
	if m := templateToModel(&waasv1alpha2.WorkspaceTemplate{Spec: *spec}); !apiequality.Semantic.DeepEqual(m.HomeVolume, spec.HomeVolume) {
		t.Fatalf("the template view must carry the CR block, got %+v", m.HomeVolume)
	}

	// Nothing set, or only empty blocks: no homeVolume on the CR, nothing
	// in the view (defaults are the operator's, never written back).
	for _, empty := range []*waasv1alpha2.WorkspaceHomeVolume{
		nil,
		{},
		{VolumeClaimTemplate: &waasv1alpha2.HomeVolumeClaimTemplate{}},
	} {
		bare, err := specFromInput(TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly, HomeVolume: empty})
		if err != nil {
			t.Fatal(err)
		}
		if bare.HomeVolume != nil {
			t.Fatalf("an input without home settings must leave homeVolume unset, got %+v", bare.HomeVolume)
		}
		if m := templateToModel(&waasv1alpha2.WorkspaceTemplate{Spec: *bare}); m.HomeVolume != nil {
			t.Fatalf("the view must not invent home settings, got %+v", m.HomeVolume)
		}
	}

	// An empty storage class is unset: "" on a PVC is not the cluster
	// default but "no class", which the REST never writes.
	blank := ""
	unset, err := specFromInput(homeClaimInput(waasv1alpha2.HomeVolumeClaimTemplate{Spec: corev1.PersistentVolumeClaimSpec{
		StorageClassName: &blank, VolumeName: "pv-42",
	}}))
	if err != nil {
		t.Fatal(err)
	}
	if got := unset.HomeClaimTemplate().Spec; got.StorageClassName != nil || got.VolumeName != "pv-42" {
		t.Fatalf("an empty storage class must reach the CR as absent, got %+v", got)
	}

	// Only the mount path: no claim template is materialized.
	mountOnly, err := specFromInput(TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly,
		HomeVolume: &waasv1alpha2.WorkspaceHomeVolume{MountPath: "/data", VolumeClaimTemplate: &waasv1alpha2.HomeVolumeClaimTemplate{}}})
	if err != nil {
		t.Fatal(err)
	}
	if mountOnly.HomeVolume == nil || mountOnly.HomeVolume.MountPath != "/data" || mountOnly.HomeVolume.VolumeClaimTemplate != nil {
		t.Fatalf("an empty claim template must not be stored, got %+v", mountOnly.HomeVolume)
	}
}

// No protocol is synthesized any more: a create or an update declaring
// none is a 400 naming the field, the webhook's words, and writes nothing.
func TestTemplateWithoutProtocolsIsRefused(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	const want = "protocols: a template must declare at least one protocol"

	for _, protocols := range [][]TemplateProtocolInput{nil, {}} {
		in := TemplateInput{Name: "no-protocols", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: protocols}
		if _, err := svc.Create(ctx, admin, in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), want) {
			t.Fatalf("create without protocols: want a 400 saying %q, got %v", want, err)
		}
		if _, err := svc.Update(ctx, admin, "tpl-a", in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), want) {
			t.Fatalf("update without protocols: want a 400 saying %q, got %v", want, err)
		}
	}
	after := &waasv1alpha2.WorkspaceTemplate{}
	if err := gov.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "tpl-a"}, after); err != nil {
		t.Fatal(err)
	}
	if after.Spec.DisplayName == "T" || len(after.Spec.Protocols) == 0 {
		t.Fatalf("a refused update must write nothing, got %+v", after.Spec)
	}

	// A windows template declares rdp itself.
	in := TemplateInput{Name: "win", DisplayName: "W", OS: "windows", Image: "img:1",
		Protocols: []TemplateProtocolInput{{Name: "rdp", Port: 3389}}}
	if view, err := svc.Create(ctx, admin, in); err != nil || len(view.Protocols) != 1 || !view.Protocols[0].Default {
		t.Fatalf("an explicit rdp entry must be admitted and served as the default, got %+v, %v", view, err)
	}
}

// The refusals of the homeVolume input, as 400s naming the REST field.
func TestTemplateInputRefusals(t *testing.T) {
	relative := TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly,
		HomeVolume: &waasv1alpha2.WorkspaceHomeVolume{MountPath: "data"}}
	if _, err := specFromInput(relative); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "homeVolume.mountPath") {
		t.Fatalf("a relative mount path must be a 400 naming the field, got %v", err)
	}

	// What the CRD pattern refuses: a 400 here, not the cluster's Invalid.
	for _, path := range []string{"/", "/a", "/data/", "/da\x00ta"} {
		in := relative
		in.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{MountPath: path}
		if _, err := specFromInput(in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "homeVolume.mountPath") {
			t.Fatalf("mount path %q must be a 400 naming the field, got %v", path, err)
		}
	}

	// The input can express a Block claim since it carries the whole
	// spec: refused on create too, like the webhook.
	block := corev1.PersistentVolumeBlock
	blockClaim := homeClaimInput(waasv1alpha2.HomeVolumeClaimTemplate{Spec: corev1.PersistentVolumeClaimSpec{VolumeMode: &block}})
	if _, err := specFromInput(blockClaim); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "homeVolume.volumeClaimTemplate.spec.volumeMode") {
		t.Fatalf("a Block home claim must be a 400 naming the field, got %v", err)
	}

	// A malformed size never decodes.
	var in TemplateInput
	if err := json.Unmarshal([]byte(`{"homeVolume":{"volumeClaimTemplate":{"spec":{"resources":{"requests":{"storage":"ten"}}}}}}`), &in); err == nil {
		t.Fatal("a malformed storage quantity must fail the decode")
	}

	// The former flat fields are refused with their new place, never
	// silently dropped; their empty values are accepted.
	for field, want := range map[string]string{
		"homeSize":         "homeVolume.volumeClaimTemplate.spec.resources.requests.storage",
		"storageClassName": "homeVolume.volumeClaimTemplate.spec.storageClassName",
		"homeMountPath":    "homeVolume.mountPath",
	} {
		for value, refused := range map[string]bool{`"x"`: true, `""`: false} {
			var in TemplateInput
			body := plainJSON + `"` + field + `":` + value + `}`
			if err := json.Unmarshal([]byte(body), &in); err != nil {
				t.Fatal(err)
			}
			_, err := specFromInput(in)
			if refused && (!apierror.IsBadRequest(err) || !strings.Contains(err.Error(), field+" moved to "+want)) {
				t.Fatalf("%s=%s must be a 400 naming %s, got %v", field, value, want, err)
			}
			if !refused && err != nil {
				t.Fatalf("an empty %s must be accepted, got %v", field, err)
			}
		}
	}

	// A misspelled or misplaced claim key is refused, never dropped.
	for spec, unknown := range map[string]string{
		`{"storageClass":"longhorn"}`:                 "storageClass",
		`{"accessMode":["ReadWriteMany"]}`:            "accessMode",
		`{"apiVersion":"v1","spec":{}}`:               "apiVersion",
		`{"resources":{"request":{"storage":"1Gi"}}}`: "request",
	} {
		var in TemplateInput
		err := json.Unmarshal([]byte(`{"homeVolume":{"volumeClaimTemplate":{"spec":`+spec+`}}}`), &in)
		if err == nil || !strings.Contains(err.Error(), `homeVolume.volumeClaimTemplate.spec: json: unknown field "`+unknown+`"`) {
			t.Fatalf("%s must be refused naming %s, got %v", spec, unknown, err)
		}
	}

	// ... with a reason naming the field, as the portal showed before.
	for _, size := range []string{"10 GB", "ten"} {
		err := json.Unmarshal([]byte(`{"homeVolume":{"volumeClaimTemplate":{"spec":{"resources":{"requests":{"storage":"`+size+`"}}}}}}`), &in)
		if err == nil || err.Error() != "homeVolume.volumeClaimTemplate.spec.resources.requests.storage must be a valid quantity (e.g. 10Gi)" {
			t.Fatalf("size %q: got %v", size, err)
		}
	}
	if err := json.Unmarshal([]byte(`{"homeVolume":{"volumeClaimTemplate":{"spec":{"resources":{"requests":{"storage":"10Gi"}}}}}}`), &in); err != nil {
		t.Fatalf("a valid size must decode, got %v", err)
	}

	// The rest of the block is as strict, and every error names its own path.
	for block, want := range map[string]string{
		`{"volumeClaimTemplates":{}}`:                                                 `homeVolume: json: unknown field "volumeClaimTemplates"`,
		`{"emptyDir":{"sizeLimt":"2Gi"}}`:                                             `homeVolume.emptyDir: json: unknown field "sizeLimt"`,
		`{"volumeClaimTemplate":{"sepc":{}}}`:                                         `homeVolume.volumeClaimTemplate: json: unknown field "sepc"`,
		`{"volumeClaimTemplate":{"metadata":{"label":{}}}}`:                           `homeVolume.volumeClaimTemplate.metadata: json: unknown field "label"`,
		`{"emptyDir":{"sizeLimit":"ten"}}`:                                            `homeVolume.emptyDir.sizeLimit must be a valid quantity (e.g. 10Gi)`,
		`{"volumeClaimTemplate":{"spec":{"resources":{"limits":{"storage":"ten"}}}}}`: `homeVolume.volumeClaimTemplate.spec.resources.limits.storage must be a valid quantity (e.g. 10Gi)`,
	} {
		err := json.Unmarshal([]byte(`{"homeVolume":`+block+`}`), &TemplateInput{})
		if err == nil || err.Error() != want {
			t.Fatalf("%s: got %v, want %s", block, err, want)
		}
	}

	// The pre-v1alpha2 homeVolume.labels / .annotations would otherwise
	// decode into nothing and wipe the block: refused with their new place,
	// empty values accepted, the new shape unaffected.
	for key, want := range map[string]string{
		"labels":      "homeVolume.volumeClaimTemplate.metadata.labels",
		"annotations": "homeVolume.volumeClaimTemplate.metadata.annotations",
	} {
		for value, refused := range map[string]bool{`{"a":"b"}`: true, `{}`: false, `null`: false} {
			var in TemplateInput
			body := plainJSON + `"homeVolume":{"` + key + `":` + value + `}}`
			if err := json.Unmarshal([]byte(body), &in); err != nil {
				t.Fatal(err)
			}
			_, err := specFromInput(in)
			if refused && (!apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "homeVolume."+key+" moved to "+want)) {
				t.Fatalf("homeVolume.%s=%s must be a 400 naming %s, got %v", key, value, want, err)
			}
			if !refused && err != nil {
				t.Fatalf("an empty homeVolume.%s must be accepted, got %v", key, err)
			}
		}
	}
	var current TemplateInput
	if err := json.Unmarshal([]byte(plainJSON+`"homeVolume":{"mountPath":"/data","volumeClaimTemplate":{"metadata":{"labels":{"a.example.com/b":"c"}}}}}`), &current); err != nil {
		t.Fatal(err)
	}
	if spec, err := specFromInput(current); err != nil || spec.HomeVolume.MountPath != "/data" ||
		spec.HomeClaimTemplate().Meta().Labels["a.example.com/b"] != "c" {
		t.Fatalf("the new shape must be unaffected, got %+v, %v", spec, err)
	}
}

// storeHomeVolume sets tpl-a's homeVolume straight on the CR (as kubectl
// or GitOps would) and returns the stored template.
func storeHomeVolume(t *testing.T, kube client.Client, home *waasv1alpha2.WorkspaceHomeVolume) *waasv1alpha2.WorkspaceTemplate {
	t.Helper()
	ctx := context.Background()
	key := client.ObjectKey{Namespace: testNS, Name: "tpl-a"}
	stored := &waasv1alpha2.WorkspaceTemplate{}
	if err := kube.Get(ctx, key, stored); err != nil {
		t.Fatal(err)
	}
	stored.Spec.HomeVolume = home
	if err := kube.Update(ctx, stored); err != nil {
		t.Fatal(err)
	}
	if err := kube.Get(ctx, key, stored); err != nil {
		t.Fatal(err)
	}
	return stored
}

// viewAsInput is what the portal sends back for a served template: the
// view's homeVolume through JSON, as the browser carries it.
func viewAsInput(t *testing.T, view *model.WorkspaceTemplate) TemplateInput {
	t.Helper()
	in := TemplateInput{DisplayName: view.DisplayName, OS: "linux", Image: view.Image, Protocols: vncOnly}
	if view.HomeVolume != nil {
		raw, err := json.Marshal(view.HomeVolume)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &in.HomeVolume); err != nil {
			t.Fatal(err)
		}
	}
	return in
}

// A template whose home claim was written through the CR (fields the
// portal has no control for) is served, then saved back unchanged: the
// stored block is identical. One exception: an empty storage class is
// unset for the REST, so the view omits it and the save, which must not
// be refused, stores it absent.
func TestTemplateUpdateRoundTripsTheStoredHomeClaim(t *testing.T) {
	empty, snapshots := "", "snapshot.storage.k8s.io"
	for name, class := range map[string]*string{"explicit empty class": &empty, "no class": nil} {
		t.Run(name, func(t *testing.T) {
			gov := templateVisibilityFixture(t)
			svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
			ctx := context.Background()
			admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}

			before := storeHomeVolume(t, gov.kube, &waasv1alpha2.WorkspaceHomeVolume{
				MountPath: "/data",
				VolumeClaimTemplate: &waasv1alpha2.HomeVolumeClaimTemplate{
					Metadata: &waasv1alpha2.HomeVolumeMetadata{
						Labels:      map[string]string{"recurring-job.longhorn.io/source": "enabled"},
						Annotations: map[string]string{"backup.example.com/tier": "gold"},
					},
					Spec: corev1.PersistentVolumeClaimSpec{
						AccessModes:      []corev1.PersistentVolumeAccessMode{corev1.ReadWriteMany},
						VolumeName:       "pv-42",
						StorageClassName: class,
						Selector:         &metav1.LabelSelector{},
						DataSource:       &corev1.TypedLocalObjectReference{APIGroup: &snapshots, Kind: "VolumeSnapshot", Name: "golden"},
						Resources: corev1.VolumeResourceRequirements{
							Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("20Gi")},
						},
					},
				},
			}).Spec.HomeVolume

			view, err := svc.Get(ctx, admin, "tpl-a")
			if err != nil {
				t.Fatal(err)
			}
			if got := view.HomeVolume.VolumeClaimTemplate.Spec.StorageClassName; got != nil {
				t.Fatalf("the view must omit an unset storage class, got %q", *got)
			}
			in := viewAsInput(t, view)
			in.DisplayName = "Renamed"
			if _, err := svc.Update(ctx, admin, "tpl-a", in); err != nil {
				t.Fatalf("saving a served template back unchanged must pass: %v", err)
			}

			after := &waasv1alpha2.WorkspaceTemplate{}
			if err := gov.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "tpl-a"}, after); err != nil {
				t.Fatal(err)
			}
			if after.Spec.DisplayName != "Renamed" {
				t.Fatalf("the edit itself must land, got %q", after.Spec.DisplayName)
			}
			before.VolumeClaimTemplate.Spec.StorageClassName = nil
			if !apiequality.Semantic.DeepEqual(before, after.Spec.HomeVolume) {
				t.Fatalf("the round trip changed the stored homeVolume:\nbefore %+v\nafter  %+v", before.VolumeClaimTemplate, after.Spec.HomeVolume.VolumeClaimTemplate)
			}
		})
	}
}

// The webhook's home-claim update rules reach the API caller as 400s
// naming the REST field, before anything is written.
func TestTemplateUpdateHoldsTheHomeClaimRules(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	class := "longhorn"
	claimOf := func(size, class string) *waasv1alpha2.WorkspaceHomeVolume {
		return &waasv1alpha2.WorkspaceHomeVolume{VolumeClaimTemplate: &waasv1alpha2.HomeVolumeClaimTemplate{
			Spec: corev1.PersistentVolumeClaimSpec{
				StorageClassName: &class,
				Resources: corev1.VolumeResourceRequirements{
					Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)},
				},
			},
		}}
	}
	stored := storeHomeVolume(t, gov.kube, claimOf("20Gi", class))
	in := TemplateInput{DisplayName: "Rejected", OS: "linux", Image: stored.Spec.Image, Protocols: vncOnly}

	for want, home := range map[string]*waasv1alpha2.WorkspaceHomeVolume{
		"homeVolume.volumeClaimTemplate.spec.resources.requests.storage may only grow":  claimOf("10Gi", class),
		"homeVolume.volumeClaimTemplate.spec.storageClassName is immutable once set":    claimOf("20Gi", "ceph"),
		"homeVolume.volumeClaimTemplate.spec.storageClassName is immutable once set (w": nil,
	} {
		in.HomeVolume = home
		if _, err := svc.Update(ctx, admin, "tpl-a", in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), want) {
			t.Fatalf("want a 400 saying %q, got %v", want, err)
		}
	}
	after := &waasv1alpha2.WorkspaceTemplate{}
	if err := gov.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "tpl-a"}, after); err != nil {
		t.Fatal(err)
	}
	if after.Spec.DisplayName == "Rejected" || !apiequality.Semantic.DeepEqual(after.Spec.HomeVolume, stored.Spec.HomeVolume) {
		t.Fatalf("a refused update must write nothing, got %+v", after.Spec)
	}

	in.HomeVolume = claimOf("30Gi", class)
	if _, err := svc.Update(ctx, admin, "tpl-a", in); err != nil {
		t.Fatalf("growing the size must pass: %v", err)
	}
}

// A stored Block claim (applied with the webhook off) comes back in a
// portal save: the webhook's refusal, as a 400.
func TestTemplateUpdateRefusesAStoredBlockHomeClaim(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}

	mode := corev1.PersistentVolumeBlock
	storeHomeVolume(t, gov.kube, &waasv1alpha2.WorkspaceHomeVolume{VolumeClaimTemplate: &waasv1alpha2.HomeVolumeClaimTemplate{
		Spec: corev1.PersistentVolumeClaimSpec{VolumeMode: &mode},
	}})
	view, err := svc.Get(ctx, admin, "tpl-a")
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.Update(ctx, admin, "tpl-a", viewAsInput(t, view))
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
	if err == nil || !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "imageProfile.uid/gid: only the waas-agent of the kasmvnc protocol reads them") {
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
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{DisplayName: "A", Image: "reg/a/xfce:1", Protocols: vncProtocols},
		},
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "tpl-b"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{DisplayName: "B", Image: "reg/b:1", Protocols: vncProtocols},
		},
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "tpl-old"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{DisplayName: "Old", Image: "reg/b:1", Protocols: vncProtocols},
		},
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "ws-alice", Labels: map[string]string{waasv1alpha2.LabelOwner: "u-alice"}},
			Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "tpl-old"},
		},
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "ws-carol", Labels: map[string]string{waasv1alpha2.LabelOwner: "u-carol"}},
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

// A template restricted to groups the user is not in disappears from List,
// Get and the catalog's per-image template list, while admins keep it.
func TestTemplateAllowedGroupsHideFromUsers(t *testing.T) {
	gov := templateVisibilityFixture(t)
	ctx := context.Background()
	restricted := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "tpl-ops", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			DisplayName: "Ops", Image: "reg/a/ops:1", Protocols: vncProtocols, AllowedGroups: []string{"ops"},
		},
	}
	if err := gov.kube.Create(ctx, restricted); err != nil {
		t.Fatal(err)
	}
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	alice := Actor{ID: "u-alice", Role: string(auth.RoleUser)}

	got, err := svc.List(ctx, alice)
	if err != nil {
		t.Fatal(err)
	}
	if names := templateNames(got); !slices.Equal(names, []string{"tpl-a", "tpl-old"}) {
		t.Errorf("user list: got %v", names)
	}
	if _, err := svc.Get(ctx, alice, "tpl-ops"); !apierror.IsNotFound(err) {
		t.Errorf("user get: want 404, got %v", err)
	}
	catalog, err := gov.Catalog(ctx, alice)
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog) != 1 || !slices.Equal(catalog[0].Templates, []string{"tpl-a"}) {
		t.Errorf("catalog templates: got %+v", catalog)
	}

	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	all, err := svc.List(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(templateNames(all), "tpl-ops") {
		t.Errorf("admin must still see tpl-ops, got %v", templateNames(all))
	}
}

// The admin report of a user names the templates that user's own catalog
// offers: not the one a workspace of theirs still references, not the one
// kept to other groups, and none without a policy.
func TestEffectivePolicyListsTheUsersTemplates(t *testing.T) {
	gov := templateVisibilityFixture(t)
	ctx := context.Background()
	restricted := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "tpl-ops", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			DisplayName: "Ops", Image: "reg/a/ops:1", Protocols: vncProtocols, AllowedGroups: []string{"ops"},
		},
	}
	if err := gov.kube.Create(ctx, restricted); err != nil {
		t.Fatal(err)
	}

	for userID, want := range map[string][]string{"u-alice": {"tpl-a"}, "u-bob": {}} {
		report, err := gov.AdminEffectivePolicy(ctx, userID)
		if err != nil {
			t.Fatalf("%s: %v", userID, err)
		}
		if report.Templates == nil || !slices.Equal(report.Templates, want) {
			t.Errorf("%s: got %#v, want %v", userID, report.Templates, want)
		}
		catalog, err := gov.Catalog(ctx, Actor{ID: userID})
		if err != nil {
			t.Fatalf("%s: %v", userID, err)
		}
		own := []string{}
		for _, img := range catalog {
			own = append(own, img.Templates...)
		}
		slices.Sort(own)
		if !slices.Equal(report.Templates, own) {
			t.Errorf("%s: the report says %v, the user's catalog %v", userID, report.Templates, own)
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

// An entirely empty claim metadata block stays absent from what the
// api-server hands the Kubernetes client (encoding/json writes a struct
// value as {} whatever omitempty says), so a portal save never makes the
// stored CR drift from a GitOps manifest; set labels are kept.
func TestTemplateHomeClaimMetadataSerialisation(t *testing.T) {
	claimOf := func(t *testing.T, body string) map[string]any {
		t.Helper()
		var in TemplateInput
		if err := json.Unmarshal([]byte(body), &in); err != nil {
			t.Fatal(err)
		}
		spec, err := specFromInput(in)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(&waasv1alpha2.WorkspaceTemplate{Spec: *spec})
		if err != nil {
			t.Fatal(err)
		}
		var obj struct {
			Spec struct {
				HomeVolume struct {
					VolumeClaimTemplate map[string]any `json:"volumeClaimTemplate"`
				} `json:"homeVolume"`
			} `json:"spec"`
		}
		if err := json.Unmarshal(raw, &obj); err != nil {
			t.Fatal(err)
		}
		return obj.Spec.HomeVolume.VolumeClaimTemplate
	}
	const head = plainJSON + `"homeVolume":{"volumeClaimTemplate":{`
	const spec = `"spec":{"storageClassName":"longhorn"}}}}`

	for name, meta := range map[string]string{
		"no metadata":      ``,
		"empty metadata":   `"metadata":{},`,
		"empty label maps": `"metadata":{"labels":{},"annotations":{}},`,
		"null label sets":  `"metadata":{"labels":null},`,
	} {
		if claim := claimOf(t, head+meta+spec); claim == nil {
			t.Fatalf("%s: the claim must be stored", name)
		} else if _, present := claim["metadata"]; present {
			t.Errorf("%s: metadata must be absent from the stored claim, got %v", name, claim["metadata"])
		}
	}

	claim := claimOf(t, head+`"metadata":{"labels":{"a.example.com/b":"c"}},`+spec)
	if got, _ := json.Marshal(claim["metadata"]); string(got) != `{"labels":{"a.example.com/b":"c"}}` {
		t.Errorf("set labels must be kept, got %s", got)
	}
}

// A stored claim without metadata is saved back without it, even when the
// client echoes an empty block.
func TestTemplateUpdateKeepsAnAbsentClaimMetadataAbsent(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	storeHomeVolume(t, gov.kube, &waasv1alpha2.WorkspaceHomeVolume{VolumeClaimTemplate: &waasv1alpha2.HomeVolumeClaimTemplate{
		Spec: corev1.PersistentVolumeClaimSpec{VolumeName: "pv-42"},
	}})
	view, err := svc.Get(ctx, admin, "tpl-a")
	if err != nil {
		t.Fatal(err)
	}
	in := viewAsInput(t, view)
	in.HomeVolume.VolumeClaimTemplate.Metadata = &waasv1alpha2.HomeVolumeMetadata{Labels: map[string]string{}}
	if _, err := svc.Update(ctx, admin, "tpl-a", in); err != nil {
		t.Fatal(err)
	}
	after := &waasv1alpha2.WorkspaceTemplate{}
	if err := gov.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "tpl-a"}, after); err != nil {
		t.Fatal(err)
	}
	if after.Spec.HomeVolume.VolumeClaimTemplate.Metadata != nil {
		t.Fatalf("an empty metadata block must be stored absent, got %+v", after.Spec.HomeVolume.VolumeClaimTemplate.Metadata)
	}
}

// workload.sidecars / initContainers: the webhook's own rules
// (waasv1alpha2.WorkloadContainersViolation) as 400s.
func TestTemplateInputValidatesWorkloadContainers(t *testing.T) {
	input := func(os string, w waasv1alpha2.WorkspaceWorkload) TemplateInput {
		in := TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly, Workload: &w}
		if os == "windows" {
			in = onWindows(in)
			in.Protocols = []TemplateProtocolInput{{Name: "rdp", Port: 3389}}
		}
		return in
	}
	box := corev1.Container{Name: "proxy", Image: "busybox:1"}

	spec, err := specFromInput(input("linux", waasv1alpha2.WorkspaceWorkload{
		Sidecars: []corev1.Container{box}, InitContainers: []corev1.Container{{Name: "seed", Image: "busybox:1"}},
	}))
	if err != nil || len(spec.Workload.Sidecars) != 1 || len(spec.Workload.InitContainers) != 1 {
		t.Fatalf("valid containers must reach the spec, got %+v, %v", spec, err)
	}

	clash := box
	clash.Ports = []corev1.ContainerPort{{ContainerPort: 5901}}
	stray := box
	stray.VolumeMounts = []corev1.VolumeMount{{Name: "nope", MountPath: "/mnt"}}
	for name, tc := range map[string]struct {
		in   TemplateInput
		want string
	}{
		"reserved name":   {input("linux", waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{{Name: "desktop", Image: "busybox:1"}}}), "workload.sidecars[0].name"},
		"duplicate name":  {input("linux", waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{box}, InitContainers: []corev1.Container{box}}), "workload.initContainers[0].name"},
		"port collision":  {input("linux", waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{clash}}), "workload.sidecars[0].ports"},
		"unknown volume":  {input("linux", waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{stray}}), "workload.sidecars[0].volumeMounts"},
		"windows sidecar": {input("windows", waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{box}}), "os: windows"},
	} {
		if _, err := specFromInput(tc.in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: want a 400 naming %q, got %v", name, tc.want, err)
		}
	}
}

// sidecarOverhead is the quota math's own steady-state figure: the
// waas-agent (500m / 128Mi) plus the template's sidecars and
// restartable init containers; an init container run to completion is
// not in it.
func TestTemplateSidecarOverhead(t *testing.T) {
	limits := func(cpu, mem string) corev1.ResourceRequirements {
		return corev1.ResourceRequirements{Limits: corev1.ResourceList{
			corev1.ResourceCPU: resource.MustParse(cpu), corev1.ResourceMemory: resource.MustParse(mem)}}
	}
	always := corev1.ContainerRestartPolicyAlways
	kasm := []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901}}
	workload := &waasv1alpha2.WorkspaceWorkload{
		Sidecars: []corev1.Container{{Name: "proxy", Resources: limits("250m", "64Mi")}},
		InitContainers: []corev1.Container{
			{Name: "seed", Resources: limits("4", "1Gi")},
			{Name: "agent", RestartPolicy: &always, Resources: limits("250m", "64Mi")},
		},
	}
	for name, tc := range map[string]struct {
		spec waasv1alpha2.WorkspaceTemplateSpec
		want map[string]string
	}{
		"plain vnc":          {waasv1alpha2.WorkspaceTemplateSpec{Protocols: vncProtocols}, nil},
		"kasmvnc":            {waasv1alpha2.WorkspaceTemplateSpec{Protocols: kasm}, map[string]string{"cpu": "500m", "memory": "128Mi"}},
		"vnc with sidecars":  {waasv1alpha2.WorkspaceTemplateSpec{Protocols: vncProtocols, Workload: workload}, map[string]string{"cpu": "500m", "memory": "128Mi"}},
		"kasm with sidecars": {waasv1alpha2.WorkspaceTemplateSpec{Protocols: kasm, Workload: workload}, map[string]string{"cpu": "1", "memory": "256Mi"}},
	} {
		got := templateToModel(&waasv1alpha2.WorkspaceTemplate{Spec: tc.spec}).SidecarOverhead
		if !maps.Equal(got, tc.want) {
			t.Errorf("%s: sidecarOverhead = %v, want %v", name, got, tc.want)
		}
	}
}

// A template saved with a container lacking limits is saved, and says
// so: the webhook's own warning text, on create and on update.
func TestTemplateSaveWarnsOnUnboundedContainers(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	bounded := corev1.ResourceRequirements{Limits: corev1.ResourceList{
		corev1.ResourceCPU: resource.MustParse("100m"), corev1.ResourceMemory: resource.MustParse("64Mi")}}
	input := func(rr corev1.ResourceRequirements) TemplateInput {
		return TemplateInput{Name: "warned", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly,
			Workload: &waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{{Name: "proxy", Image: "busybox:1", Resources: rr}}}}
	}

	view, err := svc.Create(ctx, admin, input(corev1.ResourceRequirements{}))
	if err != nil {
		t.Fatal(err)
	}
	warnings := svc.Warnings(ctx, view)
	if len(warnings) != 1 || warnings[0] != view.WorkloadSpec.UnboundedContainersWarning() || !strings.Contains(warnings[0], ": proxy;") {
		t.Fatalf("create must return the shared warning naming proxy, got %v", warnings)
	}
	if view, err = svc.Update(ctx, admin, "warned", input(bounded)); err != nil || svc.Warnings(ctx, view) != nil {
		t.Fatalf("a bounded sidecar must save without a warning, got %v, %v", svc.Warnings(ctx, view), err)
	}
	if view, err = svc.Update(ctx, admin, "warned", input(corev1.ResourceRequirements{})); err != nil || len(svc.Warnings(ctx, view)) != 1 {
		t.Fatalf("update must warn too, got %v, %v", svc.Warnings(ctx, view), err)
	}
	// No workload block at all: nothing to warn about.
	if w := svc.Warnings(ctx, &model.WorkspaceTemplate{}); w != nil {
		t.Fatalf("no workload, no warning, got %v", w)
	}
}

// The webhook's shared-namespace Pod Security warning, for the REST caller.
func TestTemplateSaveWarnsOnSharedNamespacePodSecurity(t *testing.T) {
	gov := templateVisibilityFixture(t)
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	input := func(name string, enforce waasv1alpha2.PodSecurityLevel) TemplateInput {
		return TemplateInput{Name: name, DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly,
			Placement: &waasv1alpha2.WorkspacePlacement{PodSecurity: &waasv1alpha2.PodSecuritySpec{Enforce: enforce}}}
	}
	if _, err := svc.Create(ctx, admin, input("dev", "baseline")); err != nil {
		t.Fatal(err)
	}
	view, err := svc.Create(ctx, admin, input("prod", "restricted"))
	if err != nil {
		t.Fatal(err)
	}
	if w := svc.Warnings(ctx, view); len(w) != 1 || !strings.Contains(w[0], `"dev" (baseline)`) {
		t.Fatalf("want the shared-namespace warning naming dev, got %v", w)
	}
	if view, err = svc.Update(ctx, admin, "prod", input("prod", "baseline")); err != nil || svc.Warnings(ctx, view) != nil {
		t.Fatalf("same level: no warning, got %v, %v", svc.Warnings(ctx, view), err)
	}
}

// Template groups are OR within the list, AND with the image's groups, and
// a workspace the user already owns keeps its template visible.
func TestTemplateAllowedGroupsMatrix(t *testing.T) {
	gov := newGovernanceFixture(t,
		[]model.User{
			{ID: "u-plain", Username: "plain"},
			{ID: "u-ops", Username: "opsy", Groups: []string{"ops"}},
			{ID: "u-both", Username: "both", Groups: []string{"ops", "eng"}},
		},
		[]waasv1alpha2.WorkspacePolicy{pol("all", 10, 5,
			userSubject("plain"), userSubject("opsy"), userSubject("both"))})
	ctx := context.Background()
	objs := []client.Object{
		&waasv1alpha2.WorkspaceImage{
			ObjectMeta: metav1.ObjectMeta{Name: "img-open"},
			Spec:       waasv1alpha2.WorkspaceImageSpec{DisplayName: "Open", Registry: "reg/open/", Enabled: true},
		},
		&waasv1alpha2.WorkspaceImage{
			ObjectMeta: metav1.ObjectMeta{Name: "img-eng"},
			Spec:       waasv1alpha2.WorkspaceImageSpec{DisplayName: "Eng", Registry: "reg/eng/", Enabled: true, AllowedGroups: []string{"eng"}},
		},
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "tpl-ops"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{DisplayName: "Ops", Image: "reg/open/ops:1", Protocols: vncProtocols, AllowedGroups: []string{"ops"}},
		},
		&waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "tpl-ops-eng"},
			Spec:       waasv1alpha2.WorkspaceTemplateSpec{DisplayName: "OpsEng", Image: "reg/eng/ops:1", Protocols: vncProtocols, AllowedGroups: []string{"ops"}},
		},
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "ws-plain", Labels: map[string]string{waasv1alpha2.LabelOwner: "u-plain"}},
			Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "tpl-ops"},
		},
	}
	for _, o := range objs {
		o.SetNamespace(testNS)
		if err := gov.kube.Create(ctx, o); err != nil {
			t.Fatalf("seeding %s: %v", o.GetName(), err)
		}
	}
	svc := NewTemplateService(gov.kube, testNS, gov.audit, gov)

	cases := []struct {
		who  string
		want []string
	}{
		// plain keeps tpl-ops only through the workspace it already owns.
		{"u-plain", []string{"tpl-ops"}},
		{"u-ops", []string{"tpl-ops"}},
		{"u-both", []string{"tpl-ops", "tpl-ops-eng"}},
	}
	for _, tc := range cases {
		actor := Actor{ID: tc.who, Role: string(auth.RoleUser)}
		got, err := svc.List(ctx, actor)
		if err != nil {
			t.Fatal(err)
		}
		if names := templateNames(got); !slices.Equal(names, tc.want) {
			t.Errorf("%s list: got %v, want %v", tc.who, names, tc.want)
		}
		for _, name := range tc.want {
			if _, err := svc.Get(ctx, actor, name); err != nil {
				t.Errorf("%s get %s: %v", tc.who, name, err)
			}
		}
	}

	// Catalog: only the image's own groups gate it; templates inside are filtered by theirs.
	catalog, err := gov.Catalog(ctx, Actor{ID: "u-ops", Role: string(auth.RoleUser)})
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog) != 1 || !slices.Equal(catalog[0].Templates, []string{"tpl-ops"}) {
		t.Errorf("ops catalog: got %+v", catalog)
	}
}

// Rules the admission webhook states too, as 400s naming the field.
func TestTemplateInputSharedRefusals(t *testing.T) {
	reserved := map[string]string{"waas.xorhub.io/retained": "true"}
	for want, edit := range map[string]func(*TemplateInput){
		"schedule: ": func(in *TemplateInput) {
			in.Schedule = &waasv1alpha2.WorkspaceSchedule{Uptime: []string{"0 8 * * *"}}
		},
		"placement.namespace: ": func(in *TemplateInput) {
			in.Placement = &waasv1alpha2.WorkspacePlacement{Namespace: "ws-{nope}"}
		},
		"placement.namespaceLabels: ": func(in *TemplateInput) {
			in.Placement = &waasv1alpha2.WorkspacePlacement{NamespaceLabels: reserved}
		},
		"placement.namespaceAnnotations: ": func(in *TemplateInput) {
			in.Placement = &waasv1alpha2.WorkspacePlacement{NamespaceAnnotations: reserved}
		},
		"workload.labels: ": func(in *TemplateInput) {
			in.Workload = &waasv1alpha2.WorkspaceWorkload{Labels: reserved}
		},
		"workload.annotations: ": func(in *TemplateInput) {
			in.Workload = &waasv1alpha2.WorkspaceWorkload{Annotations: reserved}
		},
	} {
		in := TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly}
		edit(&in)
		if _, err := specFromInput(in); !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "Bad Request: "+want) {
			t.Errorf("%s got %v", want, err)
		}
	}
}

// The template webhook's refusal is a Forbidden: only its tag is the
// caller's 400, any other Forbidden (RBAC) stays a server error.
func TestTemplateWebhookRefusalIsBadRequest(t *testing.T) {
	gov := templateVisibilityFixture(t)
	var refusal error
	kube := interceptor.NewClient(gov.kube.(client.WithWatch), interceptor.Funcs{
		Create: func(context.Context, client.WithWatch, client.Object, ...client.CreateOption) error { return refusal },
		Update: func(context.Context, client.WithWatch, client.Object, ...client.UpdateOption) error { return refusal },
	})
	svc := NewTemplateService(kube, testNS, gov.audit, gov)
	ctx := context.Background()
	admin := Actor{ID: "admin1", Role: string(auth.RoleAdmin)}
	in := TemplateInput{Name: "new", DisplayName: "T", OS: "linux", Image: "img:1", Protocols: vncOnly}

	const prefix = `admission webhook "vworkspacetemplate.waas.xorhub.io" denied the request: `
	for message, webhook := range map[string]bool{prefix + "[InvalidTemplate] nope": true, "rbac says no": false} {
		refusal = apierrors.NewForbidden(schema.GroupResource{Resource: "workspacetemplates"}, "new", errors.New(message))
		_, createErr := svc.Create(ctx, admin, in)
		_, updateErr := svc.Update(ctx, admin, "tpl-a", in)
		for _, err := range []error{createErr, updateErr} {
			var p *apierror.Problem
			if webhook && (!errors.As(err, &p) || p.Status != 400 || p.Detail != "[InvalidTemplate] nope") {
				t.Fatalf("%q: want a 400 carrying the message, got %v", message, err)
			}
			if !webhook && (errors.As(err, &p) || !apierrors.IsForbidden(err)) {
				t.Fatalf("%q: want the cluster error untouched, got %v", message, err)
			}
		}
	}
}

// A home bigger than its template is reported: on save, and on the fleet
// listing only.
func TestOversizedHomeVolumes(t *testing.T) {
	gov := templateVisibilityFixture(t)
	ctx := context.Background()
	admin := Actor{ID: "u-alice", Role: string(auth.RoleAdmin)}
	lists := map[string]int{}
	kube := interceptor.NewClient(gov.kube.(client.WithWatch), interceptor.Funcs{
		List: func(ctx context.Context, c client.WithWatch, list client.ObjectList, opts ...client.ListOption) error {
			lists[fmt.Sprintf("%T", list)]++
			return c.List(ctx, list, opts...)
		},
	})
	templates := NewTemplateService(kube, testNS, gov.audit, gov)
	svc := NewWorkspaceService(kube, testNS, gov.users, nil, gov.audit, nil, templates, "waas-test", time.Minute)
	// attach points a workspace of tpl-old at a new 500Gi volume.
	attach := func(workspace, owner, volume string) *waasv1alpha2.Workspace {
		t.Helper()
		ws := &waasv1alpha2.Workspace{}
		if err := gov.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: workspace}, ws); err != nil {
			t.Fatal(err)
		}
		ws.Spec.Owner, ws.Spec.TemplateRef, ws.Spec.HomeVolumeName = owner, "tpl-old", volume
		if err := gov.kube.Update(ctx, ws); err != nil {
			t.Fatal(err)
		}
		if err := gov.kube.Create(ctx, &corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Namespace: testNS, Name: volume, Labels: map[string]string{waasv1alpha2.LabelOwner: owner}},
			Spec: corev1.PersistentVolumeClaimSpec{Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("500Gi")},
			}},
		}); err != nil {
			t.Fatal(err)
		}
		return ws
	}
	fleetRow := func(all bool) model.Workspace {
		t.Helper()
		list, err := svc.List(ctx, admin, all)
		if err != nil {
			t.Fatal(err)
		}
		i := slices.IndexFunc(list, func(w model.Workspace) bool { return w.Name == "ws-alice" })
		if i < 0 {
			t.Fatalf("all=%v: ws-alice missing from %+v", all, list)
		}
		return list[i]
	}
	warnings := func(want string) {
		t.Helper()
		if w := templates.Warnings(ctx, &model.WorkspaceTemplate{Name: "tpl-old"}); !slices.Equal(w, []string{want}) {
			t.Fatalf("want %q, got %v", want, w)
		}
	}
	declared := waasv1alpha2.DefaultHomeSize

	ws := attach("ws-alice", "u-alice", "big")
	// Not provisioned yet: no volume on the row to flag.
	if v := fleetRow(true).HomeVolume; v != nil {
		t.Fatalf("no status.pvcName, no home volume, got %+v", v)
	}
	ws.Status.PVCName = "big"
	if err := gov.kube.Status().Update(ctx, ws); err != nil {
		t.Fatal(err)
	}
	warnings("1 home volume is larger than " + declared + " and keeps its size")

	for all, volume := range map[bool]model.HomeVolumeInfo{
		true:  {Name: "big", Size: "500Gi", TemplateSize: declared},
		false: {Name: "big"},
	} {
		clear(lists)
		if v := fleetRow(all).HomeVolume; v == nil || *v != volume {
			t.Fatalf("all=%v: want %+v, got %+v", all, volume, v)
		}
		for _, kind := range []string{"*v1alpha2.WorkspaceList", "*v1alpha2.WorkspaceTemplateList"} {
			if lists[kind] != 1 {
				t.Errorf("all=%v: %s listed %d times, want once", all, kind, lists[kind])
			}
		}
	}

	attach("ws-carol", "u-carol", "big-too")
	warnings("2 home volumes are larger than " + declared + " and keep their size")

	if _, err := templates.Update(ctx, admin, "tpl-old", TemplateInput{
		DisplayName: "Old", OS: "linux", Image: "reg/b:1", Protocols: vncOnly,
		HomeVolume: &waasv1alpha2.WorkspaceHomeVolume{VolumeClaimTemplate: &waasv1alpha2.HomeVolumeClaimTemplate{
			Spec: corev1.PersistentVolumeClaimSpec{Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("100Gi")},
			}},
		}},
	}); err != nil {
		t.Fatal(err)
	}
	warnings("2 home volumes are larger than 100Gi and keep their size")
}
