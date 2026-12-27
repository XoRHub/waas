package protocol

// The waas-agent, the sidecar of the linux desktops whose template runs
// it (the spec's AgentEntry): policy-gated file transfer (list / download
// / upload of the session home) and, on kasmvnc, audio (playback and
// microphone, through the sidecar's own PulseAudio) served to wwt, which
// gates every request on the connection token's grants. Everything
// running INSIDE the desktop container is soft against its own occupant
// (docs/kasmvnc-internals.md § Threat model); the sidecar is a
// separate container the occupant cannot modify — the governed path for
// normal use. The operator only knows its image (WAAS_AGENT_IMAGE; empty
// turns the feature off everywhere); whether it runs, its resources and
// its upload cap are the template's (protocols[].agent). The drivers of
// the protocols that have one (kasmvnc, guacd) inject it.

import (
	"strconv"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/waasagent"
)

// AgentConfig is the operator-wide sidecar configuration; the rest is
// the template's (the agent block of its AgentEntry).
type AgentConfig struct {
	// Image is the waas-agent image; empty = no sidecar, no Service port
	// (wwt then answers 503 on the file routes).
	Image string
}

const AgentContainerName = waasagent.ContainerName

// Enabled says whether THIS workspace gets the sidecar from the driver of
// the named protocol: the image is configured, the template's agent runs
// for that protocol's entry, and the desktop container carries the
// password the sidecar authenticates with (the credential's env, set by
// the template or override env, or generated). A template whose password
// reaches the image some other way gets no sidecar rather than one that
// cannot start and keeps the pod from ever turning Ready.
func (c AgentConfig) Enabled(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, name string, credential Credential) bool {
	entry := tpl.Spec.AgentEntry()
	return c.Image != "" && entry != nil && entry.Name == name &&
		(FindEnv(MergedEnv(ws, tpl), credential.EnvName) != nil || credential.Generated)
}

// AgentServicePorts is the sidecar's port on the workspace Service.
func AgentServicePorts() []corev1.ServicePort {
	return []corev1.ServicePort{{
		Name:       waasagent.PortName,
		Port:       waasagent.Port,
		TargetPort: intstr.FromInt32(waasagent.Port),
	}}
}

// AgentContainer builds the sidecar next to the desktop container:
// same home volume at the same path (read-write), the desktop's own
// password entry (whatever its source) under the one name the agent
// reads, and the desktop's uid/gid so uploads land owned by the session
// user. Hardened like the platform pods; the readiness probe is a TCP
// connect like the desktop's. The caller adds what its protocol alone
// needs (kasmvnc: the Pulse emptyDir).
func (c AgentConfig) AgentContainer(in BuildInput, password corev1.EnvVar) corev1.Container {
	home := in.Template.Spec.EffectiveHomeMountPath()
	agent := in.Template.Spec.AgentEntry().Agent
	uid, gid := sidecarIdentity(in.SecurityContext, in.PodSecurityContext, in.Template.Spec.ImageProfile)
	password.Name = waasagent.EnvPassword
	return corev1.Container{
		Name:  AgentContainerName,
		Image: c.Image,
		Env: []corev1.EnvVar{
			// The sidecar serves $HOME; the desktop's home mount is the
			// same volume, so the paths agree.
			{Name: "HOME", Value: home},
			password,
			{Name: waasagent.EnvMaxUploadBytes, Value: strconv.FormatInt(agent.MaxUploadBytes(), 10)},
		},
		Ports: []corev1.ContainerPort{{Name: waasagent.PortName, ContainerPort: waasagent.Port}},
		// Streaming uploads never spool; PulseAudio and one parec per audio
		// stream are the footprint. A ResourceQuota with limits.aggregate
		// renders limits.cpu/limits.memory (controller placement.go) —
		// Kubernetes rejects any container missing a limit once that scope
		// exists, so the CPU limit here is load-bearing, not just hardening.
		Resources:    agent.EffectiveResources(),
		VolumeMounts: []corev1.VolumeMount{{Name: waasv1alpha2.HomePodVolumeName, MountPath: home}},
		ReadinessProbe: &corev1.Probe{
			ProbeHandler:        corev1.ProbeHandler{TCPSocket: &corev1.TCPSocketAction{Port: intstr.FromInt32(waasagent.Port)}},
			InitialDelaySeconds: 2,
			PeriodSeconds:       5,
		},
		SecurityContext: &corev1.SecurityContext{
			RunAsUser:  ptr.To(uid),
			RunAsGroup: ptr.To(gid),
			// A root desktop (admin's choice) would otherwise make the
			// kubelet refuse the sidecar.
			RunAsNonRoot:             ptr.To(uid != 0),
			ReadOnlyRootFilesystem:   ptr.To(true),
			AllowPrivilegeEscalation: ptr.To(false),
			Capabilities:             &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}},
			SeccompProfile:           &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
		},
	}
}

// sidecarIdentity is the desktop's effective uid/gid: the container
// securityContext wins over the pod's, then the template's imageProfile
// uid/gid; the kasmweb images and the waas-core-images run as 1000/1000
// when nothing says otherwise. The profile only feeds this fallback: it never becomes a
// runAsUser/runAsGroup of the desktop (ADR 0005 § 5).
func sidecarIdentity(sc *corev1.SecurityContext, podSC *corev1.PodSecurityContext, profile *waasv1alpha2.ImageProfile) (uid, gid int64) {
	uid, gid = 1000, 1000
	if profile != nil {
		uid, gid = ptr.Deref(profile.UID, uid), ptr.Deref(profile.GID, gid)
	}
	switch {
	case sc != nil && sc.RunAsUser != nil:
		uid = *sc.RunAsUser
	case podSC != nil && podSC.RunAsUser != nil:
		uid = *podSC.RunAsUser
	}
	switch {
	case sc != nil && sc.RunAsGroup != nil:
		gid = *sc.RunAsGroup
	case podSC != nil && podSC.RunAsGroup != nil:
		gid = *podSC.RunAsGroup
	}
	return uid, gid
}
