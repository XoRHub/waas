package selkies

import (
	"fmt"
	"path"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"
)

const (
	streamerName = "selkies"
	socketName   = "selkies-x11"
	cookieName   = "selkies-xauthority"
	secretName   = "selkies-identity"
	tempName     = "selkies-tmp"
	socketPath   = "/tmp/.X11-unix"
	cookiePath   = "/run/waas-xauth"
	secretPath   = "/run/waas-selkies"
)

// AttachStreamer prepares one isolated sidecar. Call only after profile
// admission, Secret provisioning and ingress restrictions have succeeded.
// Kubernetes sharing of a pod network does not authenticate the token API.
func AttachStreamer(pod *corev1.PodSpec, image, credentials string, resources corev1.ResourceRequirements) error {
	if pod == nil || !exactDigest.MatchString(image) || credentials == "" {
		return fmt.Errorf("selkies requires a digest-pinned streamer and a provisioned TLS/token Secret")
	}
	if pod.HostNetwork || pod.HostPID || pod.HostIPC || ptr.Deref(pod.ShareProcessNamespace, false) ||
		len(pod.EphemeralContainers) > 0 || len(pod.InitContainers) > 0 || ptr.Deref(pod.AutomountServiceAccountToken, true) ||
		pod.SecurityContext == nil || ptr.Deref(pod.SecurityContext.FSGroup, int64(-1)) != 1000 {
		return fmt.Errorf("selkies requires isolated pod namespaces, no API token, and desktop filesystem group 1000")
	}
	if len(pod.Containers) != 1 {
		return fmt.Errorf("selkies requires exactly one managed desktop container")
	}
	desktop := &pod.Containers[0]
	if desktop.Name == streamerName || desktop.Image != image {
		return fmt.Errorf("selkies requires the approved desktop image")
	}
	if err := ValidateEnvironment(desktop.Env); err != nil {
		return err
	}
	for _, env := range desktop.Env {
		if env.ValueFrom != nil && env.ValueFrom.SecretKeyRef != nil && env.ValueFrom.SecretKeyRef.Name == credentials {
			return fmt.Errorf("desktop environment cannot read Selkies credentials")
		}
	}
	for _, env := range desktop.EnvFrom {
		if env.SecretRef != nil && env.SecretRef.Name == credentials {
			return fmt.Errorf("desktop environment cannot import Selkies credentials")
		}
	}
	for _, v := range pod.Volumes {
		switch v.Name {
		case socketName, cookieName, secretName, tempName:
			return fmt.Errorf("selkies reserved volume collision")
		}
		if v.HostPath != nil || v.CSI != nil {
			return fmt.Errorf("selkies does not support desktop hostPath or inline CSI mounts")
		}
		if v.Secret != nil && v.Secret.SecretName == credentials {
			return fmt.Errorf("desktop volumes cannot read Selkies credentials")
		}
		if v.Projected != nil {
			for _, source := range v.Projected.Sources {
				if source.ServiceAccountToken != nil || (source.Secret != nil && source.Secret.Name == credentials) {
					return fmt.Errorf("desktop projection cannot mount API tokens or Selkies credentials")
				}
			}
		}
	}
	for _, m := range desktop.VolumeMounts {
		p := path.Clean(m.MountPath)
		if p == "/" || p == "/run" || p == socketPath || p == cookiePath || p == secretPath ||
			strings.HasPrefix(p, socketPath+"/") || strings.HasPrefix(p, cookiePath+"/") ||
			strings.HasPrefix(p, secretPath+"/") {
			return fmt.Errorf("selkies reserved mount collision")
		}
	}
	if desktop.SecurityContext == nil || ptr.Deref(desktop.SecurityContext.RunAsUser, int64(-1)) != 1000 ||
		!ptr.Deref(desktop.SecurityContext.ReadOnlyRootFilesystem, false) ||
		ptr.Deref(desktop.SecurityContext.AllowPrivilegeEscalation, true) ||
		ptr.Deref(desktop.SecurityContext.Privileged, false) || desktop.SecurityContext.Capabilities == nil ||
		len(desktop.SecurityContext.Capabilities.Add) != 0 || !slices.Contains(desktop.SecurityContext.Capabilities.Drop, corev1.Capability("ALL")) {
		return fmt.Errorf("selkies requires a hardened uid-1000 desktop")
	}

	// No mutation before validation completes. The desktop sees only the
	// socket and its own copy of Xauthority. It never mounts the credentials.
	pod.ShareProcessNamespace = ptr.To(false)
	pod.Volumes = append(pod.Volumes,
		corev1.Volume{Name: socketName, VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}},
		corev1.Volume{Name: cookieName, VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}},
		corev1.Volume{Name: tempName, VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{
			SizeLimit: ptr.To(resource.MustParse("64Mi")),
		}}},
		corev1.Volume{Name: secretName, VolumeSource: corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{
			SecretName: credentials, DefaultMode: ptr.To(int32(0o440)),
			Items: []corev1.KeyToPath{{Key: "master-token", Path: "master-token"},
				{Key: "tls.crt", Path: "tls.crt"}, {Key: "tls.key", Path: "tls.key"}},
		}}},
	)
	desktop.Ports = slices.DeleteFunc(desktop.Ports, func(p corev1.ContainerPort) bool { return p.Name == Protocol })
	for _, probe := range []*corev1.Probe{desktop.StartupProbe, desktop.ReadinessProbe, desktop.LivenessProbe} {
		if probe != nil && probe.TCPSocket != nil &&
			(probe.TCPSocket.Port == intstr.FromInt(Port) || probe.TCPSocket.Port == intstr.FromString(Protocol)) {
			probe.TCPSocket.Port = intstr.FromInt(VNCPort)
		}
	}
	desktop.Env = append(desktop.Env, corev1.EnvVar{Name: "WAAS_SELKIES_EXPORT_XAUTHORITY", Value: "1"})
	desktop.VolumeMounts = append(desktop.VolumeMounts,
		corev1.VolumeMount{Name: socketName, MountPath: socketPath},
		corev1.VolumeMount{Name: cookieName, MountPath: cookiePath},
	)
	pod.Containers = append(pod.Containers, corev1.Container{
		Name: streamerName, Image: image, Command: []string{"/opt/waas-selkies/managed"},
		Ports:     []corev1.ContainerPort{{Name: Protocol, ContainerPort: Port, Protocol: corev1.ProtocolTCP}},
		Resources: resources,
		ReadinessProbe: &corev1.Probe{ProbeHandler: corev1.ProbeHandler{
			HTTPGet: &corev1.HTTPGetAction{Scheme: corev1.URISchemeHTTPS, Port: intstr.FromString(Protocol), Path: "/api/health"},
		}, PeriodSeconds: 5},
		SecurityContext: &corev1.SecurityContext{
			RunAsUser: ptr.To(int64(1001)), RunAsGroup: ptr.To(int64(1001)), RunAsNonRoot: ptr.To(true),
			ReadOnlyRootFilesystem: ptr.To(true), AllowPrivilegeEscalation: ptr.To(false),
			Capabilities:   &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}},
			SeccompProfile: &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
		},
		VolumeMounts: []corev1.VolumeMount{
			{Name: tempName, MountPath: "/tmp"},
			{Name: socketName, MountPath: socketPath, ReadOnly: true},
			{Name: cookieName, MountPath: cookiePath, ReadOnly: true},
			{Name: secretName, MountPath: secretPath, ReadOnly: true},
		},
	})
	return nil
}
