package controller

import (
	"context"
	"errors"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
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
		&corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Namespace: namespace, Name: "default-token-abcde",
				Annotations: map[string]string{corev1.ServiceAccountNameKey: "default"},
			},
			Type: corev1.SecretTypeServiceAccountToken,
		},
	}
}

func sweep(t *testing.T, c client.Client) {
	t.Helper()
	j := &NamespaceJanitor{Client: c, MarkerNamespace: markerNS}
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
		"retained volume":     &corev1.PersistentVolumeClaim{ObjectMeta: inNS(ns, "cad-station-home", managed)},
		"managed secret":      &corev1.Secret{ObjectMeta: inNS(ns, "cad-station", managed)},
		"targeting workspace": placedWorkspace(),
	} {
		t.Run(name, func(t *testing.T) {
			marker := deletedOwnerMarker(deletedOwner)
			_, c := newFixture(t, append(bootstrap(ns), marker, personalNS(ns, deletedOwner), obj)...)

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
	// A shared namespace never carries an owner label.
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

// Never delete on doubt: a listing that fails proves nothing.
func TestDeletedOwnerKeepsEverythingOnListError(t *testing.T) {
	ns := personalNS("waas-alice", deletedOwner)
	marker := deletedOwnerMarker(deletedOwner)
	c := fake.NewClientBuilder().WithScheme(newScheme(t)).WithObjects(ns, marker).
		WithInterceptorFuncs(interceptor.Funcs{
			List: func(ctx context.Context, c client.WithWatch, list client.ObjectList, opts ...client.ListOption) error {
				if list.GetObjectKind().GroupVersionKind().Kind == "ConfigMap" {
					return errors.New("apiserver unavailable")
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
}
