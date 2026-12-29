package controller

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

const (
	markerNS     = "waas-platform"
	deletedOwner = "8f4e1f1a-0000-4000-8000-000000000001" // workspace()'s owner
)

func deletedOwnerMarker(owner string) *corev1.Secret {
	return &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
		Namespace: markerNS, Name: "waas-deleted-user-x7k2p",
		Labels: map[string]string{waasv1alpha2.LabelDeletedOwner: owner},
	}}
}

// personalNS is a namespace as ensureNamespace stamps it for owner, under
// the default Retain policy: the deletion of its owner overrides it.
func personalNS(name, owner string) *corev1.Namespace {
	return &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: name, Labels: map[string]string{
		labelManagedBy:            managerName,
		labelOwner:                owner,
		waasv1alpha2.LabelCleanup: string(waasv1alpha2.CleanupRetain),
	}}}
}

func inNS(namespace, name string, labels map[string]string) metav1.ObjectMeta {
	return metav1.ObjectMeta{Namespace: namespace, Name: name, Labels: labels}
}

// bootstrap is everything an emptied personal namespace legitimately
// still holds: the operator's own accompanying objects and what
// Kubernetes creates in every namespace.
func bootstrap(namespace string) []client.Object {
	managed := map[string]string{labelManagedBy: managerName}
	return []client.Object{
		&corev1.ResourceQuota{ObjectMeta: inNS(namespace, "waas-quota", managed)},
		&networkingv1.NetworkPolicy{ObjectMeta: inNS(namespace, netpolName, managed)},
		&corev1.Secret{ObjectMeta: inNS(namespace, "regcred", map[string]string{
			labelManagedBy: managerName, waasv1alpha2.LabelPullSecret: "true",
		})},
		&corev1.ConfigMap{ObjectMeta: inNS(namespace, "kube-root-ca.crt", nil)},
		&corev1.ServiceAccount{ObjectMeta: inNS(namespace, "default", nil)},
		&corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Namespace: namespace, Name: "default-token-abcde",
				Annotations: map[string]string{corev1.ServiceAccountNameKey: "default"},
			},
			Type: corev1.SecretTypeServiceAccountToken,
		},
	}
}

func volumeSnapshot(namespace, name string) *unstructured.Unstructured {
	snap := &unstructured.Unstructured{}
	snap.SetGroupVersionKind(volumeSnapshotGVK)
	snap.SetNamespace(namespace)
	snap.SetName(name)
	return snap
}

func sweep(t *testing.T, c client.Client) {
	t.Helper()
	sweepWith(t, &NamespaceJanitor{Client: c, MarkerNamespace: markerNS})
}

func sweepWith(t *testing.T, j *NamespaceJanitor) {
	t.Helper()
	if err := j.sweepDeletedOwners(context.Background()); err != nil {
		t.Fatalf("sweep: %v", err)
	}
}

func exists(t *testing.T, c client.Client, obj client.Object) bool {
	t.Helper()
	err := c.Get(context.Background(), client.ObjectKeyFromObject(obj), obj)
	if err != nil && !apierrors.IsNotFound(err) {
		t.Fatal(err)
	}
	return err == nil
}

func TestDeletedOwnerEmptyNamespaceIsReclaimed(t *testing.T) {
	marker := deletedOwnerMarker(deletedOwner)
	objs := append(bootstrap("waas-alice"), bootstrap("waas-alice-lab")...)
	objs = append(objs, marker,
		personalNS("waas-alice", deletedOwner), personalNS("waas-alice-lab", deletedOwner))
	_, c := newFixture(t, objs...)

	sweep(t, c)

	for _, name := range []string{"waas-alice", "waas-alice-lab"} {
		if exists(t, c, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: name}}) {
			t.Fatalf("empty namespace %s of a deleted owner must be reclaimed, Retain or not", name)
		}
	}
	if exists(t, c, marker) {
		t.Fatal("the marker must be removed once its namespaces are settled")
	}
}

// Anything WaaS did not create, a workspace still targeting the namespace
// or managed content (a retained volume) keeps it — for good: the marker
// goes, nothing retries.
func TestDeletedOwnerNonEmptyNamespaceIsKept(t *testing.T) {
	const ns = "waas-alice"
	managed := map[string]string{labelManagedBy: managerName}
	for name, obj := range map[string]client.Object{
		"foreign pvc":         &corev1.PersistentVolumeClaim{ObjectMeta: inNS(ns, "data", nil)},
		"foreign pod":         &corev1.Pod{ObjectMeta: inNS(ns, "debug", nil)},
		"foreign deployment":  &appsv1.Deployment{ObjectMeta: inNS(ns, "app", nil)},
		"foreign statefulset": &appsv1.StatefulSet{ObjectMeta: inNS(ns, "db", nil)},
		"foreign service":     &corev1.Service{ObjectMeta: inNS(ns, "app", nil)},
		"foreign secret":      &corev1.Secret{ObjectMeta: inNS(ns, "token", nil)},
		"foreign configmap":   &corev1.ConfigMap{ObjectMeta: inNS(ns, "settings", nil)},
		// Not ours despite the label: only our own copies are ignored.
		"foreign pull secret": &corev1.Secret{ObjectMeta: inNS(ns, "regcred2", map[string]string{
			labelManagedBy: "helm", waasv1alpha2.LabelPullSecret: "true",
		})},
		"another account's token": &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Namespace: ns, Name: "ci-token",
				Annotations: map[string]string{corev1.ServiceAccountNameKey: "ci"},
			},
			Type: corev1.SecretTypeServiceAccountToken,
		},
		// An administrator took the bootstrap over: no managed-by label.
		"admin quota":             &corev1.ResourceQuota{ObjectMeta: inNS(ns, "waas-quota", nil)},
		"admin network policy":    &networkingv1.NetworkPolicy{ObjectMeta: inNS(ns, netpolName, nil)},
		"volume snapshot":         volumeSnapshot(ns, "home-backup"),
		"cronjob":                 &batchv1.CronJob{ObjectMeta: inNS(ns, "backup", nil)},
		"job":                     &batchv1.Job{ObjectMeta: inNS(ns, "migrate", nil)},
		"daemonset":               &appsv1.DaemonSet{ObjectMeta: inNS(ns, "agent", nil)},
		"ingress":                 &networkingv1.Ingress{ObjectMeta: inNS(ns, "app", nil)},
		"role binding":            &rbacv1.RoleBinding{ObjectMeta: inNS(ns, "team-edit", nil)},
		"another service account": &corev1.ServiceAccount{ObjectMeta: inNS(ns, "ci", nil)},
		"retained volume":         &corev1.PersistentVolumeClaim{ObjectMeta: inNS(ns, "cad-station-home", managed)},
		"managed secret":          &corev1.Secret{ObjectMeta: inNS(ns, "cad-station", managed)},
		"targeting workspace":     placedWorkspace(),
	} {
		t.Run(name, func(t *testing.T) {
			marker := deletedOwnerMarker(deletedOwner)
			objs := []client.Object{marker, personalNS(ns, deletedOwner), obj}
			for _, b := range bootstrap(ns) {
				// A taken-over quota or policy replaces the operator's.
				if b.GetName() != obj.GetName() || reflect.TypeOf(b) != reflect.TypeOf(obj) {
					objs = append(objs, b)
				}
			}
			_, c := newFixture(t, objs...)

			sweep(t, c)

			if !exists(t, c, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: ns}}) {
				t.Fatal("a namespace that is not empty must be kept")
			}
			if exists(t, c, marker) {
				t.Fatal("the marker must be removed: a kept namespace is not retried")
			}
		})
	}
}

// Only the deleted owner's operator-created personal namespaces are
// candidates, and only markers of the marker namespace are read.
func TestDeletedOwnerLeavesOtherNamespacesAlone(t *testing.T) {
	otherOwner := personalNS("waas-bob", "8f4e1f1a-0000-4000-8000-000000000002")
	unmanaged := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name: "team-prod", Labels: map[string]string{labelOwner: deletedOwner},
	}}
	// A shared namespace, named unlike a personal one: no owner label.
	shared := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "waas-workspaces", Labels: map[string]string{
		labelManagedBy:            managerName,
		waasv1alpha2.LabelCleanup: string(waasv1alpha2.CleanupRetain),
	}}}
	// Left where the api-server never writes: must not trigger anything.
	stray := deletedOwnerMarker("8f4e1f1a-0000-4000-8000-000000000002")
	stray.Namespace = "default"
	marker := deletedOwnerMarker(deletedOwner)
	_, c := newFixture(t, otherOwner, unmanaged, shared, stray, marker)

	sweep(t, c)

	for _, ns := range []*corev1.Namespace{otherOwner, unmanaged, shared} {
		if !exists(t, c, ns) {
			t.Fatalf("namespace %s must never be touched", ns.Name)
		}
	}
	if !exists(t, c, stray) {
		t.Fatal("a marker outside the marker namespace must be ignored")
	}
	if exists(t, c, marker) {
		t.Fatal("a marker with nothing to reclaim must be removed")
	}
}

// Content already being deleted is waited for, not taken for content that
// stays: the marker survives until the namespace can be told empty.
func TestDeletedOwnerWaitsForTerminatingContent(t *testing.T) {
	ctx := context.Background()
	ns := personalNS("waas-alice", deletedOwner)
	marker := deletedOwnerMarker(deletedOwner)
	pvc := &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{
		Namespace: ns.Name, Name: "cad-station-home",
		Labels:     map[string]string{labelManagedBy: managerName},
		Finalizers: []string{"kubernetes.io/pvc-protection"},
	}}
	ws := placedWorkspace()
	ws.Finalizers = []string{"waas.xorhub.io/test"}
	_, c := newFixture(t, ns, marker, pvc, ws)
	for _, obj := range []client.Object{pvc, ws} {
		if err := c.Delete(ctx, obj); err != nil {
			t.Fatal(err)
		}
	}

	sweep(t, c)
	if !exists(t, c, ns) || !exists(t, c, marker) {
		t.Fatal("namespace and marker must both stay while content is terminating")
	}

	for _, obj := range []client.Object{pvc, ws} {
		if err := c.Get(ctx, client.ObjectKeyFromObject(obj), obj); err != nil {
			t.Fatal(err)
		}
		obj.SetFinalizers(nil)
		if err := c.Update(ctx, obj); err != nil {
			t.Fatal(err)
		}
	}
	sweep(t, c)
	if exists(t, c, ns) || exists(t, c, marker) {
		t.Fatal("namespace and marker must both go once the content is gone")
	}
}

// Never delete on doubt: a listing that fails proves nothing, whichever
// kind it is — one the operator may lack the right to list included.
func TestDeletedOwnerKeepsEverythingOnListError(t *testing.T) {
	for _, kind := range []string{"ConfigMap", "RoleBinding", "VolumeSnapshot"} {
		t.Run(kind, func(t *testing.T) {
			ns := personalNS("waas-alice", deletedOwner)
			marker := deletedOwnerMarker(deletedOwner)
			c := fake.NewClientBuilder().WithScheme(newScheme(t)).WithObjects(ns, marker).
				WithInterceptorFuncs(interceptor.Funcs{
					List: func(ctx context.Context, c client.WithWatch, list client.ObjectList, opts ...client.ListOption) error {
						if list.GetObjectKind().GroupVersionKind().Kind == kind {
							return apierrors.NewForbidden(schema.GroupResource{Resource: kind}, "", errors.New("denied"))
						}
						return c.List(ctx, list, opts...)
					},
				}).Build()

			sweep(t, c)

			if !exists(t, c, ns) || !exists(t, c, marker) {
				t.Fatal("namespace and marker must both stay when the namespace could not be evaluated")
			}
			if err := c.Get(context.Background(), types.NamespacedName{Name: ns.Name}, ns); err != nil || !ns.DeletionTimestamp.IsZero() {
				t.Fatalf("namespace must be untouched (err=%v)", err)
			}
		})
	}
}

// The namespace deleted is the one that was evaluated: relabelled to
// another owner since it was listed, it is left alone.
func TestDeletedOwnerLeavesANamespaceChangedSinceListed(t *testing.T) {
	ns := personalNS("waas-alice", deletedOwner)
	marker := deletedOwnerMarker(deletedOwner)
	relabelled := false
	c := fake.NewClientBuilder().WithScheme(newScheme(t)).WithObjects(ns, marker).
		WithInterceptorFuncs(interceptor.Funcs{
			List: func(ctx context.Context, c client.WithWatch, list client.ObjectList, opts ...client.ListOption) error {
				err := c.List(ctx, list, opts...)
				if _, ok := list.(*corev1.NamespaceList); ok && !relabelled {
					relabelled = true
					live := &corev1.Namespace{}
					if err := c.Get(ctx, client.ObjectKeyFromObject(ns), live); err != nil {
						t.Fatal(err)
					}
					live.Labels[labelOwner] = "8f4e1f1a-0000-4000-8000-000000000002"
					if err := c.Update(ctx, live); err != nil {
						t.Fatal(err)
					}
				}
				return err
			},
		}).Build()

	sweep(t, c)
	if !exists(t, c, ns) || !exists(t, c, marker) {
		t.Fatal("a namespace changed since it was listed must be kept, and re-evaluated on the next pass")
	}

	sweep(t, c)
	if !exists(t, c, ns) {
		t.Fatal("a namespace that now belongs to another owner must be kept")
	}
	if exists(t, c, marker) {
		t.Fatal("the marker must be removed once nothing of that owner is left")
	}
}

// A kept namespace is reported once, when the marker is settled — not on
// every pass spent waiting for another namespace to drain.
func TestDeletedOwnerReportsAKeptNamespaceOnce(t *testing.T) {
	ctx := context.Background()
	kept, draining := personalNS("waas-alice", deletedOwner), personalNS("waas-alice-lab", deletedOwner)
	pvc := &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{
		Namespace: draining.Name, Name: "data",
		Finalizers: []string{"kubernetes.io/pvc-protection"},
	}}
	_, c := newFixture(t, kept, draining, pvc, deletedOwnerMarker(deletedOwner),
		&corev1.ConfigMap{ObjectMeta: inNS(kept.Name, "settings", nil)})
	if err := c.Delete(ctx, pvc); err != nil {
		t.Fatal(err)
	}
	recorder := record.NewFakeRecorder(10)
	j := &NamespaceJanitor{Client: c, MarkerNamespace: markerNS, Recorder: recorder}

	sweepWith(t, j)
	sweepWith(t, j)
	if n := len(recorder.Events); n != 0 {
		t.Fatalf("nothing is settled while a namespace drains, got %d event(s)", n)
	}

	if err := c.Get(ctx, client.ObjectKeyFromObject(pvc), pvc); err != nil {
		t.Fatal(err)
	}
	pvc.Finalizers = nil
	if err := c.Update(ctx, pvc); err != nil {
		t.Fatal(err)
	}
	sweepWith(t, j)
	sweepWith(t, j)

	close(recorder.Events)
	var keptEvents int
	for event := range recorder.Events {
		if strings.Contains(event, "DeletedOwnerNamespaceKept") {
			keptEvents++
		}
	}
	if keptEvents != 1 {
		t.Fatalf("a kept namespace must be reported exactly once, got %d", keptEvents)
	}
	if !exists(t, c, kept) || exists(t, c, draining) {
		t.Fatal("the occupied namespace must be kept and the drained one reclaimed")
	}
}

// The strict check is for deleted owners only: under DeleteWhenEmpty, what
// WaaS did not create never holds a namespace open.
func TestDeleteWhenEmptyStillIgnoresForeignContent(t *testing.T) {
	const name = "waas-alice"
	ns := personalNS(name, deletedOwner)
	ns.Labels[waasv1alpha2.LabelCleanup] = string(waasv1alpha2.CleanupDeleteWhenEmpty)
	_, c := newFixture(t, append(bootstrap(name), ns,
		&corev1.ConfigMap{ObjectMeta: inNS(name, "settings", nil)},
		&corev1.Secret{ObjectMeta: inNS(name, "token", nil)},
		&corev1.PersistentVolumeClaim{ObjectMeta: inNS(name, "data", nil)},
		&corev1.ResourceQuota{ObjectMeta: inNS(name, "team-quota", nil)},
		&batchv1.CronJob{ObjectMeta: inNS(name, "backup", nil)},
		&rbacv1.RoleBinding{ObjectMeta: inNS(name, "team-edit", nil)},
		&corev1.ServiceAccount{ObjectMeta: inNS(name, "ci", nil)},
	)...)

	reconcileNS(t, &NamespaceJanitor{Client: c}, name)

	if exists(t, c, ns) {
		t.Fatal("foreign content must not hold a DeleteWhenEmpty namespace open")
	}
}
