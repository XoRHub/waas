package controller

// Characterization ("golden") tests: they freeze what the operator
// produces today for each protocol shape — pod template (byte-exact via
// its fingerprint), kasmvnc ConfigMap, credential Secrets, Service and the
// KubeVirt VirtualMachine — so the protocol-driver refactor (docs/adr/
// 0005, lot 1) can prove it changes nothing. A deliberate change shows up
// as a reviewed update of testdata/golden (UPDATE_GOLDEN=1 go test ...).

import (
	"context"
	"encoding/json"
	"path/filepath"
	"regexp"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/kubevirt"
	"github.com/xorhub/waas/operator/pkg/golden"
	"github.com/xorhub/waas/shared/waasagent"
)

// goldenObjects is one fixture's produced state. PodTemplate is the exact
// json.Marshal podTemplateFingerprint hashes (indented: compacting it gives
// the hashed bytes back); the Deployment carries everything else.
type goldenObjects struct {
	PodTemplateHash string                     `json:"podTemplateHash,omitempty"`
	KasmConfigHash  string                     `json:"kasmConfigHash,omitempty"`
	PodTemplate     json.RawMessage            `json:"podTemplate,omitempty"`
	Deployment      *unstructured.Unstructured `json:"deployment,omitempty"`
	Services        []corev1.Service           `json:"services"`
	ConfigMaps      []corev1.ConfigMap         `json:"configMaps"`
	Secrets         []corev1.Secret            `json:"secrets"`
	VirtualMachine  *unstructured.Unstructured `json:"virtualMachine,omitempty"`
}

// generatedPassword is the shape both credential mechanisms generate
// (16 random bytes, hex): asserted, then redacted so goldens stay stable.
var generatedPassword = regexp.MustCompile(`^[0-9a-f]{32}$`)

const redactedPassword = "REDACTED (generated, 32 hex chars)"

// goldenPolicy decides every kasmvnc knob away from its fail-closed
// default: copy out denied but paste allowed and capped, printing (download) on,
// a watermark with the owner's username.
func goldenPolicy() *waasv1alpha2.WorkspacePolicy {
	return &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: "default"},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			Clipboard:    &waasv1alpha2.ClipboardPolicy{CopyFromWorkspace: ptr.To(false), MaxPasteBytes: ptr.To[int64](4096)},
			FileTransfer: &waasv1alpha2.FileTransferPolicy{Download: true},
			Watermark:    "{user} %H:%M",
		},
	}
}

func selkiesTemplate() *waasv1alpha2.WorkspaceTemplate {
	tpl := linuxTemplate()
	tpl.Name = "selkies-webtop"
	tpl.Spec.Image = "lscr.io/linuxserver/webtop:ubuntu-xfce"
	tpl.Spec.HomeVolume = nil
	tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "selkies", Port: 3000, Default: true}}
	return tpl
}

type goldenFixture struct {
	name   string
	tpl    func() *waasv1alpha2.WorkspaceTemplate
	ws     func(*waasv1alpha2.Workspace)
	policy bool
	agent  bool
}

func goldenFixtures() []goldenFixture {
	withKasm := func(mut func(*waasv1alpha2.WorkspaceTemplate)) func() *waasv1alpha2.WorkspaceTemplate {
		return func() *waasv1alpha2.WorkspaceTemplate { tpl := kasmTemplate(); mut(tpl); return tpl }
	}
	noop := func(*waasv1alpha2.WorkspaceTemplate) {}
	windows := func(protocols ...waasv1alpha2.WorkspaceProtocol) func() *waasv1alpha2.WorkspaceTemplate {
		return func() *waasv1alpha2.WorkspaceTemplate {
			tpl := linuxTemplate()
			tpl.Name = "windows"
			tpl.Spec.OS = waasv1alpha2.OSWindows
			tpl.Spec.Image = "quay.io/containerdisks/windows:11"
			tpl.Spec.Protocols = protocols
			return tpl
		}
	}
	vnc := linuxTemplate
	rdp := waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389, Default: true}
	placed := func(ws *waasv1alpha2.Workspace) {
		p := placedWorkspace()
		ws.Annotations, ws.Spec.TargetNamespace, ws.Spec.WorkloadName = p.Annotations, p.Spec.TargetNamespace, p.Spec.WorkloadName
	}
	// The template's own containers: an init container seeding a volume a
	// sidecar and the desktop share.
	containers := func(tpl *waasv1alpha2.WorkspaceTemplate) {
		limits := corev1.ResourceRequirements{Limits: corev1.ResourceList{
			corev1.ResourceCPU: resource.MustParse("100m"), corev1.ResourceMemory: resource.MustParse("64Mi"),
		}}
		shared := []corev1.VolumeMount{{Name: "shared", MountPath: "/shared"}}
		tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
			Volumes:      []corev1.Volume{{Name: "shared", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}}},
			VolumeMounts: shared,
			InitContainers: []corev1.Container{{
				Name: "seed", Image: "busybox:1.37", Command: []string{"sh", "-c", "echo ready > /shared/seed"},
				Resources: limits, VolumeMounts: shared,
			}},
			Sidecars: []corev1.Container{{
				Name: "proxy", Image: "ghcr.io/example/proxy:1", Ports: []corev1.ContainerPort{{Name: "proxy", ContainerPort: 3128}},
				Resources:    limits,
				VolumeMounts: append([]corev1.VolumeMount{{Name: "home", MountPath: "/home/waas_user", ReadOnly: true}}, shared...),
			}},
		}
	}
	return []goldenFixture{
		{name: "waas-agent-on", tpl: withKasm(noop), agent: true},
		{name: "waas-agent-on-policy", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			// Admin config next to the policy: its unmanaged keys survive
			// the merge, the policy stamps the managed ones.
			tpl.Spec.Protocols[0].Config = "desktop:\n  resolution:\n    width: 1280\n    height: 720\n" +
				"data_loss_prevention:\n  watermark:\n    text:\n      font_size: 24\n"
		}), policy: true, agent: true},
		{name: "waas-agent-off", tpl: withKasm(noop)},
		{name: "waas-agent-off-policy", tpl: withKasm(noop), policy: true},
		{name: "kasmvnc-explicit-vnc-pw", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			tpl.Spec.Env = []corev1.EnvVar{{Name: waasagent.EnvPassword, Value: "static-pw"}}
		}), agent: true},
		{name: "kasmvnc-credentials-secret-ref", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			tpl.Spec.Protocols[0].CredentialsSecretRef = "my-kasm-creds"
		}), agent: true},
		{name: "kasmvnc-security-context", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
				PodSecurityContext: &corev1.PodSecurityContext{RunAsUser: ptr.To[int64](2000), RunAsGroup: ptr.To[int64](3000), FSGroup: ptr.To[int64](3000)},
			}
		}), ws: func(ws *waasv1alpha2.Workspace) {
			// The workspace's container override wins the uid; the gid
			// still comes from the template's pod context.
			ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{SecurityContext: &corev1.SecurityContext{RunAsUser: ptr.To[int64](1234)}}
		}, agent: true},
		{name: "kasmvnc-workspace-pod-security-context", tpl: withKasm(noop), ws: func(ws *waasv1alpha2.Workspace) {
			// The workspace's pod context replaces the template's, and the
			// sidecar identity follows it.
			ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{
				PodSecurityContext: &corev1.PodSecurityContext{RunAsUser: ptr.To[int64](4000), RunAsGroup: ptr.To[int64](5000)},
			}
		}, agent: true},
		{name: "kasmvnc-admin-dev-shm", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			// An admin /dev/shm mount suppresses the platform kasmvnc-shm volume.
			tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
				Volumes:      []corev1.Volume{{Name: "big-shm", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{Medium: corev1.StorageMediumMemory}}}},
				VolumeMounts: []corev1.VolumeMount{{Name: "big-shm", MountPath: "/dev/shm/"}},
			}
		}), agent: true},
		{name: "kasmvnc-image-profile", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			// No security context anywhere: the profile's uid/gid replace
			// only the sidecar's 1000/1000 fallback, the desktop and the
			// pod get no runAsUser/runAsGroup.
			tpl.Spec.ImageProfile = &waasv1alpha2.ImageProfile{User: "kasm-admin", UID: ptr.To[int64](1500), GID: ptr.To[int64](1600)}
		}), agent: true},
		{name: "kasmvnc-default-home", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			tpl.Spec.HomeVolume = nil
		}), agent: true},
		// Placed: resolver Secret in the CR namespace (owned), everything
		// else in the target namespace (no cross-namespace owner refs).
		{name: "kasmvnc-placed", tpl: withKasm(noop), ws: placed, agent: true},
		{name: "vnc", tpl: vnc, agent: true},
		// Policy must not leak into vnc pods (no printer env, no config
		// hash). No rdp+policy fixture: ensureVirtualMachine reads neither
		// the policy nor the catalog.
		{name: "vnc-policy", tpl: vnc, policy: true, agent: true},
		{name: "vnc-placed", tpl: vnc, ws: placed, agent: true},
		// The agent block declared on vnc: the files-only sidecar, its
		// VNC_PW read from the desktop's generated password, and the port.
		{name: "vnc-agent", tpl: func() *waasv1alpha2.WorkspaceTemplate {
			tpl := vnc()
			tpl.Spec.Protocols[0].Agent = &waasv1alpha2.ProtocolAgent{}
			return tpl
		}, agent: true},
		{name: "vnc-audio", tpl: func() *waasv1alpha2.WorkspaceTemplate {
			tpl := linuxTemplate()
			tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{
				{Name: "vnc", Port: 5901, Default: true, ExposeAudioPort: true, Params: map[string]string{"enable-audio": "true"}},
			}
			return tpl
		}},
		{name: "vnc-workload-passthrough", tpl: func() *waasv1alpha2.WorkspaceTemplate {
			// workloadMeta and the env/volume merges: template workload
			// first, workspace overrides on top, platform labels last.
			tpl := vnc()
			tpl.Spec.Env = []corev1.EnvVar{{Name: "LANG", Value: "en_US.UTF-8"}, {Name: "TZ", Value: "UTC"}}
			tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
				Labels:       map[string]string{"team": "a"},
				Annotations:  map[string]string{"example.com/note": "tpl"},
				NodeSelector: map[string]string{"pool": "desktops"},
				Volumes:      []corev1.Volume{{Name: "scratch", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}}},
				VolumeMounts: []corev1.VolumeMount{{Name: "scratch", MountPath: "/scratch"}},
			}
			tpl.Spec.Resources = corev1.ResourceRequirements{Limits: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("2Gi")}}
			return tpl
		}, ws: func(ws *waasv1alpha2.Workspace) {
			ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{
				Env:         []corev1.EnvVar{{Name: "TZ", Value: "Europe/Paris"}, {Name: "EXTRA", Value: "1"}},
				Labels:      map[string]string{"team": "b"},
				Annotations: map[string]string{"example.com/ws": "yes"},
			}
		}},
		{name: "vnc-workload-sidecars", tpl: func() *waasv1alpha2.WorkspaceTemplate {
			tpl := vnc()
			containers(tpl)
			return tpl
		}},
		// Pins the container order: desktop, waas-agent, then the
		// template's sidecars.
		{name: "kasmvnc-workload-sidecars", tpl: withKasm(containers), agent: true},
		{name: "grandfathered-kasmvnc-vnc", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			tpl.Spec.Protocols = append(tpl.Spec.Protocols, waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901})
		}), agent: true},
		// The creator's protocol choice moves the probes to the vnc port.
		{name: "grandfathered-kasmvnc-vnc-protocol-override", tpl: withKasm(func(tpl *waasv1alpha2.WorkspaceTemplate) {
			tpl.Spec.Protocols = append(tpl.Spec.Protocols, waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901})
		}), ws: func(ws *waasv1alpha2.Workspace) {
			ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Protocol: "vnc"}
		}, agent: true},
		// selkies: the generated PASSWORD, /dev/shm and the fail-closed
		// policy env; no sidecar although the image is configured, the
		// home at the registry's /config.
		{name: "selkies", tpl: selkiesTemplate, agent: true},
		// goldenPolicy: paste only, download (hence printing), no audio.
		{name: "selkies-policy", tpl: selkiesTemplate, policy: true, agent: true},
		{name: "rdp-windows", tpl: windows(rdp)},
		{name: "rdp-windows-resources", tpl: func() *waasv1alpha2.WorkspaceTemplate {
			tpl := windows(rdp)()
			tpl.Spec.Resources = corev1.ResourceRequirements{Requests: corev1.ResourceList{
				corev1.ResourceCPU: resource.MustParse("4"), corev1.ResourceMemory: resource.MustParse("8Gi"),
			}}
			return tpl
		}},
	}
}

func TestGoldenProducedObjects(t *testing.T) {
	for _, fx := range goldenFixtures() {
		t.Run(fx.name, func(t *testing.T) {
			tpl := fx.tpl()
			ws := workspace()
			ws.Spec.TemplateRef = tpl.Name
			ws.Annotations = map[string]string{waasv1alpha2.AnnotationUsername: "marc"}
			if fx.ws != nil {
				fx.ws(ws)
			}
			objs := []client.Object{tpl, ws}
			if fx.policy {
				// A policy turns image governance on: the image needs its
				// (enabled) catalog entry to be provisioned at all.
				img := catalogEntry(true)
				img.Spec.Image = tpl.Spec.Image
				img.Spec.Protocols = nil
				for _, p := range tpl.Spec.Protocols {
					img.Spec.Protocols = append(img.Spec.Protocols, waasv1alpha2.Protocol(p.Name))
				}
				objs = append(objs, goldenPolicy(), img)
			}
			r, c := newFixture(t, objs...)
			r.KubeVirtAvailable = true
			if fx.agent {
				r.Agent = testAgent
			}
			reconcile(t, r, ws)

			got := collectGolden(t, r, c, ws, tpl)
			raw, err := json.MarshalIndent(got, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			golden.Assert(t, filepath.Join("testdata", "golden", fx.name+".json"), append(raw, '\n'))
		})
	}
}

// collectGolden reads back what the reconcile produced in the CR namespace
// and, for a placed workspace, the compute namespace (each object keeps
// its namespace), and rebuilds the pod template with the reconciler's own
// builder, for its exact serialization.
func collectGolden(t *testing.T, r *WorkspaceReconciler, c client.Client, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) goldenObjects {
	t.Helper()
	ctx := context.Background()
	out := goldenObjects{Services: []corev1.Service{}, ConfigMaps: []corev1.ConfigMap{}, Secrets: []corev1.Secret{}}

	namespaces := []string{ws.Namespace}
	if computeNamespace(ws) != ws.Namespace {
		namespaces = append(namespaces, computeNamespace(ws))
	}
	for _, ns := range namespaces {
		svcs := &corev1.ServiceList{}
		cms := &corev1.ConfigMapList{}
		secrets := &corev1.SecretList{}
		for _, l := range []client.ObjectList{svcs, cms, secrets} {
			if err := c.List(ctx, l, client.InNamespace(ns)); err != nil {
				t.Fatal(err)
			}
		}
		out.Services = append(out.Services, svcs.Items...)
		out.ConfigMaps = append(out.ConfigMaps, cms.Items...)
		out.Secrets = append(out.Secrets, secrets.Items...)
	}
	for i := range out.Services {
		out.Services[i].ResourceVersion = ""
	}
	for i := range out.ConfigMaps {
		out.ConfigMaps[i].ResourceVersion = ""
	}
	passwords := map[string]bool{}
	for i := range out.Secrets {
		s := &out.Secrets[i]
		s.ResourceVersion = ""
		pw := secretPassword(s)
		if !generatedPassword.MatchString(pw) {
			t.Fatalf("secret %s: expected a generated password (32 hex chars), got %q", s.Name, pw)
		}
		passwords[pw] = true
		s.StringData["password"] = redactedPassword
	}
	if len(passwords) > 1 {
		t.Fatal("the resolver and pod copies must hold the same generated password")
	}

	if tpl.Spec.OS == waasv1alpha2.OSWindows {
		vm := &unstructured.Unstructured{}
		vm.SetGroupVersionKind(kubevirt.VirtualMachineGVK)
		if err := c.Get(ctx, computeKey(ws), vm); err != nil {
			t.Fatalf("expected the VirtualMachine: %v", err)
		}
		vm.SetResourceVersion("")
		out.VirtualMachine = vm
		return out
	}

	built := r.buildPodTemplate(ctx, ws, tpl, homePVCName(ws))
	raw, err := json.Marshal(built)
	if err != nil {
		t.Fatal(err)
	}
	out.PodTemplate = raw
	out.PodTemplateHash = built.Annotations[annotationPodTemplateHash]
	out.KasmConfigHash = built.Annotations[annotationKasmConfigHash]

	dep := &appsv1.Deployment{}
	if err := c.Get(ctx, computeKey(ws), dep); err != nil {
		t.Fatalf("expected the Deployment: %v", err)
	}
	if dep.Spec.Template.Annotations[annotationPodTemplateHash] != out.PodTemplateHash {
		t.Fatalf("the rebuilt pod template (%s) is not the one the reconcile created (%s)",
			out.PodTemplateHash, dep.Spec.Template.Annotations[annotationPodTemplateHash])
	}
	dep.ResourceVersion = ""
	obj, err := runtime.DefaultUnstructuredConverter.ToUnstructured(dep)
	if err != nil {
		t.Fatal(err)
	}
	unstructured.RemoveNestedField(obj, "spec", "template") // pinned byte-exact in PodTemplate
	out.Deployment = &unstructured.Unstructured{Object: obj}
	return out
}
