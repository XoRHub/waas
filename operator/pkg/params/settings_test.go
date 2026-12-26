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
		if s.Protocol == "" || s.Name == "" || s.Reason == "" {
			bad("protocol, name and reason are required")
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
		case StatusForbidden, StatusForced, StatusPolicy:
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
