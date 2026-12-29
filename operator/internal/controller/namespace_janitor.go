package controller

// The namespace janitor reclaims operator-created namespaces whose
// cleanup policy (frozen in the waas.xorhub.io/cleanup label at creation)
// is DeleteWhenEmpty, once nothing waas-managed lives in them anymore.
//
// It exists because emptiness cannot be decided synchronously in the
// workspace finalizer: content deletion is asynchronous — the home PVC
// stays Terminating under kubernetes.io/pvc-protection until the desktop
// pod is gone, pods have grace periods — so a check made while the
// finalizer runs reliably sees leftovers and would have to give up
// (that was exactly the orphaned-namespace bug). The janitor is instead
// re-triggered by the DELETION EVENTS of the managed content: whenever
// the last waas object of a namespace actually disappears — including a
// retained volume removed weeks later through the volumes API — the
// namespace is re-evaluated and reclaimed.
//
// It is an internal mechanism of the operator binary: one more reconciler
// on the shared manager, not a separate service or deployment.

import (
	"context"
	"fmt"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	"sigs.k8s.io/controller-runtime/pkg/manager"
	"sigs.k8s.io/controller-runtime/pkg/predicate"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/metrics"
)

// NamespaceJanitor reconciles operator-created namespaces against their
// frozen cleanup policy. It only ever DELETES namespaces; creation and
// bootstrap stay with the workspace reconciler.
type NamespaceJanitor struct {
	client.Client
	// KubeVirtAvailable gates the VirtualMachine WATCH only (watching an
	// unregistered kind fails at startup). The emptiness check always
	// probes VMs and tolerates the kind being absent.
	KubeVirtAvailable bool
	Recorder          record.EventRecorder

	// MarkerNamespace is where the api-server leaves its deleted-user
	// markers (the Workspace CR namespace); empty disables that cleanup.
	// MarkerPoll is how often they are looked for, 30s when zero.
	MarkerNamespace string
	MarkerPoll      time.Duration
}

// Reconcile re-evaluates one namespace. Idempotent and conservative:
// any doubt (unlabeled namespace, remaining workspace, remaining managed
// object) keeps the namespace; only a provably empty DeleteWhenEmpty
// namespace is deleted.
func (j *NamespaceJanitor) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	ns := &corev1.Namespace{}
	if err := j.Get(ctx, types.NamespacedName{Name: req.Name}, ns); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if !ns.DeletionTimestamp.IsZero() {
		return ctrl.Result{}, nil
	}
	// Never touch namespaces the operator did not create, and never guess
	// a policy: a managed namespace without the cleanup label predates the
	// label and is treated as Retain (the audit script surfaces those for
	// a human decision — auto-deleting them could destroy admin-tuned
	// namespaces).
	if ns.Labels[labelManagedBy] != managerName ||
		ns.Labels[waasv1alpha2.LabelCleanup] != string(waasv1alpha2.CleanupDeleteWhenEmpty) {
		return ctrl.Result{}, nil
	}

	state, err := j.occupancy(ctx, ns.Name, false)
	if err != nil {
		return ctrl.Result{}, fmt.Errorf("evaluating namespace %s: %w", ns.Name, err)
	}
	if state != namespaceEmpty {
		// No requeue: the deletion event of whatever is still inside
		// re-triggers this reconcile.
		return ctrl.Result{}, nil
	}
	if err := j.Delete(ctx, ns); err != nil && !apierrors.IsNotFound(err) {
		return ctrl.Result{}, fmt.Errorf("deleting empty namespace %s: %w", ns.Name, err)
	}
	metrics.NamespaceReclaims.Inc()
	if j.Recorder != nil {
		j.Recorder.Event(ns, corev1.EventTypeNormal, "NamespaceReclaimed",
			fmt.Sprintf("namespace %q is empty and its cleanup policy is DeleteWhenEmpty; deleting it (quota and network policy cascade with it)", ns.Name))
	}
	return ctrl.Result{}, nil
}

// namespaceOccupancy is what still lives in a namespace.
type namespaceOccupancy int

const (
	namespaceEmpty namespaceOccupancy = iota
	// namespaceDraining: only objects already being deleted are left.
	namespaceDraining
	namespaceOccupied
)

// occupancy reports what still lives in the namespace: a Workspace
// targeting it (a terminating one's finalizer still needs the namespace)
// or an instance of one of the managed content types. Retained home PVCs
// keep the managed-by label on purpose, so a namespace holding user state
// is never reclaimed.
//
// With foreign set, what WaaS did not create counts too: an object of
// those same kinds without the managed-by label, apart from the two
// Kubernetes puts in every namespace by itself. The namespace's own
// bootstrap (quota, network policy, pull-secret copies) never counts.
func (j *NamespaceJanitor) occupancy(ctx context.Context, name string, foreign bool) (namespaceOccupancy, error) {
	state := namespaceEmpty
	workspaces := &waasv1alpha2.WorkspaceList{}
	if err := j.List(ctx, workspaces); err != nil {
		return namespaceOccupied, fmt.Errorf("listing workspaces: %w", err)
	}
	for i := range workspaces.Items {
		if workspaces.Items[i].EffectiveTargetNamespace() != name {
			continue
		}
		if workspaces.Items[i].DeletionTimestamp.IsZero() {
			return namespaceOccupied, nil
		}
		state = namespaceDraining
	}
	for _, gvk := range waasv1alpha2.WorkspaceContentGVKs() {
		list := &unstructured.UnstructuredList{}
		list.SetGroupVersionKind(gvk)
		opts := []client.ListOption{client.InNamespace(name)}
		if !foreign {
			opts = append(opts, client.MatchingLabels{labelManagedBy: managerName})
			// Secrets need the full list: the shared pull-secret copies are
			// managed-by us but are NOT workspace content — alone, they must
			// never pin a DeleteWhenEmpty namespace (the namespace cascade
			// reclaims them).
			if gvk.Kind != "Secret" {
				opts = append(opts, client.Limit(1))
			}
		}
		err := j.List(ctx, list, opts...)
		if meta.IsNoMatchError(err) || runtime.IsNotRegisteredError(err) {
			continue // optional kind (KubeVirt) not installed
		}
		if err != nil {
			return namespaceOccupied, fmt.Errorf("listing %s in %s: %w", gvk.Kind, name, err)
		}
		for i := range list.Items {
			if notContent(gvk.Kind, &list.Items[i]) {
				continue
			}
			if list.Items[i].GetDeletionTimestamp() == nil {
				return namespaceOccupied, nil
			}
			state = namespaceDraining
		}
	}
	return state, nil
}

// notContent reports the objects that never hold a namespace open: the
// operator's pull-secret copies, and what Kubernetes itself creates in
// every namespace (the cluster CA bundle, the default service account's
// token on clusters that still mint one).
func notContent(kind string, obj *unstructured.Unstructured) bool {
	labels := obj.GetLabels()
	if labels[labelManagedBy] == managerName {
		return kind == "Secret" && labels[waasv1alpha2.LabelPullSecret] == "true"
	}
	switch kind {
	case "ConfigMap":
		return obj.GetName() == "kube-root-ca.crt"
	case "Secret":
		secretType, _, _ := unstructured.NestedString(obj.Object, "type")
		return secretType == string(corev1.SecretTypeServiceAccountToken) &&
			obj.GetAnnotations()[corev1.ServiceAccountNameKey] == "default"
	}
	return false
}

// SetupWithManager wires the janitor: it watches the managed namespaces
// themselves (startup pass included) and maps every managed content
// object and Workspace back to the namespace it may be holding open —
// the DELETE events of those are what re-evaluates a namespace once its
// content is actually gone.
func (j *NamespaceJanitor) SetupWithManager(mgr ctrl.Manager) error {
	mapToNamespace := handler.EnqueueRequestsFromMapFunc(func(_ context.Context, obj client.Object) []ctrl.Request {
		if obj.GetLabels()[labelManagedBy] != managerName || obj.GetNamespace() == "" {
			return nil
		}
		return []ctrl.Request{{NamespacedName: types.NamespacedName{Name: obj.GetNamespace()}}}
	})
	mapWorkspace := handler.EnqueueRequestsFromMapFunc(func(_ context.Context, obj client.Object) []ctrl.Request {
		ws, ok := obj.(*waasv1alpha2.Workspace)
		if !ok {
			return nil
		}
		target := ws.EffectiveTargetNamespace()
		if target == ws.Namespace {
			return nil // not placed: its namespace is the platform's
		}
		return []ctrl.Request{{NamespacedName: types.NamespacedName{Name: target}}}
	})
	managedNS := predicate.NewPredicateFuncs(func(obj client.Object) bool {
		return obj.GetLabels()[labelManagedBy] == managerName
	})

	b := ctrl.NewControllerManagedBy(mgr).
		For(&corev1.Namespace{}, builder.WithPredicates(managedNS)).
		Watches(&corev1.Pod{}, mapToNamespace).
		Watches(&appsv1.Deployment{}, mapToNamespace).
		Watches(&appsv1.StatefulSet{}, mapToNamespace).
		Watches(&corev1.Service{}, mapToNamespace).
		Watches(&corev1.PersistentVolumeClaim{}, mapToNamespace).
		Watches(&waasv1alpha2.Workspace{}, mapWorkspace).
		Named("namespace-janitor")
	if j.KubeVirtAvailable {
		vm := &unstructured.Unstructured{}
		vm.SetGroupVersionKind(waasv1alpha2.VirtualMachineGVK)
		b = b.Watches(vm, mapToNamespace)
	}
	if j.MarkerNamespace != "" {
		// A plain runnable: started with the controllers, on the leader only.
		if err := mgr.Add(manager.RunnableFunc(j.pollDeletedOwners)); err != nil {
			return err
		}
	}
	return b.Complete(j)
}
