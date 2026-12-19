package controller

import (
	"bytes"
	"context"
	"crypto"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"net"
	"os"
	"slices"
	"strconv"

	corev1 "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	apiequality "k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/operator/pkg/selkies"
)

const (
	selkiesOwner          = "waas.xorhub.io/selkies-namespace-owner"
	selkiesBoundPod       = "waas.xorhub.io/selkies-bound-pod"
	selkiesIdentitySuffix = "-selkies-id"
)

type SelkiesAlpha struct {
	Enabled           bool
	ClipboardEnabled  bool
	DisplayMode       selkies.DisplayMode
	Release, CASecret string
	Resources         corev1.ResourceRequirements
}

func SelkiesAlphaFromEnv() (SelkiesAlpha, error) {
	config := SelkiesAlpha{Release: os.Getenv("WAAS_SELKIES_RELEASE")}
	raw := os.Getenv("WAAS_SELKIES_ALPHA_ENABLED")
	if raw == "" {
		return config, nil
	}
	on, err := strconv.ParseBool(raw)
	if err != nil {
		return config, fmt.Errorf("invalid Selkies alpha flag")
	}
	if !on {
		return config, nil
	}
	config.Enabled = true
	config.DisplayMode, err = selkies.ParseDisplayMode(os.Getenv("WAAS_SELKIES_DISPLAY_MODE"))
	if err != nil {
		return SelkiesAlpha{}, err
	}

	if raw := os.Getenv("WAAS_SELKIES_POLICY_CLIPBOARD_ENABLED"); raw != "" {
		config.ClipboardEnabled, err = strconv.ParseBool(raw)
		if err != nil {
			return SelkiesAlpha{}, fmt.Errorf("invalid Selkies clipboard flag")
		}
	}
	config.CASecret = os.Getenv("WAAS_SELKIES_CA_SECRET")
	if config.Release == "" || config.CASecret == "" {
		return SelkiesAlpha{}, fmt.Errorf("a release name and a CA Secret are required for Selkies")
	}
	config.Resources.Requests = corev1.ResourceList{}
	config.Resources.Limits = corev1.ResourceList{}
	for name, pair := range map[corev1.ResourceName][2]string{
		corev1.ResourceCPU:    {"WAAS_SELKIES_CPU_REQUEST", "WAAS_SELKIES_CPU_LIMIT"},
		corev1.ResourceMemory: {"WAAS_SELKIES_MEMORY_REQUEST", "WAAS_SELKIES_MEMORY_LIMIT"},
	} {
		request, e1 := resource.ParseQuantity(os.Getenv(pair[0]))
		limit, e2 := resource.ParseQuantity(os.Getenv(pair[1]))
		if e1 != nil || e2 != nil || request.Sign() <= 0 || request.Cmp(limit) > 0 {
			return SelkiesAlpha{}, fmt.Errorf("explicit valid Selkies requests and limits are required")
		}
		config.Resources.Requests[name], config.Resources.Limits[name] = request, limit
	}
	return config, nil
}

func wantsSelkies(tpl *waas.WorkspaceTemplate) bool {
	return tpl.Spec.ProtocolNamed(selkies.Protocol) != nil
}

func (r *WorkspaceReconciler) selkiesReader() client.Reader {
	if r.APIReader != nil {
		return r.APIReader
	}
	return r.Client
}

func (r *WorkspaceReconciler) validateSelkies(ctx context.Context, ws *waas.Workspace, tpl *waas.WorkspaceTemplate) error {
	if !r.Selkies.Enabled || r.PlatformNamespace == "" || !r.DesktopEgress.Enabled {
		return fmt.Errorf("the Selkies alpha is disabled or lacks managed egress")
	}
	if ws.UID == "" || computeNamespace(ws) == ws.Namespace || computeNamespace(ws) == r.PlatformNamespace ||
		tpl.Spec.WorkloadKindOrDefault() != waas.WorkloadPod || len(computeName(ws))+len(selkiesIdentitySuffix) > 63 {
		return fmt.Errorf("the Selkies profile needs a single Pod in a dedicated workload namespace")
	}
	catalog := &waas.WorkspaceImageList{}
	if err := r.selkiesReader().List(ctx, catalog, client.InNamespace(ws.Namespace)); err != nil {
		return err
	}
	return selkies.ValidateProfile(tpl, policy.FindImage(catalog.Items, tpl.Spec.Image))
}

// ensureSelkiesBoundary never applies the broad namespace policy. It requires
// sole operator ownership of the namespace, refuses additive policies, and
// retains the existing egress policy when installing restricted ingress.
func (r *WorkspaceReconciler) ensureSelkiesBoundary(ctx context.Context, ws *waas.Workspace, tpl *waas.WorkspaceTemplate) error {
	return r.ensureIsolatedDesktopBoundary(ctx, ws, tpl, true)
}

func (r *WorkspaceReconciler) ensureIsolatedDesktopBoundary(ctx context.Context, ws *waas.Workspace, tpl *waas.WorkspaceTemplate, streamer bool) error {
	name := computeNamespace(ws)
	ns := &corev1.Namespace{}
	key := types.NamespacedName{Name: name}
	err := r.selkiesReader().Get(ctx, key, ns)
	if apierrors.IsNotFound(err) {
		ns = &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: name, Labels: map[string]string{
			labelManagedBy: managerName, labelOwner: ws.Spec.Owner, selkiesOwner: string(ws.UID),
			waas.LabelCleanup:                    string(tpl.Spec.CleanupPolicyOrDefault()),
			"pod-security.kubernetes.io/enforce": "restricted",
		}}}
		if err := r.Create(ctx, ns); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if ns.Labels[labelManagedBy] != managerName || ns.Labels[selkiesOwner] != string(ws.UID) ||
		ns.Labels["pod-security.kubernetes.io/enforce"] != "restricted" {
		return fmt.Errorf("the Selkies operator requires a dedicated, managed namespace")
	}
	if quota := r.namespaceQuota(ctx, ws); quota != nil {
		q := &corev1.ResourceQuota{ObjectMeta: metav1.ObjectMeta{Name: "waas-quota", Namespace: name, Labels: workspaceOwnerLabels(ws)},
			Spec: corev1.ResourceQuotaSpec{Hard: quota}}
		if err := r.Create(ctx, q); err != nil && !apierrors.IsAlreadyExists(err) {
			return err
		}
	}
	list := &netv1.NetworkPolicyList{}
	if err := r.selkiesReader().List(ctx, list, client.InNamespace(name)); err != nil {
		return err
	}
	spec, err := selkies.IngressSpec(workspaceLabels(ws), r.PlatformNamespace, r.Selkies.Release, tpl.Spec.AudioPortExposed())
	if err != nil {
		return err
	}
	// The namespace is dedicated. Select all pods so stray pods don't gain
	// unrestricted egress; the only allowed ingress ports remain explicit.
	spec.PodSelector = metav1.LabelSelector{}
	if !streamer {
		spec.Ingress = spec.Ingress[1:]
	} else if selkies.Only(tpl) {
		spec.Ingress = spec.Ingress[:1]
	}
	spec.PolicyTypes = append(spec.PolicyTypes, netv1.PolicyTypeEgress)
	spec.Egress = desktopEgressRules(r.DesktopEgress)
	binding, err := r.dockerRunner(ctx, ws)
	if err != nil {
		return err
	}
	if binding != nil {
		spec.Egress = append(spec.Egress, binding.egress())
	}
	for i := range list.Items {
		p := &list.Items[i]
		if p.Name != netpolName || p.Labels[selkiesOwner] != string(ws.UID) {
			return fmt.Errorf("additive NetworkPolicy prevents proving Selkies isolation")
		}
	}
	if len(list.Items) == 1 {
		p := &list.Items[0]
		if !apiequality.Semantic.DeepEqual(p.Spec, spec) {
			p.Spec = spec
			return r.Update(ctx, p)
		}
		return nil
	}
	return r.Create(ctx, &netv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{
		Name: netpolName, Namespace: name, Labels: map[string]string{labelManagedBy: managerName, selkiesOwner: string(ws.UID)},
	}, Spec: spec})
}

func (r *WorkspaceReconciler) selkiesIdentity(ctx context.Context, ws *waas.Workspace, existing *corev1.Pod) (string, error) {
	name := computeName(ws) + selkiesIdentitySuffix
	key := types.NamespacedName{Name: name, Namespace: computeNamespace(ws)}
	s := &corev1.Secret{}
	err := r.selkiesReader().Get(ctx, key, s)
	if err != nil && !apierrors.IsNotFound(err) {
		return "", err
	}
	if err == nil {
		if s.Labels[selkiesOwner] != string(ws.UID) || !ptr.Deref(s.Immutable, false) {
			return "", fmt.Errorf("the Selkies credential name is occupied by an unowned or mutable Secret")
		}
		if existing != nil || s.Annotations[selkiesBoundPod] == "" {
			return name, nil
		}
		// Old Pod is confirmed gone by a live API read before this call.
		if err := r.Delete(ctx, s, client.Preconditions{UID: &s.UID}); err != nil {
			return "", err
		}
	}
	if existing != nil {
		return "", fmt.Errorf("running Selkies Pod has lost its identity; reload the workspace")
	}
	caSecret := &corev1.Secret{}
	if err := r.selkiesReader().Get(ctx, types.NamespacedName{Namespace: r.PlatformNamespace, Name: r.Selkies.CASecret}, caSecret); err != nil {
		return "", err
	}
	certBlock, _ := pem.Decode(caSecret.Data["tls.crt"])
	keyBlock, _ := pem.Decode(caSecret.Data["tls.key"])
	if certBlock == nil || keyBlock == nil {
		return "", fmt.Errorf("invalid Selkies signing Secret")
	}
	ca, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		return "", fmt.Errorf("invalid Selkies CA certificate")
	}
	raw, err := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	if err != nil {
		return "", fmt.Errorf("the Selkies CA key must be PKCS#8")
	}
	signer, ok := raw.(crypto.Signer)
	if !ok {
		return "", fmt.Errorf("the Selkies CA key cannot sign")
	}
	der, err := x509.MarshalPKIXPublicKey(signer.Public())
	if err != nil || !bytes.Equal(der, ca.RawSubjectPublicKeyInfo) {
		return "", fmt.Errorf("the Selkies CA certificate does not match signer")
	}
	s, err = selkies.NewCredentials(key.Namespace, name, computeName(ws)+"."+key.Namespace+".svc.cluster.local", ca, signer, r.now())
	if err != nil {
		return "", err
	}
	s.Labels[selkiesOwner] = string(ws.UID)
	return name, r.Create(ctx, s)
}

func (r *WorkspaceReconciler) bindSelkiesPod(ctx context.Context, ws *waas.Workspace, p *corev1.Pod, secret string) error {
	if p.UID == "" {
		return fmt.Errorf("the Selkies Pod UID has not been assigned")
	}
	s := &corev1.Secret{}
	if err := r.selkiesReader().Get(ctx, types.NamespacedName{Namespace: p.Namespace, Name: secret}, s); err != nil {
		return err
	}
	if s.Labels[selkiesOwner] != string(ws.UID) {
		return fmt.Errorf("unowned Selkies identity")
	}
	if b := s.Annotations[selkiesBoundPod]; b != "" {
		if b != string(p.UID) {
			return fmt.Errorf("the Selkies identity has already been used by a different pod")
		}
		return r.selkiesResolverSecret(ctx, ws, s, p.UID)
	}
	s.Annotations = map[string]string{selkiesBoundPod: string(p.UID)}
	if err := r.Update(ctx, s); err != nil {
		return err
	}
	return r.selkiesResolverSecret(ctx, ws, s, p.UID)
}

func (r *WorkspaceReconciler) selkiesObservation(ctx context.Context, ws *waas.Workspace) *waas.SelkiesEndpointStatus {
	p := &corev1.Pod{}
	if r.selkiesReader().Get(ctx, computeKey(ws), p) != nil || !p.DeletionTimestamp.IsZero() ||
		p.Labels[selkies.ManagedLabel] != "true" || p.Labels[selkiesOwner] != string(ws.UID) ||
		net.ParseIP(p.Status.PodIP) == nil || !podReady(p) {
		return nil
	}
	key := types.NamespacedName{Namespace: p.Namespace, Name: computeName(ws) + selkiesIdentitySuffix}
	s := &corev1.Secret{}
	if r.selkiesReader().Get(ctx, key, s) != nil || s.Labels[selkiesOwner] != string(ws.UID) ||
		s.Annotations[selkiesBoundPod] != string(p.UID) {
		return nil
	}
	containerID := ""
	for _, c := range p.Status.ContainerStatuses {
		if c.Name == selkies.Protocol && c.Ready {
			containerID = c.ContainerID
		}
	}
	if containerID == "" {
		return nil
	}
	bridgeKey := types.NamespacedName{Namespace: ws.Namespace, Name: selkiesResolverSecretName(ws)}
	resolver := &corev1.Secret{}
	if r.selkiesReader().Get(ctx, bridgeKey, resolver) != nil || resolver.Labels[selkiesOwner] != string(ws.UID) ||
		resolver.Annotations[selkiesBoundPod] != string(p.UID) {
		return nil
	}
	return &waas.SelkiesEndpointStatus{PodUID: string(p.UID), PodIP: p.Status.PodIP, ContainerID: containerID, IdentitySecret: bridgeKey.Name}
}

// The API server already has scoped Secret get in the Workspace CR
// namespace. Do not give it cluster-wide Secret reads. This copy carries
// an exact public leaf and the control token, never the TLS private key.
func selkiesResolverSecretName(ws *waas.Workspace) string { return ws.Name + "-selkies-resolver" }

func (r *WorkspaceReconciler) selkiesResolverSecret(ctx context.Context, ws *waas.Workspace, source *corev1.Secret, podUID types.UID) error {
	key := types.NamespacedName{Namespace: ws.Namespace, Name: selkiesResolverSecretName(ws)}
	data := map[string][]byte{"master-token": source.Data["master-token"], "tls.crt": source.Data["tls.crt"]}
	if len(data["master-token"]) != 43 || len(data["tls.crt"]) == 0 {
		return fmt.Errorf("incomplete Selkies resolver identity")
	}
	obj := &corev1.Secret{}
	if err := r.selkiesReader().Get(ctx, key, obj); err == nil {
		if obj.Labels[selkiesOwner] != string(ws.UID) {
			return fmt.Errorf("the Selkies resolver Secret is unowned")
		}
		if obj.Annotations[selkiesBoundPod] == string(podUID) && apiequality.Semantic.DeepEqual(obj.Data, data) {
			return nil
		}
		obj.Data = data
		if obj.Annotations[selkiesBoundPod] != string(podUID) {
			obj.Annotations = map[string]string{selkiesBoundPod: string(podUID), selkiesPublishedProcess: ""}
		}
		return r.Update(ctx, obj)
	} else if !apierrors.IsNotFound(err) {
		return err
	}
	obj = &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: key.Name, Namespace: key.Namespace,
		Labels: map[string]string{selkiesOwner: string(ws.UID)}, Annotations: map[string]string{selkiesBoundPod: string(podUID), selkiesPublishedProcess: ""}},
		Type: corev1.SecretTypeOpaque, Data: data}
	if err := r.setOwnerIfLocal(ws, obj); err != nil {
		return err
	}
	return r.Create(ctx, obj)
}

// splitSelkiesResources preserves the admitted Pod budget. The portal sends
// equal requests and limits for user sizing; that budget leaves no room
// for a lower streamer request to make the desktop request exceed its limit.
func splitSelkiesResources(total, streamer corev1.ResourceRequirements) (corev1.ResourceRequirements, corev1.ResourceRequirements, error) {
	desktop := total.DeepCopy()
	sidecar := streamer.DeepCopy()
	for _, name := range []corev1.ResourceName{corev1.ResourceCPU, corev1.ResourceMemory} {
		request, limit := desktop.Requests[name], desktop.Limits[name]
		sidecarRequest, sidecarLimit := sidecar.Requests[name], sidecar.Limits[name]
		if request.Sign() <= 0 || request.Cmp(limit) > 0 || sidecarRequest.Sign() <= 0 || sidecarRequest.Cmp(sidecarLimit) > 0 {
			return corev1.ResourceRequirements{}, corev1.ResourceRequirements{}, fmt.Errorf("invalid %s requests and limits for the desktop or Selkies", name)
		}
		limit.Sub(sidecarLimit)
		// Transfer only the request needed to keep the desktop under its
		// limit. The pod total, the streamer limit and admission stay unchanged.
		minSidecarRequest := request.DeepCopy()
		minSidecarRequest.Sub(limit)
		if sidecarRequest.Cmp(minSidecarRequest) < 0 {
			sidecarRequest = minSidecarRequest
		}
		request.Sub(sidecarRequest)
		if request.Sign() <= 0 || limit.Sign() <= 0 || request.Cmp(limit) > 0 {
			return corev1.ResourceRequirements{}, corev1.ResourceRequirements{}, fmt.Errorf("workspace CPU and memory budgets must cover both the desktop and Selkies")
		}
		desktop.Requests[name], desktop.Limits[name] = request, limit
		sidecar.Requests[name] = sidecarRequest
	}
	return *desktop, *sidecar, nil
}

func (r *WorkspaceReconciler) attachManagedSelkies(ctx context.Context, template *corev1.PodTemplateSpec, ws *waas.Workspace, identity string, tpl *waas.WorkspaceTemplate) error {
	only, nested, plasma := selkies.Only(tpl), selkies.NestedWayland(tpl), selkies.PlasmaDesktop(tpl)
	if err := selkies.ValidateTemplateConfig(tpl); err != nil {
		return err
	}
	cfg, err := selkies.ParseTemplateConfig(tpl.Spec.SelkiesConfig)
	if err != nil {
		return err
	}
	if cfg.DisplayMode != "" && !cfg.DisplayMode.Within(r.Selkies.DisplayMode) {
		return fmt.Errorf("selkiesConfig display_mode exceeds the operator display policy")
	}
	if nested && !plasma && !r.Selkies.DisplayMode.AutoResize() {
		return fmt.Errorf("nested Wayland requires the operator display policy set to auto")
	}
	d := &template.Spec.Containers[0]
	budget, streamer, err := splitSelkiesResources(d.Resources, r.Selkies.Resources)
	if err != nil {
		return err
	}
	d.Resources = budget
	attach := selkies.AttachStreamer
	if only {
		attach = selkies.AttachOnlyStreamer
	}
	if nested {
		attach = selkies.AttachNestedWayland
	}
	if plasma {
		mode := selkies.DisplayFixed
		if r.Selkies.DisplayMode.MultiScreen() {
			mode = selkies.DisplayDual
		}
		if cfg.DisplayMode != "" {
			mode = cfg.DisplayMode
		}
		attach = func(pod *corev1.PodSpec, image, credentials string, resources corev1.ResourceRequirements) error {
			return selkies.AttachNestedPlasma(pod, image, credentials, resources, mode)
		}
	}
	if err := attach(&template.Spec, template.Spec.Containers[0].Image, identity, streamer); err != nil {
		return err
	}
	for i := range template.Spec.Containers {
		if template.Spec.Containers[i].Name == selkies.Protocol {
			template.Spec.Containers[i].Args = append(template.Spec.Containers[i].Args, cfg.Args...)
		}
	}
	if r.Selkies.ClipboardEnabled && !only {
		list := &waas.WorkspacePolicyList{}
		if err := r.selkiesReader().List(ctx, list, client.InNamespace(ws.Namespace)); err != nil {
			return err
		}
		pol, _, denied := policy.Resolve(list.Items, policy.IdentityOf(ws))
		if denied != nil {
			pol = nil
		}
		mode := selkies.ClipboardForPolicy(true, pol)
		for i := range template.Spec.Containers {
			c := &template.Spec.Containers[i]
			if c.Name == selkies.Protocol {
				c.Env = append(c.Env, corev1.EnvVar{Name: selkies.ClipboardEnv, Value: string(mode)})
			}
		}
	}
	if r.Selkies.DisplayMode.AutoResize() && !only {
		for i := range template.Spec.Containers {
			c := &template.Spec.Containers[i]
			if c.Name == selkies.Protocol {
				c.Env = append(c.Env, corev1.EnvVar{Name: selkies.DisplayEnv, Value: string(r.Selkies.DisplayMode)})
			}
		}
	}
	binding, err := r.dockerRunner(ctx, ws)
	if err != nil {
		return err
	}
	if binding != nil {
		if err := binding.mount(template); err != nil {
			return err
		}
	}
	template.Labels[selkies.ManagedLabel] = "true"
	if nested {
		template.Labels[selkies.NestedWaylandAnnotation] = "true"
	}
	if plasma {
		template.Labels[selkies.PlasmaDesktopAnnotation] = "true"
	}
	if only {
		template.Labels[selkies.OnlyLabel] = "true"
	}
	template.Labels[selkiesOwner] = string(ws.UID)
	delete(template.Annotations, annotationPodTemplateHash)
	template.Annotations[annotationPodTemplateHash] = podTemplateFingerprint(*template)
	return nil
}

// disableSelkies removes the streamer port allowance from the policy we own,
// keeps its egress rules, and advertises only the existing VNC fallback.
func (r *WorkspaceReconciler) disableSelkies(ctx context.Context, ws *waas.Workspace, tpl *waas.WorkspaceTemplate) error {
	if computeNamespace(ws) == ws.Namespace {
		return r.setUnready(ctx, ws, waas.PhaseFailed, "SelkiesDisabled", "Selkies alpha is disabled")
	}
	key := types.NamespacedName{Namespace: computeNamespace(ws), Name: netpolName}
	policy := &netv1.NetworkPolicy{}
	err := r.selkiesReader().Get(ctx, key, policy)
	if err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	if err != nil || policy.Labels[selkiesOwner] != string(ws.UID) {
		return r.setUnready(ctx, ws, waas.PhaseFailed, "SelkiesDisabled", "Selkies alpha is disabled")
	}
	ingress := slices.DeleteFunc(slices.Clone(policy.Spec.Ingress), func(rule netv1.NetworkPolicyIngressRule) bool {
		return len(rule.Ports) == 1 && rule.Ports[0].Port != nil && rule.Ports[0].Port.IntVal == selkies.Port
	})
	if len(ingress) != len(policy.Spec.Ingress) {
		policy.Spec.Ingress = ingress
		if err := r.Update(ctx, policy); err != nil {
			return err
		}
	}
	p := &corev1.Pod{}
	err = r.selkiesReader().Get(ctx, computeKey(ws), p)
	if err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	down := effectiveSchedule(ws, tpl).Resolve(r.now(), ws.Spec.Paused, manualStateAt(ws)).Down
	if down {
		if err == nil && p.Labels[selkiesOwner] == string(ws.UID) && p.DeletionTimestamp.IsZero() {
			if err := r.Delete(ctx, p, client.Preconditions{UID: &p.UID}); client.IgnoreNotFound(err) != nil {
				return err
			}
		}
		return r.setUnready(ctx, ws, waas.PhasePaused, "SelkiesDisabled", "workspace is paused; Selkies alpha is disabled")
	}
	if selkies.Only(tpl) || err != nil || p.Labels[selkiesOwner] != string(ws.UID) || !p.DeletionTimestamp.IsZero() || !podReady(p) {
		return r.setUnready(ctx, ws, waas.PhaseFailed, "SelkiesDisabled", "Selkies alpha is disabled")
	}
	return r.patchStatus(ctx, ws, func(st *waas.WorkspaceStatus) {
		st.Selkies = nil
		st.Phase = waas.PhaseRunning
		st.Address = computeName(ws) + "." + computeNamespace(ws) + ".svc.cluster.local"
		st.Port, st.Protocol = selkies.VNCPort, string(waas.ProtocolVNC)
		st.Protocols = []waas.WorkspaceProtocolStatus{{Name: st.Protocol, Port: st.Port, Default: true}}
		setCondition(st, metav1.ConditionTrue, "VNCFallback", "Selkies alpha is disabled; VNC remains available")
	})
}

const selkiesPublishedProcess = "waas.xorhub.io/selkies-published-process"

// Anchor the process on the resolver Secret so temporary unready status,
// operator restarts and kubelet restart-counter resets do not erase it.
// A fresh Pod may restart during initialization without ever issuing a grant.
func (r *WorkspaceReconciler) observeSelkiesProcess(ctx context.Context, ws *waas.Workspace, p *corev1.Pod) (bool, error) {
	if p.UID == "" || !podReady(p) {
		return false, nil
	}
	for _, c := range p.Status.ContainerStatuses {
		if c.Name != selkies.Protocol || !c.Ready || c.ContainerID == "" {
			continue
		}
		key := types.NamespacedName{Namespace: ws.Namespace, Name: selkiesResolverSecretName(ws)}
		resolver := &corev1.Secret{}
		if err := r.selkiesReader().Get(ctx, key, resolver); err != nil {
			return false, err
		}
		if resolver.Labels[selkiesOwner] != string(ws.UID) || resolver.Annotations[selkiesBoundPod] != string(p.UID) {
			return false, fmt.Errorf("the Selkies process marker has no matching resolver identity")
		}
		previous, known := resolver.Annotations[selkiesPublishedProcess]
		if known && previous != "" {
			return previous != c.ContainerID, nil
		}
		if !known {
			// A pre-upgrade Pod may already have granted a controller.
			// Treat any evidence of restart as ambiguous, once per legacy Pod.
			last := ws.Status.Selkies
			if c.RestartCount > 0 || (last != nil && last.PodUID == string(p.UID) &&
				last.ContainerID != "" && last.ContainerID != c.ContainerID) {
				return true, nil
			}
		}
		resolver.Annotations[selkiesPublishedProcess] = c.ContainerID
		return false, r.Update(ctx, resolver)
	}
	return false, nil
}
