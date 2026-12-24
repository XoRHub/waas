package controller

// Placement: workloads may live in a dedicated namespace (template
// placement pattern, frozen into spec.targetNamespace at creation) while
// the Workspace CR stays in the platform namespace. This file owns the
// two ends of that split: bootstrapping the target namespace on the way
// up, and the finalizer-driven teardown on the way down (cross-namespace
// objects cannot be garbage-collected through owner references).

import (
	"context"
	"fmt"
	"maps"
	"path"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/intstr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/metakeys"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/policy"
)

// ensureNamespace creates the target namespace and its bootstrap when the
// workspace is placed outside the platform namespace. The namespace itself
// is create-only: an existing one is never mutated (admins may have tuned
// PSA levels — the operator must not fight them; the template's and the
// platform's podSecurity only shape namespaces created from then on). Its
// operator-labeled quota and network policy are re-synced, see below.
func (r *WorkspaceReconciler) ensureNamespace(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) error {
	name := computeNamespace(ws)
	if name == ws.Namespace {
		return nil
	}
	existing := &corev1.Namespace{}
	err := r.Get(ctx, types.NamespacedName{Name: name}, existing)
	if err == nil {
		// The namespace itself is admin territory once it exists, but the
		// operator's OWN ingress policy is desired-state: the set of
		// admitted namespaces depends on deployment config (platform
		// namespace), and a policy stamped by a misconfigured operator
		// would otherwise lock guacd out of the namespace forever.
		if err := r.ensureCleanupLabel(ctx, tpl, existing); err != nil {
			return err
		}
		if err := r.ensureNamespaceQuota(ctx, ws, name); err != nil {
			return err
		}
		return r.ensureNamespacePolicy(ctx, ws, tpl, name)
	}
	if !apierrors.IsNotFound(err) {
		return fmt.Errorf("fetching namespace %s: %w", name, err)
	}

	var userLabels, userAnnotations map[string]string
	if p := tpl.Spec.Placement; p != nil {
		userLabels, userAnnotations = p.NamespaceLabels, p.NamespaceAnnotations
	}
	platform := map[string]string{
		labelManagedBy: managerName,
		// The cleanup policy is FROZEN here: the janitor reads this label,
		// never the template, so a template deleted before its workspaces
		// cannot silently turn DeleteWhenEmpty into Retain.
		waasv1alpha2.LabelCleanup: string(tpl.Spec.CleanupPolicyOrDefault()),
	}
	// Pod Security levels: template placement.podSecurity > platform
	// default > built-in (policy.EffectivePodSecurity). The built-in is
	// baseline enforced, restricted warned. NOT because the images
	// need baseline — measured 2026-07-25, the catalog images run
	// fine under restricted (see docs/placement.md) — but because
	// the enforce level is the cluster admin's call, not ours: a
	// desktop pod spec carries no container securityContext of its
	// own, deliberately, so that a cluster-wide mutation policy
	// (Kyverno, MutatingAdmissionPolicy, "add if absent") stays the
	// thing that fills it. Pre-filling it here would silently take
	// desktop pods out of that policy's reach. warn=restricted is
	// the canary that lets an admin see what raising enforce would
	// cost. Create-only (see above): relabel and the operator will
	// not fight you.
	maps.Copy(platform, policy.PodSecurityLabels(policy.EffectivePodSecurity(tpl, r.DefaultPodSecurity)))
	// The ownership label only belongs on PERSONAL namespaces — the
	// nominal case under the built-in "waas-{user}" default. Shared ones
	// (admin-chosen literals like "waas-workspaces", {os}/{templateName}
	// patterns) host several owners — labeling them with the first
	// creator would wrongly open them to that user's future overrides.
	if isPersonalNamespace(ws) {
		platform[labelOwner] = ws.Spec.Owner
	}
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:        name,
		Labels:      metakeys.MergeAllowed(userLabels, platform),
		Annotations: metakeys.MergeAllowed(userAnnotations, nil),
	}}
	switch err := r.Create(ctx, ns); {
	case apierrors.IsAlreadyExists(err):
		// Created concurrently, unseen by the cache, so unseen by
		// checkNamespacePodSecurity: retry once the cache has it.
		if explicitEnforce(tpl) {
			return fmt.Errorf("namespace %s created concurrently, retrying its Pod Security check", name)
		}
	case err != nil:
		return fmt.Errorf("creating namespace %s: %w", name, err)
	default:
		r.recordEvent(ws, corev1.EventTypeNormal, "NamespaceCreated",
			fmt.Sprintf("created workload namespace %q (owner %s)", name, ws.Spec.Owner))
	}
	return r.bootstrapNamespace(ctx, ws, tpl, name)
}

// checkNamespacePodSecurity is the read-only counterpart of the
// create-only labels: templates sharing a namespace pattern share its
// namespaces, whose level is the first creator's. When the template sets
// an explicit enforce level (opt-in), an EXISTING target namespace must
// carry exactly that level — looser would silently weaken it, stricter
// would get the pods refused — or the workspace is denied. Explicit
// warn/audit mismatches only raise a Warning event.
func (r *WorkspaceReconciler) checkNamespacePodSecurity(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) (*policy.Denial, error) {
	if !explicitEnforce(tpl) {
		return nil, nil
	}
	name := computeNamespace(ws)
	if name == ws.Namespace {
		return nil, nil
	}
	ns := &corev1.Namespace{}
	if err := r.Get(ctx, client.ObjectKey{Name: name}, ns); err != nil {
		if apierrors.IsNotFound(err) {
			// ensureNamespace creates it with the template's levels.
			return nil, nil
		}
		return nil, fmt.Errorf("fetching namespace %s: %w", name, err)
	}
	levels := *tpl.Spec.Placement.PodSecurity
	for key, want := range policy.PodSecurityLabels(waasv1alpha2.PodSecuritySpec{Warn: levels.Warn, Audit: levels.Audit}) {
		if msg := podSecurityMismatch(ns, tpl, key, want); msg != "" {
			r.recordEvent(ws, corev1.EventTypeWarning, string(ReasonNamespacePodSecurityMismatch), msg+" (not enforced, the workspace proceeds)")
		}
	}
	for key, want := range policy.PodSecurityLabels(waasv1alpha2.PodSecuritySpec{Enforce: levels.Enforce}) {
		if msg := podSecurityMismatch(ns, tpl, key, want); msg != "" {
			// spec.targetNamespace is frozen: a new placement.namespace
			// pattern only helps a recreated workspace.
			return &policy.Denial{
				Reason: ReasonNamespacePodSecurityMismatch,
				Message: fmt.Sprintf("%s; relabel the namespace (%s=%s), or recreate the workspace once the template has its own placement.namespace pattern",
					msg, key, want),
			}, nil
		}
	}
	return nil, nil
}

// explicitEnforce reports whether tpl opts into the namespace Pod
// Security check by setting placement.podSecurity.enforce itself.
func explicitEnforce(tpl *waasv1alpha2.WorkspaceTemplate) bool {
	p := tpl.Spec.Placement
	return p != nil && p.PodSecurity != nil && p.PodSecurity.Enforce != ""
}

// podSecurityMismatch describes how ns differs from the PSA label
// key=want, "" when it does not.
func podSecurityMismatch(ns *corev1.Namespace, tpl *waasv1alpha2.WorkspaceTemplate, key, want string) string {
	got, ok := ns.Labels[key]
	switch {
	case got == want:
		return ""
	case !ok:
		return fmt.Sprintf("namespace %q has no %s label, template %q requires %s", ns.Name, key, tpl.Name, want)
	}
	return fmt.Sprintf("namespace %q has %s=%s, template %q requires %s", ns.Name, path.Base(key), got, tpl.Name, want)
}

// bootstrapNamespace installs the accompanying objects of a fresh
// namespace: the policy-derived ResourceQuota (ensureNamespaceQuota) and a
// default-deny ingress NetworkPolicy that only lets the platform
// namespace in (guacd must reach the desktops; nothing else should).
func (r *WorkspaceReconciler) bootstrapNamespace(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, name string) error {
	if err := r.ensureNamespaceQuota(ctx, ws, name); err != nil {
		return err
	}
	return r.ensureNamespacePolicy(ctx, ws, tpl, name)
}

// ensureCleanupLabel back-fills the frozen cleanup-policy label on
// operator-created namespaces that predate it (migration path: without
// it the janitor would treat them as Retain forever). Only ever fills a
// MISSING label — an existing value is frozen, whatever the template
// says today — and never touches namespaces the operator does not own.
func (r *WorkspaceReconciler) ensureCleanupLabel(ctx context.Context, tpl *waasv1alpha2.WorkspaceTemplate, ns *corev1.Namespace) error {
	if ns.Labels[labelManagedBy] != managerName || ns.Labels[waasv1alpha2.LabelCleanup] != "" {
		return nil
	}
	ns.Labels[waasv1alpha2.LabelCleanup] = string(tpl.Spec.CleanupPolicyOrDefault())
	if err := r.Update(ctx, ns); err != nil {
		return fmt.Errorf("stamping cleanup policy on namespace %s: %w", ns.Name, err)
	}
	return nil
}

// netpolName is the operator-owned default network policy of a placed
// namespace. The name is a slight misnomer since the policy grew an
// egress side, but it MUST stay "waas-default-ingress": the operator only
// manages the object carrying this name, and renaming it would orphan the
// policy in every already-deployed cluster.
const netpolName = "waas-default-ingress"

// ensureNamespacePolicy creates or heals the default network policy of a
// placed namespace: default-deny ingress where only the CR namespace and
// the platform namespace (guacd/wwt) may reach the desktops, on the ports
// their Services expose only (namespaceIngressPorts), plus — when
// DesktopEgress.Enabled — a default-deny egress (see desktop_egress.go:
// DNS + configurable internet/extra allowances, IMDS and internal ranges
// blocked by default). Unlike the rest of the bootstrap
// this is synced on EVERY reconcile — the create-only path never
// revisited a policy written by an operator that did not know its
// platform namespace, leaving guacd rejected until someone deleted the
// namespace by hand. A policy that lost the managed-by label is an admin
// takeover and is left alone.
func (r *WorkspaceReconciler) ensureNamespacePolicy(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, name string) error {
	// Peers: the CR namespace AND the platform namespace where guacd/wwt
	// actually run (they may differ — chart release ns vs workspaces ns).
	peers := []networkingv1.NetworkPolicyPeer{{
		NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{
			"kubernetes.io/metadata.name": ws.Namespace,
		}},
	}}
	if r.PlatformNamespace != "" && r.PlatformNamespace != ws.Namespace {
		peers = append(peers, networkingv1.NetworkPolicyPeer{
			NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{
				"kubernetes.io/metadata.name": r.PlatformNamespace,
			}},
		})
	}
	ports, err := r.namespaceIngressPorts(ctx, ws, tpl, name)
	if err != nil {
		return err
	}
	desired := networkingv1.NetworkPolicySpec{
		PodSelector: metav1.LabelSelector{},
		PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeIngress},
	}
	// A rule without ports admits every port: no ports, no rule.
	if len(ports) > 0 {
		desired.Ingress = []networkingv1.NetworkPolicyIngressRule{{From: peers, Ports: ports}}
	}
	// The egress side is toggleable (CNIs that do not enforce egress, or
	// operators managing their own); the ingress default-deny never is.
	// Since this syncs on every reconcile, flipping the toggle converges
	// existing namespaces either way on the next pass.
	if r.DesktopEgress.Enabled {
		desired.PolicyTypes = append(desired.PolicyTypes, networkingv1.PolicyTypeEgress)
		desired.Egress = desktopEgressRules(r.DesktopEgress)
	}

	existing := &networkingv1.NetworkPolicy{}
	err = r.Get(ctx, types.NamespacedName{Namespace: name, Name: netpolName}, existing)
	if apierrors.IsNotFound(err) {
		netpol := &networkingv1.NetworkPolicy{
			ObjectMeta: metav1.ObjectMeta{Name: netpolName, Namespace: name, Labels: workspaceOwnerLabels(ws)},
			Spec:       desired,
		}
		if err := r.Create(ctx, netpol); err != nil && !apierrors.IsAlreadyExists(err) {
			return fmt.Errorf("creating networkpolicy in %s: %w", name, err)
		}
		return nil
	}
	if err != nil {
		return fmt.Errorf("fetching networkpolicy in %s: %w", name, err)
	}
	if existing.Labels[labelManagedBy] != managerName {
		return nil
	}
	if equality.Semantic.DeepEqual(existing.Spec, desired) {
		return nil
	}
	existing.Spec = desired
	if err := r.Update(ctx, existing); err != nil {
		return fmt.Errorf("healing networkpolicy in %s: %w", name, err)
	}
	admitted := make([]string, 0, len(peers))
	for _, p := range peers {
		admitted = append(admitted, p.NamespaceSelector.MatchLabels["kubernetes.io/metadata.name"])
	}
	r.recordEvent(ws, corev1.EventTypeNormal, "NamespacePolicyHealed",
		fmt.Sprintf("synced default network policy of namespace %q (admitted: %s)", name, strings.Join(admitted, ", ")))
	return nil
}

// namespaceIngressPorts are the TCP ports the admitted namespaces may
// reach in a placed namespace: what this workspace's Service exposes
// (desired, its Service is reconciled after the namespace) and, the policy
// being per namespace, what the Services of the other workspaces living
// there expose. Sorted and deduplicated: every workspace of the namespace
// computes the same list, so they never rewrite each other's policy.
func (r *WorkspaceReconciler) namespaceIngressPorts(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, namespace string) ([]networkingv1.NetworkPolicyPort, error) {
	svcPorts := desiredServicePorts(ws, tpl, r.enabledDrivers(tpl))
	services := &corev1.ServiceList{}
	if err := r.List(ctx, services, client.InNamespace(namespace), client.MatchingLabels{labelManagedBy: managerName}); err != nil {
		return nil, fmt.Errorf("listing services of %s: %w", namespace, err)
	}
	for _, svc := range services.Items {
		if svc.Name != computeName(ws) {
			svcPorts = append(svcPorts, svc.Spec.Ports...)
		}
	}
	numbers := make([]int32, 0, len(svcPorts))
	for _, p := range svcPorts {
		// The policy applies to the pod port; a Service without a numeric
		// target port forwards to its own port number.
		if n := p.TargetPort.IntVal; n != 0 {
			numbers = append(numbers, n)
		} else {
			numbers = append(numbers, p.Port)
		}
	}
	slices.Sort(numbers)
	numbers = slices.Compact(numbers)
	tcp := corev1.ProtocolTCP
	ports := make([]networkingv1.NetworkPolicyPort, len(numbers))
	for i, n := range numbers {
		port := intstr.FromInt32(n)
		ports[i] = networkingv1.NetworkPolicyPort{Protocol: &tcp, Port: &port}
	}
	return ports, nil
}

// ensureNamespaceQuota keeps the personal namespace's ResourceQuota in step
// with the owner's resolved policy aggregate caps (defense in depth — the
// admission webhook stays the primary enforcement). Synced on EVERY
// reconcile, like the network policy: a policy edit re-enqueues the fleet.
// The quota derives from the OWNER's caps: meaningful in a per-user
// namespace, wrong in a shared one (it would cap the whole group at one
// user's budget), so shared namespaces are never touched. A quota that lost
// the managed-by label is an admin takeover and is left alone.
// Only the OLDEST live workspace of the owner writes: the frozen groups
// differ per workspace, so each would resolve another policy and the quota
// would flap between them.
func (r *WorkspaceReconciler) ensureNamespaceQuota(ctx context.Context, ws *waasv1alpha2.Workspace, name string) error {
	if !isPersonalNamespace(ws) {
		return nil
	}
	siblings := &waasv1alpha2.WorkspaceList{}
	if err := r.List(ctx, siblings, client.InNamespace(ws.Namespace)); err != nil {
		return nil
	}
	for _, other := range siblings.Items {
		if other.Name == ws.Name || other.Spec.Owner != ws.Spec.Owner || !other.DeletionTimestamp.IsZero() || computeNamespace(&other) != name {
			continue
		}
		if c := other.CreationTimestamp.Compare(ws.CreationTimestamp.Time); c < 0 || (c == 0 && other.Name < ws.Name) {
			return nil
		}
	}
	hard, known := r.namespaceQuota(ctx, ws)
	if !known {
		return nil
	}
	existing := &corev1.ResourceQuota{}
	err := r.Get(ctx, types.NamespacedName{Namespace: name, Name: "waas-quota"}, existing)
	if apierrors.IsNotFound(err) {
		if len(hard) == 0 {
			return nil
		}
		quota := &corev1.ResourceQuota{
			ObjectMeta: metav1.ObjectMeta{Name: "waas-quota", Namespace: name, Labels: workspaceOwnerLabels(ws)},
			Spec:       corev1.ResourceQuotaSpec{Hard: hard},
		}
		if err := r.Create(ctx, quota); err != nil && !apierrors.IsAlreadyExists(err) {
			return fmt.Errorf("creating resourcequota in %s: %w", name, err)
		}
		return nil
	}
	if err != nil {
		return fmt.Errorf("fetching resourcequota in %s: %w", name, err)
	}
	if existing.Labels[labelManagedBy] != managerName {
		return nil
	}
	if len(hard) == 0 {
		// Preconditions: never delete a quota an admin just swapped or relabeled.
		err := r.Delete(ctx, existing, client.Preconditions{UID: &existing.UID, ResourceVersion: &existing.ResourceVersion})
		if apierrors.IsNotFound(err) || apierrors.IsConflict(err) {
			return nil // changed under us: the next reconcile re-evaluates
		}
		if err != nil {
			return fmt.Errorf("removing resourcequota in %s: %w", name, err)
		}
		r.recordEvent(ws, corev1.EventTypeNormal, "NamespaceQuotaRemoved",
			fmt.Sprintf("removed quota of namespace %q: the policy no longer sets aggregate caps", name))
		return nil
	}
	if equality.Semantic.DeepEqual(existing.Spec.Hard, hard) {
		return nil
	}
	// Lowering below usage is applied anyway: Kubernetes keeps the running
	// pods and refuses new ones until usage drops. Warn once, at update time.
	var set, below []string
	for res, limit := range hard {
		set = append(set, res.String()+"="+limit.String())
		if used, ok := existing.Status.Used[res]; ok && used.Cmp(limit) > 0 {
			below = append(below, fmt.Sprintf("%s %s is below current usage %s", res, limit.String(), used.String()))
		}
	}
	slices.Sort(set)
	slices.Sort(below)
	existing.Spec.Hard = hard
	if err := r.Update(ctx, existing); err != nil {
		return fmt.Errorf("syncing resourcequota in %s: %w", name, err)
	}
	r.recordEvent(ws, corev1.EventTypeNormal, "NamespaceQuotaSynced",
		fmt.Sprintf("synced quota of namespace %q with the owner's policy: %s", name, strings.Join(set, ", ")))
	if len(below) > 0 {
		r.recordEvent(ws, corev1.EventTypeWarning, "NamespaceQuotaBelowUsage",
			strings.Join(below, "; ")+"; running workloads are kept, new ones are refused until usage drops")
	}
	return nil
}

// namespaceQuota derives the ResourceQuota hard limits from the owner's
// resolved policy aggregate caps (per-user namespaces make the two speak the
// same unit). known=false means the policy could not be established (List
// error or denial): the caller must change nothing. known=true with no
// limits means the owner has no aggregate caps (no quota wanted).
func (r *WorkspaceReconciler) namespaceQuota(ctx context.Context, ws *waasv1alpha2.Workspace) (hard corev1.ResourceList, known bool) {
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := r.List(ctx, policies, client.InNamespace(ws.Namespace)); err != nil {
		return nil, false
	}
	pol, _, denial := policy.Resolve(policies.Items, policy.IdentityOf(ws))
	if denial != nil {
		return nil, false
	}
	if pol.Spec.Limits.Aggregate == nil {
		return nil, true
	}
	agg := pol.Spec.Limits.Aggregate
	hard = corev1.ResourceList{}
	if agg.CPU != nil {
		hard["requests.cpu"] = *agg.CPU
		hard["limits.cpu"] = *agg.CPU
	}
	if agg.Memory != nil {
		hard["requests.memory"] = *agg.Memory
		hard["limits.memory"] = *agg.Memory
	}
	if agg.Storage != nil {
		hard["requests.storage"] = *agg.Storage
	}
	return hard, true
}

// workspaceOwnerLabels are the labels for namespace-scoped bootstrap
// objects: ownership without the per-workspace label (the namespace may
// host several workspaces of the same owner).
func workspaceOwnerLabels(ws *waasv1alpha2.Workspace) map[string]string {
	return map[string]string{
		labelManagedBy: managerName,
		labelOwner:     ws.Spec.Owner,
	}
}

// isPersonalNamespace reports whether the workspace's target namespace
// is dedicated to its owner: it matches the identity-derived personal
// namespace (frozen username annotation) or a suffixed variant of it —
// the nominal case, since the built-in "waas-{user}" default resolves
// exactly there. Anything else — an admin-chosen shared literal
// ("waas-workspaces"), {os}/{templateName} patterns — is shared.
// naming.PersonalNamespace is the shared resolution: computing the name
// here would drift from what the api-server actually froze into the spec
// for long usernames, and this workspace's namespace would silently lose
// its ownership label and its quota.
func isPersonalNamespace(ws *waasv1alpha2.Workspace) bool {
	username := ws.Annotations[waasv1alpha2.AnnotationUsername]
	if username == "" {
		return false
	}
	return naming.IsPersonalNamespaceOf(username, ws.Spec.Owner, computeNamespace(ws))
}

// teardownPlacement deletes the cross-namespace compute and service of a
// deleted workspace (the finalizer path). The type list derives from the
// single managed-types inventory; the home PVC is skipped on purpose —
// finalizeHomeVolume applied the user's retention choice before this
// runs. The namespace itself is NOT handled here: content deletion is
// asynchronous (pvc-protection, pod grace periods), so reclaiming empty
// DeleteWhenEmpty namespaces belongs to the namespace janitor, which the
// deletion events re-trigger once the objects are actually gone.
func (r *WorkspaceReconciler) teardownPlacement(ctx context.Context, ws *waasv1alpha2.Workspace) error {
	if computeNamespace(ws) == ws.Namespace {
		return nil
	}
	key := computeKey(ws)
	for _, gvk := range waasv1alpha2.WorkspaceContentGVKs() {
		if gvk.Kind == "PersistentVolumeClaim" {
			continue
		}
		obj := &unstructured.Unstructured{}
		obj.SetGroupVersionKind(gvk)
		obj.SetNamespace(key.Namespace)
		obj.SetName(key.Name)
		// A VM delete on a cluster without KubeVirt is a no-op, not an
		// error — and deliberately NOT gated on the startup detection: an
		// operator restarted during a KubeVirt outage must not leak VMs.
		if err := r.Delete(ctx, obj); err != nil && !apierrors.IsNotFound(err) &&
			!meta.IsNoMatchError(err) && !runtime.IsNotRegisteredError(err) {
			return fmt.Errorf("deleting %s %s: %w", gvk.Kind, key.Name, err)
		}
	}
	return nil
}
