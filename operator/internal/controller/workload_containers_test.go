package controller

import (
	"context"
	"reflect"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/utils/ptr"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// The template's sidecars and init containers are admin-only: whatever a
// workspace overrides (admitted or not, this is the builder alone), they
// reach the pod as the template wrote them, on a copy.
func TestWorkspaceOverridesNeverTouchTemplateContainers(t *testing.T) {
	// No override field can carry a container in the first place.
	overrides := reflect.TypeFor[waasv1alpha2.WorkspaceOverrides]()
	for i := range overrides.NumField() {
		if overrides.Field(i).Type == reflect.TypeFor[[]corev1.Container]() {
			t.Fatalf("WorkspaceOverrides.%s carries containers: sidecars and init containers must stay template-only", overrides.Field(i).Name)
		}
	}

	tpl := linuxTemplate()
	mounts := []corev1.VolumeMount{{Name: "shared", MountPath: "/shared"}}
	tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
		Volumes:        []corev1.Volume{{Name: "shared", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}}},
		Sidecars:       []corev1.Container{{Name: "proxy", Image: "proxy:1", Env: []corev1.EnvVar{{Name: "MODE", Value: "tpl"}}, VolumeMounts: mounts}},
		InitContainers: []corev1.Container{{Name: "seed", Image: "seed:1", VolumeMounts: mounts}},
	}
	want := tpl.Spec.Workload.DeepCopy()

	ws := workspace()
	ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{
		Env:                []corev1.EnvVar{{Name: "MODE", Value: "ws"}},
		SecurityContext:    &corev1.SecurityContext{Privileged: ptr.To(true)},
		PodSecurityContext: &corev1.PodSecurityContext{RunAsUser: ptr.To(int64(0))},
		Volumes:            []corev1.Volume{{Name: "extra", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}}},
		VolumeMounts:       []corev1.VolumeMount{{Name: "extra", MountPath: "/extra"}, {Name: "shared", MountPath: "/elsewhere"}},
	}
	r, _ := newFixture(t)
	pod := r.buildPodTemplate(context.Background(), ws, tpl, "home").Spec

	if len(pod.Containers) != 2 || pod.Containers[0].Name != waasv1alpha2.DesktopContainerName {
		t.Fatalf("expected the desktop then the template sidecar, got %+v", pod.Containers)
	}
	if !reflect.DeepEqual(pod.Containers[1:], want.Sidecars) {
		t.Fatalf("overrides must not reach the sidecar:\n got %+v\nwant %+v", pod.Containers[1:], want.Sidecars)
	}
	if !reflect.DeepEqual(pod.InitContainers, want.InitContainers) {
		t.Fatalf("overrides must not reach the init container:\n got %+v\nwant %+v", pod.InitContainers, want.InitContainers)
	}

	// A copy: editing the built pod never edits the template.
	pod.Containers[1].Env[0].Value = "edited"
	pod.InitContainers[0].VolumeMounts[0].MountPath = "/edited"
	if !reflect.DeepEqual(tpl.Spec.Workload, want) {
		t.Fatal("the built pod aliases the template's containers")
	}
}

// "Same name wins" is per volume: the override's mounts replace every
// template mount of the volumes they name, where the first one was, and
// none of them is dropped.
func TestMergeVolumeMountsKeepsEveryOverrideMount(t *testing.T) {
	base := []corev1.VolumeMount{{Name: "data", MountPath: "/tpl"}, {Name: "keep", MountPath: "/keep"}}
	over := []corev1.VolumeMount{{Name: "new", MountPath: "/new"}, {Name: "data", MountPath: "/a"}, {Name: "data", MountPath: "/b"}}
	want := []corev1.VolumeMount{{Name: "data", MountPath: "/a"}, {Name: "data", MountPath: "/b"}, {Name: "keep", MountPath: "/keep"}, {Name: "new", MountPath: "/new"}}
	if got := mergeVolumeMounts(base, over); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if base[0].MountPath != "/tpl" {
		t.Fatal("the template's mounts must not be modified")
	}
}
