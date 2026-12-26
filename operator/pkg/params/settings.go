package params

import (
	"strings"

	"github.com/xorhub/waas/shared/waasagent"
)

// Status says who decides a setting's value.
type Status string

const (
	// StatusForbidden: refused in a template and in a workspace's
	// overrides; WaaS writes nothing. A Managed env is not refused in
	// overrides: it is silently dropped there, like forced and policy ones.
	StatusForbidden Status = "forbidden"
	// StatusForced: refused in a template, dropped from overrides, and WaaS
	// writes Value.
	StatusForced Status = "forced"
	// StatusPolicy: as forced, but the protocol's operator driver writes
	// the value it derives from the owner's WorkspacePolicy (Source).
	StatusPolicy Status = "policy"
	// StatusDelegable: free in a template within the bounds of its Param,
	// and the template may open it to its users (userParams), who then set
	// it on their own workspace (overrides.protocolSettings). The readers
	// of the other statuses skip it: nothing is refused but a value out of
	// bounds, and WaaS writes nothing but the user's value.
	StatusDelegable Status = "delegable"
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
	// Param describes the value of a delegable setting as a guacd parameter
	// is described (kind, bounds, category, description): one validation
	// (ValidateValue) and one form for both. DelegableSettings fills its
	// Name, Protocols and Tier from the line. Its refusal names the bound
	// the value breaks, so the line has no Reason.
	Param *Param
	// Reason is why the status, and the only text of a refusal: every
	// message names the setting followed by its Reason between
	// parentheses. So it is written for the admin who reads the refusal:
	// short, no capital, no final period, true of this setting alone.
	Reason string

	// The options below cover what a status alone cannot say.

	// Managed: a forbidden setting treated as one WaaS writes: refused in a
	// template with the forced and policy ones (before the other forbidden
	// ones) and locked with them in the template editor; an env is silently
	// dropped from a workspace's overrides. Without it the env would be
	// refused there instead, and the key no longer locked in the editor.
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

// Refused: a template may not set it although WaaS stamps nothing there.
func (s Setting) Refused() bool { return s.Status == StatusForbidden && !s.Managed }

// Path is the key path of a TargetConfig setting.
func (s Setting) Path() []string { return strings.Split(s.Name, ".") }

const (
	kasmvnc = "kasmvnc"
	selkies = "selkies"

	whySubfolder = "a subfolder would break the gateway connection"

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

	// What a template may open to its users, each verified on KasmVNC
	// 1.5.1. The bounds hold for the template's own config too: at 0
	// images per second the desktop never shows a picture, and Xvnc does
	// not start with a quality outside 0..9. No Default: the kasmweb
	// images start with their own.
	{Protocol: kasmvnc, Target: TargetConfig, Name: "encoding.max_frame_rate", Status: StatusDelegable,
		Param: &Param{Kind: KindInt, Min: intp(1), Max: intp(120), Category: CategoryDisplay,
			Description: "Images per second the desktop sends at most; lower saves bandwidth."}},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "encoding.rect_encoding_mode.min_quality", Status: StatusDelegable,
		Param: &Param{Kind: KindInt, Min: intp(0), Max: intp(9), Category: CategoryDisplay,
			Description: "Lowest image quality used while the screen changes fast (0 to 9); lower saves bandwidth."}},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "encoding.rect_encoding_mode.max_quality", Status: StatusDelegable,
		Param: &Param{Kind: KindInt, Min: intp(0), Max: intp(9), Category: CategoryDisplay,
			Description: "Highest image quality used once the screen settles (0 to 9); lower saves bandwidth."}},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "desktop.resolution.width", Status: StatusDelegable,
		Param: &Param{Kind: KindInt, Min: intp(640), Max: intp(7680), Category: CategoryDisplay,
			Description: "Desktop width in pixels when it does not follow the browser window."}},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "desktop.resolution.height", Status: StatusDelegable,
		Param: &Param{Kind: KindInt, Min: intp(480), Max: intp(4320), Category: CategoryDisplay,
			Description: "Desktop height in pixels when it does not follow the browser window."}},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "desktop.allow_resize", Status: StatusDelegable,
		Param: &Param{Kind: KindBool, Category: CategoryDisplay,
			Description: "Resize the desktop to the browser window; off keeps the fixed resolution, scaled."}},
	{Protocol: kasmvnc, Target: TargetConfig, Name: "keyboard.raw_keyboard", Status: StatusDelegable,
		Param: &Param{Kind: KindBool, Category: CategoryInput,
			Description: "Send raw key codes instead of characters: the desktop's own keyboard layout then applies."}},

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

	// --------------------------------------------- selkies: container env
	// What the policy sets is soft enforcement: the session's occupant has
	// sudo in these images and can restart Selkies with another
	// environment. The stamp order is the table order (part of the pod
	// hash). "|locked" (the client's own settings cannot change it) only
	// exists on booleans: clipboard and file transfers are server policies
	// no client can widen.
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_ENABLE_CLIPBOARD",
		Status: StatusPolicy, Source: "clipboard", Reason: "the clipboard follows the WorkspacePolicy"},
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_FILE_TRANSFERS",
		Status: StatusPolicy, Source: "fileTransfer", Reason: "file transfer follows the WorkspacePolicy"},
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_AUDIO_ENABLED",
		Status: StatusPolicy, Source: "audio.playback", Reason: "audio follows the WorkspacePolicy"},
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_MICROPHONE_ENABLED",
		Status: StatusPolicy, Source: "audio.microphone", Reason: "the microphone follows the WorkspacePolicy"},
	// Print jobs reach the browser as PDFs: session to browser file egress.
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_PRINTING_ENABLED",
		Status: StatusPolicy, Source: "fileTransfer.download", Reason: "printing follows the file download rule of the WorkspacePolicy"},
	// Selkies' own session sharing: the page's URL plus #shared or
	// #playerN, no credential of its own.
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_ENABLE_SHARING",
		Status: StatusForced, Value: "false|locked", Reason: "WaaS forces it off: its links have no credential and a desktop is not shared for now"},
	// The sidebar sections of the client, hidden with the right they serve.
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_UI_SIDEBAR_SHOW_CLIPBOARD",
		Status: StatusPolicy, Source: "clipboard", Reason: "the clipboard section follows the WorkspacePolicy"},
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_UI_SIDEBAR_SHOW_FILES",
		Status: StatusPolicy, Source: "fileTransfer", Reason: "the files section follows the WorkspacePolicy"},
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_UI_SIDEBAR_SHOW_AUDIO_SETTINGS",
		Status: StatusPolicy, Source: "audio.playback", Reason: "the audio section follows the WorkspacePolicy"},
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_UI_SIDEBAR_SHOW_SHARING",
		Status: StatusForced, Value: "false|locked", Reason: "WaaS hides the sharing section: sharing is forced off"},

	// The legacy name of SELKIES_ENABLE_CLIPBOARD.
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_CLIPBOARD_ENABLED",
		Status: StatusForbidden, Managed: true, Reason: "the legacy clipboard name: the clipboard follows the WorkspacePolicy"},
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_ENABLE_BASIC_AUTH",
		Status: StatusForbidden, Managed: true, Reason: "basic auth follows PASSWORD: off would open the desktop"},
	// wwt serves the client under /p/selkies/<session>/ and strips that
	// prefix: the server stays at the root.
	{Protocol: selkies, Target: TargetEnv, Name: "SUBFOLDER",
		Status: StatusForbidden, Managed: true, Reason: whySubfolder},
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_SUBFOLDER",
		Status: StatusForbidden, Managed: true, Reason: whySubfolder},
	// The last three are connection breakers, not privilege escalations
	// (measured with the generated PASSWORD set). Selkies reads this one
	// before PASSWORD: 401 to the generated password.
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_BASIC_AUTH_PASSWORD",
		Status: StatusForbidden, Managed: true, Reason: "another basic auth password would break the gateway connection"},
	// Secure mode ignores Basic on the WebSocket and wants a session
	// token wwt never has.
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_MASTER_TOKEN",
		Status: StatusForbidden, Managed: true, Reason: "secure mode would break the gateway connection"},
	// Port 3000 would serve HTTPS while wwt speaks plain HTTP.
	{Protocol: selkies, Target: TargetEnv, Name: "SELKIES_ENABLE_HTTPS",
		Status: StatusForbidden, Managed: true, Reason: "HTTPS would break the gateway connection"},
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

// DelegableSettings returns, described as parameters, the settings of a
// protocol that a template may open to its users, in table order.
func DelegableSettings(protocol string) []Param {
	var out []Param
	for _, s := range settings {
		if s.Protocol == protocol && s.Status == StatusDelegable {
			p := *s.Param
			p.Name, p.Protocols, p.Tier = s.Name, []string{protocol}, TierUI
			out = append(out, p)
		}
	}
	return out
}

// LookupSetting finds one delegable setting of a protocol, or nil.
func LookupSetting(protocol, name string) *Param {
	for _, p := range DelegableSettings(protocol) {
		if p.Name == name {
			return &p
		}
	}
	return nil
}
