package selkies

import (
	"fmt"
	corev1 "k8s.io/api/core/v1"
)

// DisplayMode restricts which controls may reach the isolated X11 server.
// Dual includes dynamic resize: changing the monitor layout changes the
// framebuffer geometry as well as each viewport.
type DisplayMode string

const (
	DisplayFixed DisplayMode = "fixed"
	DisplayAuto  DisplayMode = "auto"
	DisplayDual  DisplayMode = "dual"
	DisplayEnv               = "WAAS_SELKIES_DISPLAY_POLICY"
)

func ParseDisplayMode(value string) (DisplayMode, error) {
	if value == "" {
		return DisplayFixed, nil
	}
	d := DisplayMode(value)
	if d != DisplayFixed && d != DisplayAuto && d != DisplayDual {
		return DisplayFixed, fmt.Errorf("invalid Selkies display mode: use fixed, auto, or dual")
	}
	return d, nil
}
func (d DisplayMode) AutoResize() bool  { return d == DisplayAuto || d == DisplayDual }
func (d DisplayMode) MultiScreen() bool { return d == DisplayDual }
func (d DisplayMode) Within(allowed DisplayMode) bool {
	if _, err := ParseDisplayMode(string(d)); err != nil {
		return false
	}
	if _, err := ParseDisplayMode(string(allowed)); err != nil {
		return false
	}
	return (!d.AutoResize() || allowed.AutoResize()) && (!d.MultiScreen() || allowed.MultiScreen())
}
func DisplayFromPod(pod *corev1.Pod) (DisplayMode, error) {
	for _, c := range pod.Spec.Containers {
		if c.Name != Protocol {
			continue
		}
		mode := DisplayFixed
		seen := false
		for _, e := range c.Env {
			if e.Name != DisplayEnv {
				continue
			}
			if seen || e.ValueFrom != nil || e.Value == "" {
				return DisplayFixed, fmt.Errorf("invalid managed display configuration")
			}
			var err error
			if mode, err = ParseDisplayMode(e.Value); err != nil {
				return DisplayFixed, err
			}
			seen = true
		}
		return mode, nil
	}
	return DisplayFixed, fmt.Errorf("missing managed streamer")
}

type RuntimeSettings struct {
	Clipboard     ClipboardMode
	Display       DisplayMode
	Only          bool
	NestedWayland bool
	PlasmaDesktop bool
}

func SettingsFromPod(pod *corev1.Pod) (RuntimeSettings, error) {
	clipboard, err := ClipboardFromPod(pod)
	if err != nil {
		return RuntimeSettings{}, err
	}
	display, err := DisplayFromPod(pod)
	only := pod.Labels[OnlyLabel] == "true"
	nested := pod.Labels[NestedWaylandAnnotation] == "true"
	plasma := pod.Labels[PlasmaDesktopAnnotation] == "true"
	if (plasma && !nested) ||
		(nested && (!only || (!plasma && display != DisplayAuto) || (plasma && display != DisplayFixed && display != DisplayDual))) ||
		(only && (clipboard != ClipboardOff || (!nested && display.AutoResize()))) {
		return RuntimeSettings{}, fmt.Errorf("invalid Selkies-only display or clipboard policy")
	}
	return RuntimeSettings{Clipboard: clipboard, Display: display, Only: only, NestedWayland: nested, PlasmaDesktop: plasma}, err
}
