package controller

import (
	"context"
	"fmt"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/policy"
)

// Governance in the reconciler is the second line of defense behind the
// admission webhook. It exists for three reasons:
//   - TOCTOU: two creates racing through admission can each pass the
//     quota check; only one may get compute.
//   - Deferral: GitOps applies a Workspace before its template; admission
//     admitted it with a warning and the real decision happens here.
//   - Drift: an image disabled after admission must stop yielding compute
//     for NEW pods (existing pods are never torn down by policy — that is
//     the grandfathering rule).
//
// It re-checks ONLY when compute is about to be created, or started for
// a workspace that was down (paused or stopped, by its schedule or its
// user). Never against running workspaces.

// evaluateGovernance runs the same decision the webhook runs, from the
// identity persisted on the CR. catalog is the reconcile's one read of
// the namespace's catalog. placed: the placement was judged when the
// workspace was admitted and is immutable since, it is not judged again
// under a namespace pattern that changed in between.
func (r *WorkspaceReconciler) evaluateGovernance(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, catalog []waasv1alpha2.WorkspaceImage, placed bool) (*waasv1alpha2.WorkspacePolicy, *policy.Denial) {
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := r.List(ctx, policies, client.InNamespace(ws.Namespace)); err != nil {
		return nil, &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("listing policies: %v", err)}
	}

	id := policy.IdentityOf(ws)
	// No governance objects at all: the platform predates this feature or
	// runs without it — do not strand every workspace. Template groups are
	// independent of both, so they are still enforced (deferred templates).
	if len(policies.Items) == 0 && len(catalog) == 0 {
		return nil, policy.TemplateAllowed(tpl, id)
	}

	pol, _, denial := policy.Resolve(policies.Items, id)
	if denial != nil {
		return nil, denial
	}

	img := policy.FindImage(catalog, tpl.Spec.Image)
	if img == nil {
		return pol, &policy.Denial{
			Reason:  policy.ReasonImageNotInCatalog,
			Message: fmt.Sprintf("image %q is not in the catalog", tpl.Spec.Image),
		}
	}
	if d := policy.ImageAllowed(img, pol, id); d != nil {
		return pol, d
	}
	if d := policy.TemplateAllowed(tpl, id); d != nil {
		return pol, d
	}
	if d := policy.CheckTagDiscipline(img, tpl.Spec.Image); d != nil {
		return pol, d
	}
	if d := policy.CheckProtocol(tpl, img); d != nil {
		return pol, d
	}
	// Deferred-template case: the webhook admitted the workspace before
	// its template existed, so overrides were never vetted against it.
	judged := ws
	if placed {
		judged = ws.DeepCopy()
		judged.Spec.TargetNamespace = ""
	}
	if d := policy.CheckOverrides(judged, tpl, pol, id, r.DefaultNamespacePattern); d != nil {
		return pol, d
	}

	// Same usage computation as the webhook: of two admission-raced
	// workspaces the first to reconcile wins and the second is denied here.
	var reader client.Reader = r
	if r.APIReader != nil {
		reader = r.APIReader
	}
	inv, err := policy.ListInventory(ctx, reader, ws.Namespace, ws.Spec.Owner)
	if err != nil {
		return pol, &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("computing usage: %v", err)}
	}
	load, known := inv.LoadOf(ws, tpl, img)
	// Judged as started: this runs only when compute is about to be
	// granted, also to a paused workspace that starts.
	load.Paused = false
	others := inv.OwnerLoads(ws.Spec.Owner, ws, tpl, catalog)
	if d := policy.CheckLimits(load, known, img, pol, others); d != nil {
		return pol, d
	}
	return pol, nil
}

// admitCompute decides whether a workspace that has no compute yet may
// get some; an admission under a policy is announced. A paused workspace
// skips governance, which judges it when it starts, but not the Pod
// Security check: it still gets its 0-replica workload, grandfathered at
// resume. catalogErr is what the read of catalog failed on.
func (r *WorkspaceReconciler) admitCompute(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, catalog []waasv1alpha2.WorkspaceImage, catalogErr error) (*policy.Denial, error) {
	var pol *waasv1alpha2.WorkspacePolicy
	if !ws.Spec.Paused {
		// Without the catalog nothing says the image is allowed.
		if catalogErr != nil {
			return &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("listing catalog: %v", catalogErr)}, nil
		}
		var denial *policy.Denial
		if pol, denial = r.evaluateGovernance(ctx, ws, tpl, catalog, false); denial != nil {
			return denial, nil
		}
	}
	// The existing target namespace must enforce the template's explicit
	// Pod Security level (shared namespaces keep their first creator's).
	if denial, err := r.checkNamespacePodSecurity(ctx, ws, tpl); denial != nil || err != nil {
		return denial, err
	}
	if pol != nil {
		r.recordEvent(ws, corev1.EventTypeNormal, "PolicyApplied",
			fmt.Sprintf("workspace admitted under policy %q for owner %s", pol.Name, ws.Spec.Owner))
	}
	return nil, nil
}

// enforceLifetime applies lifecycle.maxLifetime: expired workspaces are
// deleted — home volume included, that is the announced contract of a
// TTL — and live ones get a requeue hint at their expiry instant.
// Workspaces with no resolvable policy or no maxLifetime never expire.
func (r *WorkspaceReconciler) enforceLifetime(ctx context.Context, ws *waasv1alpha2.Workspace) (deleted bool, requeueAfter time.Duration, err error) {
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := r.List(ctx, policies, client.InNamespace(ws.Namespace)); err != nil {
		return false, 0, fmt.Errorf("listing policies: %w", err)
	}
	pol, _, denial := policy.Resolve(policies.Items, policy.IdentityOf(ws))
	if denial != nil || pol.Spec.Lifecycle == nil || pol.Spec.Lifecycle.MaxLifetime == nil {
		return false, 0, nil
	}
	ttl := pol.Spec.Lifecycle.MaxLifetime.Duration
	if ttl <= 0 {
		return false, 0, nil
	}

	expiry := ws.CreationTimestamp.Add(ttl)
	if remaining := time.Until(expiry); remaining > 0 {
		return false, remaining, nil
	}

	r.recordEvent(ws, corev1.EventTypeWarning, "MaxLifetimeReached",
		fmt.Sprintf("workspace exceeded the %s max lifetime of policy %q and is being deleted (home volume included)", ttl, pol.Name))

	// The home PVC deliberately has no owner reference; a TTL delete is
	// the one case where user state goes regardless of the retention
	// choice — reclaiming storage is exactly what a max lifetime is for.
	// A volume under that name may be a retained one, or one this
	// workspace was refused: only its own goes.
	pvc := &corev1.PersistentVolumeClaim{}
	switch err := r.Get(ctx, types.NamespacedName{Namespace: computeNamespace(ws), Name: homePVCName(ws)}, pvc); {
	case apierrors.IsNotFound(err):
	case err != nil:
		return false, 0, fmt.Errorf("fetching expired home pvc: %w", err)
	case isLiveHomeOf(pvc, ws):
		if err := r.deletePVC(ctx, pvc); err != nil {
			return false, 0, fmt.Errorf("deleting expired home pvc: %w", err)
		}
	}
	if err := r.Delete(ctx, ws); err != nil && !apierrors.IsNotFound(err) {
		return false, 0, fmt.Errorf("deleting expired workspace: %w", err)
	}
	return true, 0, nil
}

// recordEvent is nil-safe so tests without a recorder stay simple.
func (r *WorkspaceReconciler) recordEvent(ws *waasv1alpha2.Workspace, eventType, reason, message string) {
	if r.Recorder != nil {
		r.Recorder.Event(ws, eventType, reason, message)
	}
}

// archAffinity translates the catalog entry's architectures into a node
// affinity, so an amd64-only image never lands on the ARM64 nodes.
func archAffinity(archs []string) *corev1.Affinity {
	if len(archs) == 0 {
		return nil
	}
	return &corev1.Affinity{
		NodeAffinity: &corev1.NodeAffinity{
			RequiredDuringSchedulingIgnoredDuringExecution: &corev1.NodeSelector{
				NodeSelectorTerms: []corev1.NodeSelectorTerm{{
					MatchExpressions: []corev1.NodeSelectorRequirement{{
						Key:      "kubernetes.io/arch",
						Operator: corev1.NodeSelectorOpIn,
						Values:   archs,
					}},
				}},
			},
		},
	}
}
