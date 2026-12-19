package selkies

import (
	"strings"
	"testing"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	corev1 "k8s.io/api/core/v1"
)

func TestValidateProfile(t *testing.T) {
	ref := "ghcr.io/xorhub/waas-noble-selkies@sha256:" + strings.Repeat("a", 64)
	for _, tt := range []struct {
		name string
		edit func(*waas.WorkspaceTemplate, *waas.WorkspaceImage)
	}{
		{"valid opt-in", nil},
		{"windows", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) { t.Spec.OS = waas.OSWindows }},
		{"registry-wide approval", func(_ *waas.WorkspaceTemplate, i *waas.WorkspaceImage) { i.Spec.Registry = "ghcr.io/xorhub" }},
		{"image disabled", func(_ *waas.WorkspaceTemplate, i *waas.WorkspaceImage) { i.Spec.Enabled = false }},
		{"image not pinned", func(t *waas.WorkspaceTemplate, i *waas.WorkspaceImage) {
			t.Spec.Image = "noble:edge"
			i.Spec.Image = t.Spec.Image
		}},
		{"malformed digest", func(t *waas.WorkspaceTemplate, i *waas.WorkspaceImage) {
			t.Spec.Image = "noble@sha256:xyz"
			i.Spec.Image = t.Spec.Image
		}},
		{"mismatched approved image", func(_ *waas.WorkspaceTemplate, i *waas.WorkspaceImage) { i.Spec.Image = "other" }},
		{"missing image capability", func(_ *waas.WorkspaceTemplate, i *waas.WorkspaceImage) {
			i.Spec.Protocols = []waas.Protocol{waas.ProtocolVNC}
		}},
		{"missing fallback", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) {
			t.Spec.Protocols = t.Spec.Protocols[:1]
		}},
		{"kasm cannot be paired", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) {
			t.Spec.Protocols[1].Name = "kasmvnc"
		}},
		{"port must be managed", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) {
			t.Spec.Protocols[0].Port = 9999
		}},
		{"no user-tunable protocol params", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) {
			t.Spec.Protocols[0].UserParams = []string{"anything"}
		}},
		{"no template credentials", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) {
			t.Spec.Protocols[0].CredentialsSecretRef = "untrusted"
		}},
		{"no direct audio listener", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) {
			t.Spec.Protocols[0].ExposeAudioPort = true
		}},
		{"no operator env override", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) {
			t.Spec.Env = []corev1.EnvVar{{Name: "SELKIES_ENABLE_BASIC_AUTH", Value: "false"}}
		}},
		{"no lab env override", func(t *waas.WorkspaceTemplate, _ *waas.WorkspaceImage) {
			t.Spec.Env = []corev1.EnvVar{{Name: "WAAS_SELKIES_LOCAL_POC", Value: "1"}}
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			tpl := &waas.WorkspaceTemplate{Spec: waas.WorkspaceTemplateSpec{OS: waas.OSLinux, Image: ref,
				Protocols: []waas.WorkspaceProtocol{{Name: Protocol, Port: Port, Default: true}, {Name: "vnc", Port: VNCPort}}}}
			img := &waas.WorkspaceImage{Spec: waas.WorkspaceImageSpec{Image: ref, Enabled: true,
				Protocols: []waas.Protocol{waas.Protocol(Protocol), waas.ProtocolVNC}}}
			if tt.edit != nil {
				tt.edit(tpl, img)
			}
			if err := ValidateProfile(tpl, img); (err != nil) != (tt.edit != nil) {
				t.Fatalf("unexpected validation result: %v", err)
			}
		})
	}
}

func TestSelkiesOnlyProfileMatchesCatalog(t *testing.T) {
	ref := "example/stock@sha256:" + strings.Repeat("a", 64)
	tpl := &waas.WorkspaceTemplate{Spec: waas.WorkspaceTemplateSpec{OS: waas.OSLinux, Image: ref,
		Protocols: []waas.WorkspaceProtocol{{Name: Protocol, Port: Port, Default: true}}}}
	img := &waas.WorkspaceImage{Spec: waas.WorkspaceImageSpec{Image: ref, Enabled: true,
		Protocols: []waas.Protocol{waas.ProtocolSelkies}}}
	if err := ValidateProfile(tpl, img); err != nil || !Only(tpl) {
		t.Fatalf("wanted explicit Selkies-only profile: %v", err)
	}
	tpl.Spec.Protocols = append(tpl.Spec.Protocols, waas.WorkspaceProtocol{Name: string(waas.ProtocolVNC), Port: VNCPort})
	if err := ValidateProfile(tpl, img); err == nil {
		t.Fatal("only approved image must not activate the fallback profile")
	}
}
