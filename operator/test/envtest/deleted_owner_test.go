package envtest

import (
	"context"
	"fmt"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// The deleted-user cleanup under the operator's generated role, against a
// real apiserver: listing and removing the markers, the uncached listings
// of the emptiness check, the namespace deletion and its UID precondition.
// envtest cannot finish a namespace deletion (no controller-manager), so
// "reclaimed" is a namespace left Terminating.
func TestDeletedOwnerNamespaceCleanup(t *testing.T) {
	requireEnv(t)
	ctx := context.Background()

	personal := func(owner string) *corev1.Namespace {
		ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
			GenerateName: "waas-gone-",
			Labels: map[string]string{
				waasv1alpha2.LabelManagedBy: waasv1alpha2.ManagerName,
				waasv1alpha2.LabelOwner:     owner,
				waasv1alpha2.LabelCleanup:   string(waasv1alpha2.CleanupRetain),
			},
		}}
		if err := adminCli.Create(ctx, ns); err != nil {
			t.Fatalf("creating namespace: %v", err)
		}
		return ns
	}
	const emptyOwner, busyOwner = "8f4e1f1a-0000-4000-8000-0000000000e1", "8f4e1f1a-0000-4000-8000-0000000000b1"
	empty, busy := personal(emptyOwner), personal(busyOwner)
	// What Kubernetes and the operator leave in an emptied namespace.
	for _, obj := range []client.Object{
		&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Namespace: empty.Name, Name: "kube-root-ca.crt"}},
		&corev1.ResourceQuota{ObjectMeta: metav1.ObjectMeta{Namespace: empty.Name, Name: "waas-quota",
			Labels: map[string]string{waasv1alpha2.LabelManagedBy: waasv1alpha2.ManagerName}}},
		// Something an administrator put there.
		&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Namespace: busy.Name, Name: "settings"}},
	} {
		if err := adminCli.Create(ctx, obj); err != nil {
			t.Fatalf("seeding %s: %v", obj.GetName(), err)
		}
	}

	var markers []*corev1.Secret
	for _, owner := range []string{emptyOwner, busyOwner} {
		marker := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
			Namespace: markerNamespace, GenerateName: "waas-deleted-user-",
			Labels: map[string]string{waasv1alpha2.LabelDeletedOwner: owner},
		}}
		if err := adminCli.Create(ctx, marker); err != nil {
			t.Fatalf("creating marker: %v", err)
		}
		markers = append(markers, marker)
	}

	waitFor(t, 15*time.Second, "both markers handled", func() error {
		for _, marker := range markers {
			err := adminCli.Get(ctx, client.ObjectKeyFromObject(marker), &corev1.Secret{})
			if !apierrors.IsNotFound(err) {
				return fmt.Errorf("marker %s still there (err=%v)", marker.Name, err)
			}
		}
		return nil
	})

	if err := adminCli.Get(ctx, client.ObjectKeyFromObject(empty), empty); err == nil && empty.DeletionTimestamp.IsZero() {
		t.Fatal("the empty namespace of a deleted owner must be deleted")
	} else if err != nil && !apierrors.IsNotFound(err) {
		t.Fatal(err)
	}
	if err := adminCli.Get(ctx, client.ObjectKeyFromObject(busy), busy); err != nil || !busy.DeletionTimestamp.IsZero() {
		t.Fatalf("a namespace holding a foreign object must be kept (err=%v)", err)
	}
}
