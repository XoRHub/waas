// Package kasmcfg centralizes the kasmvnc.yaml keys and the container env
// WaaS owns, so the controller (which stamps them), the admission webhook
// and the api-server (which both reject an admin from setting them) can
// never drift apart.
package kasmcfg

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	corev1 "k8s.io/api/core/v1"
	"sigs.k8s.io/yaml"

	"github.com/xorhub/waas/shared/waasagent"
)

// ConfigKey is the key of the kasmvnc.yaml file in the per-workspace
// ConfigMap: written by the operator, read back by the api-server.
const ConfigKey = "kasmvnc.yaml"

// The kasmvnc.yaml keys WaaS owns, stamped by the controller over the
// admin's config (the kasmvnc protocol entry's) at reconcile.
var (
	// Clipboard DLP, from WorkspacePolicy.Clipboard.
	KeyClipboardCopy  = []string{"data_loss_prevention", "clipboard", "server_to_client", "enabled"}
	KeyClipboardPaste = []string{"data_loss_prevention", "clipboard", "client_to_server", "enabled"}
	// Size caps of one transfer, in bytes per format, from the same
	// policy block. Stamped when the policy sets a limit and removed
	// otherwise: the image default (unlimited) then applies.
	KeyClipboardCopySize  = []string{"data_loss_prevention", "clipboard", "server_to_client", "size"}
	KeyClipboardPasteSize = []string{"data_loss_prevention", "clipboard", "client_to_server", "size"}
	// Always forced to SessionExclusive: a desktop is not shared for now.
	// Sharing will become a policy rule.
	KeySessionType = []string{"user_session", "session_type"}
	// Always forced on: the last connection wins. Refusing the second one
	// instead locks the owner out for as long as a half-open first
	// connection lingers (up to 16 minutes, measured).
	KeySessionDisconnectsExisting = []string{"user_session", "new_session_disconnects_existing_exclusive_session"}
	// Refused in templates (refusedKeys) and removed at render, for the
	// templates stored before the refusal.
	KeySessionPrompt = []string{"user_session", "concurrent_connections_prompt"}
	// Always forced off: with it on, the KasmVNC client can re-enable at
	// connect time what the server-side DLP closed.
	KeyClientOverride = []string{"runtime_configuration", "allow_client_to_override_kasm_server_settings"}
	// Which standard VNC settings (both clipboard directions among them)
	// may change at runtime. Switching the first off locks nothing:
	// vncserver then omits -AllowOverride and Xvnc's own default applies.
	// So it is forced on, with a harmless list (OverrideList).
	KeyStandardOverride = []string{"runtime_configuration", "allow_override_standard_vnc_server_settings"}
	KeyOverrideList     = []string{"runtime_configuration", "allow_override_list"}
	// With it on, KVNC_<PATH> env vars replace any key. Forced off only
	// where the config sets it: it is off by default, and KasmVNC < 1.5
	// exits on the unknown key.
	KeyEnvOverride = []string{"server", "allow_environment_variables_to_override_config_settings"}
	// Watermark text, from WorkspacePolicy.Watermark. The image variant
	// is owned too but never stamped, only refused in templates: vncserver
	// exits when both are set, so a template image would turn a policy
	// watermark into a crash loop.
	KeyWatermarkText  = []string{"data_loss_prevention", "watermark", "text", "template"}
	KeyWatermarkImage = []string{"data_loss_prevention", "watermark", "image"}
)

// SessionExclusive is the forced user_session.session_type.
const SessionExclusive = "exclusive"

// OverrideList is the forced allow_override_list: vncserver turns it into
// -AllowOverride 'desktop', the desktop's name only.
var OverrideList = []string{"legacy.desktop_name"}

// ManagedKeyPaths are the kasmvnc.yaml keys WaaS owns. An admin who sets
// any of these in a template would be silently overwritten (or crash the
// session, for the watermark image), so both the webhook and the
// api-server refuse them, and the template editor shows them locked.
var ManagedKeyPaths = [][]string{KeyClipboardCopy, KeyClipboardPaste, KeyClipboardCopySize, KeyClipboardPasteSize, KeySessionType, KeySessionDisconnectsExisting, KeyClientOverride, KeyStandardOverride, KeyOverrideList, KeyEnvOverride, KeyWatermarkText, KeyWatermarkImage}

// refusedKeys are keys (or whole subtrees) a template may not set although
// WaaS stamps nothing there: each would undo the governance or break the
// session. With allowed values, only the others are refused.
var refusedKeys = []struct {
	path    []string
	allowed []any
	why     string
}{
	// false is what an unquoted off reads as; the operator renders "off".
	{[]string{"data_loss_prevention", "logging", "level"}, []any{"off", "info", false}, "only off and info: verbose logs keystrokes and clipboard content"},
	{[]string{"data_loss_prevention", "watermark", "tint"}, nil, whyWatermark},
	{[]string{"data_loss_prevention", "watermark", "location"}, nil, whyWatermark},
	{[]string{"data_loss_prevention", "watermark", "repeat_spacing"}, nil, whyWatermark},
	{[]string{"data_loss_prevention", "watermark", "text", "font"}, []any{"auto"}, "only auto: " + whyWatermark},
	{[]string{"data_loss_prevention", "watermark", "text", "font_size"}, nil, whyWatermark},
	{[]string{"data_loss_prevention", "watermark", "text", "angle"}, nil, whyWatermark},
	// Verified on KasmVNC 1.5.1: it makes the desktop refuse every
	// connection, whatever the session type.
	{KeySessionPrompt, []any{false}, "only false: it breaks the exclusive session WaaS forces"},
	{[]string{"network"}, nil, "it can cut the gateway off the desktop or expose it elsewhere"},
	{[]string{"server", "http", "httpd_directory"}, nil, "it replaces the files the desktop serves"},
	{[]string{"server", "advanced", "kasm_password_file"}, nil, "it replaces the session's authentication"},
	{[]string{"server", "auto_shutdown"}, nil, "Xvnc would stop on its own"},
}

const whyWatermark = "it can hide the policy watermark"

// vncserver puts values between single quotes on a shell command line
// without escaping them, after expanding ${NAME} from its environment.
const whyShell = "single quotes and ${ are refused: they inject into the vncserver command line"

// unsafePaths returns the dotted paths of v holding, as a map key or a
// string value, something whyShell refuses.
func unsafePaths(v any, path string) []string {
	unsafe := func(s string) bool { return strings.Contains(s, "'") || strings.Contains(s, "${") }
	var found []string
	switch v := v.(type) {
	case string:
		if unsafe(v) {
			found = []string{path}
		}
	case []any:
		for _, item := range v {
			found = append(found, unsafePaths(item, path)...)
		}
	case map[string]any:
		for _, k := range slices.Sorted(maps.Keys(v)) {
			sub := strings.TrimPrefix(path+"."+k, ".")
			if unsafe(k) {
				found = append(found, sub)
			}
			found = append(found, unsafePaths(v[k], sub)...)
		}
	}
	return slices.Compact(found)
}

// PolicyManagedKeys returns the dot-joined managed keys that the raw
// kasmvnc.yaml sets, or an error if it is not valid YAML.
func PolicyManagedKeys(raw string) ([]string, error) {
	root, err := parse(raw)
	if err != nil {
		return nil, err
	}
	var found []string
	for _, path := range ManagedKeyPaths {
		if HasKey(root, path...) {
			found = append(found, strings.Join(path, "."))
		}
	}
	return found, nil
}

// RefusedKeys returns, each with its reason, the refused keys that the raw
// kasmvnc.yaml sets, or an error if it is not valid YAML.
func RefusedKeys(raw string) ([]string, error) {
	root, err := parse(raw)
	if err != nil {
		return nil, err
	}
	var found []string
	for _, k := range refusedKeys {
		v, ok := Lookup(root, k.path...)
		if !ok || slices.Contains(k.allowed, v) {
			continue
		}
		found = append(found, fmt.Sprintf("%s (%s)", strings.Join(k.path, "."), k.why))
	}
	for _, path := range unsafePaths(root, "") {
		found = append(found, fmt.Sprintf("%s (%s)", path, whyShell))
	}
	return found, nil
}

// The env the kasmweb vnc_startup.sh expands unquoted into the vncserver
// command line: a value with whitespace adds options.
var unquotedEnv = []string{
	"DISPLAY", "DRINODE", "KASMVNC_HW3D", "KASM_VNC_PATH", "MAX_FRAME_RATE",
	"NO_VNC_PORT", "VNC_COL_DEPTH", "VNC_RESOLUTION",
}

// IsRefusedEnv reports whether a kasmvnc desktop may not be given e.
// Unlike ManagedEnv, the controller stamps none of these.
func IsRefusedEnv(e corev1.EnvVar) bool {
	switch {
	// Raw Xvnc options; KasmVNC reads $HOME/.vnc/kasmvnc.yaml and skips
	// it silently when absent.
	case e.Name == "VNCOPTIONS", e.Name == "KASM_SVC_SEND_CUT_TEXT", e.Name == "KASM_SVC_ACCEPT_CUT_TEXT",
		e.Name == "HOME", strings.HasPrefix(e.Name, "KVNC_"):
		return true
	case slices.Contains(unquotedEnv, e.Name):
		// valueFrom and $(VAR) hide the value admission would judge.
		return e.ValueFrom != nil || strings.ContainsAny(e.Value, " \t\r\n") || strings.Contains(e.Value, "$(")
	}
	return false
}

// RefusedEnv returns the names of env that IsRefusedEnv refuses.
func RefusedEnv(env []corev1.EnvVar) []string {
	var found []string
	for _, e := range env {
		if IsRefusedEnv(e) {
			found = append(found, e.Name)
		}
	}
	return found
}

// RefusedEnvReason completes a refusal of RefusedEnv names.
const RefusedEnvReason = "refused on kasmvnc containers, they get around what WaaS enforces (VNCOPTIONS and KASM_SVC_*_CUT_TEXT pass raw options to Xvnc, KVNC_* replaces kasmvnc.yaml keys, HOME hides kasmvnc.yaml, and DISPLAY, DRINODE, KASMVNC_HW3D, KASM_VNC_PATH, MAX_FRAME_RATE, NO_VNC_PORT, VNC_COL_DEPTH and VNC_RESOLUTION take a literal value without whitespace or $()"

func parse(raw string) (map[string]any, error) {
	root := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return root, nil
	}
	if err := yaml.Unmarshal([]byte(raw), &root); err != nil {
		return nil, fmt.Errorf("not valid YAML: %w", err)
	}
	return root, nil
}

// HasKey reports whether the nested key path is present in the map (any
// leaf value, including false/null).
func HasKey(root map[string]any, keys ...string) bool {
	_, ok := Lookup(root, keys...)
	return ok
}

// Lookup returns the value at the nested key path.
func Lookup(root map[string]any, keys ...string) (any, bool) {
	var v any = root
	for _, k := range keys {
		m, ok := v.(map[string]any)
		if !ok {
			return nil, false
		}
		if v, ok = m[k]; !ok {
			return nil, false
		}
	}
	return v, true
}

// WatermarkMaxLength and watermarkPattern are the WorkspacePolicy.Watermark
// CRD markers (MaxLength, Pattern), mirrored here for the api-server's
// clean 400 and the controller's defense in depth; TestWatermarkMarkersMatchCRD
// keeps them in lockstep. KasmVNC's vncserver splices ${NAME} from its
// environment into the text, then hands it to Xvnc inside single quotes
// WITHOUT escaping, through a shell: a ' breaks out of the argument, and
// so does a $ (an env value set via the template or override env can
// carry a quote — and ${VNC_PW} would draw the password on screen).
// Control characters are refused too: a watermark is one line.
const WatermarkMaxLength = 200

var watermarkPattern = regexp.MustCompile(`^[^'$\x00-\x1f\x7f]*$`)

// ValidateWatermark reports why an admin watermark template is refused.
func ValidateWatermark(text string) error {
	if utf8.RuneCountInString(text) > WatermarkMaxLength {
		return fmt.Errorf("at most %d characters", WatermarkMaxLength)
	}
	if !watermarkPattern.MatchString(text) {
		return fmt.Errorf("single quotes, $ and control characters are not allowed")
	}
	return nil
}

// unsafeWatermarkRune is everything a username may not contribute to the
// watermark text (see WatermarkText).
var unsafeWatermarkRune = regexp.MustCompile(`[^A-Za-z0-9._@-]`)

// WatermarkText renders a policy watermark template for one workspace:
// {user} becomes the owner's username. The admin's template is held to
// ValidateWatermark (an invalid one — admission bypassed — renders no
// watermark rather than a shell break-out); the username, the one input
// an admin does not type, is reduced to [A-Za-z0-9._@-] (every other rune
// becomes _): no quote can leave the shell argument, no $ or % can become
// an env or strftime expansion. The YAML side needs no care: the value
// is marshalled, never templated.
func WatermarkText(template, username string) string {
	if template == "" || ValidateWatermark(template) != nil {
		return ""
	}
	return strings.ReplaceAll(template, "{user}", unsafeWatermarkRune.ReplaceAllString(username, "_"))
}

// PrinterEnv is the one side-service toggle a policy can turn on:
// printing is session→browser file egress, so it follows
// WorkspacePolicy.FileTransfer.Download.
const PrinterEnv = "KASM_SVC_PRINTER"

// SideServiceEnv are the kasmweb startup toggles of the image's
// closed-source side services (audio out/in, uploads, gamepad, webcam,
// printer, smartcard — vnc_startup.sh starts each unless set to 0).
// WaaS proxies none of them, so the controller stamps every one on
// kasmvnc containers: "0" as default-off hardening (fewer listeners,
// fewer closed-source binaries running), PrinterEnv "1" when the owner's
// policy allows download. This is NOT enforcement against the session
// user — vnc_startup.sh sources the user's persistent $HOME/.bashrc
// before starting Xvnc, and the user owns Xvnc itself, so `export
// KASM_SVC_PRINTER=1` + restarting Xvnc undoes it from inside the
// session. Nothing is a hard file-egress control against that occupant
// (print jobs ride the RFB stream, not /Downloads; see
// docs/kasmvnc-internals.md § Threat model):
// the wwt path blocks (isDownloadsPath) only close the HTTP routes. Like
// the managed keys, a template
// value here would be silently overwritten, so the webhook and the
// api-server refuse them.
var SideServiceEnv = []string{
	"KASM_SVC_AUDIO",
	"KASM_SVC_AUDIO_INPUT",
	"KASM_SVC_UPLOADS",
	"KASM_SVC_GAMEPAD",
	"KASM_SVC_WEBCAM",
	PrinterEnv,
	"KASM_SVC_SMARTCARD",
}

// ManagedEnv is every env name the controller stamps on kasmvnc
// containers: the side-service toggles above, plus PULSE_SERVER, which
// points the desktop's audio clients at the waas-agent's
// PulseAudio (the image's own daemon never starts: KASM_SVC_AUDIO=0
// skips it). Same soft-control caveat as the toggles.
var ManagedEnv = append(slices.Clone(SideServiceEnv), waasagent.EnvPulseServer)
