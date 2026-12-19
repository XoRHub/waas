package selkies

import (
	"fmt"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	corev1 "k8s.io/api/core/v1"
)

// ClipboardMode is the pinned streamer's server-side text clipboard gate.
type ClipboardMode string

const (
	ClipboardOff         ClipboardMode = "false"
	ClipboardIntoDesktop ClipboardMode = "in"
	ClipboardFromDesktop ClipboardMode = "out"
	ClipboardBoth        ClipboardMode = "true"
	ClipboardEnv                       = "WAAS_SELKIES_CLIPBOARD_POLICY"
)

// ClipboardForPolicy is intentionally opt-in on both levels. Unlike the
// legacy Guacamole defaults, omitted directions don't grant Selkies rights.
func ClipboardForPolicy(enabled bool, policy *waas.WorkspacePolicy) ClipboardMode {
	if !enabled || policy == nil || policy.Spec.Clipboard == nil {
		return ClipboardOff
	}
	c := policy.Spec.Clipboard
	copy := c.CopyFromWorkspace != nil && *c.CopyFromWorkspace
	paste := c.PasteToWorkspace != nil && *c.PasteToWorkspace
	switch {
	case copy && paste:
		return ClipboardBoth
	case copy:
		return ClipboardFromDesktop
	case paste:
		return ClipboardIntoDesktop
	default:
		return ClipboardOff
	}
}
func (m ClipboardMode) Copy() bool    { return m == ClipboardBoth || m == ClipboardFromDesktop }
func (m ClipboardMode) Paste() bool   { return m == ClipboardBoth || m == ClipboardIntoDesktop }
func (m ClipboardMode) IsValid() bool { return m == ClipboardOff || m.Copy() || m.Paste() }
func (m ClipboardMode) Within(allowed ClipboardMode) bool {
	return m.IsValid() && allowed.IsValid() && (!m.Copy() || allowed.Copy()) && (!m.Paste() || allowed.Paste())
}

// ClipboardFromPod reads the literal operator-issued setting on the
// authenticated generation, never on the desktop container or the request.
func ClipboardFromPod(pod *corev1.Pod) (ClipboardMode, error) {
	for _, c := range pod.Spec.Containers {
		if c.Name != Protocol {
			continue
		}
		mode := ClipboardOff
		found := false
		for _, e := range c.Env {
			if e.Name != ClipboardEnv {
				continue
			}
			if found || e.ValueFrom != nil || !ClipboardMode(e.Value).IsValid() {
				return ClipboardOff, fmt.Errorf("invalid managed clipboard configuration")
			}
			mode = ClipboardMode(e.Value)
			found = true
		}
		return mode, nil
	}
	return ClipboardOff, fmt.Errorf("missing managed streamer")
}
