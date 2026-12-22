// Package kasmvnc is the operator driver of the kasmvnc protocol, the
// web endpoint of the Linux kasmweb images: the generated VNC_PW, the
// policy-enforcing kasmvnc.yaml (config.go) and the kasmvnc-sidecar
// (sidecar.go).
package kasmvnc

import (
	"path"
	"slices"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/shared/kasmvncsidecar"
)

// The operator-managed /dev/shm of kasmvnc pods (see Contribute). 512Mi
// is enough for Firefox/Chrome; a Memory-medium emptyDir counts against
// the container's memory limit.
const (
	ShmVolume = "kasmvnc-shm"
	ShmSize   = "512Mi"
	shmPath   = "/dev/shm"
)

type driver struct {
	sidecar SidecarConfig
}

// New returns the kasmvnc driver; an empty sidecar image turns the
// sidecar off.
func New(sidecar SidecarConfig) protocol.Driver { return driver{sidecar: sidecar} }

func (driver) Name() string { return string(waasv1alpha2.ProtocolKasmVNC) }

func (driver) Enabled(tpl *waasv1alpha2.WorkspaceTemplate) bool {
	return policy.TemplateHasKasmVNC(tpl)
}

// NeedsPolicy: the owner's policy decides the clipboard DLP and the
// watermark (RenderConfig) and the printer toggle (Contribute).
func (driver) NeedsPolicy() bool { return true }

func (driver) ManagedEnv() []string { return kasmcfg.ManagedEnv }

// Credentials: kasmweb/* images authenticate their web endpoint with HTTP
// Basic (fixed user kasm_user, password from the VNC_PW env —
// deliberately NOT renamed to the WAAS_ contract: VNC_PW is the kasmweb
// images' vocabulary, a foreign boundary we do not own). The resolver
// copy is waas-kasm-<workspace>, a name shared with the api-server via
// v1alpha2.KasmSecretName. Generated when the template serves kasmvnc
// with no explicit password source for THIS workspace.
func (d driver) Credentials(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) protocol.Credential {
	entry := tpl.Spec.ProtocolNamed(d.Name())
	return protocol.Credential{
		Generated: tpl.Spec.OS != waasv1alpha2.OSWindows && entry != nil && entry.CredentialsSecretRef == "" &&
			protocol.FindEnv(protocol.MergedEnv(ws, tpl), kasmvncsidecar.EnvPassword) == nil,
		SecretName: waasv1alpha2.KasmSecretName(ws.Name),
		EnvName:    kasmvncsidecar.EnvPassword,
		Label:      "kasm",
	}
}

// sidecarEnabled says whether THIS workspace gets the sidecar: the image
// is configured, the template serves kasmvnc, and the desktop container
// carries the VNC_PW the sidecar authenticates with (set by the template
// or override env, or generated). A kasm template whose password reaches
// the image some other way gets no sidecar rather than one that cannot
// start and keeps the pod from ever turning Ready.
func (d driver) sidecarEnabled(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) bool {
	return d.sidecar.Image != "" && d.Enabled(tpl) &&
		(protocol.FindEnv(protocol.MergedEnv(ws, tpl), kasmvncsidecar.EnvPassword) != nil || d.Credentials(ws, tpl).Generated)
}

// ServicePorts is the sidecar's port, when the sidecar is injected.
func (d driver) ServicePorts(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) []corev1.ServicePort {
	if !d.sidecarEnabled(ws, tpl) {
		return nil
	}
	return []corev1.ServicePort{{
		Name:       kasmvncsidecar.PortName,
		Port:       kasmvncsidecar.Port,
		TargetPort: intstr.FromInt32(kasmvncsidecar.Port),
	}}
}

// Contribute adds the config file mount, /dev/shm, the side-service
// stamps and, with the sidecar, its Pulse emptyDir and PULSE_SERVER.
func (d driver) Contribute(in protocol.BuildInput) protocol.PodContribution {
	home := in.Template.Spec.EffectiveHomeMountPath()
	var out protocol.PodContribution

	// The effective config (admin template + policy enforcement), mounted
	// as a single-file subPath at <home>/.vnc/kasmvnc.yaml. Absent only
	// when the admin's YAML did not parse, which the reconcile reports.
	if content := in.Config[kasmcfg.ConfigKey]; content != "" {
		out.Volumes = append(out.Volumes,
			corev1.Volume{
				Name: ConfigVolume,
				VolumeSource: corev1.VolumeSource{
					ConfigMap: &corev1.ConfigMapVolumeSource{
						LocalObjectReference: corev1.LocalObjectReference{Name: in.WorkloadName},
						Items:                []corev1.KeyToPath{{Key: kasmcfg.ConfigKey, Path: kasmcfg.ConfigKey}},
					},
				},
			},
			// .vnc is a dedicated emptyDir, NOT a directory on the home
			// volume: if the kubelet had to auto-create the subPath parent
			// on the PVC it would leave it root:root 0755 and the non-root
			// desktop user could no longer write the runtime artifacts
			// KasmVNC drops there (self.pem → boot loop; fsGroup does not
			// cover kubelet-created subPath parents, nor hostPath-backed
			// PVs at all). emptyDirs are world-writable by design, so any
			// image uid works, and everything in .vnc is regenerated at
			// startup — nothing there needs the home's persistence.
			corev1.Volume{
				Name:         VncDirVolume,
				VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}},
			})
		out.Mounts = append(out.Mounts,
			// Nested mounts: the .vnc directory, then the read-only config
			// file bind-mounted on top of it.
			corev1.VolumeMount{Name: VncDirVolume, MountPath: home + "/.vnc"},
			corev1.VolumeMount{Name: ConfigVolume, MountPath: home + "/.vnc/" + kasmcfg.ConfigKey, SubPath: kasmcfg.ConfigKey, ReadOnly: true})
		// The config is content OUTSIDE the pod spec (a ConfigMap): its
		// hash rides the annotations so the pod template fingerprint
		// covers config edits AND policy-driven changes (a policy edit
		// changes the effective content and thus rolls the workload).
		out.Annotations = map[string]string{ConfigHashAnnotation: ConfigHash(content)}
	}

	// Browsers in kasmweb images outgrow the container runtime's default
	// 64Mi /dev/shm. An admin mount there (volumes passthrough) wins: a
	// second mount on the same path would be rejected by the API server.
	if !slices.ContainsFunc(in.Mounts, func(m corev1.VolumeMount) bool { return path.Clean(m.MountPath) == shmPath }) {
		out.Volumes = append(out.Volumes, memoryVolume(ShmVolume, ShmSize))
		out.Mounts = append(out.Mounts, corev1.VolumeMount{Name: ShmVolume, MountPath: shmPath})
	}

	// The kasmweb side services are stamped off, except the printer when
	// the owner's policy allows download (kasmcfg.SideServiceEnv).
	for _, name := range kasmcfg.SideServiceEnv {
		value := "0"
		if name == kasmcfg.PrinterEnv && in.Policy.Download {
			value = "1"
		}
		out.Env = append(out.Env, corev1.EnvVar{Name: name, Value: value})
	}

	// The sidecar copies the desktop's own VNC_PW entry and shares a small
	// emptyDir with it: its PulseAudio socket and microphone FIFO live
	// there, and the desktop's audio clients are pointed at it.
	if pw := protocol.FindEnv(in.Env, kasmvncsidecar.EnvPassword); pw != nil && d.sidecarEnabled(in.Workspace, in.Template) {
		out.Volumes = append(out.Volumes, memoryVolume(PulseVolume, pulseSize))
		out.Mounts = append(out.Mounts, pulseMount)
		out.Env = append(out.Env, corev1.EnvVar{Name: kasmvncsidecar.EnvPulseServer, Value: kasmvncsidecar.PulseServer})
		out.Sidecars = []corev1.Container{sidecarContainer(home, *pw, in.SecurityContext, in.PodSecurityContext, in.Template.Spec.ImageProfile, d.sidecar)}
	}
	return out
}

func memoryVolume(name, size string) corev1.Volume {
	return corev1.Volume{
		Name: name,
		VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{
			Medium:    corev1.StorageMediumMemory,
			SizeLimit: ptr.To(resource.MustParse(size)),
		}},
	}
}
