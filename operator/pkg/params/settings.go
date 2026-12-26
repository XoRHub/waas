package params

import (
	"strings"

	"github.com/xorhub/waas/shared/waasagent"
)

// Status says who decides a setting's value.
type Status string

const (
	// StatusForbidden: refused in a template and in overrides; WaaS
	// writes nothing.
	StatusForbidden Status = "forbidden"
	// StatusForced: refused, and WaaS writes Value.
	StatusForced Status = "forced"
	// StatusPolicy: refused, and the protocol's operator driver writes
	// the value it derives from the owner's WorkspacePolicy (Source).
	StatusPolicy Status = "policy"
	// A delegable status (the template may open the setting to users, with
	// the value type in a Kind field of Setting) comes here with the
	// user-level settings, lot 3c. Until then a status the readers do not
	// know would lift every protection of its line.
)

// Target says where a setting lives.
type Target string

const (
	// TargetConfig: a key of the protocol's config file (kasmvnc.yaml),
	// Name being its dotted path.
	TargetConfig Target = "config"
	// TargetEnv: a variable of the desktop container, Name being its name.
	TargetEnv Target = "env"
)

// Setting is one line of the catalogue: a setting of a protocol outside
// guacd's connection parameters (those are a Param of the registry).
type Setting struct {
	Protocol string
	Target   Target
	Name     string
	Status   Status
	// Value is what WaaS writes (StatusForced).
	Value any
	// Source is the WorkspacePolicy field the value follows
	// (StatusPolicy). The driver holds the conversion.
	Source string
	// Reason is why the status, and the only text of a refusal: every
	// message names the setting followed by its Reason between
	// parentheses. So it is written for the admin who reads the refusal:
	// short, no capital, no final period, true of this setting alone.
	Reason string

	// The options below cover what a status alone cannot say.

	// Managed: a forbidden setting refused with the forced and policy
	// ones, before the other forbidden ones, and locked with them in the
	// template editor.
	Managed bool
	// Allowed: a forbidden key is accepted with one of these values.
	Allowed []any
	// AllowWord: a forbidden env is accepted with a literal value holding
	// neither whitespace nor $(.
	AllowWord bool
	// Prefix: Name matches every env name starting with it.
	Prefix bool
	// IfSet: a forced key is written only where the config already sets it.
	IfSet bool
	// Strip: the key is removed at render when WaaS has no value to
	// write, for the templates stored before the refusal.
	Strip bool
}

// IsManaged reports whether WaaS owns the setting: it writes it, or the
// setting is refused with the ones it writes (Managed).
func (s Setting) IsManaged() bool {
	return s.Status == StatusForced || s.Status == StatusPolicy || s.Status == StatusForbidden && s.Managed
}

// Path is the key path of a TargetConfig setting.
func (s Setting) Path() []string { return strings.Split(s.Name, ".") }

const (
	kasmvnc = "kasmvnc"

	whyWatermark = "it can hide the policy watermark"
	// The kasmweb vnc_startup.sh starts each side service unless its
	// toggle is 0, and WaaS proxies none of them. Not enforcement against
	// the session user, who can restart Xvnc with another environment.
	whySideService = "WaaS keeps this kasmweb side service off: it proxies none of them"
	// vnc_startup.sh expands these unquoted into the vncserver command line.
	whyUnquoted = "only a literal value without whitespace or $(: it lands unquoted on the vncserver command line"
	whyRawXvnc  = "it passes raw options to Xvnc"
)

// settings is THE table of the settings WaaS governs outside guacd.
// A setting that is not listed is free in the template. The order is
// part of the contract: a refusal lists the config keys in table order
// (the env in the template's own order).
var settings = []Setting{
	// ------------------------------------------- kasmvnc: kasmvnc.yaml keys
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.clipboard.server_to_client.enabled",
		Status: StatusPolicy, Source: "clipboard.copyFromWorkspace", Reason: "the clipboard follows the WorkspacePolicy"},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.clipboard.client_to_server.enabled",
		Status: StatusPolicy, Source: "clipboard.pasteToWorkspace", Reason: "the clipboard follows the WorkspacePolicy"},
	// Bytes per format of one transfer. Without a limit the key is
	// removed: the image default (unlimited) then applies.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.clipboard.server_to_client.size",
		Status: StatusPolicy, Source: "clipboard.maxCopyBytes", Strip: true, Reason: "the clipboard size limit follows the WorkspacePolicy"},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.clipboard.client_to_server.size",
		Status: StatusPolicy, Source: "clipboard.maxPasteBytes", Strip: true, Reason: "the clipboard size limit follows the WorkspacePolicy"},
	// Sharing will become a policy rule.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "user_session.session_type",
		Status: StatusForced, Value: "exclusive", Reason: "WaaS forces an exclusive session: a desktop is not shared for now"},
	// Refusing the second connection instead locks the owner out for as
	// long as a half-open first connection lingers (up to 16 minutes,
	// measured).
	{Protocol: kasmvnc, Target: TargetConfig, Name: "user_session.new_session_disconnects_existing_exclusive_session",
		Status: StatusForced, Value: true, Reason: "WaaS forces it on: the last connection wins"},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "runtime_configuration.allow_client_to_override_kasm_server_settings",
		Status: StatusForced, Value: false, Reason: "WaaS forces it off: the KasmVNC client could re-enable what the policy closed"},
	// Which standard VNC settings (both clipboard directions among them)
	// may change at runtime. Switching the first off locks nothing:
	// vncserver then omits -AllowOverride and Xvnc's own default applies.
	// So it is forced on, with a harmless list, which vncserver turns
	// into -AllowOverride 'desktop', the desktop's name only.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "runtime_configuration.allow_override_standard_vnc_server_settings",
		Status: StatusForced, Value: true, Reason: "WaaS forces it on and restricts the override list instead: off would lock nothing"},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "runtime_configuration.allow_override_list",
		Status: StatusForced, Value: []string{"legacy.desktop_name"}, Reason: "WaaS forces the list: only the desktop's name may change at runtime"},
	// Only where the config sets it: it is off by default, and
	// KasmVNC < 1.5 exits on the unknown key.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "server.allow_environment_variables_to_override_config_settings",
		Status: StatusForced, Value: false, IfSet: true, Reason: "WaaS forces it off: KVNC_* env vars would replace any key"},
	// Written only when the policy has a watermark.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.watermark.text.template",
		Status: StatusPolicy, Source: "watermark", Reason: "the watermark follows the WorkspacePolicy"},
	// vncserver exits when both the image and the text are set: a template
	// image would turn a policy watermark into a crash loop.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.watermark.image",
		Status: StatusForbidden, Managed: true, Reason: "the desktop crashes when an image meets the text of a policy watermark"},

	// false is what an unquoted off reads as; the operator renders "off".
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.logging.level",
		Status: StatusForbidden, Allowed: []any{"off", "info", false}, Reason: "only off and info: verbose logs keystrokes and clipboard content"},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.watermark.tint", Status: StatusForbidden, Reason: whyWatermark},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.watermark.location", Status: StatusForbidden, Reason: whyWatermark},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.watermark.repeat_spacing", Status: StatusForbidden, Reason: whyWatermark},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.watermark.text.font",
		Status: StatusForbidden, Allowed: []any{"auto"}, Reason: "only auto: " + whyWatermark},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.watermark.text.font_size", Status: StatusForbidden, Reason: whyWatermark},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "data_loss_prevention.watermark.text.angle", Status: StatusForbidden, Reason: whyWatermark},
	// Verified on KasmVNC 1.5.1: it makes the desktop refuse every
	// connection, whatever the session type.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "user_session.concurrent_connections_prompt",
		Status: StatusForbidden, Allowed: []any{false}, Strip: true, Reason: "only false: it breaks the exclusive session WaaS forces"},
	// The whole subtree.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "network", Status: StatusForbidden, Reason: "it can cut the gateway off the desktop or expose it elsewhere"},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "server.http.httpd_directory", Status: StatusForbidden, Reason: "it replaces the files the desktop serves"},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "server.advanced.kasm_password_file", Status: StatusForbidden, Reason: "it replaces the session's authentication"},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "server.auto_shutdown", Status: StatusForbidden, Reason: "Xvnc would stop on its own"},

	// --------------------------------------------- kasmvnc: container env
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_AUDIO", Status: StatusForced, Value: "0", Reason: whySideService},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_AUDIO_INPUT", Status: StatusForced, Value: "0", Reason: whySideService},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_UPLOADS", Status: StatusForced, Value: "0", Reason: whySideService},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_GAMEPAD", Status: StatusForced, Value: "0", Reason: whySideService},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_WEBCAM", Status: StatusForced, Value: "0", Reason: whySideService},
	// Printing is session to browser file egress.
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_PRINTER",
		Status: StatusPolicy, Source: "fileTransfer.download", Reason: "printing follows the file download rule of the WorkspacePolicy"},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_SMARTCARD", Status: StatusForced, Value: "0", Reason: whySideService},
	// Written only with the waas-agent sidecar (the image's own daemon
	// never starts: KASM_SVC_AUDIO=0 skips it).
	{Protocol: kasmvnc, Target: TargetEnv, Name: waasagent.EnvPulseServer,
		Status: StatusForced, Value: waasagent.PulseServer, Reason: "WaaS points the desktop's audio at the waas-agent"},

	{Protocol: kasmvnc, Target: TargetEnv, Name: "VNCOPTIONS", Status: StatusForbidden, Reason: whyRawXvnc},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_SEND_CUT_TEXT", Status: StatusForbidden, Reason: whyRawXvnc},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_SVC_ACCEPT_CUT_TEXT", Status: StatusForbidden, Reason: whyRawXvnc},
	// KasmVNC reads $HOME/.vnc/kasmvnc.yaml and skips it silently when absent.
	{Protocol: kasmvnc, Target: TargetEnv, Name: "HOME", Status: StatusForbidden,
		Reason: "KasmVNC would no longer find the kasmvnc.yaml WaaS writes"},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KVNC_", Prefix: true, Status: StatusForbidden, Reason: "it replaces a kasmvnc.yaml key"},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "DISPLAY", Status: StatusForbidden, AllowWord: true, Reason: whyUnquoted},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "DRINODE", Status: StatusForbidden, AllowWord: true, Reason: whyUnquoted},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASMVNC_HW3D", Status: StatusForbidden, AllowWord: true, Reason: whyUnquoted},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "KASM_VNC_PATH", Status: StatusForbidden, AllowWord: true, Reason: whyUnquoted},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "MAX_FRAME_RATE", Status: StatusForbidden, AllowWord: true, Reason: whyUnquoted},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "NO_VNC_PORT", Status: StatusForbidden, AllowWord: true, Reason: whyUnquoted},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "VNC_COL_DEPTH", Status: StatusForbidden, AllowWord: true, Reason: whyUnquoted},
	{Protocol: kasmvnc, Target: TargetEnv, Name: "VNC_RESOLUTION", Status: StatusForbidden, AllowWord: true, Reason: whyUnquoted},
}

// SettingsFor returns the catalogue lines of one protocol and target, in
// table order.
func SettingsFor(protocol string, target Target) []Setting {
	var out []Setting
	for _, s := range settings {
		if s.Protocol == protocol && s.Target == target {
			out = append(out, s)
		}
	}
	return out
}
