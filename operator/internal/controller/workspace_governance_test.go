package controller

import (
	"context"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func catalogEntry(enabled bool, archs ...string) *waasv1alpha2.WorkspaceImage {
	return &waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: "default"},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			DisplayName:   "XFCE",
			Image:         "ghcr.io/xorhub/waas/desktop-xfce:latest", // matches linuxTemplate()
			Protocols:     []waasv1alpha2.Protocol{waasv1alpha2.ProtocolVNC},
			Enabled:       enabled,
			Architectures: archs,
		},
	}
}

func openPolicy(lifecycle *waasv1alpha2.PolicyLifecycle) *waasv1alpha2.WorkspacePolicy {
	return &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: "default"},
		Spec:       waasv1alpha2.WorkspacePolicySpec{Lifecycle: lifecycle},
	}
}

func TestReconcileDeniesDisabledImageBeforeCreatingCompute(t *testing.T) {
	ws := workspace()
	r, c := newFixture(t, linuxTemplate(), ws, catalogEntry(false), openPolicy(nil))
	ctx := context.Background()

	res := reconcile(t, r, ws)
	if res.RequeueAfter != requeueMissing {
		t.Fatalf("denied workspace should requeue on the slow loop, got %+v", res)
	}

	// No compute may exist.
	pod := &corev1.Pod{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, pod); !apierrors.IsNotFound(err) {
		t.Fatalf("no pod must be created for a denied workspace, got err=%v", err)
	}

	// The denial must be explicit in status for the IHM.
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "marc"}, got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != waasv1alpha2.PhaseFailed {
		t.Fatalf("expected Failed phase, got %s", got.Status.Phase)
	}
	if len(got.Status.Conditions) == 0 || got.Status.Conditions[0].Reason != "ImageDisabled" {
		t.Fatalf("expected ImageDisabled condition, got %+v", got.Status.Conditions)
	}
}

func TestReconcileDeniesTemplateGroupsWithoutGovernanceObjects(t *testing.T) {
	// No policy and no catalog: the template's own allowedGroups must still gate compute.
	tpl := linuxTemplate()
	tpl.Spec.AllowedGroups = []string{"ops"}
	ws := workspace()
	ws.Annotations = map[string]string{waasv1alpha2.AnnotationGroups: "dev"}
	r, c := newFixture(t, tpl, ws)
	ctx := context.Background()

	reconcile(t, r, ws)

	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, &corev1.Pod{}); !apierrors.IsNotFound(err) {
		t.Fatalf("no pod must be created for a denied workspace, got err=%v", err)
	}
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "marc"}, got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != waasv1alpha2.PhaseFailed {
		t.Fatalf("expected Failed phase, got %s", got.Status.Phase)
	}
}

func TestReconcileGrandfathersRunningComputeWhenImageDisabled(t *testing.T) {
	// The pod already exists: disabling the image must NOT tear it down.
	ws := workspace()
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "ws-marc", Namespace: "default", Labels: workspaceLabels(ws)}}
	r, c := newFixture(t, linuxTemplate(), ws, pod, catalogEntry(false), openPolicy(nil))

	reconcile(t, r, ws)

	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, &corev1.Pod{}); err != nil {
		t.Fatalf("running compute must survive image disabling: %v", err)
	}
}

func TestReconcileAppliesArchAffinity(t *testing.T) {
	ws := workspace()
	r, c := newFixture(t, linuxTemplate(), ws, catalogEntry(true, "amd64"), openPolicy(nil))

	reconcile(t, r, ws)

	dep := &appsv1.Deployment{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	terms := dep.Spec.Template.Spec.Affinity.NodeAffinity.RequiredDuringSchedulingIgnoredDuringExecution.NodeSelectorTerms
	if len(terms) != 1 || terms[0].MatchExpressions[0].Key != "kubernetes.io/arch" || terms[0].MatchExpressions[0].Values[0] != "amd64" {
		t.Fatalf("expected amd64 node affinity, got %+v", terms)
	}
}

func TestReconcileDeletesExpiredWorkspaceAndHome(t *testing.T) {
	ws := workspace()
	ws.CreationTimestamp = metav1.NewTime(time.Now().Add(-48 * time.Hour))
	ttl := &waasv1alpha2.PolicyLifecycle{MaxLifetime: &metav1.Duration{Duration: 24 * time.Hour}}
	pvc := &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: "ws-marc-home", Namespace: "default", Labels: workspaceLabels(ws)}}
	r, c := newFixture(t, linuxTemplate(), ws, pvc, catalogEntry(true), openPolicy(ttl))
	ctx := context.Background()

	// First reconcile enforces the TTL (deletes PVC + CR); the CR now
	// carries the teardown finalizer, so a second reconcile — the watch
	// event of the deletion in the real world — finalizes it.
	reconcile(t, r, ws)
	reconcile(t, r, ws)

	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "marc"}, &waasv1alpha2.Workspace{}); !apierrors.IsNotFound(err) {
		t.Fatalf("expired workspace must be deleted, got err=%v", err)
	}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc-home"}, &corev1.PersistentVolumeClaim{}); !apierrors.IsNotFound(err) {
		t.Fatalf("expired home PVC must be deleted, got err=%v", err)
	}
}

func TestReconcileRequeuesAtTTLExpiry(t *testing.T) {
	ws := workspace()
	ws.CreationTimestamp = metav1.NewTime(time.Now())
	ttl := &waasv1alpha2.PolicyLifecycle{MaxLifetime: &metav1.Duration{Duration: 24 * time.Hour}}
	dep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: "ws-marc", Namespace: "default", Labels: workspaceLabels(ws)},
		Status:     appsv1.DeploymentStatus{ReadyReplicas: 1},
	}
	r, _ := newFixture(t, linuxTemplate(), ws, dep, catalogEntry(true), openPolicy(ttl))

	res := reconcile(t, r, ws)
	if res.RequeueAfter < 23*time.Hour || res.RequeueAfter > 24*time.Hour {
		t.Fatalf("expected requeue near TTL expiry, got %v", res.RequeueAfter)
	}
}

// An attached volume weighs its real size here as in the webhook: under a
// 6Gi home cap, a 5Gi volume passes whatever the template's claim asks.
func TestReconcileWeighsAnAttachedVolumeAtItsRealSize(t *testing.T) {
	ws := workspace()
	ws.Spec.HomeVolumeName = "old-home"
	volume := homePVC(map[string]string{waasv1alpha2.LabelRetained: "true", waasv1alpha2.LabelOwner: ws.Spec.Owner})
	volume.Name = ws.Spec.HomeVolumeName
	volume.Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("5Gi")}
	cap6 := resource.MustParse("6Gi")
	pol := openPolicy(nil)
	pol.Spec.Limits.PerWorkspace = &waasv1alpha2.PerWorkspaceCaps{Home: &cap6}
	r, c := newFixture(t, linuxTemplate(), ws, volume, catalogEntry(true), pol)

	reconcile(t, r, ws)

	got := &waasv1alpha2.Workspace{}
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(ws), got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase == waasv1alpha2.PhaseFailed {
		t.Fatalf("a 5Gi volume fits a 6Gi cap, got %+v", got.Status.Conditions)
	}
}
