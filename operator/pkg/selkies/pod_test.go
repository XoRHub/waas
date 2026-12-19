package selkies

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/utils/ptr"
)

func testPod() *corev1.PodSpec {
	return &corev1.PodSpec{
		AutomountServiceAccountToken: ptr.To(false),
		SecurityContext:              &corev1.PodSecurityContext{FSGroup: ptr.To(int64(1000))},
		Containers: []corev1.Container{{
			Name: "desktop", Image: "example/noble@sha256:" + strings.Repeat("a", 64),
			Ports: []corev1.ContainerPort{{Name: "vnc", ContainerPort: VNCPort}, {Name: Protocol, ContainerPort: Port}},
			SecurityContext: &corev1.SecurityContext{RunAsUser: ptr.To(int64(1000)), AllowPrivilegeEscalation: ptr.To(false),
				ReadOnlyRootFilesystem: ptr.To(true), Capabilities: &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}}},
			VolumeMounts: []corev1.VolumeMount{{Name: "home", MountPath: "/home/waas_user"}},
		}},
	}
}

func TestAttachStreamerIsolatesCredentials(t *testing.T) {
	pod := testPod()
	if err := AttachStreamer(pod, pod.Containers[0].Image, "owned", corev1.ResourceRequirements{}); err != nil {
		t.Fatal(err)
	}
	d, s := pod.Containers[0], pod.Containers[1]
	if len(d.Ports) != 1 || d.Ports[0].Name != "vnc" ||
		len(s.Ports) != 1 || s.Ports[0].Name != Protocol ||
		!slices.Equal(s.Command, []string{"/opt/waas-selkies/managed"}) {
		t.Fatal("only the launcher owns the Selkies port")
	}
	if slices.ContainsFunc(d.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == secretName }) ||
		slices.ContainsFunc(s.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == "home" }) ||
		!slices.ContainsFunc(s.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == secretName && m.ReadOnly }) {
		t.Fatal("the credential mount must be separate from the desktop and its home")
	}
	if *s.SecurityContext.RunAsUser != 1001 || *s.SecurityContext.RunAsGroup != 1001 ||
		!*s.SecurityContext.ReadOnlyRootFilesystem || *s.SecurityContext.AllowPrivilegeEscalation ||
		!slices.Equal(s.SecurityContext.Capabilities.Drop, []corev1.Capability{"ALL"}) ||
		s.SecurityContext.SeccompProfile.Type != corev1.SeccompProfileTypeRuntimeDefault ||
		*pod.ShareProcessNamespace {
		t.Fatal("the streamer must use the dedicated restricted identity")
	}
}

func TestAttachStreamerFailClosedWithoutMutation(t *testing.T) {
	for name, edit := range map[string]func(*corev1.PodSpec){
		"shared PID":   func(p *corev1.PodSpec) { p.ShareProcessNamespace = ptr.To(true) },
		"host network": func(p *corev1.PodSpec) { p.HostNetwork = true },
		"user-controlled credential path": func(p *corev1.PodSpec) {
			p.Containers[0].VolumeMounts = append(p.Containers[0].VolumeMounts,
				corev1.VolumeMount{Name: "other", MountPath: "/run/waas-selkies/key"})
		},
		"service account token": func(p *corev1.PodSpec) { p.AutomountServiceAccountToken = nil },
		"template variable": func(p *corev1.PodSpec) {
			p.Containers[0].Env = []corev1.EnvVar{{Name: "SELKIES_MASTER_TOKEN", Value: "untrusted"}}
		},
		"credential aliased under different volume name": func(p *corev1.PodSpec) {
			p.Volumes = append(p.Volumes, corev1.Volume{Name: "apparently-inert", VolumeSource: corev1.VolumeSource{
				Secret: &corev1.SecretVolumeSource{SecretName: "owned"},
			}})
		},
		"credential via env": func(p *corev1.PodSpec) {
			p.Containers[0].Env = append(p.Containers[0].Env, corev1.EnvVar{Name: "FILE_ACCESS", ValueFrom: &corev1.EnvVarSource{
				SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "owned"}},
			}})
		},
		"credential via projection": func(p *corev1.PodSpec) {
			p.Volumes = append(p.Volumes, corev1.Volume{Name: "desktop-extra", VolumeSource: corev1.VolumeSource{
				Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{
					{Secret: &corev1.SecretProjection{LocalObjectReference: corev1.LocalObjectReference{Name: "owned"}}},
				}},
			}})
		},
		"privilege escalation": func(p *corev1.PodSpec) { p.Containers[0].SecurityContext.AllowPrivilegeEscalation = ptr.To(true) },
	} {
		t.Run(name, func(t *testing.T) {
			p := testPod()
			edit(p)
			before := p.DeepCopy()
			if err := AttachStreamer(p, p.Containers[0].Image, "owned", corev1.ResourceRequirements{}); err == nil {
				t.Fatal("unsafe pod must be rejected")
			}
			if !reflect.DeepEqual(before, p) {
				t.Fatal("rejected pod was mutated")
			}
		})
	}
}

func onlyTestPod() *corev1.PodSpec {
	p := testPod()
	p.Containers[0].Ports = []corev1.ContainerPort{{Name: Protocol, ContainerPort: Port}}
	p.Volumes = []corev1.Volume{
		{Name: "home", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "home"}}},
		{Name: "tmp", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}},
	}
	p.Containers[0].VolumeMounts = append(p.Containers[0].VolumeMounts, corev1.VolumeMount{Name: "tmp", MountPath: "/tmp"})
	p.Containers[0].ReadinessProbe = &corev1.Probe{}
	p.Containers[0].LivenessProbe = &corev1.Probe{}
	p.Containers[0].StartupProbe = &corev1.Probe{}
	return p
}

func TestAttachOnlyStreamer(t *testing.T) {
	pod := onlyTestPod()
	if err := AttachOnlyStreamer(pod, pod.Containers[0].Image, "owned", corev1.ResourceRequirements{}); err != nil {
		t.Fatal(err)
	}
	d, s := pod.Containers[0], pod.Containers[1]
	if len(d.Ports) != 0 || !strings.Contains(d.Command[2], "Xvfb") ||
		strings.Contains(d.Command[2], "Xvnc") || !strings.Contains(d.Command[2], "-nolisten tcp") ||
		d.ReadinessProbe.Exec == nil {
		t.Fatal("expected an authenticated Xvfb desktop without a network listener")
	}
	if !strings.Contains(d.ReadinessProbe.Exec.Command[2], "xfce4-panel") ||
		!strings.Contains(d.ReadinessProbe.Exec.Command[2], "_NET_SUPPORTING_WM_CHECK") ||
		d.StartupProbe.Exec.Command[2] != onlyDesktopProbe || d.LivenessProbe.Exec.Command[2] != onlyDesktopProbe {
		t.Fatal("only readiness should block on XFCE instead of restarting Xvfb")
	}
	if *s.SecurityContext.RunAsUser != 1000 || *s.SecurityContext.RunAsGroup != 1000 ||
		*pod.ShareProcessNamespace || *pod.AutomountServiceAccountToken ||
		slices.ContainsFunc(d.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == secretName }) ||
		slices.ContainsFunc(s.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == "tmp" || m.Name == "home" }) ||
		!slices.ContainsFunc(s.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == secretName && m.ReadOnly }) {
		t.Fatal("same UID must not mean shared processes, files or credentials")
	}
	if strings.Contains(s.Command[2], "--managed-x11-display") ||
		!strings.Contains(s.Command[2], "--enable-clipboard=false") ||
		!strings.Contains(s.Command[2], `--enable-resize="false|locked"`) ||
		!strings.Contains(s.Command[2], `--second-screen="false|locked"`) {
		t.Fatal("stock bundle must start without managed flags and with locked capabilities")
	}
}

func TestAttachOnlyStreamerRejectsSharedPIDAndFallback(t *testing.T) {
	for name, edit := range map[string]func(*corev1.PodSpec){
		"shared PID": func(p *corev1.PodSpec) { p.ShareProcessNamespace = ptr.To(true) },
		"VNC fallback": func(p *corev1.PodSpec) {
			p.Containers[0].Ports = append(p.Containers[0].Ports, corev1.ContainerPort{Name: "vnc", ContainerPort: VNCPort})
		},
		"missing tmp": func(p *corev1.PodSpec) { p.Volumes = p.Volumes[:1] },
	} {
		t.Run(name, func(t *testing.T) {
			p := onlyTestPod()
			edit(p)
			before := p.DeepCopy()
			if err := AttachOnlyStreamer(p, p.Containers[0].Image, "owned", corev1.ResourceRequirements{}); err == nil {
				t.Fatal("expected refusal")
			}
			if !reflect.DeepEqual(before, p) {
				t.Fatal("refusal must not change the supplied Pod")
			}
		})
	}
}
