package controller

import (
	"context"
	"slices"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/utils/ptr"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol/kasmvnc"
	"github.com/xorhub/waas/shared/kasmvncsidecar"
)

var testKasmVNCSidecar = kasmvnc.SidecarConfig{Image: "ghcr.io/xorhub/waas/kasmvnc-sidecar:test", MaxUploadBytes: 42}

// kasmvncSidecarFixture reconciles the workspace with the sidecar configured
// and returns the workload and Service.
func kasmvncSidecarFixture(t *testing.T, tpl *waasv1alpha1.WorkspaceTemplate, ws *waasv1alpha1.Workspace, cfg kasmvnc.SidecarConfig) (*appsv1.Deployment, *corev1.Service) {
	t.Helper()
	r, c := newFixture(t, tpl, ws)
	r.KasmVNCSidecar = cfg
	reconcile(t, r, ws)
	dep := &appsv1.Deployment{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	svc := &corev1.Service{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, svc); err != nil {
		t.Fatal(err)
	}
	return dep, svc
}

func sidecarOf(t *testing.T, dep *appsv1.Deployment) corev1.Container {
	t.Helper()
	for _, c := range dep.Spec.Template.Spec.Containers {
		if c.Name == kasmvnc.SidecarContainerName {
			return c
		}
	}
	t.Fatalf("expected the %s sidecar, got %+v", kasmvnc.SidecarContainerName, dep.Spec.Template.Spec.Containers)
	return corev1.Container{}
}

func envByName(env []corev1.EnvVar) map[string]corev1.EnvVar {
	out := map[string]corev1.EnvVar{}
	for _, e := range env {
		out[e.Name] = e
	}
	return out
}

func hasServicePort(svc *corev1.Service, name string) bool {
	for _, p := range svc.Spec.Ports {
		if p.Name == name {
			return true
		}
	}
	return false
}

// The sidecar shares the desktop's home volume, the Pulse emptyDir, the
// credential and identity, is hardened, and gets its port on the
// workspace Service; the desktop's audio clients are pointed at it.
func TestKasmVNCSidecarInjectedOnKasmvncWorkloads(t *testing.T) {
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	// A template PULSE_SERVER (legacy data, the webhook refuses it now) is
	// overridden like the side-service toggles.
	tpl := kasmTemplate()
	tpl.Spec.Env = []corev1.EnvVar{{Name: kasmvncsidecar.EnvPulseServer, Value: "tcp:elsewhere"}}
	dep, svc := kasmvncSidecarFixture(t, tpl, ws, testKasmVNCSidecar)
	spec := dep.Spec.Template.Spec
	if len(spec.Containers) != 2 {
		t.Fatalf("expected desktop + sidecar, got %d containers", len(spec.Containers))
	}
	desktop, agent := spec.Containers[0], sidecarOf(t, dep)
	if agent.Image != testKasmVNCSidecar.Image {
		t.Fatalf("unexpected sidecar image %q", agent.Image)
	}

	var pulse *corev1.Volume
	for i := range spec.Volumes {
		if spec.Volumes[i].Name == kasmvnc.PulseVolume {
			pulse = &spec.Volumes[i]
		}
	}
	if pulse == nil || pulse.EmptyDir == nil || pulse.EmptyDir.Medium != corev1.StorageMediumMemory {
		t.Fatalf("expected a Memory emptyDir %q for the Pulse socket, got %+v", kasmvnc.PulseVolume, spec.Volumes)
	}
	mountsPulse := func(m corev1.VolumeMount) bool {
		return m.Name == kasmvnc.PulseVolume && m.MountPath == kasmvncsidecar.PulseDir
	}
	if !slices.ContainsFunc(desktop.VolumeMounts, mountsPulse) || !slices.ContainsFunc(agent.VolumeMounts, mountsPulse) {
		t.Fatalf("both containers must mount the Pulse emptyDir at %s, got desktop %+v, agent %+v", kasmvncsidecar.PulseDir, desktop.VolumeMounts, agent.VolumeMounts)
	}
	var pulseServer []string
	for _, e := range desktop.Env {
		if e.Name == kasmvncsidecar.EnvPulseServer {
			pulseServer = append(pulseServer, e.Value)
		}
	}
	if !slices.Equal(pulseServer, []string{kasmvncsidecar.PulseServer}) {
		t.Fatalf("the desktop must get exactly one PULSE_SERVER pointing at the sidecar, got %v", pulseServer)
	}

	env := envByName(agent.Env)
	if env["HOME"].Value != "/home/kasm-user" {
		t.Fatalf("HOME must be the desktop's home mount, got %+v", env["HOME"])
	}
	pw := env[kasmvncsidecar.EnvPassword]
	if pw.ValueFrom == nil || pw.ValueFrom.SecretKeyRef == nil ||
		pw.ValueFrom.SecretKeyRef.Name != envByName(desktop.Env)[kasmvncsidecar.EnvPassword].ValueFrom.SecretKeyRef.Name {
		t.Fatalf("the sidecar must read the same VNC_PW secret as the desktop, got %+v", pw)
	}
	if env[kasmvncsidecar.EnvMaxUploadBytes].Value != "42" {
		t.Fatalf("expected the configured upload cap, got %+v", env[kasmvncsidecar.EnvMaxUploadBytes])
	}

	if len(agent.Ports) != 1 || agent.Ports[0].Name != kasmvncsidecar.PortName || agent.Ports[0].ContainerPort != kasmvncsidecar.Port {
		t.Fatalf("unexpected sidecar ports %+v", agent.Ports)
	}
	if len(agent.VolumeMounts) != 2 || agent.VolumeMounts[0].Name != "home" ||
		agent.VolumeMounts[0].MountPath != "/home/kasm-user" || agent.VolumeMounts[0].ReadOnly {
		t.Fatalf("the sidecar must mount the home volume read-write at the same path, got %+v", agent.VolumeMounts)
	}
	if agent.ReadinessProbe == nil || agent.ReadinessProbe.TCPSocket == nil || agent.ReadinessProbe.TCPSocket.Port.IntValue() != int(kasmvncsidecar.Port) {
		t.Fatalf("expected a TCP readiness probe on the agent port, got %+v", agent.ReadinessProbe)
	}

	sc := agent.SecurityContext
	if sc == nil || *sc.RunAsUser != 1000 || *sc.RunAsGroup != 1000 || !*sc.RunAsNonRoot ||
		!*sc.ReadOnlyRootFilesystem || *sc.AllowPrivilegeEscalation ||
		sc.Capabilities == nil || len(sc.Capabilities.Drop) != 1 || sc.Capabilities.Drop[0] != "ALL" ||
		sc.SeccompProfile == nil || sc.SeccompProfile.Type != corev1.SeccompProfileTypeRuntimeDefault {
		t.Fatalf("sidecar must run as the kasm uid/gid, hardened; got %+v", sc)
	}

	if !hasServicePort(svc, kasmvncsidecar.PortName) {
		t.Fatalf("expected the %s port on the Service, got %+v", kasmvncsidecar.PortName, svc.Spec.Ports)
	}

	// A namespace ResourceQuota derived from a policy's limits.aggregate
	// renders limits.cpu (placement.go): Kubernetes rejects any container
	// missing a CPU limit once that scope exists, so this is not optional
	// hardening — every non-admin kasmvnc workspace stayed Provisioning
	// without it.
	limits := agent.Resources.Limits
	if limits.Cpu().IsZero() || limits.Cpu().String() != kasmvncsidecar.SidecarCPULimit {
		t.Fatalf("expected a %s cpu limit on the sidecar, got %+v", kasmvncsidecar.SidecarCPULimit, limits)
	}
	if limits.Memory().String() != kasmvncsidecar.SidecarMemoryLimit {
		t.Fatalf("expected a %s memory limit on the sidecar, got %+v", kasmvncsidecar.SidecarMemoryLimit, limits)
	}
}

// Feature off (no image) or not a kasmvnc workload: no sidecar, no port,
// no Pulse volume, no PULSE_SERVER.
func TestKasmVNCSidecarAbsentWhenOffOrNotKasmvnc(t *testing.T) {
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	dep, svc := kasmvncSidecarFixture(t, kasmTemplate(), ws, kasmvnc.SidecarConfig{})
	if len(dep.Spec.Template.Spec.Containers) != 1 || hasServicePort(svc, kasmvncsidecar.PortName) {
		t.Fatalf("no image configured: expected no sidecar and no Service port, got %d containers, %+v",
			len(dep.Spec.Template.Spec.Containers), svc.Spec.Ports)
	}
	desktop := dep.Spec.Template.Spec.Containers[0]
	if slices.ContainsFunc(dep.Spec.Template.Spec.Volumes, func(v corev1.Volume) bool { return v.Name == kasmvnc.PulseVolume }) ||
		slices.ContainsFunc(desktop.VolumeMounts, func(m corev1.VolumeMount) bool { return m.Name == kasmvnc.PulseVolume }) ||
		envByName(desktop.Env)[kasmvncsidecar.EnvPulseServer].Name != "" {
		t.Fatal("without the sidecar there is no Pulse volume and no PULSE_SERVER to stamp")
	}

	dep, svc = kasmvncSidecarFixture(t, linuxTemplate(), workspace(), testKasmVNCSidecar)
	if len(dep.Spec.Template.Spec.Containers) != 1 || hasServicePort(svc, kasmvncsidecar.PortName) {
		t.Fatalf("guacd workload: expected no sidecar and no Service port, got %d containers, %+v",
			len(dep.Spec.Template.Spec.Containers), svc.Spec.Ports)
	}
}

// The credential is whatever VNC_PW the desktop has: a template-set entry
// is copied verbatim; a template with an explicit credentials Secret and
// no VNC_PW env gets no sidecar at all (it could never authenticate).
func TestKasmVNCSidecarFollowsTheDesktopPassword(t *testing.T) {
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"

	tpl := kasmTemplate()
	tpl.Spec.Env = []corev1.EnvVar{{Name: kasmvncsidecar.EnvPassword, Value: "static-pw"}}
	dep, _ := kasmvncSidecarFixture(t, tpl, ws, testKasmVNCSidecar)
	if got := envByName(sidecarOf(t, dep).Env)[kasmvncsidecar.EnvPassword]; got.Value != "static-pw" || got.ValueFrom != nil {
		t.Fatalf("expected the template's VNC_PW entry on the sidecar, got %+v", got)
	}

	tpl = kasmTemplate()
	tpl.Spec.Protocols[0].CredentialsSecretRef = "my-kasm-creds"
	dep, svc := kasmvncSidecarFixture(t, tpl, ws, testKasmVNCSidecar)
	if len(dep.Spec.Template.Spec.Containers) != 1 || hasServicePort(svc, kasmvncsidecar.PortName) {
		t.Fatalf("without a VNC_PW env there is nothing to authenticate with: expected no sidecar, got %d containers, %+v",
			len(dep.Spec.Template.Spec.Containers), svc.Spec.Ports)
	}

	// A legacy valueFrom override never reaches the pod: the password is
	// generated and the sidecar follows it.
	ws.Spec.Overrides = &waasv1alpha1.WorkspaceOverrides{Env: []corev1.EnvVar{{Name: kasmvncsidecar.EnvPassword, ValueFrom: &corev1.EnvVarSource{
		SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "other"}, Key: "k"},
	}}}}
	dep, svc = kasmvncSidecarFixture(t, kasmTemplate(), ws, testKasmVNCSidecar)
	if got := envByName(sidecarOf(t, dep).Env)[kasmvncsidecar.EnvPassword]; got.ValueFrom == nil || got.ValueFrom.SecretKeyRef == nil ||
		got.ValueFrom.SecretKeyRef.Name != "ws-marc" || !hasServicePort(svc, kasmvncsidecar.PortName) {
		t.Fatalf("expected the sidecar on the generated password, got %+v, ports %+v", got, svc.Spec.Ports)
	}
}

// A root desktop does not trip runAsNonRoot: the sidecar runs as the
// desktop's effective uid (the identity rule itself: kasmvnc driver tests).
func TestKasmVNCSidecarIdentity(t *testing.T) {
	ws := workspace()
	ws.Spec.TemplateRef = "kasm-firefox"
	tpl := kasmTemplate()
	tpl.Spec.Workload = &waasv1alpha1.WorkspaceWorkload{SecurityContext: &corev1.SecurityContext{RunAsUser: ptr.To[int64](0)}}
	dep, _ := kasmvncSidecarFixture(t, tpl, ws, testKasmVNCSidecar)
	sc := sidecarOf(t, dep).SecurityContext
	if *sc.RunAsUser != 0 || *sc.RunAsNonRoot {
		t.Fatalf("a root desktop must not make the kubelet refuse the sidecar, got %+v", sc)
	}
}
