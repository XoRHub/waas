package protocolrules

import (
	"slices"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
)

type proto = waasv1alpha1.WorkspaceProtocol

const (
	msgRDPOnLinux = "protocol rdp is only available on windows templates: in-cluster RDP is served by KubeVirt Windows VMs, linux templates use vnc or kasmvnc"
	msgKasmOnWin  = "protocol kasmvnc is not available on windows templates"
	msgExclusive  = "protocol kasmvnc cannot be combined with vnc/rdp: it bypasses guacd and must be the template's only protocol"
	msgDefaults   = "at most one protocol may be marked default"
	msgCollision  = "protocols[%s].port: 4713 collides with the exposed PulseAudio port"
	msgConfigKasm = "kasmvncConfig requires a kasmvnc protocol entry"
	msgSidebar    = "kasmvncShowSidebar requires a kasmvnc protocol entry"
	msgManagedKey = "kasmvncConfig must not set %s: these keys are derived from the WorkspacePolicy (clipboard, watermark), not the template"
	msgManagedEnv = "env must not set %s: operator-owned on kasmvnc containers (the kasmweb side services are forced off, PULSE_SERVER points at the kasmvnc-sidecar)"
)

func linux(protocols ...proto) *waasv1alpha1.WorkspaceTemplateSpec {
	return &waasv1alpha1.WorkspaceTemplateSpec{OS: waasv1alpha1.OSLinux, Protocols: protocols}
}

func windows(protocols ...proto) *waasv1alpha1.WorkspaceTemplateSpec {
	return &waasv1alpha1.WorkspaceTemplateSpec{OS: waasv1alpha1.OSWindows, Protocols: protocols}
}

func withConfig(spec *waasv1alpha1.WorkspaceTemplateSpec, config string) *waasv1alpha1.WorkspaceTemplateSpec {
	spec.KasmVNCConfig = config
	return spec
}

func withSidebar(spec *waasv1alpha1.WorkspaceTemplateSpec) *waasv1alpha1.WorkspaceTemplateSpec {
	spec.KasmVNCShowSidebar = true
	return spec
}

func withEnv(spec *waasv1alpha1.WorkspaceTemplateSpec, name string) *waasv1alpha1.WorkspaceTemplateSpec {
	spec.Env = []corev1.EnvVar{{Name: name, Value: "1"}}
	return spec
}

// The cases of the admission webhook and of the api-server's template
// service, which both call ValidateTemplate; the messages are verbatim.
// A case breaking two rules pins which one is reported first (the
// admission order, package doc).
func TestValidateTemplate(t *testing.T) {
	vnc := proto{Name: "vnc", Port: 5901}
	rdp := proto{Name: "rdp", Port: 3389}
	kasm := proto{Name: "kasmvnc", Port: 6901}
	def := func(p proto) proto { p.Default = true; return p }
	audio := func(p proto) proto { p.ExposeAudioPort = true; return p }
	port := func(p proto, n int32) proto { p.Port = n; return p }
	params := func(p proto, k, v string) proto { p.Params = map[string]string{k: v}; return p }
	user := func(p proto, names ...string) proto { p.UserParams = names; return p }
	const clipboardKey = "data_loss_prevention:\n  clipboard:\n    server_to_client:\n      enabled: true\n"

	cases := []struct {
		name string
		spec *waasv1alpha1.WorkspaceTemplateSpec
		want string
	}{
		{"no protocols (legacy synth)", linux(), ""},
		{"valid vnc params", linux(user(params(vnc, "color-depth", "16"), "read-only")), ""},
		{"unknown param", linux(params(vnc, "bogus", "1")),
			`protocols[vnc].params: parameter "bogus": not a registered vnc parameter (see operator/docs/guacd-parameters.md to add one)`},
		{"platform param in template", linux(params(vnc, "password", "hunter2")),
			`protocols[vnc].params: parameter "password": platform-owned: Desktop credential — comes from the protocol's credentials Secret, never from a CR param.`},
		{"bad value", linux(params(vnc, "color-depth", "12")),
			`protocols[vnc].params: parameter "color-depth": must be one of [8 16 24 32], got "12"`},
		{"platform param delegated to users", linux(user(vnc, "password")),
			`protocols[vnc].userParams: parameter "password": platform-owned parameters cannot be delegated to users`},
		{"category selector in userParams", linux(user(vnc, "cat:audio", "audio-servername", "color-depth")), ""},
		{"unknown category selector", linux(user(vnc, "cat:bogus")),
			`protocols[vnc].userParams: parameter "cat:bogus": unknown category "bogus" (known categories: [display audio input clipboard session security connection])`},
		{"kasmvnc with guacd params", linux(params(kasm, "color-depth", "16")),
			`protocols[kasmvnc].params: parameter "color-depth": not a registered kasmvnc parameter (see operator/docs/guacd-parameters.md to add one)`},
		{"kasmvnc with delegated params", linux(user(kasm, "read-only")),
			`protocols[kasmvnc].userParams: parameter "read-only": not a registered kasmvnc parameter`},

		{"duplicate protocol", linux(vnc, port(vnc, 5902)), `protocol "vnc" is declared twice`},
		{"two defaults", windows(def(rdp), def(vnc)), msgDefaults},

		{"vnc alone", linux(vnc), ""},
		{"clean kasmvnc", linux(def(kasm)), ""},
		{"rdp on windows", windows(def(rdp)), ""},
		{"vnc + rdp on windows", windows(def(rdp), vnc), ""},
		{"rdp on linux", linux(rdp), msgRDPOnLinux},
		{"rdp next to vnc on linux", linux(def(vnc), rdp), msgRDPOnLinux},
		{"kasmvnc on windows", windows(kasm), msgKasmOnWin},
		{"kasmvnc combined with vnc", linux(kasm, vnc), msgExclusive},
		{"vnc combined with kasmvnc", linux(vnc, kasm), msgExclusive},

		{"audio port on vnc", linux(audio(params(vnc, "enable-audio", "true"))), ""},
		{"audio port on kasmvnc", linux(audio(kasm)),
			"protocols[kasmvnc].exposeAudioPort: only the vnc protocol can expose the PulseAudio port"},
		{"audio port colliding with a protocol port", windows(audio(vnc), port(rdp, 4713)),
			strings.Replace(msgCollision, "%s", "rdp", 1)},

		{"kasmvncShowSidebar without kasmvnc protocol", withSidebar(linux(vnc)), msgSidebar},
		{"kasmvncShowSidebar with kasmvnc protocol", withSidebar(linux(kasm)), ""},
		{"kasmvncConfig without kasmvnc protocol", withConfig(linux(vnc), "desktop: {}"), msgConfigKasm},
		{"kasmvncConfig with kasmvnc protocol", withConfig(linux(kasm), "desktop: {}"), ""},
		{"kasmvncConfig setting a policy-managed clipboard key", withConfig(linux(kasm), clipboardKey),
			strings.Replace(msgManagedKey, "%s", "data_loss_prevention.clipboard.server_to_client.enabled", 1)},
		{"kasmvncConfig with only unmanaged clipboard sub-keys",
			withConfig(linux(kasm), "data_loss_prevention:\n  clipboard:\n    server_to_client:\n      size: unlimited\n"), ""},
		{"kasmvncConfig setting the watermark image",
			withConfig(linux(kasm), "data_loss_prevention:\n  watermark:\n    image: /etc/kasmvnc/logo.png\n"),
			strings.Replace(msgManagedKey, "%s", "data_loss_prevention.watermark.image", 1)},
		{"kasmvncConfig setting the policy-managed watermark text",
			withConfig(linux(kasm), "data_loss_prevention:\n  watermark:\n    text:\n      template: hello\n"),
			strings.Replace(msgManagedKey, "%s", "data_loss_prevention.watermark.text.template", 1)},
		{"kasmvncConfig with only unmanaged watermark sub-keys",
			withConfig(linux(kasm), "data_loss_prevention:\n  watermark:\n    text:\n      font_size: 24\n      angle: 30\n"), ""},
		{"kasmvncConfig with the client-override flag",
			withConfig(linux(kasm), "runtime_configuration:\n  allow_client_to_override_kasm_server_settings: true\n"),
			strings.Replace(msgManagedKey, "%s", "runtime_configuration.allow_client_to_override_kasm_server_settings", 1)},

		{"kasmvnc env setting an operator-owned side-service toggle", withEnv(linux(kasm), "KASM_SVC_PRINTER"),
			strings.Replace(msgManagedEnv, "%s", "KASM_SVC_PRINTER", 1)},
		{"kasmvnc env setting the operator-owned PULSE_SERVER", withEnv(linux(kasm), "PULSE_SERVER"),
			strings.Replace(msgManagedEnv, "%s", "PULSE_SERVER", 1)},
		{"vnc env with a kasmweb toggle (inert, not operator-owned there)", withEnv(linux(vnc), "KASM_SVC_PRINTER"), ""},

		// Two rules broken: the first of the admission order is reported.
		{"order: duplicate before params", linux(vnc, params(vnc, "bogus", "1")), `protocol "vnc" is declared twice`},
		{"order: params before the OS rule", linux(params(rdp, "bogus", "1")),
			`protocols[rdp].params: parameter "bogus": not a registered rdp parameter (see operator/docs/guacd-parameters.md to add one)`},
		{"order: params before userParams", linux(user(params(vnc, "bogus", "1"), "password")),
			`protocols[vnc].params: parameter "bogus": not a registered vnc parameter (see operator/docs/guacd-parameters.md to add one)`},
		{"order: userParams before the OS rule", linux(user(rdp, "password")),
			`protocols[rdp].userParams: parameter "password": platform-owned parameters cannot be delegated to users`},
		{"order: exposeAudioPort rule before the audio collision", linux(audio(kasm), port(vnc, 4713)),
			"protocols[kasmvnc].exposeAudioPort: only the vnc protocol can expose the PulseAudio port"},
		{"order: OS rule before exposeAudioPort", windows(audio(kasm)), msgKasmOnWin},
		{"order: an entry's rule before a later entry's", linux(audio(kasm), rdp),
			"protocols[kasmvnc].exposeAudioPort: only the vnc protocol can expose the PulseAudio port"},
		{"order: audio collision before two defaults", windows(def(audio(vnc)), def(port(rdp, 4713))),
			strings.Replace(msgCollision, "%s", "rdp", 1)},
		{"order: audio collision before exclusivity", linux(port(kasm, 4713), audio(vnc)),
			strings.Replace(msgCollision, "%s", "kasmvnc", 1)},
		{"order: two defaults before exclusivity", linux(def(kasm), def(vnc)), msgDefaults},
		{"order: exclusivity before policy-managed keys", withConfig(linux(kasm, vnc), clipboardKey), msgExclusive},
		{"order: kasmvncConfig entry before kasmvncShowSidebar entry", withSidebar(withConfig(linux(vnc), "desktop: {}")), msgConfigKasm},
		{"order: kasmvncConfig entry before its YAML", withConfig(linux(vnc), "a: [unterminated\n"), msgConfigKasm},
		{"order: policy-managed keys before managed env", withEnv(withConfig(linux(kasm), clipboardKey), "PULSE_SERVER"),
			strings.Replace(msgManagedKey, "%s", "data_loss_prevention.clipboard.server_to_client.enabled", 1)},
	}
	for _, tc := range cases {
		got := ""
		if v := ValidateTemplate(tc.spec); v != nil {
			got = v.Error()
		}
		if got != tc.want {
			t.Errorf("%s:\n got  %q\n want %q", tc.name, got, tc.want)
		}
	}
}

// What the kasmvnc driver stamps, a template may not set: EVERY managed
// env name and EVERY policy-managed key is refused, not only the ones the
// table above spells out.
func TestValidateTemplateRefusesEverythingKasmVNCOwns(t *testing.T) {
	kasm := proto{Name: "kasmvnc", Port: 6901}
	for _, name := range kasmcfg.ManagedEnv {
		if v := ValidateTemplate(withEnv(linux(kasm), name)); v == nil || v.Message != strings.Replace(msgManagedEnv, "%s", name, 1) {
			t.Errorf("managed env %s: got %v", name, v)
		}
	}
	for _, path := range kasmcfg.ManagedKeyPaths {
		// The key path as nested one-key flow mappings: {a: {b: x}}.
		config := "x"
		for _, key := range slices.Backward(path) {
			config = "{" + key + ": " + config + "}"
		}
		if v := ValidateTemplate(withConfig(linux(kasm), config)); v == nil || v.Message != strings.Replace(msgManagedKey, "%s", strings.Join(path, "."), 1) {
			t.Errorf("managed key %v: got %v", path, v)
		}
	}
}

// Past the operator's own wording comes the YAML parser's text, which a
// dependency bump may reword.
func TestValidateTemplateInvalidYAML(t *testing.T) {
	kasm := proto{Name: "kasmvnc", Port: 6901}
	v := ValidateTemplate(withConfig(linux(kasm), "data_loss_prevention: [unterminated\n"))
	if v == nil || !strings.HasPrefix(v.Message, "kasmvncConfig is not valid YAML: ") {
		t.Fatalf("got %v", v)
	}
}

// A template the CRD enums would refuse is not this package's to judge:
// the OS rule only speaks for the protocols a template may declare.
func TestValidateTemplateLeavesUnknownProtocolsToTheCRD(t *testing.T) {
	for _, name := range []string{"ssh", "bogus"} {
		if v := ValidateTemplate(linux(proto{Name: name, Port: 22})); v != nil {
			t.Errorf("%s: %v", name, v)
		}
	}
}
