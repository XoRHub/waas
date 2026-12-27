package controller

// Home volume expansion: a template whose home size grew is followed by
// the existing volumes of its workspaces, grow-only, own volumes only.

import (
	"context"
	"errors"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apiequality "k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// boundHome is a bound home PVC of the given size, labeled as the live
// home of workspace() unless the test changes it.
func boundHome(name, size string) *corev1.PersistentVolumeClaim {
	return &corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "default", Labels: workspaceLabels(workspace())},
		Spec: corev1.PersistentVolumeClaimSpec{
			AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
			Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)},
			},
		},
		Status: corev1.PersistentVolumeClaimStatus{
			Phase:    corev1.ClaimBound,
			Capacity: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)},
		},
	}
}

func sizedTemplate(size string) *waasv1alpha2.WorkspaceTemplate {
	tpl := linuxTemplate()
	tpl.Spec.EnsureHomeClaimTemplate().Spec.Resources.Requests = corev1.ResourceList{
		corev1.ResourceStorage: resource.MustParse(size),
	}
	return tpl
}

// expansionFixture counts every PVC Update/Patch the reconciler issues
// and, when refuse is set, makes the API server answer it to them.
func expansionFixture(t *testing.T, refuse error, objs ...client.Object) (*WorkspaceReconciler, client.Client, *record.FakeRecorder, *int) {
	t.Helper()
	writes := 0
	c := fake.NewClientBuilder().
		WithScheme(newScheme(t)).
		WithObjects(objs...).
		WithStatusSubresource(&waasv1alpha2.Workspace{}, &appsv1.Deployment{}).
		WithInterceptorFuncs(interceptor.Funcs{
			Update: func(ctx context.Context, cl client.WithWatch, obj client.Object, opts ...client.UpdateOption) error {
				if _, ok := obj.(*corev1.PersistentVolumeClaim); ok {
					writes++
					if refuse != nil {
						return refuse
					}
				}
				return cl.Update(ctx, obj, opts...)
			},
			Patch: func(ctx context.Context, cl client.WithWatch, obj client.Object, patch client.Patch, opts ...client.PatchOption) error {
				if _, ok := obj.(*corev1.PersistentVolumeClaim); ok {
					writes++
				}
				return cl.Patch(ctx, obj, patch, opts...)
			},
		}).
		Build()
	rec := record.NewFakeRecorder(8)
	return &WorkspaceReconciler{Client: c, Recorder: rec, Probe: func(string) error { return nil }}, c, rec, &writes
}

func homeSize(t *testing.T, c client.Client, name string) string {
	t.Helper()
	size := getHomePVC(t, c, name).Spec.Resources.Requests[corev1.ResourceStorage]
	return size.String()
}

func eventSeen(rec *record.FakeRecorder, needle string) bool {
	seen := false
	for len(rec.Events) > 0 {
		seen = strings.Contains(<-rec.Events, needle) || seen
	}
	return seen
}

func TestHomeVolumeExpandedToAGrownTemplate(t *testing.T) {
	pvc := boundHome("ws-marc-home", "5Gi")
	pvc.Labels["ops.example.com/hand-set"] = "keep"
	ws := workspace()
	r, c, rec, writes := expansionFixture(t, nil, sizedTemplate("20Gi"), ws, pvc)

	reconcile(t, r, ws)

	got := getHomePVC(t, c, "ws-marc-home")
	want := pvc.Spec.DeepCopy()
	want.Resources.Requests[corev1.ResourceStorage] = resource.MustParse("20Gi")
	if !apiequality.Semantic.DeepEqual(got.Spec, *want) {
		t.Fatalf("home PVC spec = %+v, want only the storage request grown: %+v", got.Spec, *want)
	}
	if !apiequality.Semantic.DeepEqual(got.Labels, pvc.Labels) || len(got.Annotations) != 0 {
		t.Fatalf("expansion must leave the metadata alone: labels %v, annotations %v", got.Labels, got.Annotations)
	}
	if *writes != 1 {
		t.Fatalf("expected exactly one PVC write, got %d", *writes)
	}
	if !eventSeen(rec, `Normal HomeVolumeExpanded home volume "ws-marc-home" expanded from 5Gi to 20Gi`) {
		t.Fatal("expected a Normal HomeVolumeExpanded event naming the old and new size")
	}

	// The claim now asks for the template size: the resize the storage
	// driver is carrying out must not be re-requested.
	reconcile(t, r, ws)
	if *writes != 1 {
		t.Fatalf("a requested expansion must not be written again, got %d PVC writes", *writes)
	}
	if eventSeen(rec, "HomeVolumeExpanded") {
		t.Fatal("the steady state must be silent")
	}
}

// Unset template size counts as DefaultHomeSize, as everywhere.
func TestHomeVolumeExpandedToTheDefaultSize(t *testing.T) {
	ws := workspace()
	r, c, _, _ := expansionFixture(t, nil, linuxTemplate(), ws, boundHome("ws-marc-home", "5Gi"))

	reconcile(t, r, ws)

	if got := homeSize(t, c, "ws-marc-home"); got != waasv1alpha2.DefaultHomeSize {
		t.Fatalf("home PVC size = %s, want the default %s", got, waasv1alpha2.DefaultHomeSize)
	}
}

func TestHomeVolumeNeverShrunkNorRewrittenAtSize(t *testing.T) {
	for name, size := range map[string]string{"equal": "20Gi", "larger than the template": "50Gi"} {
		t.Run(name, func(t *testing.T) {
			ws := workspace()
			r, c, rec, writes := expansionFixture(t, nil, sizedTemplate("20Gi"), ws, boundHome("ws-marc-home", size))

			reconcile(t, r, ws)

			if *writes != 0 {
				t.Fatalf("expected no PVC write, got %d", *writes)
			}
			if got := homeSize(t, c, "ws-marc-home"); got != size {
				t.Fatalf("home PVC size = %s, want it left at %s", got, size)
			}
			if eventSeen(rec, "HomeVolume") {
				t.Fatal("the steady state must be silent")
			}
		})
	}
}

// The volume already holds the wanted capacity (a claim bound to a
// larger volume): asking for it would be a pointless write.
func TestHomeVolumeNotExpandedWhenCapacityAlreadyThere(t *testing.T) {
	pvc := boundHome("ws-marc-home", "5Gi")
	pvc.Status.Capacity[corev1.ResourceStorage] = resource.MustParse("20Gi")
	ws := workspace()
	r, _, _, writes := expansionFixture(t, nil, sizedTemplate("20Gi"), ws, pvc)

	reconcile(t, r, ws)

	if *writes != 0 {
		t.Fatalf("expected no PVC write, got %d", *writes)
	}
}

// Kubernetes only resizes a bound claim: a pending one is left alone
// (no refusal to report) until it binds.
func TestHomeVolumeNotExpandedWhileUnbound(t *testing.T) {
	pvc := boundHome("ws-marc-home", "5Gi")
	pvc.Status = corev1.PersistentVolumeClaimStatus{Phase: corev1.ClaimPending}
	ws := workspace()
	r, _, rec, writes := expansionFixture(t, nil, sizedTemplate("20Gi"), ws, pvc)

	reconcile(t, r, ws)

	if *writes != 0 {
		t.Fatalf("expected no PVC write, got %d", *writes)
	}
	if eventSeen(rec, "HomeVolumeExpan") {
		t.Fatal("a pending claim is not a refusal")
	}
}

// A volume attached through spec.homeVolumeName is not the template's
// volume: it keeps the size it was adopted with.
func TestAdoptedHomeVolumeNotExpanded(t *testing.T) {
	pvc := boundHome("old-home", "5Gi")
	ws := workspace()
	ws.Spec.HomeVolumeName = "old-home"
	r, c, _, writes := expansionFixture(t, nil, sizedTemplate("20Gi"), ws, pvc)

	reconcile(t, r, ws)
	reconcile(t, r, ws)

	if *writes != 0 {
		t.Fatalf("expected no PVC write, got %d", *writes)
	}
	if got := homeSize(t, c, "old-home"); got != "5Gi" {
		t.Fatalf("adopted volume size = %s, want it left at 5Gi", got)
	}
}

// A volume carrying another workspace's label (same owner) is taken over
// by the first pass, which only relabels it; the second finds it the
// workspace's own and grows it.
func TestHomeVolumeOfAnotherWorkspaceExpandedOnlyOnceTakenOver(t *testing.T) {
	pvc := boundHome("ws-marc-home", "5Gi")
	pvc.Labels[labelWorkspace] = "someone-else"
	ws := workspace()
	r, c, rec, _ := expansionFixture(t, nil, sizedTemplate("20Gi"), ws, pvc)

	reconcile(t, r, ws)

	if got := homeSize(t, c, "ws-marc-home"); got != "5Gi" {
		t.Fatalf("first pass left the taken-over volume at %s, want 5Gi", got)
	}
	if eventSeen(rec, "HomeVolumeExpan") {
		t.Fatal("no expansion may be attempted in the pass that takes the volume over")
	}

	reconcile(t, r, ws)

	if got := homeSize(t, c, "ws-marc-home"); got != "20Gi" {
		t.Fatalf("second pass left the taken-over volume at %s, want 20Gi", got)
	}
}

// A volume of a DIFFERENT owner, or one carrying no owner at all (not
// provisioned by the operator), is refused, never relabeled nor expanded:
// a visible NameConflict naming the label that hands the volume over.
func TestHomeVolumeOfAnotherOwnerRefusedNotExpanded(t *testing.T) {
	for name, owner := range map[string]string{"another owner": "someone-else", "no owner label": ""} {
		t.Run(name, func(t *testing.T) {
			pvc := boundHome("ws-marc-home", "5Gi")
			pvc.Labels = map[string]string{waasv1alpha2.LabelOwner: owner}
			if owner == "" {
				pvc.Labels = nil
			}
			ws := workspace()
			r, c, _, writes := expansionFixture(t, nil, sizedTemplate("20Gi"), ws, pvc)

			if msg, want := wantNameConflict(t, r, c, ws), waasv1alpha2.LabelOwner+"="+ws.Spec.Owner; !strings.Contains(msg, want) {
				t.Fatalf("the refusal must name the owner label %q, got %q", want, msg)
			}
			if *writes != 0 || homeSize(t, c, "ws-marc-home") != "5Gi" {
				t.Fatalf("a volume that is not this owner's must not be written (writes=%d)", *writes)
			}
		})
	}
}

func TestHomeVolumeExpansionRefusalIsAWarningNotAFailure(t *testing.T) {
	pvcs := schema.GroupResource{Resource: "persistentvolumeclaims"}
	for name, refusal := range map[string]error{
		"forbidden": apierrors.NewForbidden(pvcs, "ws-marc-home",
			errors.New("only dynamically provisioned pvc can be resized and the storageclass that provisions the pvc must support resize")),
		"invalid": apierrors.NewInvalid(schema.GroupKind{Kind: "PersistentVolumeClaim"}, "ws-marc-home", nil),
	} {
		t.Run(name, func(t *testing.T) {
			ws := workspace()
			r, c, rec, _ := expansionFixture(t, refusal, sizedTemplate("20Gi"), ws, boundHome("ws-marc-home", "5Gi"))

			reconcile(t, r, ws) // fatals on a reconcile error

			if got := homeSize(t, c, "ws-marc-home"); got != "5Gi" {
				t.Fatalf("refused volume size = %s, want it left at 5Gi", got)
			}
			if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, &appsv1.Deployment{}); err != nil {
				t.Fatalf("the workload must still be reconciled after a refused expansion: %v", err)
			}
			want := `Warning HomeVolumeExpansionRefused home volume "ws-marc-home" not expanded to 20Gi: ` + refusal.Error()
			if !eventSeen(rec, want) {
				t.Fatalf("expected the event %q", want)
			}
		})
	}
}

func TestHomeVolumeExpansionOtherErrorFailsTheReconcile(t *testing.T) {
	pvcs := schema.GroupResource{Resource: "persistentvolumeclaims"}
	for name, failure := range map[string]error{
		"conflict": apierrors.NewConflict(pvcs, "ws-marc-home", errors.New("the object has been modified")),
		"internal": apierrors.NewInternalError(errors.New("etcd unavailable")),
	} {
		t.Run(name, func(t *testing.T) {
			ws := workspace()
			r, _, rec, _ := expansionFixture(t, failure, sizedTemplate("20Gi"), ws, boundHome("ws-marc-home", "5Gi"))

			_, err := r.Reconcile(context.Background(), ctrl.Request{NamespacedName: types.NamespacedName{Namespace: "default", Name: "marc"}})
			if !errors.Is(err, failure) {
				t.Fatalf("Reconcile error = %v, want it to wrap %v", err, failure)
			}
			if eventSeen(rec, "HomeVolumeExpan") {
				t.Fatal("a transient failure is retried, not reported as a refusal")
			}
		})
	}
}
