// Package selkies implements the fail-closed admission profile for the
// experimental managed streamer. It does not activate the protocol or publish
// an image; those steps require an isolated streamer and the session gateway.
package selkies

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	corev1 "k8s.io/api/core/v1"
)

const (
	Protocol = string(waas.ProtocolSelkies)
	Port     = 8080
	VNCPort  = 5901
)

var exactDigest = regexp.MustCompile(`^[^@\s]+@sha256:[a-f0-9]{64}$`)

// ValidateProfile is called with the resolved template and catalog entry, never
// with an unreviewed browser configuration. The caller still enforces user
// identity, catalog visibility and quotas through the usual workspace policy.
func ValidateProfile(tpl *waas.WorkspaceTemplate, image *waas.WorkspaceImage) error {
	if tpl == nil || tpl.Spec.OS != waas.OSLinux {
		return fmt.Errorf("selkies requires a managed Linux template")
	}
	if image == nil || !image.Spec.Enabled || image.Spec.Image != tpl.Spec.Image {
		return fmt.Errorf("selkies requires an enabled, exact digest-pinned image approval")
	}
	if err := ValidateImageCapability(image.Spec); err != nil {
		return err
	}
	if err := ValidateProtocols(tpl); err != nil {
		return err
	}
	if len(tpl.Spec.Protocols) != len(image.Spec.Protocols) {
		return fmt.Errorf("the Selkies image approval must match the template's fallback profile")
	}
	if NestedWayland(tpl) != (image.Annotations[NestedWaylandAnnotation] == "true") ||
		PlasmaDesktop(tpl) != (image.Annotations[PlasmaDesktopAnnotation] == "true") {
		return fmt.Errorf("nested Wayland and Plasma require matching template and exact image approval")
	}
	return ValidateEnvironment(tpl.Spec.Env)
}

// Only is the explicit no-fallback opt-in. Combined templates keep the
// existing split-UID TigerVNC launcher and policy.
func Only(tpl *waas.WorkspaceTemplate) bool {
	return tpl != nil && len(tpl.Spec.Protocols) == 1 && tpl.Spec.Protocols[0].Name == Protocol
}

func ValidateProtocols(tpl *waas.WorkspaceTemplate) error {
	if err := ValidateTemplateConfig(tpl); err != nil {
		return err
	}
	if err := validateNestedWaylandTemplate(tpl); err != nil {
		return err
	}
	protocols := tpl.Spec.Protocols
	if (len(protocols) != 1 && len(protocols) != 2) || tpl.Spec.KasmVNCConfig != "" {
		return fmt.Errorf("the template must offer Selkies alone or paired only with VNC")
	}
	if Only(tpl) && tpl.Spec.EffectiveHomeMountPath() != waas.DefaultHomeMountPath {
		return fmt.Errorf("the Selkies-only profile requires the standard desktop home mount")
	}
	var stream, fallback bool
	var defaults int
	for _, p := range protocols {
		if p.Default {
			defaults++
		}
		switch p.Name {
		case Protocol:
			stream = p.Port == Port && len(p.Params) == 0 &&
				len(p.UserParams) == 0 && !p.ExposeAudioPort && p.CredentialsSecretRef == ""
		case string(waas.ProtocolVNC):
			fallback = p.Port == VNCPort
		}
	}
	if !stream || (!Only(tpl) && !fallback) || defaults > 1 {
		return fmt.Errorf("the Selkies profile requires port 8080 without overrides or credentials; optional VNC uses port 5901")
	}
	return nil
}

// ValidateImageCapability applies to staged (including disabled) catalog
// entries too. Do not approve a registry prefix, a tag or protocol drift
// for this isolated profile.
func ValidateImageCapability(image waas.WorkspaceImageSpec) error {
	if image.Registry != "" || !exactDigest.MatchString(image.Image) {
		return fmt.Errorf("selkies requires an exact digest-pinned image approval")
	}
	if !slices.Contains(image.Protocols, waas.ProtocolSelkies) ||
		(len(image.Protocols) != 1 && (len(image.Protocols) != 2 || !slices.Contains(image.Protocols, waas.ProtocolVNC))) {
		return fmt.Errorf("approved Selkies image must declare selkies alone or selkies with vnc")
	}
	return nil
}

// ValidateEnvironment also applies to the effective user-override layer. The
// runtime must strip these prefixes defensively before adding operator values.
func ValidateEnvironment(env []corev1.EnvVar) error {
	for _, e := range env {
		if strings.HasPrefix(e.Name, "SELKIES_") || strings.HasPrefix(e.Name, "WAAS_SELKIES_") || e.Name == "DISPLAY" || e.Name == "XAUTHORITY" {
			return fmt.Errorf("%s is reserved for the selkies operator profile", e.Name)
		}
	}
	return nil
}
