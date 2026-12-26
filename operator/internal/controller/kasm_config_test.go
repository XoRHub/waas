package controller

import (
	"context"
	"reflect"
	"slices"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/yaml"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/internal/protocol/kasmvnc"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/params"
)

// nestedBool reads a nested boolean out of a kasmvnc.yaml document, failing
// the test when the path is absent or the leaf is not a bool.
func nestedBool(t *testing.T, content string, keys ...string) bool {
	t.Helper()
	root := map[string]any{}
	if err := yaml.Unmarshal([]byte(content), &root); err != nil {
		t.Fatalf("parsing effective kasmvnc config: %v\n%s", err, content)
	}
	var cur any = root
	for _, k := range keys {
		m, ok := cur.(map[string]any)
		if !ok {
			t.Fatalf("path %v missing at %q in:\n%s", keys, k, content)
		}
		cur, ok = m[k]
		if !ok {
			t.Fatalf("path %v missing key %q in:\n%s", keys, k, content)
		}
	}
	b, ok := cur.(bool)
	if !ok {
		t.Fatalf("path %v is not a bool (%T) in:\n%s", keys, cur, content)
	}
	return b
}

func clipboardEnabled(t *testing.T, content string) (copyEnabled, pasteEnabled, clientOverride bool) {
	t.Helper()
	return nestedBool(t, content, "data_loss_prevention", "clipboard", "server_to_client", "enabled"),
		nestedBool(t, content, "data_loss_prevention", "clipboard", "client_to_server", "enabled"),
		nestedBool(t, content, "runtime_configuration", "allow_client_to_override_kasm_server_settings")
}

// The owner's policy decides the clipboard, printing and the watermark,
// which reaches the kasmvnc config with the owner's username substituted;
// no policy fails closed on all of it.
func TestOwnerPolicyFollowsOwner(t *testing.T) {
	ctx := context.Background()
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	ws.Annotations = map[string]string{waasv1alpha2.AnnotationUsername: "o'reilly"}
	pol := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: "default"},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			FileTransfer: &waasv1alpha2.FileTransferPolicy{Download: true},
			Watermark:    "{user} %H:%M",
		},
	}
	r, _ := newFixture(t, kasmTemplate(), ws, pol)
	got := r.ownerPolicy(ctx, ws, kasmTemplate())
	want := protocol.PolicyDecision{ClipboardCopy: true, ClipboardPaste: true, Download: true, Watermark: "{user} %H:%M", Username: "o'reilly"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	config := r.resolveProtocols(ctx, ws, kasmTemplate()).configs[0][kasmcfg.ConfigKey]
	text := parseYAML(t, config)["data_loss_prevention"].(map[string]any)["watermark"].(map[string]any)["text"].(map[string]any)
	if text["template"] != "o_reilly %H:%M" {
		t.Fatalf("the rendered watermark must carry the sanitized username, got %v", text)
	}

	r, _ = newFixture(t, kasmTemplate(), ws)
	if got := r.ownerPolicy(ctx, ws, kasmTemplate()); !reflect.DeepEqual(got, protocol.PolicyDecision{}) {
		t.Fatalf("no policy must fail closed, got %+v", got)
	}
}

// The owner's own settings reach the config while their template and
// their policy admit them; the others are named for the status condition,
// and never stop the reconcile.
func TestProtocolSettingsFollowTheRight(t *testing.T) {
	ctx := context.Background()
	const fps, raw = "encoding.max_frame_rate", "keyboard.raw_keyboard"
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{ProtocolSettings: map[string]string{fps: "15", raw: "true"}}
	tpl := kasmTemplate()
	tpl.Spec.Protocols[0].UserParams = []string{fps}
	tpl.Spec.Overrides = &waasv1alpha2.TemplateOverrides{AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams}}
	pol := &waasv1alpha2.WorkspacePolicy{ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: "default"}}

	r, _ := newFixture(t, tpl, ws, pol)
	got := r.resolveProtocols(ctx, ws, tpl)
	if !reflect.DeepEqual(got.ignoredSettings, []string{raw}) || nestedFloat(t, got.configs[0][kasmcfg.ConfigKey], "encoding", "max_frame_rate") != 15 {
		t.Fatalf("delegated: ignored %v, config:\n%s", got.ignoredSettings, got.configs[0][kasmcfg.ConfigKey])
	}
	st := &waasv1alpha2.WorkspaceStatus{}
	setSettingsCondition(st, got.ignoredSettings)
	if len(st.Conditions) != 1 || st.Conditions[0].Type != waasv1alpha2.ConditionProtocolSettingsIgnored || !strings.HasSuffix(st.Conditions[0].Message, ": "+raw) {
		t.Fatalf("condition: %+v", st.Conditions)
	}
	setSettingsCondition(st, nil)
	if len(st.Conditions) != 0 {
		t.Fatalf("no ignored setting, no condition: %+v", st.Conditions)
	}

	// The right withdrawn, by the policy then by the template: nothing is
	// applied, everything is named.
	pol.Spec.Overrides = &waasv1alpha2.PolicyOverrides{}
	withdrawn := tpl.DeepCopy()
	withdrawn.Spec.Overrides = nil
	for name, tc := range map[string]struct {
		tpl *waasv1alpha2.WorkspaceTemplate
		pol *waasv1alpha2.WorkspacePolicy
	}{"policy": {tpl, pol}, "template": {withdrawn, &waasv1alpha2.WorkspacePolicy{ObjectMeta: pol.ObjectMeta}}} {
		r, _ = newFixture(t, tc.tpl, ws, tc.pol)
		got = r.resolveProtocols(ctx, ws, tc.tpl)
		if !reflect.DeepEqual(got.ignoredSettings, []string{fps, raw}) || strings.Contains(got.configs[0][kasmcfg.ConfigKey], "max_frame_rate") {
			t.Errorf("right withdrawn by the %s: ignored %v, config:\n%s", name, got.ignoredSettings, got.configs[0][kasmcfg.ConfigKey])
		}
	}
}

func nestedFloat(t *testing.T, content string, keys ...string) float64 {
	t.Helper()
	root := map[string]any{}
	if err := yaml.Unmarshal([]byte(content), &root); err != nil {
		t.Fatalf("parsing: %v", err)
	}
	var cur any = root
	for _, k := range keys {
		cur = cur.(map[string]any)[k]
	}
	f, ok := cur.(float64)
	if !ok {
		t.Fatalf("path %v not a number (%T)", keys, cur)
	}
	return f
}

// TestKasmConfigDeniesClipboardWithoutPolicy verifies the fail-closed
// reconcile path: no matching policy → clipboard off in the materialized
// ConfigMap, and the pod carries the config hash (rollout trigger).
func TestKasmConfigDeniesClipboardWithoutPolicy(t *testing.T) {
	tpl := kasmTemplate()
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	r, c := newFixture(t, tpl, ws)
	ctx := context.Background()

	reconcile(t, r, ws)

	cm := &corev1.ConfigMap{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, cm); err != nil {
		t.Fatalf("expected the kasmvnc ConfigMap even without admin config: %v", err)
	}
	copyE, pasteE, override := clipboardEnabled(t, cm.Data[kasmcfg.ConfigKey])
	if copyE || pasteE || override {
		t.Fatalf("no policy must fail closed: copy=%v paste=%v override=%v", copyE, pasteE, override)
	}

	dep := &appsv1.Deployment{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	if dep.Spec.Template.Annotations[annotationKasmConfigHash] == "" {
		t.Fatal("expected the config hash on the pod template")
	}
}

// TestKasmConfigHashMatchesConfigMap guards the two consumers of the
// effective content: ensureProtocolConfig writes it into the ConfigMap,
// the kasmvnc driver hashes it onto the pod. If they ever diverge
// (another render, another policy), the pod would carry a hash that
// doesn't match the mounted file and the rollout signal would be wrong.
// They must agree for the same inputs, with and without an admin override.
func TestKasmConfigHashMatchesConfigMap(t *testing.T) {
	for _, admin := range []string{"", "desktop:\n  resolution:\n    width: 1600\n"} {
		tpl := kasmTemplate()
		tpl.Spec.Protocols[0].Config = admin
		ws := workspace()
		ws.Spec.TemplateRef = "kasm-firefox"
		r, c := newFixture(t, tpl, ws)
		ctx := context.Background()

		reconcile(t, r, ws)

		cm := &corev1.ConfigMap{}
		if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, cm); err != nil {
			t.Fatalf("admin=%q: %v", admin, err)
		}
		dep := &appsv1.Deployment{}
		if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
			t.Fatalf("admin=%q: %v", admin, err)
		}
		want := kasmvnc.ConfigHash(cm.Data[kasmcfg.ConfigKey])
		if got := dep.Spec.Template.Annotations[annotationKasmConfigHash]; got != want {
			t.Fatalf("admin=%q: pod hash %q != hash of mounted config %q — call sites diverged", admin, got, want)
		}
	}
}

// TestKasmConfigAbsentForNonKasmWorkspace: a guacd template must not get a
// kasmvnc.yaml ConfigMap or mount.
func TestKasmConfigAbsentForNonKasmWorkspace(t *testing.T) {
	ws := workspace() // default template is the guacd xfce one
	r, c := newFixture(t, linuxTemplate(), ws)
	ctx := context.Background()

	reconcile(t, r, ws)

	cm := &corev1.ConfigMap{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, cm); err == nil {
		t.Fatal("a non-kasmvnc workspace must not get a kasmvnc ConfigMap")
	}
	dep := &appsv1.Deployment{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	for _, v := range dep.Spec.Template.Spec.Volumes {
		if v.Name == kasmvnc.ConfigVolume || v.Name == kasmvnc.VncDirVolume || v.Name == kasmvnc.ShmVolume {
			t.Fatalf("non-kasmvnc workspace must not mount kasmvnc volumes, found %q", v.Name)
		}
	}
	for _, e := range dep.Spec.Template.Spec.Containers[0].Env {
		if slices.Contains(params.ManagedEnv("kasmvnc"), e.Name) {
			t.Fatalf("non-kasmvnc workspace must not get kasmweb side-service env, found %q", e.Name)
		}
	}
}

func kasmDeployment(t *testing.T, tpl *waasv1alpha2.WorkspaceTemplate, ws *waasv1alpha2.Workspace) *appsv1.Deployment {
	t.Helper()
	r, c := newFixture(t, tpl, ws)
	reconcile(t, r, ws)
	dep := &appsv1.Deployment{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	return dep
}

// The kasmweb side services WaaS does not proxy are forced off, over
// whatever the template or the workspace override says.
func TestKasmSideServicesForcedOff(t *testing.T) {
	tpl := kasmTemplate()
	tpl.Spec.Env = []corev1.EnvVar{{Name: "KASM_SVC_AUDIO", Value: "1"}, {Name: "START_PULSEAUDIO", Value: "1"}}
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Env: []corev1.EnvVar{{Name: "KASM_SVC_PRINTER", Value: "1"}}}

	env := map[string]string{}
	for _, e := range kasmDeployment(t, tpl, ws).Spec.Template.Spec.Containers[0].Env {
		if _, dup := env[e.Name]; dup {
			t.Fatalf("env %q set twice", e.Name)
		}
		env[e.Name] = e.Value
	}
	for _, name := range params.ManagedEnv("kasmvnc") {
		if strings.HasPrefix(name, "KASM_SVC_") && env[name] != "0" {
			t.Errorf("%s must be forced to 0, got %q", name, env[name])
		}
	}
	if env["START_PULSEAUDIO"] != "1" {
		t.Error("unmanaged env must survive")
	}
}

// The selkies equivalent: a template or user override that sets a name the
// driver owns (admission refuses the template, not the override) is dropped
// before the driver stamps, so the connection breakers never reach the pod.
func TestSelkiesManagedEnvDroppedFromOverrides(t *testing.T) {
	tpl := selkiesTemplate()
	tpl.Spec.Env = []corev1.EnvVar{{Name: "SELKIES_BASIC_AUTH_PASSWORD", Value: "tpl"}, {Name: "SELKIES_ENABLE_BASIC_AUTH", Value: "false"}, {Name: "KEEP", Value: "1"}}
	ws := workspace()
	ws.Spec.TemplateRef = tpl.Name
	ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Env: []corev1.EnvVar{
		{Name: "SELKIES_MASTER_TOKEN", Value: "tok"}, {Name: "SELKIES_ENABLE_HTTPS", Value: "true"},
		{Name: "SELKIES_ENABLE_BASIC_AUTH", Value: "false"}, {Name: "SELKIES_ENABLE_CLIPBOARD", Value: "true"},
	}}

	env := map[string]corev1.EnvVar{}
	for _, e := range kasmDeployment(t, tpl, ws).Spec.Template.Spec.Containers[0].Env {
		if _, dup := env[e.Name]; dup {
			t.Fatalf("env %q set twice", e.Name)
		}
		env[e.Name] = e
	}
	for _, name := range []string{"SELKIES_BASIC_AUTH_PASSWORD", "SELKIES_MASTER_TOKEN", "SELKIES_ENABLE_HTTPS", "SELKIES_ENABLE_BASIC_AUTH"} {
		if e, ok := env[name]; ok {
			t.Errorf("%s must be dropped, got %+v", name, e)
		}
	}
	if env["SELKIES_ENABLE_CLIPBOARD"].Value != "false" {
		t.Errorf("a policy-stamped value must win over the override, got %+v", env["SELKIES_ENABLE_CLIPBOARD"])
	}
	if env["PASSWORD"].ValueFrom == nil || env["PASSWORD"].ValueFrom.SecretKeyRef == nil {
		t.Errorf("the generated PASSWORD must survive, got %+v", env["PASSWORD"])
	}
	if env["KEEP"].Value != "1" {
		t.Error("unmanaged env must survive")
	}
}

// A legacy template stored before the webhook/api-server guard existed
// could list a managed name twice; the env merge only replaces the first
// entry of a name, so without dropping every existing entry first the
// stamp would be shadowed by the duplicate's later "1".
func TestKasmSideServicesForcedOffDropsDuplicateTemplateEntries(t *testing.T) {
	tpl := kasmTemplate()
	tpl.Spec.Env = []corev1.EnvVar{
		{Name: "KASM_SVC_AUDIO", Value: "1"},
		{Name: "KASM_SVC_AUDIO", Value: "1"},
	}
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"

	env := map[string]string{}
	for _, e := range kasmDeployment(t, tpl, ws).Spec.Template.Spec.Containers[0].Env {
		if _, dup := env[e.Name]; dup {
			t.Fatalf("env %q set twice", e.Name)
		}
		env[e.Name] = e.Value
	}
	if env["KASM_SVC_AUDIO"] != "0" {
		t.Errorf("duplicated template entry must not survive the stamp, got %q", env["KASM_SVC_AUDIO"])
	}
}

// kasmvnc pods get a Memory /dev/shm unless the admin already mounts one.
func TestKasmShmMount(t *testing.T) {
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	spec := kasmDeployment(t, kasmTemplate(), ws).Spec.Template.Spec
	var shm *corev1.Volume
	for i := range spec.Volumes {
		if spec.Volumes[i].Name == kasmvnc.ShmVolume {
			shm = &spec.Volumes[i]
		}
	}
	if shm == nil || shm.EmptyDir == nil || shm.EmptyDir.Medium != corev1.StorageMediumMemory ||
		shm.EmptyDir.SizeLimit == nil || shm.EmptyDir.SizeLimit.String() != kasmvnc.ShmSize {
		t.Fatalf("expected a %s Memory emptyDir for /dev/shm, got %+v", kasmvnc.ShmSize, shm)
	}
	if !slices.ContainsFunc(spec.Containers[0].VolumeMounts, func(m corev1.VolumeMount) bool {
		return m.Name == kasmvnc.ShmVolume && m.MountPath == "/dev/shm"
	}) {
		t.Fatalf("expected the /dev/shm mount, got %+v", spec.Containers[0].VolumeMounts)
	}

	// Admin-provided /dev/shm: theirs is kept, ours is not added.
	tpl := kasmTemplate()
	tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
		Volumes:      []corev1.Volume{{Name: "dshm", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{Medium: corev1.StorageMediumMemory}}}},
		VolumeMounts: []corev1.VolumeMount{{Name: "dshm", MountPath: "/dev/shm/"}},
	}
	spec = kasmDeployment(t, tpl, ws).Spec.Template.Spec
	for _, v := range spec.Volumes {
		if v.Name == kasmvnc.ShmVolume {
			t.Fatal("an admin /dev/shm mount must not get a duplicate")
		}
	}
}

// TestKasmVncDirNeverAutoCreatedOnHome is the non-regression test for the
// self.pem boot loop: the subPath parent <home>/.vnc must be an
// operator-managed emptyDir, never a directory the kubelet auto-creates on
// the home PVC (that auto-creation lands root:root 0755, and the non-root
// desktop user can no longer write self.pem there — reproduced live on
// local-path, where fsGroup would not have applied either).
func TestKasmVncDirNeverAutoCreatedOnHome(t *testing.T) {
	tpl := kasmTemplate()
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	r, c := newFixture(t, tpl, ws)
	ctx := context.Background()

	reconcile(t, r, ws)

	dep := &appsv1.Deployment{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	var dir *corev1.Volume
	for i := range dep.Spec.Template.Spec.Volumes {
		if dep.Spec.Template.Spec.Volumes[i].Name == kasmvnc.VncDirVolume {
			dir = &dep.Spec.Template.Spec.Volumes[i]
		}
	}
	if dir == nil || dir.EmptyDir == nil {
		t.Fatalf("expected an emptyDir volume %q for .vnc, got %+v", kasmvnc.VncDirVolume, dir)
	}

	mounts := dep.Spec.Template.Spec.Containers[0].VolumeMounts
	dirIdx, fileIdx := -1, -1
	for i, m := range mounts {
		switch m.Name {
		case kasmvnc.VncDirVolume:
			dirIdx = i
			if m.MountPath != "/home/kasm-user/.vnc" {
				t.Fatalf(".vnc dir must mount at <home>/.vnc, got %q", m.MountPath)
			}
			if m.ReadOnly {
				t.Fatal(".vnc dir must stay writable for KasmVNC runtime artifacts (self.pem)")
			}
		case kasmvnc.ConfigVolume:
			fileIdx = i
		}
	}
	if dirIdx < 0 || fileIdx < 0 {
		t.Fatalf("expected both the .vnc dir and the config file mounts, got %+v", mounts)
	}
	// Nested mounts: the directory must precede the file bind-mounted
	// inside it, so the subPath parent is always the emptyDir — the
	// kubelet never creates .vnc on the home volume.
	if dirIdx > fileIdx {
		t.Fatalf(".vnc dir mount (idx %d) must precede the config file mount (idx %d)", dirIdx, fileIdx)
	}
}

func TestKasmConfigBoundaryConvergence(t *testing.T) {
	tpl := kasmTemplate()
	tpl.Spec.Protocols[0].Config = "desktop:\n  resolution:\n    width: 1024\n"
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	r, c := newFixture(t, tpl, ws)
	ctx := context.Background()

	reconcile(t, r, ws)

	cm := &corev1.ConfigMap{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, cm); err != nil {
		t.Fatalf("expected the kasmvnc ConfigMap: %v", err)
	}
	// Effective content = admin directive + policy clipboard enforcement.
	if got := nestedFloat(t, cm.Data[kasmcfg.ConfigKey], "desktop", "resolution", "width"); got != 1024 {
		t.Fatalf("ConfigMap must carry the admin directive, got width=%v", got)
	}
	clipboardEnabled(t, cm.Data[kasmcfg.ConfigKey]) // asserts the DLP block exists

	dep := &appsv1.Deployment{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	container := dep.Spec.Template.Spec.Containers[0]
	var mount *corev1.VolumeMount
	for i := range container.VolumeMounts {
		if container.VolumeMounts[i].Name == kasmvnc.ConfigVolume {
			mount = &container.VolumeMounts[i]
		}
	}
	if mount == nil {
		t.Fatal("expected the kasmvnc config mount")
	}
	if mount.MountPath != "/home/kasm-user/.vnc/kasmvnc.yaml" || mount.SubPath != kasmcfg.ConfigKey || !mount.ReadOnly {
		t.Fatalf("single-file read-only subPath mount expected, got %+v", mount)
	}
	hash := dep.Spec.Template.Annotations[annotationKasmConfigHash]
	if hash == "" {
		t.Fatal("expected the config hash on the pod template (rollout trigger)")
	}

	// Content change MID-SESSION (docs/adr/0001): the ConfigMap converges
	// but the running workload does NOT roll — the workspace reports
	// TemplateDrifted instead.
	tpl.Spec.Protocols[0].Config = "desktop:\n  resolution:\n    width: 2560\n"
	if err := c.Update(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	// Make the workload report running so the boundary rule applies.
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	one := int32(1)
	dep.Spec.Replicas = &one
	dep.Status.ReadyReplicas = 1
	if err := c.Status().Update(ctx, dep); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, cm); err != nil {
		t.Fatal(err)
	}
	if got := nestedFloat(t, cm.Data[kasmcfg.ConfigKey], "desktop", "resolution", "width"); got != 2560 {
		t.Fatalf("ConfigMap must follow the admin directive, got width=%v", got)
	}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	if dep.Spec.Template.Annotations[annotationKasmConfigHash] != hash {
		t.Fatal("a running workload must NOT roll on a config edit (boundary convergence)")
	}
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "marc"}, got); err != nil {
		t.Fatal(err)
	}
	if cond := findCondition(got, waasv1alpha2.ConditionTemplateDrifted); cond == nil || cond.Status != metav1.ConditionTrue {
		t.Fatalf("expected TemplateDrifted=True while running, got %+v", cond)
	}

	// Pause = a scale-up boundary on the way: the template converges
	// while no session can be killed, and drift clears.
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "marc"}, ws); err != nil {
		t.Fatal(err)
	}
	ws.Spec.Paused = true
	if err := c.Update(ctx, ws); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	if dep.Spec.Template.Annotations[annotationKasmConfigHash] == hash {
		t.Fatal("pausing must converge the pod template (no session to kill)")
	}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "marc"}, got); err != nil {
		t.Fatal(err)
	}
	if cond := findCondition(got, waasv1alpha2.ConditionTemplateDrifted); cond == nil || cond.Status != metav1.ConditionFalse {
		t.Fatalf("expected TemplateDrifted=False after convergence, got %+v", cond)
	}

	// Admin field cleared while down: the ConfigMap STAYS (clipboard
	// enforcement is policy-driven, not admin-driven) but drops the admin
	// directive; the mount stays too.
	tpl.Spec.Protocols[0].Config = ""
	if err := c.Update(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, cm); err != nil {
		t.Fatal("clearing the admin field must NOT delete the enforcement ConfigMap")
	}
	if _, ok := parseYAML(t, cm.Data[kasmcfg.ConfigKey])["desktop"]; ok {
		t.Fatal("cleared admin field must drop the admin directive")
	}
	clipboardEnabled(t, cm.Data[kasmcfg.ConfigKey]) // enforcement still present
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, v := range dep.Spec.Template.Spec.Volumes {
		if v.Name == kasmvnc.ConfigVolume {
			found = true
		}
	}
	if !found {
		t.Fatal("kasmvnc workspace must keep the config mount for clipboard enforcement")
	}
}

func parseYAML(t *testing.T, content string) map[string]any {
	t.Helper()
	root := map[string]any{}
	if err := yaml.Unmarshal([]byte(content), &root); err != nil {
		t.Fatalf("parsing: %v", err)
	}
	return root
}
