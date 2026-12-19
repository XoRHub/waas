package service

import (
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
)

// onWindows turns a linux input into a KubeVirt VM one — the only OS
// where rdp is admitted, so every multi-guacd-protocol case lives there.
func onWindows(in TemplateInput) TemplateInput {
	in.OS = "windows"
	return in
}

// specFromInput mirrors the admission webhook's exposeAudioPort gates
// with 400s: vnc-only, and no protocol may squat the PulseAudio port.
func TestTemplateInputValidatesExposeAudioPort(t *testing.T) {
	base := func(protocols ...TemplateProtocolInput) TemplateInput {
		return TemplateInput{
			Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
			Protocols: protocols,
		}
	}

	cases := []struct {
		name    string
		in      TemplateInput
		wantErr string
	}{
		{
			"audio port on vnc",
			base(TemplateProtocolInput{Name: "vnc", Port: 5901, ExposeAudioPort: true}),
			"",
		},
		{
			"audio port on kasmvnc",
			base(TemplateProtocolInput{Name: "kasmvnc", Port: 6901, ExposeAudioPort: true}),
			"only the vnc protocol",
		},
		{
			"audio port colliding with a protocol port",
			onWindows(base(
				TemplateProtocolInput{Name: "vnc", Port: 5901, ExposeAudioPort: true},
				TemplateProtocolInput{Name: "rdp", Port: 4713},
			)),
			"collides with the exposed PulseAudio port",
		},
	}
	for _, tc := range cases {
		spec, err := specFromInput(tc.in)
		if tc.wantErr == "" {
			if err != nil {
				t.Errorf("%s: unexpected error: %v", tc.name, err)
			} else if !spec.Protocols[0].ExposeAudioPort {
				t.Errorf("%s: exposeAudioPort must reach the CR spec", tc.name)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("%s: expected error containing %q, got %v", tc.name, tc.wantErr, err)
		}
	}
}

// specFromInput mirrors the admission webhook's structural protocol
// gates with 400s: no duplicate declaration, kasmvnc is exclusive (it
// bypasses guacd and must be the template's only protocol), rdp is
// windows-only (in-cluster RDP is the KubeVirt VM path) and kasmvnc is
// linux-only (a VM runs no kasmweb image).
func TestTemplateInputValidatesProtocolCombinations(t *testing.T) {
	base := func(protocols ...TemplateProtocolInput) TemplateInput {
		return TemplateInput{
			Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
			Protocols: protocols,
		}
	}
	kasm := TemplateProtocolInput{Name: "kasmvnc", Port: 6901}
	vnc := TemplateProtocolInput{Name: "vnc", Port: 5901}
	rdp := TemplateProtocolInput{Name: "rdp", Port: 3389}

	cases := []struct {
		name    string
		in      TemplateInput
		wantErr string
	}{
		{"kasmvnc alone", base(kasm), ""},
		{"vnc alone", base(vnc), ""},
		{"rdp on windows", onWindows(base(rdp)), ""},
		{"vnc+rdp on windows", onWindows(base(vnc, rdp)), ""},
		{"rdp on linux", base(rdp), "only available on windows"},
		{"kasmvnc on windows", onWindows(base(kasm)), "not available on windows"},
		{"vnc+rdp on linux", base(vnc, rdp), "only available on windows"},
		{"kasmvnc with vnc", base(kasm, vnc), "cannot be combined"},
		{"vnc with kasmvnc", base(vnc, kasm), "cannot be combined"},
		{"protocol declared twice", base(vnc, vnc), "declared twice"},
	}
	for _, tc := range cases {
		_, err := specFromInput(tc.in)
		if tc.wantErr == "" {
			if err != nil {
				t.Errorf("%s: unexpected error: %v", tc.name, err)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("%s: expected error containing %q, got %v", tc.name, tc.wantErr, err)
		}
	}
}

// specFromInput mirrors the admission webhook's kasmvncConfig gates with
// 400s (the api-server validates before submitting to k8s so the admin
// sees the reason, not a wrapped admission 500).
func TestTemplateInputValidatesKasmVNCConfig(t *testing.T) {
	base := func(config string, protocols ...TemplateProtocolInput) TemplateInput {
		return TemplateInput{
			Name: "t", DisplayName: "T", OS: "linux", Image: "img:1",
			KasmVNCConfig: config,
			Protocols:     protocols,
		}
	}
	kasm := TemplateProtocolInput{Name: "kasmvnc", Port: 6901, Default: true}
	vnc := TemplateProtocolInput{Name: "vnc", Port: 5901, Default: true}
	withEnv := func(in TemplateInput, name string) TemplateInput {
		in.Env = []corev1.EnvVar{{Name: name, Value: "1"}}
		return in
	}

	cases := []struct {
		name    string
		in      TemplateInput
		wantErr string
	}{
		{"benign config with kasmvnc", base("desktop:\n  resolution:\n    width: 800\n", kasm), ""},
		{"empty config", base("", kasm), ""},
		{"config without kasmvnc protocol", base("desktop: {}", vnc), "requires a kasmvnc protocol"},
		{
			"config setting a policy-managed clipboard key",
			base("data_loss_prevention:\n  clipboard:\n    server_to_client:\n      enabled: true\n", kasm),
			"derived from the WorkspacePolicy",
		},
		{
			"config with the client-override flag",
			base("runtime_configuration:\n  allow_client_to_override_kasm_server_settings: true\n", kasm),
			"derived from the WorkspacePolicy",
		},
		{"config with an unmanaged clipboard sub-key", base("data_loss_prevention:\n  clipboard:\n    server_to_client:\n      size: unlimited\n", kasm), ""},
		{
			"config setting the policy-managed watermark text",
			base("data_loss_prevention:\n  watermark:\n    text:\n      template: hello\n", kasm),
			"derived from the WorkspacePolicy",
		},
		{"config with an unmanaged watermark sub-key", base("data_loss_prevention:\n  watermark:\n    text:\n      font_size: 24\n", kasm), ""},
		{"invalid YAML", base("data_loss_prevention: [unterminated\n", kasm), "not valid YAML"},
		{"env setting an operator-owned side-service toggle", withEnv(base("", kasm), "KASM_SVC_AUDIO"), "must not set KASM_SVC_AUDIO"},
		{"env setting the operator-owned PULSE_SERVER", withEnv(base("", kasm), "PULSE_SERVER"), "must not set PULSE_SERVER"},
		{"kasmweb toggle on a vnc template", withEnv(base("", vnc), "KASM_SVC_AUDIO"), ""},
	}
	for _, tc := range cases {
		_, err := specFromInput(tc.in)
		if tc.wantErr == "" {
			if err != nil {
				t.Errorf("%s: unexpected error: %v", tc.name, err)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("%s: expected error containing %q, got %v", tc.name, tc.wantErr, err)
		}
	}
}

// specFromInput mirrors the admission webhook's metadata denylist on the
// homeVolume block with 400s, and passes clean metadata to the CR spec
// verbatim. Create and Update both funnel through specFromInput, so this
// covers template creation AND edition through the API.
func TestTemplateInputValidatesHomeVolumeMetadata(t *testing.T) {
	base := func() TemplateInput {
		return TemplateInput{Name: "t", DisplayName: "T", OS: "linux", Image: "img:1"}
	}

	good := base()
	good.HomeVolume = &waasv1alpha1.WorkspaceHomeVolume{Labels: map[string]string{
		"recurring-job.longhorn.io/source": "enabled",
	}}
	spec, err := specFromInput(good)
	if err != nil {
		t.Fatalf("Longhorn backup label must pass: %v", err)
	}
	if spec.HomeVolume == nil || spec.HomeVolume.Labels["recurring-job.longhorn.io/source"] != "enabled" {
		t.Fatalf("homeVolume must reach the CR spec verbatim, got %+v", spec.HomeVolume)
	}

	badLabel := base()
	badLabel.HomeVolume = &waasv1alpha1.WorkspaceHomeVolume{Labels: map[string]string{
		"waas.xorhub.io/retained": "true",
	}}
	if _, err := specFromInput(badLabel); err == nil || !strings.Contains(err.Error(), "homeVolume.labels") {
		t.Fatalf("reserved label must be a 400 naming the field, got %v", err)
	}

	badAnnotation := base()
	badAnnotation.HomeVolume = &waasv1alpha1.WorkspaceHomeVolume{Annotations: map[string]string{
		"kubernetes.io/change-cause": "x",
	}}
	if _, err := specFromInput(badAnnotation); err == nil || !strings.Contains(err.Error(), "homeVolume.annotations") {
		t.Fatalf("reserved annotation must be a 400 naming the field, got %v", err)
	}
}

func TestTemplateInputValidatesSelkiesConfig(t *testing.T) {
	in := TemplateInput{DisplayName: "Plasma", OS: "linux", Image: "example/plasma:local", Protocols: []TemplateProtocolInput{{Name: "selkies", Port: 8080, Default: true}}, SelkiesConfig: "video_crf: 18\nui_show_sidebar: true"}
	spec, err := specFromInput(in)
	if err != nil {
		t.Fatal(err)
	}
	if spec.SelkiesConfig != in.SelkiesConfig {
		t.Fatal("configuration was lost")
	}
	m := templateToModel(&waasv1alpha1.WorkspaceTemplate{Spec: *spec})
	if m.SelkiesConfig != in.SelkiesConfig {
		t.Fatal("configuration was lost in API projection")
	}
	in.SelkiesConfig = "master_token: forbidden"
	if _, err := specFromInput(in); err == nil {
		t.Fatal("accepted platform credential override")
	}
}
