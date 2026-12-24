package protocol

import (
	"path"
	"slices"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/utils/ptr"
)

const shmPath = "/dev/shm"

// MemoryVolume is a size-capped Memory-medium emptyDir; what it holds
// counts against the container's memory limit.
func MemoryVolume(name, size string) corev1.Volume {
	return corev1.Volume{
		Name: name,
		VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{
			Medium:    corev1.StorageMediumMemory,
			SizeLimit: ptr.To(resource.MustParse(size)),
		}},
	}
}

// Shm is the /dev/shm a browser desktop needs (browsers outgrow the
// container runtime's default 64Mi), given the desktop's mounts so far. An
// admin mount there (volumes passthrough) wins: a second mount on the
// same path would be rejected by the API server.
func Shm(mounts []corev1.VolumeMount, name, size string) ([]corev1.Volume, []corev1.VolumeMount) {
	if slices.ContainsFunc(mounts, func(m corev1.VolumeMount) bool { return path.Clean(m.MountPath) == shmPath }) {
		return nil, nil
	}
	return []corev1.Volume{MemoryVolume(name, size)}, []corev1.VolumeMount{{Name: name, MountPath: shmPath}}
}
