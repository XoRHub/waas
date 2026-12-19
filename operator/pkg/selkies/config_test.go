package selkies

import (
	"slices"
	"strings"
	"testing"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestTemplateConfigArguments(t *testing.T) {
	raw := `displayMode: dual
video_crf: "18,5-50"
framerate: "60,15-60"
encoder: [h264enc, vp9enc]
ui_title: 'Demo desktop "quoted"'
ui_show_sidebar: false|locked`
	cfg, err := ParseTemplateConfig(raw)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DisplayMode != DisplayDual {
		t.Fatal(cfg.DisplayMode)
	}
	want := []string{"--encoder=h264enc,vp9enc", "--framerate=60,15-60", "--ui-show-sidebar=false|locked", `--ui-title=Demo desktop "quoted"`, "--video-crf=18,5-50"}
	if !slices.Equal(cfg.Args, want) {
		t.Fatalf("got %q, want %q", cfg.Args, want)
	}
	if !strings.Contains(nestedStreamer, `"$@"`) || !strings.Contains(onlyStreamer, `"$@"`) {
		t.Fatal("validated args must reach both stock streamers")
	}
}

func TestTemplateConfigRejectsInvalidSettings(t *testing.T) {
	for _, raw := range []string{
		"master_token: example", "enable-clipboard: true", "enableHttps: false", "command_enabled: true", "frame_ancestors: '*'",
		"mode: webrtc", "second_screen: true", "public: true", "user_setting: true", "manual_width: 1920", "display_mode: dual\nmanual_width: 1920",
		"video_crf: 51", "framerate: '30,60-15'", "video_bitrate: '20,100-1000'", "video_crf: '20,30,5-50'", "encoder: unsupported",
		"ui_show_sidebar: yes", "scaling_dpi: 111", "ui_title: null", "video_crf: {}", "[a, b]", "video_crf: 18\nvideoCrf: 21", "video_crf: 18\n---\nvideo_crf: 20", "video_crf: &x 18\nframerate: *x",
	} {
		t.Run(raw, func(t *testing.T) {
			if _, err := ParseTemplateConfig(raw); err == nil {
				t.Fatalf("accepted %q", raw)
			}
		})
	}
}

func TestTemplateConfigProfile(t *testing.T) {
	tpl := &waas.WorkspaceTemplate{Spec: waas.WorkspaceTemplateSpec{SelkiesConfig: "video_crf: 18"}}
	if err := ValidateTemplateConfig(tpl); err == nil {
		t.Fatal("missing Selkies protocol accepted")
	}
	tpl.Spec.Protocols = []waas.WorkspaceProtocol{{Name: Protocol, Port: Port}}
	if err := ValidateTemplateConfig(tpl); err != nil {
		t.Fatal(err)
	}
	tpl.Spec.SelkiesConfig = "display_mode: fixed\nmanual_width: 1920\nmanual_height: 1080"
	if err := ValidateTemplateConfig(tpl); err == nil {
		t.Fatal("non-Plasma manual resolution accepted")
	}
	tpl.ObjectMeta = metav1.ObjectMeta{Annotations: map[string]string{NestedWaylandAnnotation: "true", PlasmaDesktopAnnotation: "true"}}
	if err := ValidateTemplateConfig(tpl); err != nil {
		t.Fatal(err)
	}
	tpl.Spec.Protocols = append(tpl.Spec.Protocols, waas.WorkspaceProtocol{Name: string(waas.ProtocolVNC), Port: VNCPort})
	if err := ValidateTemplateConfig(tpl); err == nil {
		t.Fatal("unverified combined launcher accepted")
	}
}

func TestSelkies231Settings(t *testing.T) {
	options := SettingOptions()
	if len(options) != 206 {
		t.Fatalf("got %d settings, want 205 upstream and one display mode", len(options))
	}
	cfg, err := ParseTemplateConfig(`keyboard_keys_only: true|locked
mac_option_as_alt: true
resize_min_short_side: 720
ui_unfocused_image: none
video_lossless_still: true`)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"--keyboard-keys-only=true|locked", "--mac-option-as-alt=true", "--resize-min-short-side=720", "--ui-unfocused-image=none", "--video-lossless-still=true"}
	if !slices.Equal(cfg.Args, want) {
		t.Fatalf("got %q", cfg.Args)
	}
	for _, raw := range []string{"clipboard_receive: true", "clipboard_send: true", "file_dialogs: true", "print_queue_name: test", "ui_unfocused_image: /tmp/image.png", "ui_unfocused_image: 'logo,none'", "resize_min_short_side: 4081"} {
		if _, err := ParseTemplateConfig(raw); err == nil {
			t.Fatalf("accepted %q", raw)
		}
	}
}
