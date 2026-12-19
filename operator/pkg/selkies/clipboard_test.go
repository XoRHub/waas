package selkies

import (
	"testing"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/utils/ptr"
)

func TestSelkiesClipboardRequiresExplicitDirections(t *testing.T) {
	p := &waas.WorkspacePolicy{}
	if got := ClipboardForPolicy(true, p); got != ClipboardOff {
		t.Fatal(got)
	}
	p.Spec.Clipboard = &waas.ClipboardPolicy{CopyFromWorkspace: ptr.To(true), PasteToWorkspace: ptr.To(false)}
	if got := ClipboardForPolicy(false, p); got != ClipboardOff {
		t.Fatal(got)
	}
	if got := ClipboardForPolicy(true, p); got != ClipboardFromDesktop || !got.Copy() || got.Paste() {
		t.Fatal(got)
	}
	p.Spec.Clipboard.CopyFromWorkspace = nil
	p.Spec.Clipboard.PasteToWorkspace = ptr.To(true)
	if got := ClipboardForPolicy(true, p); got != ClipboardIntoDesktop || got.Copy() || !got.Paste() {
		t.Fatal(got)
	}
	p.Spec.Clipboard.CopyFromWorkspace = ptr.To(true)
	if got := ClipboardForPolicy(true, p); got != ClipboardBoth || !got.Copy() || !got.Paste() {
		t.Fatal(got)
	}
	if ClipboardBoth.Within(ClipboardIntoDesktop) || ClipboardIntoDesktop.Within(ClipboardOff) || !ClipboardOff.Within(ClipboardBoth) {
		t.Fatal("clipboard directions expanded across the policy boundary")
	}
}
func TestSelkiesClipboardFromPodRejectsUnboundValues(t *testing.T) {
	pod := &corev1.Pod{Spec: corev1.PodSpec{Containers: []corev1.Container{
		{Name: "desktop", Env: []corev1.EnvVar{{Name: ClipboardEnv, Value: string(ClipboardBoth)}}},
		{Name: Protocol},
	}}}
	if m, err := ClipboardFromPod(pod); err != nil || m != ClipboardOff {
		t.Fatalf("desktop settings leaked: %v %v", m, err)
	}
	pod.Spec.Containers[1].Env = []corev1.EnvVar{{Name: ClipboardEnv, Value: "bad"}}
	if _, err := ClipboardFromPod(pod); err == nil {
		t.Fatal("invalid value fell through permissively")
	}
	pod.Spec.Containers[1].Env = []corev1.EnvVar{{Name: ClipboardEnv, Value: string(ClipboardIntoDesktop)}, {Name: ClipboardEnv, Value: string(ClipboardBoth)}}
	if _, err := ClipboardFromPod(pod); err == nil {
		t.Fatal("duplicate setting was accepted")
	}
}
