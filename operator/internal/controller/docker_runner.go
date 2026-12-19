package controller

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net/netip"
	"path"
	"regexp"
	"slices"
	"strings"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/pkg/policy"
	corev1 "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

const (
	runnerSecret        = "waas-docker-runner"
	runnerMount         = "/run/waas-docker-runner"
	runnerIPAnnotation  = "waas.xorhub.io/docker-runner-ip"
	runnerUIDAnnotation = "waas.xorhub.io/docker-runner-secret-uid"
	runnerTerminalEnv   = "WAAS_DOCKER_RUNNER_HOST"
)

type dockerRunner struct {
	ip  netip.Addr
	uid types.UID
}

// Only a cluster administrator or trusted provisioner can create this
// immutable binding in the operator-owned namespace. No portal request or
// workload environment variable can grant the egress exception.
func (r *WorkspaceReconciler) dockerRunner(ctx context.Context, ws *waas.Workspace) (*dockerRunner, error) {
	if ws.UID == "" || computeNamespace(ws) == ws.Namespace || !r.DesktopEgress.Enabled {
		return nil, nil
	}
	var secret corev1.Secret
	err := r.selkiesReader().Get(ctx, types.NamespacedName{Name: runnerSecret, Namespace: computeNamespace(ws)}, &secret)
	if apierrors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	binding := validatedDockerRunner(ws, &secret, r.DesktopEgress)
	return binding, nil
}

func validatedDockerRunner(ws *waas.Workspace, secret *corev1.Secret, cfg DesktopEgressConfig) *dockerRunner {
	if !cfg.Enabled || secret.Name != runnerSecret || ws.UID == "" || secret.UID == "" || secret.Namespace != computeNamespace(ws) ||
		secret.Labels[selkiesOwner] != string(ws.UID) || !ptr.Deref(secret.Immutable, false) {
		return nil
	}
	ip, err := netip.ParseAddr(secret.Annotations[runnerIPAnnotation])
	if err != nil || !ip.Is4() || !ip.IsPrivate() || baseEgressCoversRunner(cfg, ip) {
		return nil
	}
	chain, err := tls.X509KeyPair(secret.Data["cert.pem"], secret.Data["key.pem"])
	if err != nil {
		return nil
	}
	roots, intermediates := x509.NewCertPool(), x509.NewCertPool()
	if !roots.AppendCertsFromPEM(secret.Data["ca.pem"]) {
		return nil
	}
	for i, der := range chain.Certificate {
		crt, err := x509.ParseCertificate(der)
		if err != nil {
			return nil
		}
		if i > 0 {
			intermediates.AddCert(crt)
		}
	}
	leaf, err := x509.ParseCertificate(chain.Certificate[0])
	if err != nil {
		return nil
	}
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, Intermediates: intermediates, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}); err != nil {
		return nil
	}
	return &dockerRunner{ip: ip, uid: secret.UID}
}

func baseEgressCoversRunner(cfg DesktopEgressConfig, ip netip.Addr) bool {
	contains := func(cidrs []string) bool {
		for _, cidr := range cidrs {
			p, err := netip.ParsePrefix(cidr)
			if err == nil && p.Contains(ip) {
				return true
			}
		}
		return false
	}
	return contains(cfg.ExtraAllowedCIDRs) || (cfg.AllowInternet && !contains(cfg.BlockedCIDRs))
}

func (b *dockerRunner) egress() netv1.NetworkPolicyEgressRule {
	return netv1.NetworkPolicyEgressRule{
		To:    []netv1.NetworkPolicyPeer{{IPBlock: &netv1.IPBlock{CIDR: netip.PrefixFrom(b.ip, 32).String()}}},
		Ports: []netv1.NetworkPolicyPort{{Protocol: ptr.To(corev1.ProtocolTCP), Port: ptr.To(intstr.FromInt32(2376))}},
	}
}

func (b *dockerRunner) mount(t *corev1.PodTemplateSpec) error {
	d := &t.Spec.Containers[0]
	for _, v := range t.Spec.Volumes {
		if v.Name == runnerSecret {
			return fmt.Errorf("reserved Docker runner volume is occupied")
		}
	}
	for _, m := range d.VolumeMounts {
		p := path.Clean(m.MountPath)
		if p == "/" || p == runnerMount || strings.HasPrefix(p, runnerMount+"/") || strings.HasPrefix(runnerMount, p+"/") {
			return fmt.Errorf("reserved Docker runner mount is occupied")
		}
	}
	for _, e := range d.Env {
		if e.Name == runnerTerminalEnv || e.Name == "WAAS_DOCKER_RUNNER_PORT" {
			return fmt.Errorf("reserved Docker runner environment is occupied")
		}
	}
	t.Spec.Volumes = append(t.Spec.Volumes, corev1.Volume{Name: runnerSecret, VolumeSource: corev1.VolumeSource{
		Secret: &corev1.SecretVolumeSource{SecretName: runnerSecret, DefaultMode: ptr.To(int32(0o440)), Items: []corev1.KeyToPath{
			{Key: "ca.pem", Path: "ca.pem"}, {Key: "cert.pem", Path: "cert.pem"}, {Key: "key.pem", Path: "key.pem"},
		}},
	}})
	d.VolumeMounts = append(d.VolumeMounts, corev1.VolumeMount{Name: runnerSecret, MountPath: runnerMount, ReadOnly: true})
	d.Env = append(d.Env, corev1.EnvVar{Name: runnerTerminalEnv, Value: b.ip.String()})
	if t.Annotations == nil {
		t.Annotations = map[string]string{}
	}
	t.Annotations[runnerUIDAnnotation] = string(b.uid)
	return nil
}

const dockerTerminalProfile = "waas.xorhub.io/docker-terminal"

var dockerTerminalDigest = regexp.MustCompile(`^[^@\s]+@sha256:[a-f0-9]{64}$`)

func wantsDockerTerminal(tpl *waas.WorkspaceTemplate) bool {
	return tpl.Annotations[dockerTerminalProfile] == "dedicated"
}

// A CLI-only VNC workspace can be used without the experimental Selkies
// streamer, but must have the same dedicated namespace and protected egress.
func (r *WorkspaceReconciler) validateDockerTerminal(ctx context.Context, ws *waas.Workspace, tpl *waas.WorkspaceTemplate) error {
	ps := tpl.Spec.EffectiveProtocols()
	if tpl.Spec.OS != waas.OSLinux || tpl.Spec.WorkloadKindOrDefault() != waas.WorkloadPod || len(ps) != 1 ||
		ps[0].Name != "vnc" || ps[0].Port != 5901 || tpl.Spec.KasmVNCConfig != "" ||
		!r.DesktopEgress.Enabled || r.PlatformNamespace == "" || r.Selkies.Release == "" ||
		ws.UID == "" || computeNamespace(ws) == ws.Namespace || computeNamespace(ws) == r.PlatformNamespace ||
		!dockerTerminalDigest.MatchString(tpl.Spec.Image) {
		return fmt.Errorf("the Docker terminal requires an exact Linux VNC image, one Pod, and a dedicated namespace with managed egress")
	}
	catalog := &waas.WorkspaceImageList{}
	if err := r.selkiesReader().List(ctx, catalog, client.InNamespace(ws.Namespace)); err != nil {
		return err
	}
	img := policy.FindImage(catalog.Items, tpl.Spec.Image)
	if img == nil || img.Spec.Registry != "" || !img.Spec.Enabled || img.Spec.Image != tpl.Spec.Image ||
		!slices.Contains(img.Spec.Protocols, waas.ProtocolVNC) {
		return fmt.Errorf("the Docker terminal requires exact catalog approval for VNC")
	}
	return nil
}

func (r *WorkspaceReconciler) attachDockerTerminal(ctx context.Context, t *corev1.PodTemplateSpec, ws *waas.Workspace) error {
	if len(t.Spec.Containers) != 1 || t.Spec.HostNetwork || t.Spec.HostPID || t.Spec.HostIPC ||
		ptr.Deref(t.Spec.ShareProcessNamespace, false) || ptr.Deref(t.Spec.AutomountServiceAccountToken, true) ||
		t.Spec.SecurityContext == nil || ptr.Deref(t.Spec.SecurityContext.FSGroup, int64(-1)) != 1000 {
		return fmt.Errorf("the Docker terminal requires a single isolated desktop without an API token")
	}
	d := &t.Spec.Containers[0]
	sc := d.SecurityContext
	if sc == nil || ptr.Deref(sc.RunAsUser, int64(-1)) != 1000 || !ptr.Deref(sc.ReadOnlyRootFilesystem, false) ||
		ptr.Deref(sc.AllowPrivilegeEscalation, true) || ptr.Deref(sc.Privileged, false) || sc.Capabilities == nil ||
		len(sc.Capabilities.Add) != 0 || !slices.Contains(sc.Capabilities.Drop, corev1.Capability("ALL")) {
		return fmt.Errorf("the Docker terminal requires a restricted UID-1000 desktop")
	}
	for _, v := range t.Spec.Volumes {
		if v.HostPath != nil || v.CSI != nil {
			return fmt.Errorf("the Docker terminal cannot use hostPath or inline CSI")
		}
		if v.Projected != nil {
			for _, s := range v.Projected.Sources {
				if s.ServiceAccountToken != nil {
					return fmt.Errorf("the Docker terminal cannot mount API tokens")
				}
			}
		}
	}
	b, err := r.dockerRunner(ctx, ws)
	if err != nil {
		return err
	}
	if b != nil {
		if err := b.mount(t); err != nil {
			return err
		}
	}
	t.Labels[selkiesOwner] = string(ws.UID)
	delete(t.Annotations, annotationPodTemplateHash)
	t.Annotations[annotationPodTemplateHash] = podTemplateFingerprint(*t)
	return nil
}
