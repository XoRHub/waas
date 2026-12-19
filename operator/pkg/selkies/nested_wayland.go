package selkies

import (
	_ "embed"
	"fmt"
	"path"
	"slices"
	"strings"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/utils/ptr"
)

// NestedWaylandAnnotation is a compatibility contract on both an approved
// image and its template. It is not the GNOME host/consent provider.
const (
	NestedWaylandAnnotation = "waas.xorhub.io/selkies-nested-wayland"
	nestedDisplayMount      = "/run/waas-wayland"
	nestedDisplayVolume     = "selkies-wayland"
)

//go:embed nested-wayland-desktop.sh
var nestedDesktop string

//go:embed nested-wayland-streamer.sh
var nestedStreamer string

// PlasmaDesktopAnnotation selects the packaged Plasma session launcher, with
// a fixed capture resolution during local validation.
const NativeGNOMEAnnotation = "waas.xorhub.io/selkies-native-gnome"

const PlasmaDesktopAnnotation = "waas.xorhub.io/selkies-plasma-desktop"

func PlasmaDesktop(tpl *waas.WorkspaceTemplate) bool {
	return tpl != nil && tpl.Annotations[PlasmaDesktopAnnotation] == "true"
}

func NestedWayland(tpl *waas.WorkspaceTemplate) bool {
	return tpl != nil && tpl.Annotations[NestedWaylandAnnotation] == "true"
}

func validateNestedWaylandTemplate(tpl *waas.WorkspaceTemplate) error {
	if raw, set := tpl.Annotations[PlasmaDesktopAnnotation]; set && raw != "true" && raw != "false" {
		return fmt.Errorf("%s must be true or false", PlasmaDesktopAnnotation)
	}
	if PlasmaDesktop(tpl) && !NestedWayland(tpl) {
		return fmt.Errorf("the Plasma profile requires the nested Wayland profile")
	}
	if raw, set := tpl.Annotations[NestedWaylandAnnotation]; set && raw != "true" && raw != "false" {
		return fmt.Errorf("%s must be true or false", NestedWaylandAnnotation)
	}
	if NestedWayland(tpl) && (!Only(tpl) || tpl.Spec.OS != waas.OSLinux || tpl.Spec.WorkloadKindOrDefault() != waas.WorkloadPod || tpl.Annotations[NativeGNOMEAnnotation] == "true") {
		return fmt.Errorf("nested Wayland requires a Selkies-only Linux Pod, not the native GNOME provider")
	}
	return nil
}

// AttachNestedWayland preserves all of AttachOnlyStreamer's pod validation,
// then replaces the X11 transports with a read-only public Wayland socket.
// The server is a different UID and runs NO apps or integrated WM. Only
// the desktop container runs the nested labwc compositor and applications.
func AttachNestedWayland(pod *corev1.PodSpec, image, credentials string, resources corev1.ResourceRequirements) error {
	if pod == nil || len(pod.Containers) != 1 {
		return fmt.Errorf("nested Wayland requires one desktop container")
	}
	for _, v := range pod.Volumes {
		if v.Name == nestedDisplayVolume {
			return fmt.Errorf("nested Wayland reserved volume collision")
		}
	}
	for _, m := range pod.Containers[0].VolumeMounts {
		p := path.Clean(m.MountPath)
		if p == nestedDisplayMount || strings.HasPrefix(p, nestedDisplayMount+"/") {
			return fmt.Errorf("nested Wayland reserved mount collision")
		}
	}
	if err := AttachOnlyStreamer(pod, image, credentials, resources); err != nil {
		return err
	}
	pod.Volumes = append(slices.DeleteFunc(pod.Volumes, func(v corev1.Volume) bool {
		return v.Name == socketName || v.Name == cookieName
	}), corev1.Volume{Name: nestedDisplayVolume, VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}})
	for i := range pod.Containers {
		c := &pod.Containers[i]
		c.VolumeMounts = slices.DeleteFunc(c.VolumeMounts, func(m corev1.VolumeMount) bool {
			return m.Name == socketName || m.Name == cookieName
		})
		c.VolumeMounts = append(c.VolumeMounts, corev1.VolumeMount{Name: nestedDisplayVolume, MountPath: nestedDisplayMount, ReadOnly: i == 0})
	}
	d, c := &pod.Containers[0], &pod.Containers[1]
	d.Env = slices.DeleteFunc(d.Env, func(e corev1.EnvVar) bool { return e.Name == "WAAS_SELKIES_EXPORT_XAUTHORITY" })
	d.Command = []string{"/bin/bash", "-c", nestedDesktop}
	d.Args = []string{"waas-nested-wayland-desktop"}
	for _, p := range []*corev1.Probe{d.StartupProbe, d.ReadinessProbe, d.LivenessProbe} {
		if p != nil {
			p.ProbeHandler = corev1.ProbeHandler{Exec: &corev1.ExecAction{Command: []string{"/bin/bash", "-c", `test -S /run/waas-wayland/session/display.sock && compgen -G "/tmp/waas-desktop-runtime/wayland-[0-9]" >/dev/null`}}}
		}
	}
	c.SecurityContext.RunAsUser = ptr.To(int64(1001))
	c.SecurityContext.RunAsGroup = ptr.To(int64(1000))
	c.Command = []string{"/bin/bash", "-c", nestedStreamer}
	c.Args = []string{"waas-nested-wayland-streamer"}
	c.Env = append(c.Env, corev1.EnvVar{Name: DisplayEnv, Value: string(DisplayAuto)})
	// The existing HTTPS health probe remains in effect; Pod readiness
	// also requires the desktop's private compositor and socket probe.
	return nil
}

// AttachNestedPlasma preserves the same separate user and socket mounts,
// changing only the approved desktop executable and the display bound.
func AttachNestedPlasma(pod *corev1.PodSpec, image, credentials string, resources corev1.ResourceRequirements, mode DisplayMode) error {
	if mode != DisplayFixed && mode != DisplayDual {
		return fmt.Errorf("invalid Plasma display mode")
	}
	if err := AttachNestedWayland(pod, image, credentials, resources); err != nil {
		return err
	}
	d, c := &pod.Containers[0], &pod.Containers[1]
	d.Command = []string{"/usr/local/bin/waas-plasma-session"}
	d.Args = nil
	c.Env = append(c.Env, corev1.EnvVar{Name: "WAAS_SELKIES_PLASMA_VIEWER", Value: "true"})
	for _, p := range []*corev1.Probe{d.StartupProbe, d.ReadinessProbe, d.LivenessProbe} {
		if p != nil {
			p.ProbeHandler = corev1.ProbeHandler{Exec: &corev1.ExecAction{Command: []string{"/bin/bash", "-c", `test -S /run/waas-wayland/session/display.sock && pgrep -u 1000 -x plasmashell >/dev/null`}}}
		}
	}
	for i := range c.Env {
		if c.Env[i].Name == DisplayEnv {
			c.Env[i].Value = string(mode)
		}
	}
	return nil
}
