package controller

import (
	"context"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func ephemeralTemplate() *waasv1alpha2.WorkspaceTemplate {
	tpl := linuxTemplate()
	tpl.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: ptr.To(false)}
	return tpl
}

func homeClaimExists(t *testing.T, c client.Client) bool {
	t.Helper()
	err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc-home"}, &corev1.PersistentVolumeClaim{})
	if err != nil && !apierrors.IsNotFound(err) {
		t.Fatal(err)
	}
	return err == nil
}

func homePVC(labels map[string]string) *corev1.PersistentVolumeClaim {
	return &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: "ws-marc-home", Namespace: "default", Labels: labels}}
}

func TestEphemeralHomeIsAnEmptyDir(t *testing.T) {
	tpl := ephemeralTemplate()
	limit := resource.MustParse("2Gi")
	tpl.Spec.HomeVolume.EmptyDir = &corev1.EmptyDirVolumeSource{Medium: corev1.StorageMediumMemory, SizeLimit: &limit}
	ws := workspace()
	r, c := newFixture(t, tpl, ws)
	ctx := context.Background()
	reconcile(t, r, ws)

	if homeClaimExists(t, c) {
		t.Fatal("no home PVC may be created")
	}
	dep := &appsv1.Deployment{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	home := dep.Spec.Template.Spec.Volumes[0]
	if home.Name != waasv1alpha2.HomePodVolumeName || home.EmptyDir == nil || home.PersistentVolumeClaim != nil ||
		home.EmptyDir.Medium != corev1.StorageMediumMemory || home.EmptyDir.SizeLimit.Cmp(limit) != 0 {
		t.Fatalf("home must be the declared emptyDir, got %+v", home)
	}
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
		t.Fatal(err)
	}
	if got.Status.PVCName != "" {
		t.Fatalf("status.pvcName must stay empty, got %q", got.Status.PVCName)
	}
}

// The pending deletion is announced when it starts to wait, not at every
// reconcile that still finds the volume mounted.
func TestEphemeralPendingDeletionIsAnnouncedOnce(t *testing.T) {
	tpl := linuxTemplate()
	ws := workspace()
	r, c := newFixture(t, tpl, ws)
	rec := record.NewFakeRecorder(64)
	r.Recorder = rec
	reconcile(t, r, ws)

	tpl.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: ptr.To(false)}
	if err := c.Update(context.Background(), tpl); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)
	reconcile(t, r, ws)
	if got := drainEvents(rec); strings.Count(got, "Warning "+waasv1alpha2.ReasonHomeDeletionPending+" ") != 1 {
		t.Fatalf("want one %s event over two reconciles, got:\n%s", waasv1alpha2.ReasonHomeDeletionPending, got)
	}
}

// Switching a template to ephemeral keeps the volume while a workload
// still mounts it, and deletes it at the boundary, for every kind.
func TestEphemeralSwitchDeletesHomeOnceUnmounted(t *testing.T) {
	for _, kind := range []waasv1alpha2.WorkloadKind{waasv1alpha2.WorkloadDeployment, waasv1alpha2.WorkloadStatefulSet, waasv1alpha2.WorkloadPod} {
		t.Run(string(kind), func(t *testing.T) {
			tpl := linuxTemplate()
			tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{Kind: kind}
			ws := workspace()
			r, c := newFixture(t, tpl, ws)
			ctx := context.Background()
			reconcile(t, r, ws)

			tpl.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: ptr.To(false)}
			if err := c.Update(ctx, tpl); err != nil {
				t.Fatal(err)
			}
			reconcile(t, r, ws)
			if !homeClaimExists(t, c) {
				t.Fatal("a mounted home must not be deleted")
			}
			got := &waasv1alpha2.Workspace{}
			if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
				t.Fatal(err)
			}
			if !got.HomeDeletionPending() {
				t.Fatalf("the pending deletion must show on the workspace, got %+v", got.Status.Conditions)
			}
			if got.Status.PVCName != "ws-marc-home" {
				t.Fatalf("a volume awaiting deletion stays reported, got %q", got.Status.PVCName)
			}

			got.Spec.Paused = true
			if err := c.Update(ctx, got); err != nil {
				t.Fatal(err)
			}
			reconcile(t, r, ws)
			if homeClaimExists(t, c) {
				t.Fatal("the home must be deleted once nothing mounts it")
			}
		})
	}
}

func TestEphemeralNeverDeletesAVolumeNotOfThisWorkspace(t *testing.T) {
	for name, labels := range map[string]map[string]string{
		"retained":          {waasv1alpha2.LabelRetained: "true"},
		"another workspace": {labelWorkspace: "other"},
	} {
		t.Run(name, func(t *testing.T) {
			ws := workspace()
			ws.CreationTimestamp = metav1.NewTime(time.Now().Add(-48 * time.Hour))
			ttl := &waasv1alpha2.PolicyLifecycle{MaxLifetime: &metav1.Duration{Duration: 24 * time.Hour}}
			r, c := newFixture(t, ephemeralTemplate(), ws, homePVC(labels), catalogEntry(true), openPolicy(nil))
			reconcile(t, r, ws)
			if !homeClaimExists(t, c) {
				t.Fatal("reconcile deleted it")
			}
			// Nor does a TTL expiry.
			r, c = newFixture(t, ephemeralTemplate(), ws.DeepCopy(), homePVC(labels), catalogEntry(true), openPolicy(ttl))
			fresh := workspace()
			reconcile(t, r, fresh)
			reconcile(t, r, fresh)
			if !homeClaimExists(t, c) {
				t.Fatal("TTL deleted it")
			}
			if err := c.Get(context.Background(), client.ObjectKeyFromObject(fresh), &waasv1alpha2.Workspace{}); !apierrors.IsNotFound(err) {
				t.Fatalf("the workspace must have expired, got %v", err)
			}
		})
	}
}

// The user's choice wins over the pending deletion.
func TestEphemeralPendingVolumeFollowsTheDeletionChoice(t *testing.T) {
	for name, deleteHome := range map[string]bool{"keep": false, "delete": true} {
		t.Run(name, func(t *testing.T) {
			ws := workspace()
			ws.Finalizers = []string{finalizerTeardown}
			if deleteHome {
				ws.Annotations = map[string]string{waasv1alpha2.AnnotationDeleteHome: "true"}
			}
			r, c := newFixture(t, ephemeralTemplate(), ws, homePVC(map[string]string{labelWorkspace: "marc"}))
			if err := c.Delete(context.Background(), ws); err != nil {
				t.Fatal(err)
			}
			reconcile(t, r, ws)
			if homeClaimExists(t, c) == deleteHome {
				t.Fatalf("delete-home %v not honoured", deleteHome)
			}
		})
	}
}

func TestEphemeralTTLDeletesTheOwnVolume(t *testing.T) {
	ws := workspace()
	ws.CreationTimestamp = metav1.NewTime(time.Now().Add(-48 * time.Hour))
	ttl := &waasv1alpha2.PolicyLifecycle{MaxLifetime: &metav1.Duration{Duration: 24 * time.Hour}}
	r, c := newFixture(t, ephemeralTemplate(), ws, homePVC(map[string]string{labelWorkspace: "marc"}), catalogEntry(true), openPolicy(ttl))
	reconcile(t, r, ws)
	if homeClaimExists(t, c) {
		t.Fatal("an expired workspace takes its volume with it")
	}
}

func TestEphemeralSwitchThenReloadDeletesHome(t *testing.T) {
	tpl := linuxTemplate()
	ws := workspace()
	r, c := newFixture(t, tpl, ws)
	ctx := context.Background()
	reconcile(t, r, ws)

	tpl.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: ptr.To(false)}
	if err := c.Update(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
		t.Fatal(err)
	}
	got.Annotations = map[string]string{waasv1alpha2.AnnotationReloadRequestedAt: "2026-01-01T00:00:00Z"}
	if err := c.Update(ctx, got); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)
	if homeClaimExists(t, c) {
		t.Fatal("the reload converges the pod: the home must go")
	}
}
