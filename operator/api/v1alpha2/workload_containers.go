package v1alpha2

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/xorhub/waas/shared/waasagent"
)

// Names the workload builder owns in every workspace pod; a template
// container or volume mount refers to them and never redefines them.
const (
	// DesktopContainerName names the desktop container.
	DesktopContainerName = "desktop"
	// HomePodVolumeName is the pod volume of the workspace's home PVC.
	HomePodVolumeName = "home"
	// AudioPortName names the PulseAudio port on the desktop container
	// and the Service.
	AudioPortName = "audio"
)

// DesktopPorts are the ports the desktop container holds: one per
// protocol, plus the audio port when a protocol exposes it. Single source
// for the pod builder and the sidecar port-collision rule.
func (s *WorkspaceTemplateSpec) DesktopPorts() []corev1.ContainerPort {
	ports := make([]corev1.ContainerPort, 0, len(s.Protocols)+1)
	for _, p := range s.Protocols {
		ports = append(ports, corev1.ContainerPort{Name: p.Name, ContainerPort: p.Port})
	}
	if s.AudioPortExposed() {
		ports = append(ports, corev1.ContainerPort{Name: AudioPortName, ContainerPort: PulseAudioPort})
	}
	return ports
}

// RestartableInit reports whether an init container is a Kubernetes
// native sidecar (restartPolicy: Always): it keeps running next to the
// desktop instead of completing before it.
func RestartableInit(c *corev1.Container) bool {
	return c.RestartPolicy != nil && *c.RestartPolicy == corev1.ContainerRestartPolicyAlways
}

// UnboundedContainers names the sidecars and init containers lacking a
// cpu or a memory limit, sidecars first: their weight is unknown to the
// quota math, and a namespace ResourceQuota refuses their pod. Single
// predicate for the policy check and UnboundedContainersWarning.
func (w *WorkspaceWorkload) UnboundedContainers() []string {
	if w == nil {
		return nil
	}
	var names []string
	for _, list := range [][]corev1.Container{w.Sidecars, w.InitContainers} {
		for _, c := range list {
			_, cpu := c.Resources.Limits[corev1.ResourceCPU]
			_, mem := c.Resources.Limits[corev1.ResourceMemory]
			if !cpu || !mem {
				names = append(names, c.Name)
			}
		}
	}
	return names
}

// UnboundedContainersWarning words what UnboundedContainers means for a
// template that is admitted anyway ("" when every container is bounded):
// which policy applies depends on each workspace's owner, so the refusal
// only comes later. One text for the admission webhook's warning and the
// api-server's REST warnings.
func (w *WorkspaceWorkload) UnboundedContainersWarning() string {
	unbounded := w.UnboundedContainers()
	if len(unbounded) == 0 {
		return ""
	}
	return fmt.Sprintf(
		"workload containers without both resources.limits.cpu and .memory: %s; a policy with an aggregate or a sidecars cpu or memory cap will refuse workspaces from this template",
		strings.Join(unbounded, ", "))
}

// WorkloadContainersViolation refuses the workload.sidecars and
// workload.initContainers a workspace pod could not run next to what the
// operator builds: a name or a port the pod already holds, a mount of a
// volume the template does not declare, or any of them on a windows
// template (a KubeVirt VM ignores the workload block; dropping them
// silently would mislead). It also refuses the common shapes Kubernetes
// itself rejects: admitted here, they would only fail when the workload
// is updated, and a rejected update keeps an existing workspace from
// resuming or reloading. Not the whole of Kubernetes' validation: the rest
// still surfaces at the workload update. Shared by the admission webhook and
// the api-server template service. Returns "" when admitted.
func WorkloadContainersViolation(spec *WorkspaceTemplateSpec) string {
	w := spec.Workload
	if w == nil || len(w.Sidecars)+len(w.InitContainers) == 0 {
		return ""
	}
	if spec.OS == OSWindows {
		return "workload.sidecars and workload.initContainers are not supported on os: windows (a KubeVirt VM takes no extra containers)"
	}

	volumes := map[string]bool{HomePodVolumeName: true}
	for _, v := range w.Volumes {
		volumes[v.Name] = true
	}
	names := map[string]string{
		DesktopContainerName:    "reserved for the desktop container",
		waasagent.ContainerName: "reserved for the waas-agent",
		// The api-server still takes it for the agent on a kasmvnc pod.
		waasagent.LegacyKasmVNCContainerName: "reserved for the waas-agent (its former name)",
	}
	// One network namespace per pod: a port is held once, per L4 protocol.
	type portKey struct {
		protocol corev1.Protocol
		port     int32
	}
	ports := map[portKey]string{}
	for _, p := range spec.DesktopPorts() {
		ports[portKey{corev1.ProtocolTCP, p.ContainerPort}] = fmt.Sprintf("the desktop's %s port", p.Name)
	}
	if spec.HasKasmVNC() || spec.AgentEntry() != nil {
		ports[portKey{corev1.ProtocolTCP, waasagent.Port}] = "the waas-agent port"
	}
	// A hostPort is held on the node, whatever the container.
	hostPorts := map[portKey]string{}
	key := func(protocol corev1.Protocol, port int32) portKey {
		if protocol == "" {
			protocol = corev1.ProtocolTCP
		}
		return portKey{protocol, port}
	}

	check := func(field string, containers []corev1.Container, init bool) string {
		for i := range containers {
			c := &containers[i]
			path := fmt.Sprintf("workload.%s[%d]", field, i)
			if errs := validation.IsDNS1123Label(c.Name); len(errs) > 0 {
				return fmt.Sprintf("%s.name %q: %s", path, c.Name, errs[0])
			}
			if why, taken := names[c.Name]; taken {
				return fmt.Sprintf("%s.name %q is %s", path, c.Name, why)
			}
			names[c.Name] = "already used by another workload container"
			if c.Image == "" {
				return fmt.Sprintf("%s.image is required", path)
			}
			if !init && c.RestartPolicy != nil {
				return fmt.Sprintf("%s.restartPolicy is not supported on a sidecar: declare a restartable container under workload.initContainers", path)
			}
			if c.RestartPolicy != nil && !RestartableInit(c) {
				return fmt.Sprintf("%s.restartPolicy %q: an init container takes Always or nothing", path, *c.RestartPolicy)
			}
			// An init container that runs to completion is gone before the
			// desktop starts; a restartable one stays, like a sidecar.
			running := !init || RestartableInit(c)
			if !running && (c.LivenessProbe != nil || c.ReadinessProbe != nil || c.StartupProbe != nil || c.Lifecycle != nil) {
				return fmt.Sprintf("%s: probes and lifecycle hooks need restartPolicy: Always on an init container", path)
			}
			if msg := RequestOverLimit(c.Resources); msg != "" {
				return fmt.Sprintf("%s.resources: %s", path, msg)
			}
			mountPaths := map[string]bool{}
			for _, m := range c.VolumeMounts {
				if !volumes[m.Name] {
					return fmt.Sprintf("%s.volumeMounts: volume %q is neither in workload.volumes nor the %q volume", path, m.Name, HomePodVolumeName)
				}
				if mountPaths[m.MountPath] {
					return fmt.Sprintf("%s.volumeMounts: mountPath %q is used twice", path, m.MountPath)
				}
				mountPaths[m.MountPath] = true
			}
			for _, d := range c.VolumeDevices {
				if !volumes[d.Name] {
					return fmt.Sprintf("%s.volumeDevices: volume %q is neither in workload.volumes nor the %q volume", path, d.Name, HomePodVolumeName)
				}
			}
			portNames := map[string]bool{}
			for _, p := range c.Ports {
				if errs := validation.IsValidPortNum(int(p.ContainerPort)); len(errs) > 0 {
					return fmt.Sprintf("%s.ports: containerPort %d: %s", path, p.ContainerPort, errs[0])
				}
				if p.Name != "" {
					if errs := validation.IsValidPortName(p.Name); len(errs) > 0 {
						return fmt.Sprintf("%s.ports: name %q: %s", path, p.Name, errs[0])
					}
					if portNames[p.Name] {
						return fmt.Sprintf("%s.ports: name %q is used twice", path, p.Name)
					}
					portNames[p.Name] = true
				}
				if !running {
					continue
				}
				if holder, taken := ports[key(p.Protocol, p.ContainerPort)]; taken {
					return fmt.Sprintf("%s.ports: containerPort %d collides with %s", path, p.ContainerPort, holder)
				}
				ports[key(p.Protocol, p.ContainerPort)] = fmt.Sprintf("container %q", c.Name)
				if p.HostPort == 0 {
					continue
				}
				if holder, taken := hostPorts[key(p.Protocol, p.HostPort)]; taken {
					return fmt.Sprintf("%s.ports: hostPort %d collides with container %q", path, p.HostPort, holder)
				}
				hostPorts[key(p.Protocol, p.HostPort)] = c.Name
			}
		}
		return ""
	}
	if message := check("sidecars", w.Sidecars, false); message != "" {
		return message
	}
	return check("initContainers", w.InitContainers, true)
}

// RequestOverLimit names the first resource (in name order) whose request
// exceeds its limit, "" when there is none: Kubernetes refuses such a
// container, so admission does first.
func RequestOverLimit(rr corev1.ResourceRequirements) string {
	for _, name := range slices.Sorted(maps.Keys(rr.Requests)) {
		request := rr.Requests[name]
		if limit, ok := rr.Limits[name]; ok && request.Cmp(limit) > 0 {
			return fmt.Sprintf("the %s request %s exceeds its limit %s", name, request.String(), limit.String())
		}
	}
	return ""
}
