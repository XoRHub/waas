package selkies

import (
	"slices"
	"strings"
	"testing"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestNestedWaylandPodIsolation(t *testing.T) {
	pod := onlyTestPod()
	if err := AttachNestedWayland(pod, pod.Containers[0].Image, "owned", corev1.ResourceRequirements{}); err != nil {
		t.Fatal(err)
	}
	d, s := pod.Containers[0], pod.Containers[1]
	if *s.SecurityContext.RunAsUser != 1001 || *d.SecurityContext.RunAsUser != 1000 ||
		*pod.ShareProcessNamespace || *pod.AutomountServiceAccountToken {
		t.Fatal("expected separate user IDs, mount and PID namespaces")
	}
	if len(d.Ports) != 0 || !strings.Contains(d.Command[2], "labwc") || !strings.Contains(s.Command[2], "--wm=false") ||
		!strings.Contains(s.Command[2], "--command-enabled=false") || !strings.Contains(s.Command[2], "--wayland=true") {
		t.Fatal("the compositor-only streamer must not run desktop applications")
	}
	if slices.ContainsFunc(d.VolumeMounts, func(m corev1.VolumeMount) bool {
		return m.Name == secretName || m.Name == socketName || m.Name == cookieName
	}) ||
		!slices.ContainsFunc(d.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == nestedDisplayVolume && m.ReadOnly }) ||
		!slices.ContainsFunc(s.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == secretName && m.ReadOnly }) {
		t.Fatal("unexpected public socket or credential mount")
	}
	p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{OnlyLabel: "true", NestedWaylandAnnotation: "true"}}, Spec: *pod}
	if cfg, err := SettingsFromPod(p); err != nil || !cfg.NestedWayland || cfg.Display != DisplayAuto || cfg.Clipboard != ClipboardOff {
		t.Fatalf("runtime %+v %v", cfg, err)
	}
	delete(p.Labels, NestedWaylandAnnotation)
	if _, err := SettingsFromPod(p); err == nil {
		t.Fatal("the older X11-only profile must still reject auto resize")
	}
}

func TestNestedWaylandApprovalMustMatch(t *testing.T) {
	ref := "example/stock@sha256:" + strings.Repeat("a", 64)
	tpl := &waas.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{NestedWaylandAnnotation: "true"}}, Spec: waas.WorkspaceTemplateSpec{OS: waas.OSLinux, Workload: &waas.WorkspaceWorkload{Kind: waas.WorkloadPod}, Image: ref, Protocols: []waas.WorkspaceProtocol{{Name: Protocol, Port: Port}}}}
	img := &waas.WorkspaceImage{Spec: waas.WorkspaceImageSpec{Image: ref, Enabled: true, Protocols: []waas.Protocol{waas.ProtocolSelkies}}}
	if err := ValidateProfile(tpl, img); err == nil {
		t.Fatal("normal X11 image cannot be reused for a nested Wayland template")
	}
	img.Annotations = map[string]string{NestedWaylandAnnotation: "true"}
	if err := ValidateProfile(tpl, img); err != nil {
		t.Fatal(err)
	}
	tpl.Annotations[NativeGNOMEAnnotation] = "true"
	if err := ValidateProfile(tpl, img); err == nil {
		t.Fatal("native GNOME and nested pod profiles must not be conflated")
	}
}

func TestNestedPlasmaFixedAndPrivate(t *testing.T) {
	pod := onlyTestPod()
	if err := AttachNestedPlasma(pod, pod.Containers[0].Image, "owned", corev1.ResourceRequirements{}, DisplayFixed); err != nil {
		t.Fatal(err)
	}
	d, s := pod.Containers[0], pod.Containers[1]
	if len(d.Command) != 1 || d.Command[0] != "/usr/local/bin/waas-plasma-session" ||
		d.ReadinessProbe.Exec == nil || !strings.Contains(strings.Join(d.ReadinessProbe.Exec.Command, " "), "plasmashell") {
		t.Fatal("would advertise a compositor without the Plasma desktop")
	}
	if *s.SecurityContext.RunAsUser != 1001 || slices.ContainsFunc(d.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == secretName }) {
		t.Fatal("Plasma must not share the streamer identity or credentials")
	}
	p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{OnlyLabel: "true", NestedWaylandAnnotation: "true", PlasmaDesktopAnnotation: "true"}}, Spec: *pod}
	got, err := SettingsFromPod(p)
	if err != nil || !got.PlasmaDesktop || got.Display != DisplayFixed || got.Clipboard != ClipboardOff {
		t.Fatalf("runtime %+v %v", got, err)
	}
	for i := range p.Spec.Containers[1].Env {
		if p.Spec.Containers[1].Env[i].Name == DisplayEnv {
			p.Spec.Containers[1].Env[i].Value = string(DisplayAuto)
		}
	}
	if _, err := SettingsFromPod(p); err == nil {
		t.Fatal("unvalidated Plasma auto-resize was advertised")
	}
}

func TestNestedPlasmaDualDisplay(t *testing.T) {
	pod := onlyTestPod()
	if err := AttachNestedPlasma(pod, pod.Containers[0].Image, "owned", corev1.ResourceRequirements{}, DisplayDual); err != nil {
		t.Fatal(err)
	}
	p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{OnlyLabel: "true", NestedWaylandAnnotation: "true", PlasmaDesktopAnnotation: "true"}}, Spec: *pod}
	got, err := SettingsFromPod(p)
	if err != nil || got.Display != DisplayDual || got.Clipboard != ClipboardOff {
		t.Fatalf("runtime %+v %v", got, err)
	}
	if got.Display.Within(DisplayFixed) || got.Display.Within(DisplayAuto) {
		t.Fatal("dual display must require dual authority")
	}
}
