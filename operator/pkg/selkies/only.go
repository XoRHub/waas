package selkies

import (
	_ "embed"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/utils/ptr"
)

const OnlyLabel = "waas.xorhub.io/selkies-only"

//go:embed only-desktop.sh
var onlyDesktop string

//go:embed only-streamer.sh
var onlyStreamer string

const onlyDesktopProbe = `DISPLAY=:1 XAUTHORITY=/run/waas-xauth/Xauthority /usr/bin/xrandr --query >/dev/null 2>&1`

// A display socket can stream black frames before the XFCE session has
// a window manager or panel. Do not authorize a new viewer during that gap.
const onlyDesktopReadyProbe = onlyDesktopProbe + ` &&
/usr/bin/pgrep -x xfce4-panel >/dev/null &&
DISPLAY=:1 XAUTHORITY=/run/waas-xauth/Xauthority /usr/bin/xprop -root _NET_SUPPORTING_WM_CHECK |
  /usr/bin/grep -Eq 'window id # 0x[1-9a-fA-F][0-9a-fA-F]*$'`

// AttachOnlyStreamer keeps distinct container mount and PID namespaces. Within
// the pod's private IPC namespace both processes have UID 1000, so unmodified
// Selkies can attach its owner-only MIT-SHM segment to the bundled Xvfb.
// TLS and the control token remain mounted only in the streamer container.
func AttachOnlyStreamer(pod *corev1.PodSpec, image, credentials string, resources corev1.ResourceRequirements) error {
	if pod == nil || len(pod.Containers) != 1 {
		return fmt.Errorf("the Selkies-only profile needs one desktop before adding its streamer")
	}
	d := &pod.Containers[0]
	if len(d.Ports) != 1 || d.Ports[0].Name != Protocol || d.Ports[0].ContainerPort != Port {
		return fmt.Errorf("the Selkies-only profile does not expose a VNC or audio port")
	}
	var tmp, home bool
	for _, m := range d.VolumeMounts {
		if m.SubPath != "" || m.SubPathExpr != "" {
			continue
		}
		for _, v := range pod.Volumes {
			if v.Name != m.Name {
				continue
			}
			tmp = tmp || (m.MountPath == "/tmp" && !m.ReadOnly && v.EmptyDir != nil)
			home = home || (m.MountPath == "/home/waas_user" && !m.ReadOnly && v.Name == "home" && v.PersistentVolumeClaim != nil)
		}
	}
	if !tmp || !home {
		return fmt.Errorf("the Selkies-only profile requires a writable /tmp emptyDir and the standard home PVC mount")
	}
	if err := AttachStreamer(pod, image, credentials, resources); err != nil {
		return err
	}
	d = &pod.Containers[0]
	d.Command = []string{"/bin/bash", "-c", onlyDesktop}
	d.Args = []string{"waas-selkies-only-desktop"}
	for _, p := range []*corev1.Probe{d.StartupProbe, d.LivenessProbe} {
		if p != nil {
			p.ProbeHandler = corev1.ProbeHandler{Exec: &corev1.ExecAction{Command: []string{"/bin/bash", "-c", onlyDesktopProbe}}}
		}
	}
	if d.ReadinessProbe != nil {
		d.ReadinessProbe.ProbeHandler = corev1.ProbeHandler{Exec: &corev1.ExecAction{Command: []string{"/bin/bash", "-c", onlyDesktopReadyProbe}}}
	}
	c := &pod.Containers[1]
	c.SecurityContext.RunAsUser = ptr.To(int64(1000))
	c.SecurityContext.RunAsGroup = ptr.To(int64(1000))
	c.Command = []string{"/bin/bash", "-c", onlyStreamer}
	c.Args = []string{"waas-selkies-only-streamer"}
	return nil
}
