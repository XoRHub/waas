package protocolrules

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/utils/ptr"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	catalogue "github.com/xorhub/waas/operator/pkg/params"
)

type proto = waasv1alpha2.WorkspaceProtocol

const (
	msgNoProtocol = "protocols: a template must declare at least one protocol"
	msgRDPOnLinux = "protocol rdp is only available on windows templates: in-cluster RDP is served by KubeVirt Windows VMs, linux templates use vnc, kasmvnc or selkies"
	msgKasmOnWin  = "protocol kasmvnc is not available on windows templates"
	msgExclusive  = "protocol kasmvnc cannot be combined with vnc/rdp: it bypasses guacd and must be the template's only protocol"
	msgDefaults   = "at most one protocol may be marked default"
	msgCollision  = "protocols[%s].port: 4713 collides with the exposed PulseAudio port"
	msgConfigVNC  = "protocols[vnc].config: the vnc protocol reads no config file; set its guacd connection parameters in protocols[vnc].params"
	msgOptionVNC  = `protocols[vnc].options: unknown option "showSidebar" (the vnc protocol takes no options)`
	msgKasmKey    = "protocols[kasmvnc].config must not set "
	whyShell      = "single quotes and ${ are refused: they inject into the vncserver command line"
	msgEnv        = "env must not set "
	msgSelkiesPw  = "protocols[selkies]: a template bringing its own credentials (credentialsSecretRef or a PASSWORD env) must set a non-empty PASSWORD env: without it the image serves the desktop with no authentication"
	msgUserForm   = "imageProfile.user: must be 1 to 64 printable characters without whitespace or ':' (it is sent as an HTTP Basic username), got %q"
	msgIDBounds   = "imageProfile.%s: must be within 1..2147483647, got %d"
	msgIDsNoKasm  = "imageProfile.uid/gid: only the waas-agent of the kasmvnc protocol reads them, and this template serves no kasmvnc"
	msgUserNoDef  = "imageProfile.user: no protocol of this template has a default user to replace"
)

func linux(protocols ...proto) *waasv1alpha2.WorkspaceTemplateSpec {
	return &waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSLinux, Protocols: protocols}
}

func windows(protocols ...proto) *waasv1alpha2.WorkspaceTemplateSpec {
	return &waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSWindows, Protocols: protocols}
}

func withConfig(p proto, config string) proto {
	p.Config = config
	return p
}

func withOption(p proto, key, value string) proto {
	p.Options = map[string]string{key: value}
	return p
}

func withProfile(spec *waasv1alpha2.WorkspaceTemplateSpec, profile waasv1alpha2.ImageProfile) *waasv1alpha2.WorkspaceTemplateSpec {
	spec.ImageProfile = &profile
	return spec
}

func agent(p proto, a waasv1alpha2.ProtocolAgent) proto { p.Agent = &a; return p }

// quantities builds a ResourceList from name, value pairs.
func quantities(pairs ...string) corev1.ResourceList {
	out := corev1.ResourceList{}
	for i := 0; i < len(pairs); i += 2 {
		out[corev1.ResourceName(pairs[i])] = resource.MustParse(pairs[i+1])
	}
	return out
}

// keyWhy and envWhy are how a refusal names kasmvnc keys and env: each
// with the Reason of its catalogue line, never a text written here.
func keyWhy(names ...string) string { return why("kasmvnc", catalogue.TargetConfig, names) }
func envWhy(names ...string) string { return why("kasmvnc", catalogue.TargetEnv, names) }
func selkiesWhy(names ...string) string {
	return why("selkies", catalogue.TargetEnv, names)
}

func why(protocol string, target catalogue.Target, names []string) string {
	var out []string
	for _, name := range names {
		i := slices.IndexFunc(catalogue.SettingsFor(protocol, target), func(s catalogue.Setting) bool {
			return s.Name == name || s.Prefix && strings.HasPrefix(name, s.Name)
		})
		out = append(out, fmt.Sprintf("%s (%s)", name, catalogue.SettingsFor(protocol, target)[i].Reason))
	}
	return strings.Join(out, ", ")
}

func withEnv(spec *waasv1alpha2.WorkspaceTemplateSpec, name string) *waasv1alpha2.WorkspaceTemplateSpec {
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
	selkies := proto{Name: "selkies", Port: 3000}
	def := func(p proto) proto { p.Default = true; return p }
	secretRef := func(p proto) proto { p.CredentialsSecretRef = "creds"; return p }
	audio := func(p proto) proto { p.ExposeAudioPort = true; return p }
	port := func(p proto, n int32) proto { p.Port = n; return p }
	params := func(p proto, k, v string) proto { p.Params = map[string]string{k: v}; return p }
	user := func(p proto, names ...string) proto { p.UserParams = names; return p }
	const clipboardKey = "data_loss_prevention:\n  clipboard:\n    server_to_client:\n      enabled: true\n"

	cases := []struct {
		name string
		spec *waasv1alpha2.WorkspaceTemplateSpec
		want string
	}{
		{"no protocols on linux", linux(), msgNoProtocol},
		{"no protocols on windows", windows(), msgNoProtocol},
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
		{"kasmvnc delegating its settings", linux(user(kasm, "encoding.max_frame_rate", "cat:input")), ""},
		{"kasmvnc setting in params", linux(params(kasm, "encoding.max_frame_rate", "30")),
			`protocols[kasmvnc].params: parameter "encoding.max_frame_rate": not a registered kasmvnc parameter (see operator/docs/guacd-parameters.md to add one)`},
		{"kasmvnc config within the bounds", linux(withConfig(kasm, "encoding: {max_frame_rate: 30}\nkeyboard: {raw_keyboard: true}\n")), ""},
		{"kasmvnc config out of bounds", linux(withConfig(kasm, "encoding: {max_frame_rate: 0, rect_encoding_mode: {max_quality: 10}}\n")),
			msgKasmKey + `encoding.max_frame_rate (must be >= 1, got 0), encoding.rect_encoding_mode.max_quality (must be <= 9, got 10)`},

		{"agent defaults spelled out", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Enabled: ptr.To(true), Files: &waasv1alpha2.AgentFiles{}, Resources: &corev1.ResourceRequirements{}})), ""},
		{"agent disabled", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Enabled: ptr.To(false)})), ""},
		{"agent sized", linux(agent(kasm, waasv1alpha2.ProtocolAgent{
			Files:     &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("5Gi"))},
			Resources: &corev1.ResourceRequirements{Requests: quantities("cpu", "100m"), Limits: quantities("cpu", "1", "memory", "256Mi")},
		})), ""},
		{"agent declared on vnc", linux(agent(vnc, waasv1alpha2.ProtocolAgent{})), ""},
		{"agent on a windows vnc", windows(agent(vnc, waasv1alpha2.ProtocolAgent{})), "protocols[vnc].agent: the waas-agent is a sidecar of a linux desktop pod, a windows VM has none"},
		{"agent on rdp, even disabled", windows(agent(rdp, waasv1alpha2.ProtocolAgent{Enabled: ptr.To(false)})), "protocols[rdp].agent: the rdp protocol has no waas-agent"},
		{"vnc on the agent's port", linux(agent(port(vnc, 4800), waasv1alpha2.ProtocolAgent{})), "protocols[vnc].port: 4800 collides with the waas-agent port"},
		{"kasmvnc on the agent's port", linux(port(kasm, 4800)), "protocols[kasmvnc].port: 4800 collides with the waas-agent port"},
		{"port 4800 without the agent", linux(port(vnc, 4800)), ""},
		{"port 4800, agent turned off", linux(agent(port(kasm, 4800), waasv1alpha2.ProtocolAgent{Enabled: ptr.To(false)})), ""},
		{"agent on selkies, even disabled", linux(agent(selkies, waasv1alpha2.ProtocolAgent{Enabled: ptr.To(false)})), "protocols[selkies].agent: the selkies protocol has no waas-agent"},
		{"upload size zero", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("0"))}})),
			"protocols[kasmvnc].agent.files.maxUploadSize: must be at least 1Ki and below 8Ei, got 0"},
		{"upload size negative", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("-1Mi"))}})),
			"protocols[kasmvnc].agent.files.maxUploadSize: must be at least 1Ki and below 8Ei, got -1Mi"},
		{"upload size in millibytes", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("500m"))}})),
			"protocols[kasmvnc].agent.files.maxUploadSize: must be at least 1Ki and below 8Ei, got 500m"},
		{"upload size under 1Ki", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("1023"))}})),
			"protocols[kasmvnc].agent.files.maxUploadSize: must be at least 1Ki and below 8Ei, got 1023"},
		{"upload size of 1Ki", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("1Ki"))}})), ""},
		{"upload size whole in millibytes", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("2048000m"))}})), ""},
		{"upload size not whole bytes", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("2048500m"))}})),
			"protocols[kasmvnc].agent.files.maxUploadSize: must be a whole number of bytes, got 2048500m"},
		{"upload size past int64", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Files: &waasv1alpha2.AgentFiles{MaxUploadSize: ptr.To(resource.MustParse("100Ei"))}})),
			"protocols[kasmvnc].agent.files.maxUploadSize: must be at least 1Ki and below 8Ei, got 9223372036854775807"},
		{"agent limit other than cpu and memory", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Resources: &corev1.ResourceRequirements{Limits: quantities("nvidia.com/gpu", "1")}})),
			"protocols[kasmvnc].agent.resources.limits.nvidia.com/gpu: the waas-agent takes only cpu and memory"},
		{"agent request other than cpu and memory", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Resources: &corev1.ResourceRequirements{Requests: quantities("ephemeral-storage", "1Gi")}})),
			"protocols[kasmvnc].agent.resources.requests.ephemeral-storage: the waas-agent takes only cpu and memory"},
		// The request is merged over the defaults: it meets the default limit.
		{"request over the default limit", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Resources: &corev1.ResourceRequirements{Requests: quantities("memory", "256Mi")}})),
			"protocols[kasmvnc].agent.resources: the memory request 256Mi exceeds its limit 128Mi (the template's values are merged over the defaults: requests 20m / 32Mi, limits 500m / 128Mi)"},
		{"limit under the default request", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Resources: &corev1.ResourceRequirements{Limits: quantities("cpu", "10m")}})),
			"protocols[kasmvnc].agent.resources: the cpu request 20m exceeds its limit 10m (the template's values are merged over the defaults: requests 20m / 32Mi, limits 500m / 128Mi)"},
		{"zero cpu limit", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Resources: &corev1.ResourceRequirements{Limits: quantities("cpu", "0")}})),
			"protocols[kasmvnc].agent.resources.limits.cpu: must be positive, got 0"},
		{"negative request", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Resources: &corev1.ResourceRequirements{Requests: quantities("cpu", "-1")}})),
			"protocols[kasmvnc].agent.resources.requests.cpu: must not be negative, got -1"},
		{"resource claims", linux(agent(kasm, waasv1alpha2.ProtocolAgent{Resources: &corev1.ResourceRequirements{Claims: []corev1.ResourceClaim{{Name: "gpu"}}}})),
			"protocols[kasmvnc].agent.resources.claims: the waas-agent takes no resource claims"},
		{"order: options before agent", linux(agent(withOption(vnc, "showSidebar", "true"), waasv1alpha2.ProtocolAgent{})), msgOptionVNC},
		{"order: agent before exclusivity", linux(agent(selkies, waasv1alpha2.ProtocolAgent{}), vnc), "protocols[selkies].agent: the selkies protocol has no waas-agent"},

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

		{"config on vnc", linux(withConfig(vnc, "desktop: {}")), msgConfigVNC},
		{"config on rdp", windows(withConfig(rdp, "desktop: {}")),
			"protocols[rdp].config: the rdp protocol reads no config file; set its guacd connection parameters in protocols[rdp].params"},
		{"config on kasmvnc", linux(withConfig(kasm, "desktop: {}")), ""},
		{"showSidebar on kasmvnc", linux(withOption(kasm, "showSidebar", "true")), ""},
		{"showSidebar off on kasmvnc", linux(withOption(kasm, "showSidebar", "false")), ""},
		{"option on vnc", linux(withOption(vnc, "showSidebar", "true")), msgOptionVNC},
		{"unknown option on kasmvnc", linux(withOption(kasm, "sidebar", "true")),
			`protocols[kasmvnc].options: unknown option "sidebar" (allowed: showSidebar)`},
		{"option that is not a boolean", linux(withOption(kasm, "showSidebar", "yes")),
			`protocols[kasmvnc].options.showSidebar: must be "true" or "false", got "yes"`},
		{"kasmvnc config setting a policy-managed clipboard key", linux(withConfig(kasm, clipboardKey)),
			msgKasmKey + keyWhy("data_loss_prevention.clipboard.server_to_client.enabled")},
		{"kasmvnc config with only unmanaged clipboard sub-keys",
			linux(withConfig(kasm, "data_loss_prevention:\n  clipboard:\n    server_to_client:\n      primary_clipboard_enabled: true\n")), ""},
		{"kasmvnc config setting the watermark image",
			linux(withConfig(kasm, "data_loss_prevention:\n  watermark:\n    image: /etc/kasmvnc/logo.png\n")),
			msgKasmKey + keyWhy("data_loss_prevention.watermark.image")},
		{"kasmvnc config setting the policy-managed watermark text",
			linux(withConfig(kasm, "data_loss_prevention:\n  watermark:\n    text:\n      template: hello\n")),
			msgKasmKey + keyWhy("data_loss_prevention.watermark.text.template")},
		{"kasmvnc config with only unmanaged watermark sub-keys",
			linux(withConfig(kasm, "data_loss_prevention:\n  watermark:\n    text:\n      font: auto\n      timezone_name: Europe/Paris\n")), ""},
		{"kasmvnc config with the standard-settings override",
			linux(withConfig(kasm, "runtime_configuration:\n  allow_override_standard_vnc_server_settings: true\n")),
			msgKasmKey + keyWhy("runtime_configuration.allow_override_standard_vnc_server_settings")},
		{"kasmvnc config with its own override list",
			linux(withConfig(kasm, "runtime_configuration:\n  allow_override_list: []\n")),
			msgKasmKey + keyWhy("runtime_configuration.allow_override_list")},
		{"kasmvnc config with the env override switch",
			linux(withConfig(kasm, "server:\n  allow_environment_variables_to_override_config_settings: false\n")),
			msgKasmKey + keyWhy("server.allow_environment_variables_to_override_config_settings")},
		{"kasmvnc config with verbose DLP logging",
			linux(withConfig(kasm, "data_loss_prevention:\n  logging:\n    level: verbose\n")),
			"protocols[kasmvnc].config must not set data_loss_prevention.logging.level (only off and info: verbose logs keystrokes and clipboard content)"},
		{"kasmvnc config with a listed DLP logging level",
			linux(withConfig(kasm, "data_loss_prevention:\n  logging:\n    level: [verbose]\n")),
			"protocols[kasmvnc].config must not set data_loss_prevention.logging.level (only off and info: verbose logs keystrokes and clipboard content)"},
		{"kasmvnc config with DLP logging info",
			linux(withConfig(kasm, "data_loss_prevention:\n  logging:\n    level: info\n")), ""},
		{"kasmvnc config with DLP logging unquoted off",
			linux(withConfig(kasm, "data_loss_prevention:\n  logging:\n    level: off\n")), ""},
		{"kasmvnc config with DLP logging quoted off",
			linux(withConfig(kasm, "data_loss_prevention:\n  logging:\n    level: \"off\"\n")), ""},
		{"kasmvnc config with another watermark font",
			linux(withConfig(kasm, "data_loss_prevention:\n  watermark:\n    text:\n      font: /tmp/blank.ttf\n")),
			"protocols[kasmvnc].config must not set data_loss_prevention.watermark.text.font (only auto: it can hide the policy watermark)"},
		{"kasmvnc config quoting out of a value",
			linux(withConfig(kasm, "legacy:\n  desktop_name: \"x' -disableBasicAuth '\"\n")),
			"protocols[kasmvnc].config must not set legacy.desktop_name (" + whyShell + ")"},
		{"kasmvnc config interpolating env, in a list and in a key",
			linux(withConfig(kasm, "a:\n  - ok\n  - ${VNC_PW}\nb:\n  \"c'\": 1\n")),
			"protocols[kasmvnc].config must not set a (" + whyShell + "), b.c' (" + whyShell + ")"},
		{"kasmvnc config with refused subtrees, in list order",
			linux(withConfig(kasm, "server:\n  auto_shutdown:\n    no_user_session_timeout: 10\nnetwork:\n")),
			"protocols[kasmvnc].config must not set network (it can cut the gateway off the desktop or expose it elsewhere), server.auto_shutdown (Xvnc would stop on its own)"},
		{"kasmvnc env setting VNCOPTIONS and a KVNC_ override", &waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSLinux, Protocols: []proto{kasm}, Env: []corev1.EnvVar{
			{Name: "VNCOPTIONS", Value: "-disableBasicAuth"}, {Name: "KVNC_NETWORK_PROTOCOL", Value: "http"}}},
			msgEnv + envWhy("VNCOPTIONS", "KVNC_NETWORK_PROTOCOL")},
		{"kasmvnc env with options hidden in values", &waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSLinux, Protocols: []proto{kasm}, Env: []corev1.EnvVar{
			{Name: "KASM_SVC_SEND_CUT_TEXT", Value: "x"}, {Name: "KASM_SVC_ACCEPT_CUT_TEXT"}, {Name: "HOME", Value: "/tmp"},
			{Name: "MAX_FRAME_RATE", Value: "60 -disableBasicAuth"}, {Name: "VNC_RESOLUTION", Value: "$(A)"}, {Name: "DISPLAY", Value: ":1\t-x"},
			{Name: "VNC_COL_DEPTH", ValueFrom: &corev1.EnvVarSource{}}, {Name: "NO_VNC_PORT", Value: "6901"}, {Name: "KASM_VNC_PATH", Value: "/usr/share/kasmvnc"}}},
			msgEnv + envWhy("KASM_SVC_SEND_CUT_TEXT", "KASM_SVC_ACCEPT_CUT_TEXT", "HOME", "MAX_FRAME_RATE", "VNC_RESOLUTION", "DISPLAY", "VNC_COL_DEPTH")},
		{"vnc env with VNCOPTIONS (inert there)", withEnv(linux(vnc), "VNCOPTIONS"), ""},
		{"kasmvnc config with the client-override flag",
			linux(withConfig(kasm, "runtime_configuration:\n  allow_client_to_override_kasm_server_settings: true\n")),
			msgKasmKey + keyWhy("runtime_configuration.allow_client_to_override_kasm_server_settings")},

		{"kasmvnc env setting an operator-owned side-service toggle", withEnv(linux(kasm), "KASM_SVC_PRINTER"),
			msgEnv + envWhy("KASM_SVC_PRINTER")},
		{"kasmvnc env setting the operator-owned PULSE_SERVER", withEnv(linux(kasm), "PULSE_SERVER"),
			msgEnv + envWhy("PULSE_SERVER")},
		{"kasmvnc env: every operator-owned name is listed, the others pass",
			&waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSLinux, Protocols: []proto{kasm}, Env: []corev1.EnvVar{
				{Name: "START_PULSEAUDIO", Value: "1"}, {Name: "KASM_SVC_UPLOADS", Value: "1"}, {Name: "KASM_SVC_SMARTCARD", Value: "0"}, {Name: "PULSE_SERVER", Value: "tcp:elsewhere"}}},
			msgEnv + envWhy("KASM_SVC_UPLOADS", "KASM_SVC_SMARTCARD", "PULSE_SERVER")},
		{"vnc env with a kasmweb toggle (inert, not operator-owned there)", withEnv(linux(vnc), "KASM_SVC_PRINTER"), ""},

		{"clean selkies", linux(def(selkies)), ""},
		{"selkies on windows", windows(selkies), "protocol selkies is not available on windows templates"},
		{"selkies combined with vnc", linux(vnc, selkies),
			"protocol selkies cannot be combined with vnc/rdp: it bypasses guacd and must be the template's only protocol"},
		{"config on selkies", linux(withConfig(selkies, "a: b")), "protocols[selkies].config: the selkies protocol reads no config file"},
		{"option on selkies", linux(withOption(selkies, "showSidebar", "true")),
			`protocols[selkies].options: unknown option "showSidebar" (the selkies protocol takes no options)`},
		{"selkies env setting a policy-derived setting", withEnv(linux(selkies), "SELKIES_ENABLE_CLIPBOARD"),
			msgEnv + selkiesWhy("SELKIES_ENABLE_CLIPBOARD")},
		{"selkies env setting a subfolder", withEnv(linux(selkies), "SUBFOLDER"), msgEnv + selkiesWhy("SUBFOLDER")},
		{"selkies env with its own password", withEnv(linux(selkies), "PASSWORD"), ""},
		{"selkies env setting the legacy clipboard name", withEnv(linux(selkies), "SELKIES_CLIPBOARD_ENABLED"),
			msgEnv + selkiesWhy("SELKIES_CLIPBOARD_ENABLED")},
		{"selkies env turning basic auth off", withEnv(linux(selkies), "SELKIES_ENABLE_BASIC_AUTH"),
			msgEnv + selkiesWhy("SELKIES_ENABLE_BASIC_AUTH")},
		{"selkies env overriding the basic auth password", withEnv(linux(selkies), "SELKIES_BASIC_AUTH_PASSWORD"),
			msgEnv + selkiesWhy("SELKIES_BASIC_AUTH_PASSWORD")},
		{"selkies env switching to secure mode", withEnv(linux(selkies), "SELKIES_MASTER_TOKEN"),
			msgEnv + selkiesWhy("SELKIES_MASTER_TOKEN")},
		{"selkies env serving HTTPS", withEnv(linux(selkies), "SELKIES_ENABLE_HTTPS"),
			msgEnv + selkiesWhy("SELKIES_ENABLE_HTTPS")},
		{"selkies env turning its own sharing on", withEnv(linux(selkies), "SELKIES_ENABLE_SHARING"),
			msgEnv + selkiesWhy("SELKIES_ENABLE_SHARING")},
		{"selkies env showing a sidebar section", withEnv(linux(selkies), "SELKIES_UI_SIDEBAR_SHOW_FILES"),
			msgEnv + selkiesWhy("SELKIES_UI_SIDEBAR_SHOW_FILES")},
		// The image has no authentication without PASSWORD, and nothing
		// copies a credentials Secret into the pod.
		{"selkies credentialsSecretRef without a PASSWORD env", linux(secretRef(selkies)), msgSelkiesPw},
		{"selkies credentialsSecretRef with a PASSWORD env", withEnv(linux(secretRef(selkies)), "PASSWORD"), ""},
		{"selkies with an empty PASSWORD env", &waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSLinux, Protocols: []proto{selkies},
			Env: []corev1.EnvVar{{Name: "PASSWORD"}}}, msgSelkiesPw},
		{"selkies with a PASSWORD env read from a Secret", &waasv1alpha2.WorkspaceTemplateSpec{OS: waasv1alpha2.OSLinux, Protocols: []proto{secretRef(selkies)},
			Env: []corev1.EnvVar{{Name: "PASSWORD", ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{Key: "password"}}}}}, ""},
		{"kasmvnc credentialsSecretRef alone (the kasmweb images always authenticate)", linux(secretRef(kasm)), ""},
		{"kasmvnc env with a selkies setting (inert there)", withEnv(linux(kasm), "SELKIES_ENABLE_CLIPBOARD"), ""},
		{"image profile user on selkies", withProfile(linux(selkies), waasv1alpha2.ImageProfile{User: "alice"}), ""},
		{"image profile uid on selkies", withProfile(linux(selkies), waasv1alpha2.ImageProfile{UID: ptr.To[int64](1001)}), msgIDsNoKasm},

		{"image profile user on vnc", withProfile(linux(vnc), waasv1alpha2.ImageProfile{User: "alice"}), ""},
		{"image profile on kasmvnc", withProfile(linux(kasm), waasv1alpha2.ImageProfile{User: "kasm-admin", UID: ptr.To[int64](1001), GID: ptr.To[int64](2147483647)}), ""},
		{"image profile user with a colon", withProfile(linux(kasm), waasv1alpha2.ImageProfile{User: "a:b"}), fmt.Sprintf(msgUserForm, "a:b")},
		{"image profile user with a space", withProfile(linux(kasm), waasv1alpha2.ImageProfile{User: "a b"}), fmt.Sprintf(msgUserForm, "a b")},
		{"image profile user with a control char", withProfile(linux(kasm), waasv1alpha2.ImageProfile{User: "a\x7fb"}), fmt.Sprintf(msgUserForm, "a\x7fb")},
		{"image profile user too long", withProfile(linux(kasm), waasv1alpha2.ImageProfile{User: strings.Repeat("u", 65)}), fmt.Sprintf(msgUserForm, strings.Repeat("u", 65))},
		{"image profile user of 64 chars", withProfile(linux(kasm), waasv1alpha2.ImageProfile{User: strings.Repeat("u", 64)}), ""},
		{"image profile uid 0", withProfile(linux(kasm), waasv1alpha2.ImageProfile{UID: ptr.To[int64](0)}), fmt.Sprintf(msgIDBounds, "uid", 0)},
		{"image profile gid above int32", withProfile(linux(kasm), waasv1alpha2.ImageProfile{GID: ptr.To[int64](2147483648)}), fmt.Sprintf(msgIDBounds, "gid", 2147483648)},
		{"image profile uid on vnc", withProfile(linux(vnc), waasv1alpha2.ImageProfile{UID: ptr.To[int64](1001)}), msgIDsNoKasm},
		{"image profile gid on vnc", withProfile(linux(vnc), waasv1alpha2.ImageProfile{GID: ptr.To[int64](1001)}), msgIDsNoKasm},
		{"image profile user on rdp only", withProfile(windows(rdp), waasv1alpha2.ImageProfile{User: "alice"}), msgUserNoDef},
		{"image profile user on vnc + rdp", withProfile(windows(def(rdp), vnc), waasv1alpha2.ImageProfile{User: "alice"}), ""},
		{"empty image profile", withProfile(windows(rdp), waasv1alpha2.ImageProfile{}), ""},

		// Two rules broken: the first of the admission order is reported.
		{"order: no protocols before the image profile", withProfile(linux(), waasv1alpha2.ImageProfile{User: "a b"}), msgNoProtocol},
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
		{"order: exclusivity before policy-managed keys", linux(withConfig(kasm, clipboardKey), vnc), msgExclusive},
		{"order: exposeAudioPort before options", linux(audio(withOption(kasm, "sidebar", "true"))),
			"protocols[kasmvnc].exposeAudioPort: only the vnc protocol can expose the PulseAudio port"},
		{"order: config before options", linux(withOption(withConfig(vnc, "desktop: {}"), "showSidebar", "true")), msgConfigVNC},
		{"order: a refused config before its YAML", linux(withConfig(vnc, "a: [unterminated\n")), msgConfigVNC},
		{"order: options before the audio collision", windows(withOption(vnc, "showSidebar", "true"), audio(port(rdp, 4713))), msgOptionVNC},
		{"order: options before exclusivity", linux(withOption(vnc, "showSidebar", "true"), kasm), msgOptionVNC},
		{"order: unknown options in key order", linux(proto{Name: "kasmvnc", Port: 6901, Options: map[string]string{"showSidebar": "yes", "aaa": "true"}}),
			`protocols[kasmvnc].options: unknown option "aaa" (allowed: showSidebar)`},
		{"order: managed env before the image profile", withProfile(withEnv(linux(kasm), "PULSE_SERVER"), waasv1alpha2.ImageProfile{UID: ptr.To[int64](0)}),
			msgEnv + envWhy("PULSE_SERVER")},
		{"order: user form before uid bounds", withProfile(linux(kasm), waasv1alpha2.ImageProfile{User: "a b", UID: ptr.To[int64](0)}), fmt.Sprintf(msgUserForm, "a b")},
		{"order: uid before gid bounds", withProfile(linux(kasm), waasv1alpha2.ImageProfile{UID: ptr.To[int64](0), GID: ptr.To[int64](0)}), fmt.Sprintf(msgIDBounds, "uid", 0)},
		{"order: bounds before the kasmvnc-only rule", withProfile(linux(vnc), waasv1alpha2.ImageProfile{GID: ptr.To[int64](-1)}), fmt.Sprintf(msgIDBounds, "gid", -1)},
		{"order: kasmvnc-only uid/gid before the default-user rule", withProfile(windows(rdp), waasv1alpha2.ImageProfile{User: "alice", UID: ptr.To[int64](1001)}), msgIDsNoKasm},
		{"order: policy-managed keys before managed env", withEnv(linux(withConfig(kasm, clipboardKey)), "PULSE_SERVER"),
			msgKasmKey + keyWhy("data_loss_prevention.clipboard.server_to_client.enabled")},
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

// EVERY line of the catalogue is refused, not only the ones the
// table above spells out, and the refusal is the line's own Reason: a
// line whose status or Reason changes needs no other text.
func TestValidateTemplateRefusesEverySetting(t *testing.T) {
	kasm := proto{Name: "kasmvnc", Port: 6901}
	for _, p := range []proto{kasm, {Name: "selkies", Port: 3000}} {
		for _, s := range catalogue.SettingsFor(p.Name, catalogue.TargetEnv) {
			// A value no AllowWord line accepts, on a name a Prefix line matches.
			name := s.Name
			if s.Prefix {
				name += "X"
			}
			spec := linux(p)
			spec.Env = []corev1.EnvVar{{Name: name, Value: "a b"}}
			if v, want := ValidateTemplate(spec), fmt.Sprintf("env must not set %s (%s)", name, s.Reason); v == nil || v.Message != want {
				t.Errorf("env %s:\n got  %v\n want %s", name, v, want)
			}
		}
	}
	for _, s := range catalogue.SettingsFor("kasmvnc", catalogue.TargetConfig) {
		// The key path as nested one-key flow mappings: {a: {b: x}}, x
		// being a value no Allowed list holds.
		config := "x"
		for _, key := range slices.Backward(s.Path()) {
			config = "{" + key + ": " + config + "}"
		}
		reason := s.Reason
		if s.Param != nil {
			reason = catalogue.ValidateValue(s.Param, "x").Message
		}
		if v, want := ValidateTemplate(linux(withConfig(kasm, config))), fmt.Sprintf("protocols[kasmvnc].config must not set %s (%s)", s.Name, reason); v == nil || v.Message != want {
			t.Errorf("key %s:\n got  %v\n want %s", s.Name, v, want)
		}
	}
}

// The names deliberately left out of the selkies catalogue stay accepted.
func TestValidateTemplateAcceptsSelkiesEnvLeftToTheTemplate(t *testing.T) {
	selkies := proto{Name: "selkies", Port: 3000}
	for name, why := range map[string]string{
		"CUSTOM_USER":                      "a non-default user comes from imageProfile.user",
		"CUSTOM_PORT":                      "a template may move the port when the entry port follows",
		"CUSTOM_HTTPS_PORT":                "a template may move the port when the entry port follows",
		"SELKIES_PORT":                     "a template may move the port when the entry port follows",
		"SELKIES_BASIC_AUTH_USER":          "it ranks after PASSWORD upstream, the user is the template's",
		"PASSWD":                           "it ranks after PASSWORD upstream",
		"SELKIES_BASIC_AUTH_PASSWORD_FILE": "it ranks after PASSWORD upstream",
	} {
		if v := ValidateTemplate(withEnv(linux(selkies), name)); v != nil {
			t.Errorf("%s (%s): got %v", name, why, v)
		}
	}
}

// Past the operator's own wording comes the YAML parser's text, which a
// dependency bump may reword.
func TestValidateTemplateInvalidYAML(t *testing.T) {
	kasm := proto{Name: "kasmvnc", Port: 6901}
	v := ValidateTemplate(linux(withConfig(kasm, "data_loss_prevention: [unterminated\n")))
	if v == nil || !strings.HasPrefix(v.Message, "protocols[kasmvnc].config is not valid YAML: ") {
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
