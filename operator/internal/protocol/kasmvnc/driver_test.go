package kasmvnc

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/yaml"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/internal/protocol/protocoltest"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/shared/waasagent"
)

// key is the path of a dotted kasmvnc.yaml key.
func key(dotted string) []string { return strings.Split(dotted, ".") }

func TestCatalogueIsStamped(t *testing.T) {
	d := New(testAgent)
	stamped := func(pol protocol.PolicyDecision) []corev1.EnvVar {
		return d.Contribute(input(t, d, workspace(), template(), pol)).Env
	}
	protocoltest.Catalogue(t, protocolName, policyValues,
		stamped(protocol.PolicyDecision{}), stamped(protocol.PolicyDecision{Download: true}))
}

var testAgent = AgentConfig{Image: "ghcr.io/xorhub/waas/waas-agent:test"}

func template(mut ...func(*waasv1alpha2.WorkspaceTemplate)) *waasv1alpha2.WorkspaceTemplate {
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
		// No homeVolume.mountPath: the kasmvnc default (/home/kasm-user) applies.
		OS:        waasv1alpha2.OSLinux,
		Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
	}}
	for _, m := range mut {
		m(tpl)
	}
	return tpl
}

func env(name, value string) func(*waasv1alpha2.WorkspaceTemplate) {
	return func(tpl *waasv1alpha2.WorkspaceTemplate) {
		tpl.Spec.Env = append(tpl.Spec.Env, corev1.EnvVar{Name: name, Value: value})
	}
}

func agent(a *waasv1alpha2.ProtocolAgent) func(*waasv1alpha2.WorkspaceTemplate) {
	return func(tpl *waasv1alpha2.WorkspaceTemplate) { tpl.Spec.Protocols[0].Agent = a }
}

func secretRef(tpl *waasv1alpha2.WorkspaceTemplate) {
	tpl.Spec.Protocols[0].CredentialsSecretRef = "my-creds"
}

func workspace(override ...corev1.EnvVar) *waasv1alpha2.Workspace {
	ws := &waasv1alpha2.Workspace{}
	ws.Name = "marc"
	if override != nil {
		ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Env: override}
	}
	return ws
}

// input builds what the controller hands the driver: the lookup env is
// the merged env plus the generated password, the config is rendered once.
func input(t *testing.T, d protocol.Driver, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pol protocol.PolicyDecision) protocol.BuildInput {
	t.Helper()
	in := protocol.BuildInput{
		Workspace:    ws,
		Template:     tpl,
		WorkloadName: "ws-marc",
		Policy:       pol,
		Env:          protocol.MergedEnv(ws, tpl),
		Mounts:       []corev1.VolumeMount{{Name: waasv1alpha2.HomePodVolumeName, MountPath: tpl.Spec.EffectiveHomeMountPath()}},
	}
	if cred := d.Credentials(ws, tpl); cred.Generated {
		in.Env = append(slices.Clone(in.Env), cred.Env(in.WorkloadName))
	}
	config, err := d.RenderConfig(tpl, pol)
	if err != nil {
		t.Fatal(err)
	}
	in.Config = config
	return in
}

func TestConformance(t *testing.T) {
	allow := protocol.PolicyDecision{ClipboardCopy: true, ClipboardPaste: true, Download: true, Watermark: "{user} %H:%M", Username: "marc"}
	root := func(tpl *waasv1alpha2.WorkspaceTemplate) {
		tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{SecurityContext: &corev1.SecurityContext{RunAsUser: ptr.To[int64](0)}}
	}
	for name, d := range map[string]protocol.Driver{"sidecar on": New(testAgent), "sidecar off": New(AgentConfig{})} {
		t.Run(name, func(t *testing.T) {
			withShm := input(t, d, workspace(), template(), allow)
			withShm.Mounts = append(withShm.Mounts, corev1.VolumeMount{Name: "dshm", MountPath: "/dev/shm/"})
			protocoltest.Conformance(t, d,
				input(t, d, workspace(), template(), protocol.PolicyDecision{}),
				input(t, d, workspace(), template(env("KASM_SVC_AUDIO", "1"), env("START_PULSEAUDIO", "1")), allow),
				input(t, d, workspace(), template(env(waasagent.EnvPassword, "static-pw")), allow),
				input(t, d, workspace(), template(secretRef, root), allow),
				input(t, d, workspace(corev1.EnvVar{Name: waasagent.EnvPassword, Value: "tenant-pw"}), template(), allow),
				withShm,
			)
		})
	}
}

func names[T any](items []T, name func(T) string) string {
	out := make([]string, 0, len(items))
	for _, i := range items {
		out = append(out, name(i))
	}
	return strings.Join(out, ",")
}

// The order of what the driver adds is hashed into the pod template: the
// .vnc directory before the file mounted inside it, the side-service
// stamps in kasmcfg order, PULSE_SERVER last.
func TestContributeOrder(t *testing.T) {
	d := New(testAgent)
	got := d.Contribute(input(t, d, workspace(), template(), protocol.PolicyDecision{}))
	if v, want := names(got.Volumes, func(v corev1.Volume) string { return v.Name }), "kasmvnc-config,kasmvnc-dir,kasmvnc-shm,waas-pulse"; v != want {
		t.Errorf("volumes = %s, want %s", v, want)
	}
	if m, want := names(got.Mounts, func(m corev1.VolumeMount) string { return m.Name + "=" + m.MountPath }),
		"kasmvnc-dir=/home/kasm-user/.vnc,kasmvnc-config=/home/kasm-user/.vnc/kasmvnc.yaml,kasmvnc-shm=/dev/shm,waas-pulse="+waasagent.PulseDir; m != want {
		t.Errorf("mounts = %s, want %s", m, want)
	}
	if e, want := names(got.Env, func(e corev1.EnvVar) string { return e.Name }), strings.Join(params.ManagedEnv("kasmvnc"), ","); e != want {
		t.Errorf("env = %s, want %s", e, want)
	}
	if len(got.Sidecars) != 1 || got.Sidecars[0].Name != AgentContainerName {
		t.Errorf("sidecars = %+v", got.Sidecars)
	}
	if len(got.Annotations) != 1 || got.Annotations[ConfigHashAnnotation] == "" {
		t.Errorf("annotations = %v", got.Annotations)
	}
}

// The annotation hashes the config the controller rendered, never a
// second render: the ConfigMap and the rollout trigger cannot disagree.
func TestContributeHashesTheGivenConfig(t *testing.T) {
	d := New(testAgent)
	in := input(t, d, workspace(), template(), protocol.PolicyDecision{})
	in.Config = map[string]string{kasmcfg.ConfigKey: "given"}
	if got := d.Contribute(in).Annotations[ConfigHashAnnotation]; got != ConfigHash("given") {
		t.Fatalf("hash %q is not the hash of the given config", got)
	}
	// No config (the admin YAML did not parse): no mount, no hash; the
	// rest of the contribution stays.
	in.Config = nil
	got := d.Contribute(in)
	if len(got.Annotations) != 0 || names(got.Volumes, func(v corev1.Volume) string { return v.Name }) != "kasmvnc-shm,waas-pulse" {
		t.Fatalf("without a config: %+v", got)
	}
}

// The printer toggle follows the policy; the other side services stay off.
func TestPrinterFollowsPolicy(t *testing.T) {
	d := New(AgentConfig{})
	for _, printing := range []bool{false, true} {
		got := map[string]string{}
		for _, e := range d.Contribute(input(t, d, workspace(), template(), protocol.PolicyDecision{Download: printing})).Env {
			got[e.Name] = e.Value
		}
		for _, name := range params.ManagedEnv("kasmvnc") {
			if !strings.HasPrefix(name, "KASM_SVC_") {
				continue
			}
			want := "0"
			if name == "KASM_SVC_PRINTER" && printing {
				want = "1"
			}
			if got[name] != want {
				t.Errorf("printing=%v: %s = %q, want %q", printing, name, got[name], want)
			}
		}
		if _, ok := got[waasagent.EnvPulseServer]; ok {
			t.Error("without the sidecar there is no PULSE_SERVER to stamp")
		}
	}
}

// The sidecar authenticates with the desktop's VNC_PW, whatever its
// source, and the Service port follows the sidecar: no password env, no
// sidecar and no port.
func TestAgentFollowsThePassword(t *testing.T) {
	valueFrom := corev1.EnvVar{Name: waasagent.EnvPassword, ValueFrom: &corev1.EnvVarSource{
		SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "other"}, Key: "k"},
	}}
	for name, tc := range map[string]struct {
		cfg  AgentConfig
		ws   *waasv1alpha2.Workspace
		tpl  *waasv1alpha2.WorkspaceTemplate
		want string // the sidecar's VNC_PW: "" for no sidecar
	}{
		"generated":            {testAgent, workspace(), template(), "secret:ws-marc"},
		"template literal":     {testAgent, workspace(), template(env(waasagent.EnvPassword, "static-pw")), "static-pw"},
		"override literal":     {testAgent, workspace(corev1.EnvVar{Name: waasagent.EnvPassword, Value: "tenant-pw"}), template(), "tenant-pw"},
		"credentialsSecretRef": {testAgent, workspace(), template(secretRef), ""},
		"no image":             {AgentConfig{}, workspace(), template(), ""},
		"disabled by template": {testAgent, workspace(), template(agent(&waasv1alpha2.ProtocolAgent{Enabled: ptr.To(false)})), ""},
		"enabled explicitly":   {testAgent, workspace(), template(agent(&waasv1alpha2.ProtocolAgent{Enabled: ptr.To(true)})), "secret:ws-marc"},
		// The pod never gets a valueFrom override: the password is generated.
		"override valueFrom": {testAgent, workspace(valueFrom), template(), "secret:ws-marc"},
	} {
		d := New(tc.cfg)
		sidecars := d.Contribute(input(t, d, tc.ws, tc.tpl, protocol.PolicyDecision{})).Sidecars
		ports := d.ServicePorts(tc.ws, tc.tpl)
		if tc.want == "" {
			if len(sidecars) != 0 || len(ports) != 0 {
				t.Errorf("%s: expected no sidecar and no port, got %d sidecar(s), ports %+v", name, len(sidecars), ports)
			}
			continue
		}
		if len(sidecars) != 1 || len(ports) != 1 || ports[0].Name != waasagent.PortName ||
			ports[0].Port != waasagent.Port || ports[0].TargetPort.IntVal != waasagent.Port {
			t.Errorf("%s: expected the sidecar and its port, got %d sidecar(s), ports %+v", name, len(sidecars), ports)
			continue
		}
		pw := protocol.FindEnv(sidecars[0].Env, waasagent.EnvPassword)
		got := pw.Value
		if pw.ValueFrom != nil {
			got = "secret:" + pw.ValueFrom.SecretKeyRef.Name
		}
		if got != tc.want {
			t.Errorf("%s: sidecar VNC_PW = %q, want %q", name, got, tc.want)
		}
	}

	// A template that does not serve kasmvnc gets nothing, image or not.
	vnc := template(func(tpl *waasv1alpha2.WorkspaceTemplate) { tpl.Spec.Protocols[0].Name = "vnc" })
	if d := New(testAgent); d.Enabled(vnc) || len(d.ServicePorts(workspace(), vnc)) != 0 {
		t.Error("a vnc template must not enable the driver nor get the sidecar port")
	}
}

// Uploads must land owned by the session user: the sidecar runs as the
// desktop's uid/gid (container securityContext over pod securityContext
// over the template's imageProfile over the kasmweb 1000/1000), and a
// root desktop does not trip runAsNonRoot.
func TestAgentIdentity(t *testing.T) {
	profile := &waasv1alpha2.ImageProfile{UID: ptr.To[int64](1500), GID: ptr.To[int64](1600)}
	cases := []struct {
		name     string
		sc       *corev1.SecurityContext
		podSC    *corev1.PodSecurityContext
		profile  *waasv1alpha2.ImageProfile
		uid, gid int64
	}{
		{"kasmweb default", nil, nil, nil, 1000, 1000},
		{"pod-level", nil, &corev1.PodSecurityContext{RunAsUser: ptr.To[int64](2000), RunAsGroup: ptr.To[int64](3000)}, nil, 2000, 3000},
		{"container wins", &corev1.SecurityContext{RunAsUser: ptr.To[int64](1234)},
			&corev1.PodSecurityContext{RunAsUser: ptr.To[int64](2000), RunAsGroup: ptr.To[int64](3000)}, nil, 1234, 3000},
		{"root desktop", &corev1.SecurityContext{RunAsUser: ptr.To[int64](0)}, nil, nil, 0, 1000},
		{"image profile replaces the 1000/1000 fallback", nil, nil, profile, 1500, 1600},
		{"image profile uid only", nil, nil, &waasv1alpha2.ImageProfile{UID: ptr.To[int64](1500)}, 1500, 1000},
		{"image profile gid only", nil, nil, &waasv1alpha2.ImageProfile{GID: ptr.To[int64](1600)}, 1000, 1600},
		{"image profile with only a user", nil, nil, &waasv1alpha2.ImageProfile{User: "someone"}, 1000, 1000},
		{"container context wins over the image profile", &corev1.SecurityContext{RunAsUser: ptr.To[int64](1234), RunAsGroup: ptr.To[int64](4321)}, nil, profile, 1234, 4321},
		{"pod context wins over the image profile", nil, &corev1.PodSecurityContext{RunAsUser: ptr.To[int64](2000), RunAsGroup: ptr.To[int64](3000)}, profile, 2000, 3000},
		{"image profile fills what the contexts leave", &corev1.SecurityContext{RunAsUser: ptr.To[int64](1234)}, nil, profile, 1234, 1600},
		{"root desktop over the image profile", &corev1.SecurityContext{RunAsUser: ptr.To[int64](0)}, nil, profile, 0, 1600},
	}
	d := New(testAgent)
	for _, tc := range cases {
		uid, gid := sidecarIdentity(tc.sc, tc.podSC, tc.profile)
		if uid != tc.uid || gid != tc.gid {
			t.Errorf("%s: got %d/%d, want %d/%d", tc.name, uid, gid, tc.uid, tc.gid)
		}
		// The contribution reads the effective contexts the builder hands
		// it and the template's image profile.
		tpl := template(func(tpl *waasv1alpha2.WorkspaceTemplate) { tpl.Spec.ImageProfile = tc.profile })
		in := input(t, d, workspace(), tpl, protocol.PolicyDecision{})
		in.SecurityContext, in.PodSecurityContext = tc.sc, tc.podSC
		sc := d.Contribute(in).Sidecars[0].SecurityContext
		if *sc.RunAsUser != tc.uid || *sc.RunAsGroup != tc.gid || *sc.RunAsNonRoot != (tc.uid != 0) {
			t.Errorf("%s: sidecar securityContext %+v", tc.name, sc)
		}
	}
}

// The template sizes the sidecar and caps its uploads: its values are
// merged key by key over the defaults, which hold when it sets nothing.
func TestAgentFollowsTheTemplate(t *testing.T) {
	d := New(testAgent)
	sidecar := func(a *waasv1alpha2.ProtocolAgent) corev1.Container {
		return d.Contribute(input(t, d, workspace(), template(agent(a)), protocol.PolicyDecision{})).Sidecars[0]
	}
	shape := func(c corev1.Container) string {
		r := c.Resources
		return r.Requests.Cpu().String() + "/" + r.Requests.Memory().String() + " " + r.Limits.Cpu().String() + "/" + r.Limits.Memory().String() +
			" upload=" + protocol.FindEnv(c.Env, waasagent.EnvMaxUploadBytes).Value
	}
	if got, want := shape(sidecar(nil)), "20m/32Mi 500m/128Mi upload=1073741824"; got != want {
		t.Errorf("defaults: got %s, want %s", got, want)
	}
	custom := &waasv1alpha2.ProtocolAgent{
		Resources: &corev1.ResourceRequirements{Limits: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("256Mi")}},
		Files:     &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("2Gi"))},
	}
	if got, want := shape(sidecar(custom)), "20m/32Mi 500m/256Mi upload=2147483648"; got != want {
		t.Errorf("template values: got %s, want %s", got, want)
	}
}

// at reads a nested value out of a kasmvnc.yaml document; nil when the
// path is absent.
func at(t *testing.T, content string, keys ...string) any {
	t.Helper()
	var cur any = map[string]any{}
	if err := yaml.Unmarshal([]byte(content), &cur); err != nil {
		t.Fatalf("parsing effective kasmvnc config: %v\n%s", err, content)
	}
	for _, k := range keys {
		m, ok := cur.(map[string]any)
		if !ok {
			return nil
		}
		cur = m[k]
	}
	return cur
}

func render(t *testing.T, admin string, pol protocol.PolicyDecision) string {
	t.Helper()
	data, err := New(AgentConfig{}).RenderConfig(template(func(tpl *waasv1alpha2.WorkspaceTemplate) { tpl.Spec.Protocols[0].Config = admin }), pol)
	if err != nil {
		t.Fatalf("RenderConfig: %v", err)
	}
	if len(data) != 1 {
		t.Fatalf("expected the one %s file, got %v", kasmcfg.ConfigKey, data)
	}
	return data[kasmcfg.ConfigKey]
}

// clipboard returns the copy, paste and client-override directives; each
// must be present as a bool.
func clipboard(t *testing.T, content string) (copyEnabled, pasteEnabled, clientOverride bool) {
	t.Helper()
	var out [3]bool
	for i, path := range [][]string{key("data_loss_prevention.clipboard.server_to_client.enabled"), key("data_loss_prevention.clipboard.client_to_server.enabled"), key("runtime_configuration.allow_client_to_override_kasm_server_settings")} {
		b, ok := at(t, content, path...).(bool)
		if !ok {
			t.Fatalf("path %v is not a bool in:\n%s", path, content)
		}
		out[i] = b
	}
	return out[0], out[1], out[2]
}

// The standard-settings override is always stamped on with the harmless
// list (off would lock nothing); the env override only where the config sets it, since KasmVNC < 1.5 exits on the key.
func TestForcedOverrideSwitches(t *testing.T) {
	bare := render(t, "", protocol.PolicyDecision{})
	loose := render(t, "runtime_configuration:\n  allow_override_standard_vnc_server_settings: false\n  allow_override_list: [data_loss_prevention.clipboard.server_to_client.enabled]\n", protocol.PolicyDecision{})
	for _, content := range []string{bare, loose} {
		if got := at(t, content, key("runtime_configuration.allow_override_standard_vnc_server_settings")...); got != true {
			t.Errorf("standard override = %v, want true", got)
		}
		if got := at(t, content, key("runtime_configuration.allow_override_list")...); !reflect.DeepEqual(got, []any{"legacy.desktop_name"}) {
			t.Errorf("override list = %v, want [legacy.desktop_name]", got)
		}
	}
	if got := at(t, bare, "server"); got != nil {
		t.Errorf("no server block expected, got %v", got)
	}
	set := render(t, "server:\n  allow_environment_variables_to_override_config_settings: true\n", protocol.PolicyDecision{})
	if got := at(t, set, key("server.allow_environment_variables_to_override_config_settings")...); got != false {
		t.Errorf("env override = %v, want false", got)
	}
}

// The unit-level contract of the merge: the policy decision lands on the
// DLP directives regardless of what the admin's opaque config said, the
// client override is always forced off, and unrelated admin directives
// survive.
func TestClipboardPolicyEnforcement(t *testing.T) {
	// Admin config that (naively) tries to enable clipboard and let the
	// client override the server — a denying policy must win over both.
	admin := "" +
		"desktop:\n  resolution:\n    width: 1024\n" +
		"data_loss_prevention:\n  clipboard:\n" +
		"    server_to_client:\n      enabled: true\n" +
		"    client_to_server:\n      enabled: true\n" +
		"runtime_configuration:\n  allow_client_to_override_kasm_server_settings: true\n"

	deny := render(t, admin, protocol.PolicyDecision{})
	copyE, pasteE, override := clipboard(t, deny)
	if copyE || pasteE {
		t.Fatalf("denying policy must disable clipboard, got copy=%v paste=%v", copyE, pasteE)
	}
	if override {
		t.Fatal("client override must be forced off so the DLP directives take effect")
	}
	// Unrelated admin directive preserved.
	if got := at(t, deny, "desktop", "resolution", "width"); got != float64(1024) {
		t.Fatalf("admin directive must survive the merge, got width=%v", got)
	}

	// Asymmetric grant: copy allowed, paste denied.
	copyE, pasteE, override = clipboard(t, render(t, admin, protocol.PolicyDecision{ClipboardCopy: true}))
	if !copyE || pasteE || override {
		t.Fatalf("expected copy=true paste=false override=false, got %v/%v/%v", copyE, pasteE, override)
	}

	// Empty admin config still yields a complete enforcement document.
	copyE, pasteE, override = clipboard(t, render(t, "", protocol.PolicyDecision{ClipboardCopy: true, ClipboardPaste: true}))
	if !copyE || !pasteE || override {
		t.Fatalf("allowing policy over empty config: got copy=%v paste=%v override=%v", copyE, pasteE, override)
	}

	// The admin's YAML is the only way to fail.
	if _, err := New(AgentConfig{}).RenderConfig(template(func(tpl *waasv1alpha2.WorkspaceTemplate) { tpl.Spec.Protocols[0].Config = "a: [unterminated\n" }), protocol.PolicyDecision{}); err == nil {
		t.Fatal("an unparseable admin config must be an error")
	}
}

// The config is read from the kasmvnc entry wherever it sits, not from
// the first entry: a grandfathered [vnc, kasmvnc] template keeps its file.
func TestRenderConfigReadsTheKasmVNCEntry(t *testing.T) {
	tpl := template(func(tpl *waasv1alpha2.WorkspaceTemplate) {
		tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{
			{Name: "vnc", Port: 5901, Default: true},
			{Name: "kasmvnc", Port: 6901, Config: "desktop:\n  resolution:\n    width: 1024\n"},
		}
	})
	data, err := New(AgentConfig{}).RenderConfig(tpl, protocol.PolicyDecision{})
	if err != nil {
		t.Fatal(err)
	}
	if got := at(t, data[kasmcfg.ConfigKey], "desktop", "resolution", "width"); got != float64(1024) {
		t.Fatalf("the kasmvnc entry's config must be rendered, got width=%v", got)
	}
}

// The watermark text is stamped only when the policy sets one, with the
// owner's username reduced to an inert charset; the admin's other
// watermark sub-keys survive next to it.
func TestWatermarkStamped(t *testing.T) {
	admin := "data_loss_prevention:\n  watermark:\n    text:\n      font_size: 24\n"
	without := render(t, admin, protocol.PolicyDecision{Username: "alice"})
	if got := at(t, without, key("data_loss_prevention.watermark.text.template")...); got != nil {
		t.Fatalf("no policy watermark must leave the template key absent, got %v", got)
	}
	with := render(t, admin, protocol.PolicyDecision{Watermark: "WaaS {user} %H:%M", Username: "o'reilly"})
	if got := at(t, with, key("data_loss_prevention.watermark.text.template")...); got != "WaaS o_reilly %H:%M" {
		t.Fatalf("watermark text not stamped, got %v", got)
	}
	if got := at(t, with, "data_loss_prevention", "watermark", "text", "font_size"); got != float64(24) {
		t.Fatalf("admin watermark sub-key must survive, got %v", got)
	}
}

// A clipboard size key is stamped only when the policy sets a limit, and
// the session is always exclusive with the last connection winning,
// whatever the admin's config says: a template stored before these keys
// were refused keeps none of them.
func TestClipboardLimitsAndExclusiveSession(t *testing.T) {
	admin := "user_session:\n  session_type: shared\n  idle_timeout: 900\n" +
		"  new_session_disconnects_existing_exclusive_session: false\n  concurrent_connections_prompt: true\n" +
		"data_loss_prevention:\n  clipboard:\n    server_to_client:\n      size: 10\n    client_to_server:\n      size: unlimited\n"
	without := render(t, admin, protocol.PolicyDecision{})
	with := render(t, admin, protocol.PolicyDecision{MaxCopyBytes: 1024, MaxPasteBytes: 2048})
	for _, tc := range []struct {
		content string
		path    []string
		want    any
	}{
		{without, key("data_loss_prevention.clipboard.server_to_client.size"), nil},
		{without, key("data_loss_prevention.clipboard.client_to_server.size"), nil},
		{with, key("data_loss_prevention.clipboard.server_to_client.size"), float64(1024)},
		{with, key("data_loss_prevention.clipboard.client_to_server.size"), float64(2048)},
		{without, key("user_session.session_type"), "exclusive"},
		{without, key("user_session.new_session_disconnects_existing_exclusive_session"), true},
		{without, key("user_session.concurrent_connections_prompt"), nil},
		{with, []string{"user_session", "idle_timeout"}, float64(900)},
	} {
		if got := at(t, tc.content, tc.path...); got != tc.want {
			t.Errorf("%v = %v, want %v", tc.path, got, tc.want)
		}
	}
}

// An unquoted off reads as false, which vncserver rejects.
func TestRenderKeepsOff(t *testing.T) {
	got := render(t, "data_loss_prevention:\n  logging:\n    level: off\nencoding:\n  compare_framebuffer: off\n  video_encoding_mode:\n    logging:\n      level: off\n", protocol.PolicyDecision{})
	for _, path := range offEnumKeys {
		if v := at(t, got, path...); v != "off" {
			t.Errorf("%v = %#v, want \"off\"\n%s", path, v, got)
		}
	}
}

// The owner's admitted settings go over the template's config, as YAML
// integers and booleans, and next to what WaaS stamps.
func TestRenderAppliesTheUserSettings(t *testing.T) {
	tpl := template(func(tpl *waasv1alpha2.WorkspaceTemplate) {
		tpl.Spec.Protocols[0].Config = "encoding: {max_frame_rate: 60, rect_encoding_mode: {max_quality: 8}}\ndesktop: {allow_resize: true}\n"
	})
	pol := protocol.PolicyDecision{ClipboardCopy: true, Settings: map[string]string{
		"encoding.max_frame_rate": "15",
		"keyboard.raw_keyboard":   "true",
		"desktop.allow_resize":    "false",
	}}
	data, err := New(AgentConfig{}).RenderConfig(tpl, pol)
	if err != nil {
		t.Fatal(err)
	}
	content := data[kasmcfg.ConfigKey]
	for dotted, want := range map[string]any{
		"encoding.max_frame_rate":                 float64(15),
		"keyboard.raw_keyboard":                   true,
		"desktop.allow_resize":                    false,
		"encoding.rect_encoding_mode.max_quality": float64(8),
		"desktop.resolution":                      nil,
		// What WaaS stamps is untouched.
		"user_session.session_type":                               "exclusive",
		"data_loss_prevention.clipboard.server_to_client.enabled": true,
	} {
		if got := at(t, content, key(dotted)...); got != want {
			t.Errorf("%s = %v (%T), want %v\n%s", dotted, got, got, want, content)
		}
	}
	if !strings.Contains(content, "raw_keyboard: true\n") || !strings.Contains(content, "max_frame_rate: 15\n") {
		t.Errorf("the values must be a YAML boolean and integer:\n%s", content)
	}
	// A different user value is a different config, hence a different
	// pod hash: it applies at the next restart.
	pol.Settings["encoding.max_frame_rate"] = "30"
	other, _ := New(AgentConfig{}).RenderConfig(tpl, pol)
	if ConfigHash(other[kasmcfg.ConfigKey]) == ConfigHash(content) {
		t.Error("the config hash must follow the user's settings")
	}
}

// KasmVNC holds the quality at min_quality unless max_quality is above
// it: a max the user lowers under the min in force (the template's, else
// the image's 7) brings the min down with it.
func TestRenderLowersMinQualityWithTheUsersMax(t *testing.T) {
	const lowest, highest = "encoding.rect_encoding_mode.min_quality", "encoding.rect_encoding_mode.max_quality"
	for _, tc := range []struct {
		name, config string
		user         map[string]string
		min, max     any
	}{
		{"image's min", "", map[string]string{highest: "3"}, float64(3), float64(3)},
		{"template's min", "encoding: {rect_encoding_mode: {min_quality: 5}}", map[string]string{highest: "3"}, float64(3), float64(3)},
		{"min already under", "encoding: {rect_encoding_mode: {min_quality: 2}}", map[string]string{highest: "3"}, float64(2), float64(3)},
		{"their own range", "", map[string]string{lowest: "1", highest: "3"}, float64(1), float64(3)},
		{"max above the image's min", "", map[string]string{highest: "9"}, nil, float64(9)},
		// The template's own range is the admin's to choose.
		{"no user value", "encoding: {rect_encoding_mode: {min_quality: 9, max_quality: 3}}", nil, float64(9), float64(3)},
	} {
		content := render(t, tc.config, protocol.PolicyDecision{Settings: tc.user})
		if gotMin, gotMax := at(t, content, key(lowest)...), at(t, content, key(highest)...); gotMin != tc.min || gotMax != tc.max {
			t.Errorf("%s: min %v max %v, want %v and %v", tc.name, gotMin, gotMax, tc.min, tc.max)
		}
	}
}
