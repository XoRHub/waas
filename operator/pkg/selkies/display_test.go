package selkies

import (
	corev1 "k8s.io/api/core/v1"
	"testing"
)

func TestManagedDisplayModesAndPodBinding(t *testing.T) {
	for _, tc := range []struct {
		raw        string
		auto, dual bool
	}{
		{"", false, false}, {"fixed", false, false}, {"auto", true, false}, {"dual", true, true},
	} {
		d, err := ParseDisplayMode(tc.raw)
		if err != nil || d.AutoResize() != tc.auto || d.MultiScreen() != tc.dual {
			t.Fatalf("%q: %v %v", tc.raw, d, err)
		}
	}
	if DisplayDual.Within(DisplayAuto) || DisplayAuto.Within(DisplayFixed) || !DisplayFixed.Within(DisplayDual) {
		t.Fatal("display modes can exceed their envelope")
	}
	if _, err := ParseDisplayMode("unbounded"); err == nil {
		t.Fatal("unknown mode accepted")
	}
	pod := &corev1.Pod{Spec: corev1.PodSpec{Containers: []corev1.Container{
		{Name: "desktop", Env: []corev1.EnvVar{{Name: DisplayEnv, Value: "dual"}}},
		{Name: Protocol, Env: []corev1.EnvVar{{Name: DisplayEnv, Value: "auto"}}},
	}}}
	if mode, err := DisplayFromPod(pod); err != nil || mode != DisplayAuto {
		t.Fatalf("bad trust boundary: %v %v", mode, err)
	}
	pod.Spec.Containers[1].Env = append(pod.Spec.Containers[1].Env, corev1.EnvVar{Name: DisplayEnv, Value: "dual"})
	if _, err := DisplayFromPod(pod); err == nil {
		t.Fatal("duplicate setting was accepted")
	}
}
