package params

import (
	"testing"

	sharedprotocol "github.com/xorhub/waas/shared/protocol"
)

// A line that contradicts itself would be refused, written or ignored by
// accident: each status needs its own field, and each option only means
// something on the lines named here.
func TestSettingsAreCoherent(t *testing.T) {
	seen := map[string]bool{}
	for _, s := range settings {
		id := s.Protocol + " " + string(s.Target) + " " + s.Name
		bad := func(format string, args ...any) { t.Errorf(id+": "+format, args...) }
		if seen[id] {
			bad("listed twice")
		}
		seen[id] = true
		delegable := s.Status == StatusDelegable
		// A delegable line is refused on its bounds, in ValidateValue's words.
		if s.Protocol == "" || s.Name == "" || (s.Reason == "") != delegable {
			bad("protocol and name are required, and a reason unless delegable")
		}
		if delegable != (s.Param != nil) {
			bad("a Param is for a delegable setting, and a delegable setting needs one")
		}
		// The render and the config check only know these two kinds.
		if p := s.Param; p != nil && (s.Target != TargetConfig || p.Kind != KindInt && p.Kind != KindBool ||
			!knownCategory(p.Category) || p.Description == "" || p.Name != "" || p.Tier != "") {
			bad("a delegable setting is an int or bool config key with a category and a description; its line names it")
		}
		if _, ok := sharedprotocol.Lookup(s.Protocol); !ok {
			bad("unknown protocol")
		}
		config, env := s.Target == TargetConfig, s.Target == TargetEnv
		if !config && !env {
			bad("unknown target %q", s.Target)
		}
		forbidden := s.Status == StatusForbidden
		// Only these drivers write the catalogue's env: elsewhere the line
		// would be refused in templates but never written.
		if env && !forbidden && s.Protocol != kasmvnc && s.Protocol != selkies {
			bad("only the kasmvnc and selkies drivers write a forced or policy env")
		}
		switch s.Status {
		case StatusForbidden, StatusForced, StatusPolicy, StatusDelegable:
		default:
			bad("unknown status %q", s.Status)
		}
		if (s.Status == StatusForced) != (s.Value != nil) {
			bad("a value is for a forced setting, and a forced setting needs one")
		}
		if _, ok := s.Value.(string); env && s.Value != nil && !ok {
			bad("an env value is a string")
		}
		if (s.Status == StatusPolicy) != (s.Source != "") {
			bad("a source is for a policy setting, and a policy setting needs one")
		}
		if !forbidden && (s.Managed || s.Allowed != nil || s.AllowWord || s.Prefix) {
			bad("Managed, Allowed, AllowWord and Prefix are for a forbidden setting")
		}
		if s.Managed && (s.Allowed != nil || s.AllowWord || s.Prefix) {
			bad("a Managed setting is refused whole, by its exact name")
		}
		if !config && (s.Allowed != nil || s.IfSet || s.Strip) {
			bad("Allowed, IfSet and Strip are for a config key")
		}
		if !env && (s.AllowWord || s.Prefix) {
			bad("AllowWord and Prefix are for an env")
		}
		if s.IfSet && s.Status != StatusForced {
			bad("IfSet is for a forced setting")
		}
		if s.Strip && s.Status != StatusPolicy && !forbidden {
			bad("Strip is for a policy or forbidden setting")
		}
	}
}

// The status of every line, written out: deleting a line or changing its
// status or Managed flag changes what it protects, so it must show in this
// test's diff.
func TestSettingsStatus(t *testing.T) {
	const managed = StatusForbidden + " managed"
	want := map[string]Status{
		"kasmvnc config data_loss_prevention.clipboard.server_to_client.enabled":             StatusPolicy,
		"kasmvnc config data_loss_prevention.clipboard.client_to_server.enabled":             StatusPolicy,
		"kasmvnc config data_loss_prevention.clipboard.server_to_client.size":                StatusPolicy,
		"kasmvnc config data_loss_prevention.clipboard.client_to_server.size":                StatusPolicy,
		"kasmvnc config user_session.session_type":                                           StatusForced,
		"kasmvnc config user_session.new_session_disconnects_existing_exclusive_session":     StatusForced,
		"kasmvnc config runtime_configuration.allow_client_to_override_kasm_server_settings": StatusForced,
		"kasmvnc config runtime_configuration.allow_override_standard_vnc_server_settings":   StatusForced,
		"kasmvnc config runtime_configuration.allow_override_list":                           StatusForced,
		"kasmvnc config server.allow_environment_variables_to_override_config_settings":      StatusForced,
		"kasmvnc config data_loss_prevention.watermark.text.template":                        StatusPolicy,
		"kasmvnc config data_loss_prevention.watermark.image":                                managed,
		"kasmvnc config data_loss_prevention.logging.level":                                  StatusForbidden,
		"kasmvnc config data_loss_prevention.watermark.tint":                                 StatusForbidden,
		"kasmvnc config data_loss_prevention.watermark.location":                             StatusForbidden,
		"kasmvnc config data_loss_prevention.watermark.repeat_spacing":                       StatusForbidden,
		"kasmvnc config data_loss_prevention.watermark.text.font":                            StatusForbidden,
		"kasmvnc config data_loss_prevention.watermark.text.font_size":                       StatusForbidden,
		"kasmvnc config data_loss_prevention.watermark.text.angle":                           StatusForbidden,
		"kasmvnc config user_session.concurrent_connections_prompt":                          StatusForbidden,
		"kasmvnc config network":                            StatusForbidden,
		"kasmvnc config server.http.httpd_directory":        StatusForbidden,
		"kasmvnc config server.advanced.kasm_password_file": StatusForbidden,
		"kasmvnc config server.auto_shutdown":               StatusForbidden,

		"kasmvnc config encoding.max_frame_rate":                 StatusDelegable,
		"kasmvnc config encoding.rect_encoding_mode.min_quality": StatusDelegable,
		"kasmvnc config encoding.rect_encoding_mode.max_quality": StatusDelegable,
		"kasmvnc config desktop.resolution.width":                StatusDelegable,
		"kasmvnc config desktop.resolution.height":               StatusDelegable,
		"kasmvnc config desktop.allow_resize":                    StatusDelegable,
		"kasmvnc config keyboard.raw_keyboard":                   StatusDelegable,

		"kasmvnc env KASM_SVC_AUDIO":           StatusForced,
		"kasmvnc env KASM_SVC_AUDIO_INPUT":     StatusForced,
		"kasmvnc env KASM_SVC_UPLOADS":         StatusForced,
		"kasmvnc env KASM_SVC_GAMEPAD":         StatusForced,
		"kasmvnc env KASM_SVC_WEBCAM":          StatusForced,
		"kasmvnc env KASM_SVC_PRINTER":         StatusPolicy,
		"kasmvnc env KASM_SVC_SMARTCARD":       StatusForced,
		"kasmvnc env PULSE_SERVER":             StatusForced,
		"kasmvnc env VNCOPTIONS":               StatusForbidden,
		"kasmvnc env KASM_SVC_SEND_CUT_TEXT":   StatusForbidden,
		"kasmvnc env KASM_SVC_ACCEPT_CUT_TEXT": StatusForbidden,
		"kasmvnc env HOME":                     StatusForbidden,
		"kasmvnc env KVNC_":                    StatusForbidden,
		"kasmvnc env DISPLAY":                  StatusForbidden,
		"kasmvnc env DRINODE":                  StatusForbidden,
		"kasmvnc env KASMVNC_HW3D":             StatusForbidden,
		"kasmvnc env KASM_VNC_PATH":            StatusForbidden,
		"kasmvnc env MAX_FRAME_RATE":           StatusForbidden,
		"kasmvnc env NO_VNC_PORT":              StatusForbidden,
		"kasmvnc env VNC_COL_DEPTH":            StatusForbidden,
		"kasmvnc env VNC_RESOLUTION":           StatusForbidden,

		"selkies env SELKIES_ENABLE_CLIPBOARD":               StatusPolicy,
		"selkies env SELKIES_FILE_TRANSFERS":                 StatusPolicy,
		"selkies env SELKIES_AUDIO_ENABLED":                  StatusPolicy,
		"selkies env SELKIES_MICROPHONE_ENABLED":             StatusPolicy,
		"selkies env SELKIES_PRINTING_ENABLED":               StatusPolicy,
		"selkies env SELKIES_ENABLE_SHARING":                 StatusForced,
		"selkies env SELKIES_UI_SIDEBAR_SHOW_CLIPBOARD":      StatusPolicy,
		"selkies env SELKIES_UI_SIDEBAR_SHOW_FILES":          StatusPolicy,
		"selkies env SELKIES_UI_SIDEBAR_SHOW_AUDIO_SETTINGS": StatusPolicy,
		"selkies env SELKIES_UI_SIDEBAR_SHOW_SHARING":        StatusForced,
		"selkies env SELKIES_CLIPBOARD_ENABLED":              managed,
		"selkies env SELKIES_ENABLE_BASIC_AUTH":              managed,
		"selkies env SUBFOLDER":                              managed,
		"selkies env SELKIES_SUBFOLDER":                      managed,
		"selkies env SELKIES_BASIC_AUTH_PASSWORD":            managed,
		"selkies env SELKIES_MASTER_TOKEN":                   managed,
		"selkies env SELKIES_ENABLE_HTTPS":                   managed,
	}
	got := map[string]Status{}
	for _, s := range settings {
		status := s.Status
		if s.Managed {
			status = managed
		}
		got[s.Protocol+" "+string(s.Target)+" "+s.Name] = status
	}
	for id, status := range got {
		if w, ok := want[id]; !ok {
			t.Errorf("%s (%s) is not pinned here", id, status)
		} else if w != status {
			t.Errorf("%s is %s, pinned %s", id, status, w)
		}
	}
	for id := range want {
		if _, ok := got[id]; !ok {
			t.Errorf("%s left the catalogue: it is now free in the template", id)
		}
	}
}

// A delegable setting is delegated like a guacd parameter (by name or by
// category) and checked by the same ValidateValue, but it is never a key
// of a template's params nor of a connect.
func TestDelegableSettings(t *testing.T) {
	const fps, quality, raw = "encoding.max_frame_rate", "encoding.rect_encoding_mode.max_quality", "keyboard.raw_keyboard"
	if v := ValidateUserParamNames(kasmvnc, []string{fps, "cat:input"}); v != nil {
		t.Fatalf("userParams: %v", v)
	}
	if v := ValidateUserParamNames(kasmvnc, []string{"encoding.video_encoding_mode.jpeg_quality"}); v == nil {
		t.Fatal("userParams accepts a key outside the closed list")
	}
	if got := ResolveUserParamNames(kasmvnc, []string{"cat:input", fps}); !equalStrings(got, []string{raw, fps}) {
		t.Fatalf("resolved %v", got)
	}
	if got := ResolveUserParamNames("vnc", []string{"cat:input"}); len(got) != 0 {
		t.Fatalf("a kasmvnc setting leaked into vnc: %v", got)
	}
	if ValidateTemplateParams(kasmvnc, map[string]string{fps: "30"}) == nil {
		t.Error("a template's params accept a kasmvnc setting")
	}
	if ValidateUserOverrides(kasmvnc, map[string]string{fps: "30"}, []string{fps}, true) == nil {
		t.Error("a connect accepts a kasmvnc setting")
	}
	if LookupSetting("vnc", "color-depth") != nil {
		t.Error("a guacd parameter is not a setting")
	}

	allow := []string{fps, quality, raw}
	for _, tc := range []struct {
		name, value string
		ok          bool
	}{
		{fps, "0", false}, {fps, "1", true}, {fps, "120", true}, {fps, "121", false}, {fps, "fast", false},
		{quality, "-1", false}, {quality, "0", true}, {quality, "9", true}, {quality, "10", false},
		{"desktop.resolution.width", "639", false}, {"desktop.resolution.height", "4321", false},
		{raw, "true", true}, {raw, "false", true}, {raw, "True", false}, {raw, "1", false},
	} {
		// The bounds hold with the bypass too.
		if v := ValidateUserSettings(kasmvnc, map[string]string{tc.name: tc.value}, allow, true); (v == nil) != tc.ok {
			t.Errorf("%s=%s: got %v", tc.name, tc.value, v)
		}
	}
	if ValidateUserSettings(kasmvnc, map[string]string{"desktop.allow_resize": "false"}, allow, false) == nil {
		t.Error("a setting outside the template's userParams is accepted")
	}
	if v := ValidateUserSettings(kasmvnc, map[string]string{"desktop.allow_resize": "false"}, allow, true); v != nil {
		t.Errorf("bypass: %v", v)
	}
	if ValidateUserSettings(kasmvnc, map[string]string{"network.protocol": "http"}, allow, true) == nil {
		t.Error("a key outside the catalogue is accepted with the bypass")
	}
}
