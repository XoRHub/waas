package v1alpha2

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"
	"sigs.k8s.io/controller-runtime/pkg/webhook/admission"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/golden"
	sharedprotocol "github.com/xorhub/waas/shared/protocol"
)

func tplWith(protocols ...waasv1alpha2.WorkspaceProtocol) *waasv1alpha2.WorkspaceTemplate {
	return &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "t", Namespace: "ns"},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			DisplayName: "T", OS: waasv1alpha2.OSLinux, Image: "img:1",
			Protocols: protocols,
		},
	}
}

// plainTpl is a valid template for the cases that are not about protocols.
func plainTpl() *waasv1alpha2.WorkspaceTemplate {
	return tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901})
}

// windowsTplWith is tplWith for a KubeVirt VM template — the only OS
// where rdp is admitted.
func withProfile(tpl *waasv1alpha2.WorkspaceTemplate, profile waasv1alpha2.ImageProfile) *waasv1alpha2.WorkspaceTemplate {
	tpl.Spec.ImageProfile = &profile
	return tpl
}

func windowsTplWith(protocols ...waasv1alpha2.WorkspaceProtocol) *waasv1alpha2.WorkspaceTemplate {
	tpl := tplWith(protocols...)
	tpl.Spec.OS = waasv1alpha2.OSWindows
	return tpl
}

func TestTemplateWebhookValidatesParamsAgainstRegistry(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()

	cases := []struct {
		name    string
		tpl     *waasv1alpha2.WorkspaceTemplate
		wantErr string
	}{
		{
			"valid vnc params",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Params: map[string]string{"color-depth": "16"}, UserParams: []string{"read-only"}}),
			"",
		},
		{
			"no protocols",
			tplWith(),
			"must declare at least one protocol",
		},
		{
			"unknown param",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Params: map[string]string{"bogus": "1"}}),
			"not a registered",
		},
		{
			"platform param in template",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Params: map[string]string{"password": "hunter2"}}),
			"platform-owned",
		},
		{
			"bad value",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Params: map[string]string{"color-depth": "12"}}),
			"must be one of",
		},
		{
			"platform param delegated to users",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, UserParams: []string{"password"}}),
			"cannot be delegated",
		},
		{
			// cat: selectors are valid userParams entries, not unknown
			// param names — including next to a name of the same category
			// (additive, redundant but never contradictory).
			"category selector in userParams",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, UserParams: []string{"cat:audio", "audio-servername", "color-depth"}}),
			"",
		},
		{
			"unknown category selector",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, UserParams: []string{"cat:bogus"}}),
			"unknown category",
		},
		{
			"duplicate protocol",
			tplWith(
				waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901},
				waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5902},
			),
			"declared twice",
		},
		{
			"two defaults",
			windowsTplWith(
				waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389, Default: true},
				waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Default: true},
			),
			"at most one",
		},
		{
			"clean kasmvnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Default: true}),
			"",
		},
		{
			// The guacd protocols combine freely between themselves —
			// where both are admitted, i.e. on a windows VM.
			"vnc + rdp on windows",
			windowsTplWith(
				waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389, Default: true},
				waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901},
			),
			"",
		},
		{
			// In-cluster RDP only exists for KubeVirt Windows VMs.
			"rdp on linux",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389}),
			"only available on windows",
		},
		{
			"rdp next to vnc on linux",
			tplWith(
				waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Default: true},
				waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389},
			),
			"only available on windows",
		},
		{
			"rdp on windows",
			windowsTplWith(waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389, Default: true}),
			"",
		},
		{
			// kasmvnc is exclusive: it bypasses guacd and its generated
			// password would collide with the desktop one (VNC_PW, shared
			// pod-copy Secret name).
			"kasmvnc combined with vnc",
			tplWith(
				waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901},
				waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901},
			),
			"kasmvnc cannot be combined",
		},
		{
			// Entry order must not matter to the exclusivity rule.
			"vnc combined with kasmvnc",
			tplWith(
				waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901},
				waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901},
			),
			"kasmvnc cannot be combined",
		},
		{
			// kasmvnc bypasses guacd: no guacd param may be attached.
			"kasmvnc with guacd params",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Params: map[string]string{"color-depth": "16"}}),
			"not a registered",
		},
		{
			"kasmvnc with delegated params",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, UserParams: []string{"read-only"}}),
			"not a registered",
		},
		{
			"showSidebar option on vnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Options: map[string]string{"showSidebar": "true"}}),
			"the vnc protocol takes no options",
		},
		{
			"showSidebar option on kasmvnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Options: map[string]string{"showSidebar": "true"}}),
			"",
		},
		{
			"unknown option on kasmvnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Options: map[string]string{"sidebar": "true"}}),
			"allowed: showSidebar",
		},
		{
			"option that is not a boolean",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Options: map[string]string{"showSidebar": "yes"}}),
			`must be "true" or "false"`,
		},
		{
			// Only a protocol with a waas-agent takes an agent block.
			"agent block on selkies",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "selkies", Port: 3000, Agent: &waasv1alpha2.ProtocolAgent{}}),
			"the selkies protocol has no waas-agent",
		},
		{
			"agent turned off on kasmvnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Agent: &waasv1alpha2.ProtocolAgent{Enabled: ptr.To(false)}}),
			"",
		},
		{
			// A guacd protocol is tuned through params, not a config file.
			"config on vnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Config: "desktop: {}"}),
			"reads no config file",
		},
		{
			"config on kasmvnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Config: "desktop: {}"}),
			"",
		},
		{
			// The operator owns the clipboard enable flags — an admin who
			// sets them here would be silently overridden, so refuse.
			"kasmvnc config setting a policy-managed clipboard key",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Config: "data_loss_prevention:\n  clipboard:\n    server_to_client:\n      enabled: true\n"}),
			"protocols[kasmvnc].config must not set ",
		},
		{
			// Non-managed clipboard sub-keys stay the admin's to tune.
			"kasmvnc config with only unmanaged clipboard sub-keys",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Config: "data_loss_prevention:\n  clipboard:\n    server_to_client:\n      primary_clipboard_enabled: true\n"}),
			"",
		},
		{
			// The watermark image would crash Xvnc next to a policy text
			// watermark (vncserver refuses both at once); the text key is
			// the policy's. Other watermark sub-keys stay the admin's.
			"kasmvnc config setting the watermark image",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Config: "data_loss_prevention:\n  watermark:\n    image: /etc/kasmvnc/logo.png\n"}),
			"protocols[kasmvnc].config must not set ",
		},
		{
			"kasmvnc config with only unmanaged watermark sub-keys",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Config: "data_loss_prevention:\n  watermark:\n    text:\n      font: auto\n"}),
			"",
		},
		{
			// Same trap for the side-service toggles the operator stamps.
			"kasmvnc template env setting an operator-owned side-service toggle",
			func() *waasv1alpha2.WorkspaceTemplate {
				tpl := tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901})
				tpl.Spec.Env = []corev1.EnvVar{{Name: "KASM_SVC_PRINTER", Value: "1"}}
				return tpl
			}(),
			"must not set KASM_SVC_PRINTER",
		},
		{
			"vnc template env with a kasmweb toggle (inert, not operator-owned there)",
			func() *waasv1alpha2.WorkspaceTemplate {
				tpl := tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901})
				tpl.Spec.Env = []corev1.EnvVar{{Name: "KASM_SVC_PRINTER", Value: "1"}}
				return tpl
			}(),
			"",
		},
		{
			"kasmvnc config with the client-override flag",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Config: "runtime_configuration:\n  allow_client_to_override_kasm_server_settings: true\n"}),
			"protocols[kasmvnc].config must not set ",
		},
		{
			"kasmvnc config with invalid YAML",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, Config: "data_loss_prevention: [unterminated\n"}),
			"not valid YAML",
		},
		{
			"kasmvnc on windows",
			func() *waasv1alpha2.WorkspaceTemplate {
				tpl := tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901})
				tpl.Spec.OS = waasv1alpha2.OSWindows
				return tpl
			}(),
			"not available on windows",
		},
		{
			"audio port on vnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, ExposeAudioPort: true, Params: map[string]string{"enable-audio": "true"}}),
			"",
		},
		{
			// The PulseAudio port only serves guacd's VNC audio path.
			"audio port on kasmvnc",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901, ExposeAudioPort: true}),
			"only the vnc protocol",
		},
		{
			// A protocol squatting 4713 would duplicate the pod/Service port.
			"audio port colliding with a protocol port",
			windowsTplWith(
				waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, ExposeAudioPort: true},
				waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 4713},
			),
			"collides with the exposed PulseAudio port",
		},
		{
			// The image profile (ADR 0005 § 5): accepted where it is read.
			"image profile on kasmvnc",
			withProfile(tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901}), waasv1alpha2.ImageProfile{User: "kasm-admin", UID: ptr.To[int64](1001), GID: ptr.To[int64](1001)}),
			"",
		},
		{
			// The user lands in an HTTP Basic pair: no colon.
			"image profile user with a colon",
			withProfile(tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901}), waasv1alpha2.ImageProfile{User: "a:b"}),
			"imageProfile.user: must be",
		},
		{
			"image profile uid out of bounds",
			withProfile(tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901}), waasv1alpha2.ImageProfile{UID: ptr.To[int64](0)}),
			"must be within 1..2147483647",
		},
		{
			// Only the waas-agent reads uid/gid.
			"image profile uid/gid without kasmvnc",
			withProfile(tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901}), waasv1alpha2.ImageProfile{GID: ptr.To[int64](1001)}),
			"only the waas-agent of the kasmvnc protocol reads them",
		},
		{
			// rdp has no default user to replace.
			"image profile user on rdp only",
			withProfile(windowsTplWith(waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389}), waasv1alpha2.ImageProfile{User: "alice"}),
			"no protocol of this template has a default user",
		},
		{
			// The linuxserver.io images have no authentication without
			// PASSWORD, and a credentials Secret alone sets none.
			"selkies credentialsSecretRef without a PASSWORD env",
			tplWith(waasv1alpha2.WorkspaceProtocol{Name: "selkies", Port: 3000, CredentialsSecretRef: "creds"}),
			"must set a non-empty PASSWORD env",
		},
	}
	// The full user-visible messages (reason prefix included) are pinned
	// verbatim in a golden: the protocol-driver refactor (docs/adr/0005)
	// must not reword them.
	messages := map[string]string{}
	rejections := 0
	for _, tc := range cases {
		_, err := v.ValidateCreate(ctx, tc.tpl)
		if tc.wantErr == "" && err != nil {
			t.Errorf("%s: unexpected error: %v", tc.name, err)
		}
		if tc.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tc.wantErr)) {
			t.Errorf("%s: expected error containing %q, got %v", tc.name, tc.wantErr, err)
		}
		if tc.wantErr != "" && err != nil {
			msg := err.Error()
			// Past the operator's own wording comes the YAML parser's text:
			// a dependency bump must not turn this golden red.
			if i := strings.Index(msg, "not valid YAML:"); i >= 0 {
				msg = msg[:i+len("not valid YAML:")]
			}
			messages[tc.name] = msg
			rejections++
		}
	}
	if len(messages) != rejections {
		t.Fatalf("%d rejecting cases but %d golden entries: case names must be unique", rejections, len(messages))
	}
	raw, err := json.MarshalIndent(messages, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	golden.Assert(t, filepath.Join("testdata", "golden", "template-rejections.json"), append(raw, '\n'))
}

func TestTemplateWebhookValidatesPlacement(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()

	good := plainTpl()
	good.Spec.Placement = &waasv1alpha2.WorkspacePlacement{Namespace: "waas-{user}"}
	if _, err := v.ValidateCreate(ctx, good); err != nil {
		t.Fatalf("valid placement pattern must pass: %v", err)
	}

	badPattern := plainTpl()
	badPattern.Spec.Placement = &waasv1alpha2.WorkspacePlacement{Namespace: "WAAS-{user}"}
	if _, err := v.ValidateCreate(ctx, badPattern); err == nil || !strings.Contains(err.Error(), "placement.namespace") {
		t.Fatalf("invalid literal in pattern must be denied, got %v", err)
	}

	badLabel := plainTpl()
	badLabel.Spec.Placement = &waasv1alpha2.WorkspacePlacement{
		Namespace:       "waas-{user}",
		NamespaceLabels: map[string]string{"pod-security.kubernetes.io/enforce": "privileged"},
	}
	if _, err := v.ValidateCreate(ctx, badLabel); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Fatalf("PSA escalation through namespaceLabels must be denied, got %v", err)
	}

	badWorkload := plainTpl()
	badWorkload.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
		Annotations: map[string]string{"sidecar.istio.io/inject": "true"},
	}
	if _, err := v.ValidateCreate(ctx, badWorkload); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Fatalf("injector annotations must be denied, got %v", err)
	}
}

func TestTemplateWebhookValidatesHomeVolumeMetadata(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()

	// The driving use case: Longhorn recurring-job enrollment by labels.
	good := plainTpl()
	good.Spec.EnsureHomeClaimTemplate().Metadata = &waasv1alpha2.HomeVolumeMetadata{Labels: map[string]string{
		"recurring-job.longhorn.io/source":             "enabled",
		"recurring-job-group.longhorn.io/backup-daily": "enabled",
	}}
	if _, err := v.ValidateCreate(ctx, good); err != nil {
		t.Fatalf("Longhorn backup labels must pass: %v", err)
	}

	badLabel := plainTpl()
	badLabel.Spec.EnsureHomeClaimTemplate().Metadata = &waasv1alpha2.HomeVolumeMetadata{Labels: map[string]string{"waas.xorhub.io/retained": "true"}}
	if _, err := v.ValidateCreate(ctx, badLabel); err == nil || !strings.Contains(err.Error(), "homeVolume.volumeClaimTemplate.metadata.labels") {
		t.Fatalf("platform label through the home claim's labels must be denied, got %v", err)
	}

	badAnnotation := plainTpl()
	badAnnotation.Spec.EnsureHomeClaimTemplate().Metadata = &waasv1alpha2.HomeVolumeMetadata{Annotations: map[string]string{"kubectl.kubernetes.io/last-applied-configuration": "{}"}}
	if _, err := v.ValidateCreate(ctx, badAnnotation); err == nil || !strings.Contains(err.Error(), "homeVolume.volumeClaimTemplate.metadata.annotations") {
		t.Fatalf("reserved annotation through the home claim's annotations must be denied, got %v", err)
	}
}

// homeClaim returns a template whose home claim pins class and size
// ("" leaves either unset).
func homeClaim(class, size string) *waasv1alpha2.WorkspaceTemplate {
	tpl := plainTpl()
	claim := tpl.Spec.EnsureHomeClaimTemplate()
	if class != "" {
		claim.Spec.StorageClassName = &class
	}
	if size != "" {
		claim.Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)}
	}
	return tpl
}

// The home claim follows PVC semantics on template UPDATE: the storage
// class is immutable once set, the size only grows.
func TestTemplateWebhookHomeClaimUpdateRules(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()

	for name, tc := range map[string]struct {
		old, new *waasv1alpha2.WorkspaceTemplate
		denied   string // substring of the refusal, "" = admitted
	}{
		"unchanged":                  {homeClaim("longhorn", "20Gi"), homeClaim("longhorn", "20Gi"), ""},
		"class unset to set, once":   {homeClaim("", "20Gi"), homeClaim("longhorn", "20Gi"), ""},
		"class changed":              {homeClaim("longhorn", "20Gi"), homeClaim("ceph", "20Gi"), "storageClassName is immutable"},
		"class set to unset":         {homeClaim("longhorn", "20Gi"), homeClaim("", "20Gi"), "storageClassName is immutable"},
		"size grows":                 {homeClaim("", "20Gi"), homeClaim("", "30Gi"), ""},
		"size shrinks":               {homeClaim("", "20Gi"), homeClaim("", "10Gi"), "may only grow"},
		"size unset to above 10Gi":   {homeClaim("", ""), homeClaim("", "20Gi"), ""},
		"size unset to below 10Gi":   {homeClaim("", ""), homeClaim("", "5Gi"), "may only grow"},
		"size set to unset (= 10Gi)": {homeClaim("", "20Gi"), homeClaim("", ""), "may only grow"},
		"no homeVolume at all":       {plainTpl(), plainTpl(), ""},
		"homeVolume dropped (class)": {homeClaim("longhorn", ""), plainTpl(), "storageClassName is immutable"},
	} {
		_, err := v.ValidateUpdate(ctx, tc.old, tc.new)
		switch {
		case tc.denied == "" && err != nil:
			t.Errorf("%s: must be admitted, got %v", name, err)
		case tc.denied != "" && (err == nil || !strings.Contains(err.Error(), tc.denied)):
			t.Errorf("%s: must be denied with %q, got %v", name, tc.denied, err)
		}
	}

	// CREATE has no previous state: any class and size are admitted.
	if _, err := v.ValidateCreate(ctx, homeClaim("ceph", "1Gi")); err != nil {
		t.Fatalf("create must not apply the update rules: %v", err)
	}
}

// An explicit `storageClassName: ""` is refused at admission, except on a
// template that already stores one, which must never be wedged.
func TestTemplateWebhookRefusesAnEmptyHomeStorageClass(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()
	const refusal = "does not support an empty storage class"
	// emptyClass is a template whose home claim carries an explicit "".
	emptyClass := func() *waasv1alpha2.WorkspaceTemplate {
		tpl := plainTpl()
		tpl.Spec.EnsureHomeClaimTemplate().Spec.StorageClassName = ptr.To("")
		return tpl
	}

	if _, err := v.ValidateCreate(ctx, emptyClass()); err == nil || !strings.Contains(err.Error(), refusal) {
		t.Fatalf("creating with an empty class must be denied, got %v", err)
	}
	for name, tpl := range map[string]*waasv1alpha2.WorkspaceTemplate{
		"no class": homeClaim("", "20Gi"), "a class": homeClaim("longhorn", "20Gi"),
	} {
		if _, err := v.ValidateCreate(ctx, tpl); err != nil {
			t.Fatalf("creating with %s must be admitted, got %v", name, err)
		}
	}

	// Grandfathered: the empty class was stored before the rule existed.
	relabeled := emptyClass()
	relabeled.Labels = map[string]string{"team": "blue"}
	deleting, released := emptyClass(), emptyClass()
	deleting.DeletionTimestamp = ptr.To(metav1.Now())
	deleting.Finalizers = []string{"example.com/hold"}
	released.DeletionTimestamp = deleting.DeletionTimestamp

	for name, tc := range map[string]struct {
		old, new *waasv1alpha2.WorkspaceTemplate
		denied   string // substring of the refusal, "" = admitted
	}{
		"empty kept, metadata edit":      {emptyClass(), relabeled, ""},
		"empty kept, finalizer removed":  {deleting, released, ""},
		"unset to empty":                 {homeClaim("", ""), emptyClass(), refusal},
		"no homeVolume to empty":         {plainTpl(), emptyClass(), refusal},
		"pinned to empty (immutability)": {homeClaim("longhorn", ""), emptyClass(), "storageClassName is immutable"},
		"empty to pinned (unset to set)": {emptyClass(), homeClaim("longhorn", ""), ""},
		"empty to absent (still unset)":  {emptyClass(), homeClaim("", ""), ""},
	} {
		_, err := v.ValidateUpdate(ctx, tc.old, tc.new)
		switch {
		case tc.denied == "" && err != nil:
			t.Errorf("%s: must be admitted, got %v", name, err)
		case tc.denied != "" && (err == nil || !strings.Contains(err.Error(), tc.denied)):
			t.Errorf("%s: must be denied with %q, got %v", name, tc.denied, err)
		}
	}
}

// Fields Kubernetes only honors on a new claim stay editable, and the
// ones WaaS does not vet (volumeName, selector, dataSource,
// dataSourceRef) are admitted as written: the cluster controls them.
func TestTemplateWebhookHomeClaimUnvettedFields(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()

	edited := homeClaim("longhorn", "20Gi")
	spec := &edited.Spec.HomeVolume.VolumeClaimTemplate.Spec
	mode := corev1.PersistentVolumeFilesystem
	spec.AccessModes = []corev1.PersistentVolumeAccessMode{corev1.ReadWriteMany}
	spec.VolumeMode = &mode
	spec.VolumeName = "pv-42"
	spec.Selector = &metav1.LabelSelector{MatchLabels: map[string]string{"tier": "gold"}}
	spec.DataSource = &corev1.TypedLocalObjectReference{Kind: "PersistentVolumeClaim", Name: "seed"}
	spec.DataSourceRef = &corev1.TypedObjectReference{Kind: "PersistentVolumeClaim", Name: "seed"}

	if _, err := v.ValidateCreate(ctx, edited); err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := v.ValidateUpdate(ctx, homeClaim("longhorn", "20Gi"), edited); err != nil {
		t.Fatalf("update: %v", err)
	}
}

// volumeMode: Block is not an unvetted field: the workload mounts the
// home as a filesystem, so every workspace of such a template would
// fail to start. Refused on CREATE and UPDATE.
func TestTemplateWebhookRefusesABlockHomeClaim(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()
	block := homeClaim("longhorn", "20Gi")
	mode := corev1.PersistentVolumeBlock
	block.Spec.HomeVolume.VolumeClaimTemplate.Spec.VolumeMode = &mode

	const want = "only Filesystem is supported"
	if _, err := v.ValidateCreate(ctx, block); err == nil || !strings.Contains(err.Error(), want) {
		t.Fatalf("create with volumeMode Block must be denied with %q, got %v", want, err)
	}
	if _, err := v.ValidateUpdate(ctx, homeClaim("longhorn", "20Gi"), block); err == nil || !strings.Contains(err.Error(), want) {
		t.Fatalf("update to volumeMode Block must be denied with %q, got %v", want, err)
	}
}

// The shared registry's placement rules are what the webhook enforces:
// an in-cluster protocol is admitted alone iff the template OS is in its
// InClusterOS, and combined with another one iff neither is Exclusive.
func TestTemplateWebhookFollowsTheSharedRegistry(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()
	osTpl := func(os string, protocols ...waasv1alpha2.WorkspaceProtocol) *waasv1alpha2.WorkspaceTemplate {
		tpl := tplWith(protocols...)
		tpl.Spec.OS = waasv1alpha2.OSType(os)
		return tpl
	}
	var inCluster []sharedprotocol.Info
	for _, p := range sharedprotocol.All() {
		if p.InCluster() {
			inCluster = append(inCluster, p)
		}
	}
	for _, p := range inCluster {
		for _, os := range []string{sharedprotocol.OSLinux, sharedprotocol.OSWindows} {
			_, err := v.ValidateCreate(ctx, osTpl(os, waasv1alpha2.WorkspaceProtocol{Name: p.Name, Port: 5901}))
			if want := slices.Contains(p.InClusterOS, os); (err == nil) != want {
				t.Errorf("%s on %s: admitted=%v, want %v (%v)", p.Name, os, err == nil, want, err)
			}
		}
		// Mixed with every other protocol on an OS that accepts both.
		for _, q := range inCluster {
			for _, os := range p.InClusterOS {
				if q.Name == p.Name || !slices.Contains(q.InClusterOS, os) {
					continue
				}
				_, err := v.ValidateCreate(ctx, osTpl(os,
					waasv1alpha2.WorkspaceProtocol{Name: p.Name, Port: 5901},
					waasv1alpha2.WorkspaceProtocol{Name: q.Name, Port: 5902}))
				if want := !p.Exclusive && !q.Exclusive; (err == nil) != want {
					t.Errorf("%s+%s on %s: admitted=%v, want %v (%v)", p.Name, q.Name, os, err == nil, want, err)
				}
			}
		}
	}
}

// One case per rule of workload.sidecars / workload.initContainers
// (waasv1alpha2.WorkloadContainersViolation, shared with the api-server).
func TestTemplateWebhookValidatesWorkloadContainers(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()
	box := func(name string, mut ...func(*corev1.Container)) corev1.Container {
		c := corev1.Container{Name: name, Image: "busybox:1"}
		for _, m := range mut {
			m(&c)
		}
		return c
	}
	port := func(n int32) func(*corev1.Container) {
		return func(c *corev1.Container) { c.Ports = []corev1.ContainerPort{{ContainerPort: n}} }
	}
	ports := func(p ...corev1.ContainerPort) func(*corev1.Container) {
		return func(c *corev1.Container) { c.Ports = p }
	}
	restart := func(policy corev1.ContainerRestartPolicy) func(*corev1.Container) {
		return func(c *corev1.Container) { c.RestartPolicy = &policy }
	}
	mount := func(volume string) func(*corev1.Container) {
		return func(c *corev1.Container) {
			c.VolumeMounts = []corev1.VolumeMount{{Name: volume, MountPath: "/mnt"}}
		}
	}
	with := func(tpl *waasv1alpha2.WorkspaceTemplate, sidecars, inits []corev1.Container) *waasv1alpha2.WorkspaceTemplate {
		tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
			Sidecars: sidecars, InitContainers: inits,
			Volumes: []corev1.Volume{{Name: "shared", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}}},
		}
		return tpl
	}
	audio := tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, ExposeAudioPort: true})
	kasm := tplWith(waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901})
	const always = corev1.ContainerRestartPolicyAlways
	bounded := func(c *corev1.Container) {
		c.Resources.Limits = corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("100m"), corev1.ResourceMemory: resource.MustParse("64Mi")}
	}

	// Admitted without limits, with a warning naming the containers an
	// aggregate cap will refuse (a cpu limit alone is not enough).
	unbounded := with(plainTpl(), []corev1.Container{box("ok", bounded), box("nolimit")},
		[]corev1.Container{box("cpuonly", func(c *corev1.Container) {
			c.Resources.Limits = corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("100m")}
		})})
	warnings, err := v.ValidateCreate(ctx, unbounded)
	// The text is the shared builder's: the api-server returns the same one.
	if err != nil || len(warnings) != 1 || !strings.Contains(warnings[0], ": nolimit, cpuonly;") ||
		warnings[0] != unbounded.Spec.Workload.UnboundedContainersWarning() {
		t.Fatalf("want one warning naming nolimit and cpuonly, got %v, %v", warnings, err)
	}
	if warnings, err := v.ValidateCreate(ctx, with(plainTpl(), []corev1.Container{box("ok", bounded)}, []corev1.Container{box("seed", bounded)})); err != nil || len(warnings) != 0 {
		t.Fatalf("bounded containers must pass without a warning, got %v, %v", warnings, err)
	}

	good := with(plainTpl(),
		[]corev1.Container{box("proxy", port(8080), mount("shared")), box("agent", mount("home"), func(c *corev1.Container) {
			c.Ports = []corev1.ContainerPort{{ContainerPort: 5901, Protocol: corev1.ProtocolUDP}}
		})},
		// A run-to-completion init container is gone before the desktop
		// listens: it may use the protocol port.
		[]corev1.Container{box("seed", port(5901), mount("shared"))})
	if _, err := v.ValidateCreate(ctx, good); err != nil {
		t.Fatalf("valid sidecars and init containers must pass: %v", err)
	}

	cases := []struct {
		name string
		tpl  *waasv1alpha2.WorkspaceTemplate
		want string
	}{
		{"invalid name", with(plainTpl(), []corev1.Container{box("Not_A_Label")}, nil), `workload.sidecars[0].name "Not_A_Label"`},
		{"duplicate across lists", with(plainTpl(), []corev1.Container{box("a")}, []corev1.Container{box("a")}), `workload.initContainers[0].name "a" is already used`},
		{"reserved desktop", with(plainTpl(), []corev1.Container{box("desktop")}, nil), `workload.sidecars[0].name "desktop" is reserved`},
		{"reserved waas-agent", with(plainTpl(), nil, []corev1.Container{box("waas-agent")}), `workload.initContainers[0].name "waas-agent" is reserved`},
		{"reserved former waas-agent name", with(plainTpl(), []corev1.Container{box("kasmvnc-sidecar")}, nil), `workload.sidecars[0].name "kasmvnc-sidecar" is reserved`},
		{"no image", with(plainTpl(), []corev1.Container{{Name: "a"}}, nil), "workload.sidecars[0].image is required"},
		{"undeclared volume", with(plainTpl(), []corev1.Container{box("a", mount("nope"))}, nil), `workload.sidecars[0].volumeMounts: volume "nope"`},
		{"undeclared volume on init", with(plainTpl(), nil, []corev1.Container{box("a", mount("nope"))}), `workload.initContainers[0].volumeMounts: volume "nope"`},
		{"protocol port", with(plainTpl(), []corev1.Container{box("a", port(5901))}, nil), "containerPort 5901 collides with the desktop's vnc port"},
		// The protocol port's L4 protocol is unset, hence TCP: an explicit TCP is the same port.
		{"explicit TCP", with(plainTpl(), []corev1.Container{box("a", func(c *corev1.Container) {
			c.Ports = []corev1.ContainerPort{{ContainerPort: 5901, Protocol: corev1.ProtocolTCP}}
		})}, nil), "containerPort 5901 collides with the desktop's vnc port"},
		{"audio port", with(audio, []corev1.Container{box("a", port(waasv1alpha2.PulseAudioPort))}, nil), "collides with the desktop's audio port"},
		{"waas-agent port", with(kasm, []corev1.Container{box("a", port(4800))}, nil), "collides with the waas-agent port"},
		{"waas-agent port, declared on vnc", with(tplWith(waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Agent: &waasv1alpha2.ProtocolAgent{}}), []corev1.Container{box("a", port(4800))}, nil), "collides with the waas-agent port"},
		{"between sidecars", with(plainTpl(), []corev1.Container{box("a", port(8080)), box("b", port(8080))}, nil), `workload.sidecars[1].ports: containerPort 8080 collides with container "a"`},
		{"restartable init", with(plainTpl(), nil, []corev1.Container{box("a", port(5901), restart(always))}), "workload.initContainers[0].ports: containerPort 5901"},
		{"restartable init against a sidecar", with(plainTpl(), []corev1.Container{box("a", port(8080))}, []corev1.Container{box("b", port(8080), restart(always))}),
			`workload.initContainers[0].ports: containerPort 8080 collides with container "a"`},
		// What Kubernetes would reject at the workload update.
		{"restartPolicy on a sidecar", with(plainTpl(), []corev1.Container{box("a", restart(always))}, nil), "workload.sidecars[0].restartPolicy is not supported on a sidecar"},
		{"init restartPolicy other than Always", with(plainTpl(), nil, []corev1.Container{box("a", restart("OnFailure"))}), `workload.initContainers[0].restartPolicy "OnFailure"`},
		{"probe on a run-to-completion init", with(plainTpl(), nil, []corev1.Container{box("a", func(c *corev1.Container) { c.ReadinessProbe = &corev1.Probe{} })}), "workload.initContainers[0]: probes and lifecycle hooks need restartPolicy: Always"},
		{"lifecycle on a run-to-completion init", with(plainTpl(), nil, []corev1.Container{box("a", func(c *corev1.Container) { c.Lifecycle = &corev1.Lifecycle{} })}), "workload.initContainers[0]: probes and lifecycle hooks need restartPolicy: Always"},
		{"port out of range", with(plainTpl(), []corev1.Container{box("a", port(0))}, nil), "workload.sidecars[0].ports: containerPort 0"},
		{"invalid port name", with(plainTpl(), []corev1.Container{box("a", ports(corev1.ContainerPort{Name: "Not_Valid", ContainerPort: 8080}))}, nil), `workload.sidecars[0].ports: name "Not_Valid"`},
		{"duplicate port name", with(plainTpl(), nil, []corev1.Container{box("a", ports(corev1.ContainerPort{Name: "web", ContainerPort: 8080}, corev1.ContainerPort{Name: "web", ContainerPort: 8081}))}), `workload.initContainers[0].ports: name "web" is used twice`},
		{"duplicate mountPath", with(plainTpl(), []corev1.Container{box("a", mount("shared"), func(c *corev1.Container) {
			c.VolumeMounts = append(c.VolumeMounts, corev1.VolumeMount{Name: "home", MountPath: "/mnt"})
		})}, nil), `workload.sidecars[0].volumeMounts: mountPath "/mnt" is used twice`},
		{"undeclared volume device", with(plainTpl(), []corev1.Container{box("a", func(c *corev1.Container) {
			c.VolumeDevices = []corev1.VolumeDevice{{Name: "nope", DevicePath: "/dev/x"}}
		})}, nil), `workload.sidecars[0].volumeDevices: volume "nope"`},
		{"request above limit", with(plainTpl(), []corev1.Container{box("a", func(c *corev1.Container) {
			c.Resources = corev1.ResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("2")},
				Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1")},
			}
		})}, nil), "workload.sidecars[0].resources: the cpu request 2 exceeds its limit 1"},
		{"hostPort collision", with(plainTpl(), []corev1.Container{box("a", ports(corev1.ContainerPort{ContainerPort: 8080, HostPort: 9000}))},
			[]corev1.Container{box("b", restart(always), ports(corev1.ContainerPort{ContainerPort: 8081, HostPort: 9000}))}),
			`workload.initContainers[0].ports: hostPort 9000 collides with container "a"`},
		{"windows", with(windowsTplWith(waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389}), []corev1.Container{box("a")}, nil), "not supported on os: windows"},
	}
	for _, tc := range cases {
		if _, err := v.ValidateCreate(ctx, tc.tpl); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: want a denial containing %q, got %v", tc.name, tc.want, err)
		}
	}

	// The audio port is only held when a protocol exposes it.
	if _, err := v.ValidateCreate(ctx, with(plainTpl(), []corev1.Container{box("a", port(waasv1alpha2.PulseAudioPort))}, nil)); err != nil {
		t.Fatalf("port 4713 is free without exposeAudioPort: %v", err)
	}
}

// Two templates resolving to the same namespace with different enforce
// levels: the first to create it wins. Admitted with a warning, never
// denied.
func TestTemplateWebhookWarnsOnSharedNamespacePodSecurity(t *testing.T) {
	ctx := context.Background()
	tplPSA := func(name, pattern string, enforce waasv1alpha2.PodSecurityLevel) *waasv1alpha2.WorkspaceTemplate {
		tpl := plainTpl()
		tpl.Name = name
		tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{Namespace: pattern}
		if enforce != "" {
			tpl.Spec.Placement.PodSecurity = &waasv1alpha2.PodSecuritySpec{Enforce: enforce}
		}
		return tpl
	}
	validator := func(objs ...client.Object) *WorkspaceTemplateValidator {
		return &WorkspaceTemplateValidator{Client: newValidator(t, objs...).Client}
	}
	const user = "waas-{user}"

	v := validator(
		tplPSA("dev", user, "baseline"), tplPSA("lab", user, "privileged"),
		tplPSA("same", user, "restricted"), tplPSA("other-pattern", "waas-priv-{user}", "baseline"),
		tplPSA("unset", user, ""))
	warnings, err := v.ValidateCreate(ctx, tplPSA("prod", user, "restricted"))
	if err != nil || len(warnings) != 1 {
		t.Fatalf("want one warning, got %v, %v", warnings, err)
	}
	for _, want := range []string{`"prod"`, `"dev" (baseline)`, `"lab" (privileged)`, "first", "placement.namespace"} {
		if !strings.Contains(warnings[0], want) {
			t.Errorf("warning %q must contain %q", warnings[0], want)
		}
	}
	for _, unwanted := range []string{"same", "other-pattern", "unset"} {
		if strings.Contains(warnings[0], `"`+unwanted+`"`) {
			t.Errorf("warning %q must not name %s", warnings[0], unwanted)
		}
	}

	failingList := interceptor.NewClient(newValidator(t).Client.(client.WithWatch), interceptor.Funcs{
		List: func(context.Context, client.WithWatch, client.ObjectList, ...client.ListOption) error {
			return errors.New("boom")
		},
	})
	silent := []struct {
		name   string
		v      *WorkspaceTemplateValidator
		tpl    *waasv1alpha2.WorkspaceTemplate
		update bool
	}{
		{"different patterns", validator(tplPSA("dev", "waas-priv-{user}", "baseline")), tplPSA("prod", user, "restricted"), false},
		{"same enforce", validator(tplPSA("dev", user, "restricted")), tplPSA("prod", user, "restricted"), false},
		// Its level depends on the platform default when it creates the
		// namespace: not judged here (the runtime check covers it).
		{"other without podSecurity", validator(tplPSA("dev", user, "")), tplPSA("prod", user, "restricted"), false},
		{"own previous version", validator(tplPSA("prod", user, "baseline")), tplPSA("prod", user, "restricted"), true},
		{"no podSecurity on this template", validator(tplPSA("dev", user, "baseline")), tplPSA("prod", user, ""), false},
		{"no other template", validator(), tplPSA("prod", user, "restricted"), false},
		{"listing fails", &WorkspaceTemplateValidator{Client: failingList}, tplPSA("prod", user, "restricted"), false},
		// Seed/manifest tests build the validator without a client.
		{"no client", &WorkspaceTemplateValidator{}, tplPSA("prod", user, "restricted"), false},
	}
	for _, tc := range silent {
		var warnings admission.Warnings
		var err error
		if tc.update {
			warnings, err = tc.v.ValidateUpdate(ctx, tplPSA("prod", user, "baseline"), tc.tpl)
		} else {
			warnings, err = tc.v.ValidateCreate(ctx, tc.tpl)
		}
		if err != nil || len(warnings) != 0 {
			t.Errorf("%s: want admitted silently, got %v, %v", tc.name, warnings, err)
		}
	}

	// No pattern on either side: both fall back to the same default.
	bare := plainTpl() // no placement block at all
	bare.Name = "bare"
	v = validator(tplPSA("dev", "", "baseline"), bare)
	if warnings, err := v.ValidateCreate(ctx, tplPSA("prod", "", "restricted")); err != nil || len(warnings) != 1 {
		t.Fatalf("empty patterns are the same pattern: want one warning, got %v, %v", warnings, err)
	}

	// Accumulates with the unbounded-containers warning.
	both := tplPSA("prod", "", "restricted")
	both.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{Sidecars: []corev1.Container{{Name: "proxy", Image: "busybox:1"}}}
	if warnings, err := v.ValidateCreate(ctx, both); err != nil || len(warnings) != 2 {
		t.Fatalf("want both warnings, got %v, %v", warnings, err)
	}
}

func TestTemplateWebhookEphemeralHome(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()
	off := func(tpl *waasv1alpha2.WorkspaceTemplate) *waasv1alpha2.WorkspaceTemplate {
		if tpl.Spec.HomeVolume == nil {
			tpl.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{}
		}
		tpl.Spec.HomeVolume.Enabled = ptr.To(false)
		return tpl
	}

	// Switching off warns, and the claim rules stop applying both ways.
	warnings, err := v.ValidateUpdate(ctx, homeClaim("longhorn", "20Gi"), off(plainTpl()))
	if err != nil || !strings.Contains(strings.Join(warnings, " "), "PERMANENTLY DELETES") {
		t.Fatalf("switching off must be admitted with a warning, got %v, %v", warnings, err)
	}
	if _, err := v.ValidateUpdate(ctx, off(homeClaim("longhorn", "20Gi")), homeClaim("ceph", "5Gi")); err != nil {
		t.Fatalf("switching on creates new volumes: %v", err)
	}
	if warnings, err := v.ValidateUpdate(ctx, off(plainTpl()), off(plainTpl())); err != nil || len(warnings) != 0 {
		t.Fatalf("no warning without a switch, got %v, %v", warnings, err)
	}

	// A Block claim stored while ignored is not grandfathered on re-enable.
	block := func() *waasv1alpha2.WorkspaceTemplate {
		tpl := plainTpl()
		tpl.Spec.EnsureHomeClaimTemplate().Spec.VolumeMode = ptr.To(corev1.PersistentVolumeBlock)
		return tpl
	}
	if _, err := v.ValidateCreate(ctx, off(block())); err != nil {
		t.Fatalf("the claim is ignored when disabled: %v", err)
	}
	if _, err := v.ValidateUpdate(ctx, off(block()), block()); err == nil {
		t.Fatal("re-enabling must vet the claim")
	}

	if _, err := v.ValidateCreate(ctx, off(windowsTplWith(waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389}))); err == nil || !strings.Contains(err.Error(), "windows") {
		t.Fatalf("windows must be refused, got %v", err)
	}
}

// A template re-created under a referenced name deletes volumes too.
func TestTemplateWebhookWarnsOnEphemeralReCreate(t *testing.T) {
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "marc", Namespace: plainTpl().Namespace},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: plainTpl().Name},
	}
	scheme := runtime.NewScheme()
	if err := waasv1alpha2.AddToScheme(scheme); err != nil {
		t.Fatal(err)
	}
	off := plainTpl()
	off.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: ptr.To(false)}
	for want, v := range map[bool]*WorkspaceTemplateValidator{
		true:  {Client: fake.NewClientBuilder().WithScheme(scheme).WithObjects(ws).Build()},
		false: {Client: fake.NewClientBuilder().WithScheme(scheme).Build()},
	} {
		warnings, err := v.ValidateCreate(context.Background(), off)
		if err != nil || slices.Contains(warnings, homeDeletionWarning) != want {
			t.Fatalf("want warning %v, got %v, %v", want, warnings, err)
		}
	}
}

// A template stored before a protocol rule stays updatable as long as
// its spec does not change (finalizer removal).
func TestTemplateWebhookKeepsAStoredSpecUpdatable(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	ctx := context.Background()
	stored := homeClaim("longhorn", "20Gi")
	stored.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Config: "network:\n  protocol: http\n"}}
	relabeled := stored.DeepCopy()
	relabeled.Labels = map[string]string{"a": "b"}
	if _, err := v.ValidateUpdate(ctx, stored, relabeled); err != nil {
		t.Fatalf("metadata update: %v", err)
	}
	edited := stored.DeepCopy()
	edited.Spec.DisplayName = "edited"
	if _, err := v.ValidateUpdate(ctx, stored, edited); err == nil || !strings.Contains(err.Error(), "must not set network") {
		t.Fatalf("spec update: got %v", err)
	}
}

// A key denied after the template was stored (the denylist is
// configurable) must not block metadata edits or finalizer removal.
func TestStoredReservedTemplateMetadata(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	old := plainTpl()
	old.Finalizers = []string{"foregroundDeletion"}
	old.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{Labels: map[string]string{"istio-injection": "enabled"}}

	metadataOnly := old.DeepCopy()
	metadataOnly.Finalizers = nil
	metadataOnly.Annotations = map[string]string{"note": "x"}
	if _, err := v.ValidateUpdate(context.Background(), old, metadataOnly); err != nil {
		t.Fatalf("unchanged spec must pass: %v", err)
	}
	specEdit := old.DeepCopy()
	specEdit.Spec.DisplayName = "renamed"
	if _, err := v.ValidateUpdate(context.Background(), old, specEdit); err == nil || !strings.Contains(err.Error(), "workload.labels") {
		t.Fatalf("spec edit keeping a reserved key must be denied: %v", err)
	}
}

// Rules the api-server template service states too, each naming its field.
func TestTemplateWebhookSharedRefusals(t *testing.T) {
	v := &WorkspaceTemplateValidator{}
	reserved := map[string]string{"waas.xorhub.io/retained": "true"}
	for want, edit := range map[string]func(*waasv1alpha2.WorkspaceTemplateSpec){
		"schedule: ": func(s *waasv1alpha2.WorkspaceTemplateSpec) {
			s.Schedule = &waasv1alpha2.WorkspaceSchedule{Uptime: []string{"0 8 * * *"}}
		},
		"placement.namespaceAnnotations: ": func(s *waasv1alpha2.WorkspaceTemplateSpec) {
			s.Placement = &waasv1alpha2.WorkspacePlacement{NamespaceAnnotations: reserved}
		},
		"workload.labels: ": func(s *waasv1alpha2.WorkspaceTemplateSpec) {
			s.Workload = &waasv1alpha2.WorkspaceWorkload{Labels: reserved}
		},
		"workload.annotations: ": func(s *waasv1alpha2.WorkspaceTemplateSpec) {
			s.Workload = &waasv1alpha2.WorkspaceWorkload{Annotations: reserved}
		},
	} {
		tpl := plainTpl()
		edit(&tpl.Spec)
		if _, err := v.ValidateCreate(context.Background(), tpl); err == nil || !strings.Contains(err.Error(), "[InvalidTemplate] "+want) {
			t.Errorf("%s got %v", want, err)
		}
	}
}
