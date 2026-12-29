package controller

import (
	"context"
	"errors"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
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

const refusedImage = "refused:v2"

type refusalFixture struct {
	t    *testing.T
	r    *WorkspaceReconciler
	c    client.Client
	rec  *record.FakeRecorder
	ws   *waasv1alpha2.Workspace
	tpl  *waasv1alpha2.WorkspaceTemplate
	kind waasv1alpha2.WorkloadKind
	// deny picks the workload writes the API server refuses; denied
	// counts them.
	deny   func(client.Object) bool
	denied int
	// statusConflicts is how many workspace status writes still conflict.
	statusConflicts int
}

func podSpecOf(obj client.Object) (corev1.PodSpec, bool) {
	switch o := obj.(type) {
	case *corev1.Pod:
		return o.Spec, true
	case *appsv1.Deployment:
		return o.Spec.Template.Spec, true
	case *appsv1.StatefulSet:
		return o.Spec.Template.Spec, true
	}
	return corev1.PodSpec{}, false
}

func refusedImageOnly(obj client.Object) bool {
	spec, _ := podSpecOf(obj)
	return spec.Containers[0].Image == refusedImage
}

func everyWrite(client.Object) bool { return true }

// newRefusalFixture is a workspace of the given workload kind whose API
// server refuses the workload writes deny matches (the refused image, to
// start with).
func newRefusalFixture(t *testing.T, kind waasv1alpha2.WorkloadKind) *refusalFixture {
	t.Helper()
	f := &refusalFixture{t: t, rec: record.NewFakeRecorder(100), ws: workspace(), tpl: linuxTemplate(), kind: kind, deny: refusedImageOnly}
	f.tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{Kind: kind}
	refuse := func(obj client.Object) error {
		if _, workload := podSpecOf(obj); workload && f.deny(obj) {
			f.denied++
			return apierrors.NewBadRequest("admission webhook denied")
		}
		return nil
	}
	f.c = fake.NewClientBuilder().WithScheme(newScheme(t)).WithObjects(f.tpl, f.ws).
		WithStatusSubresource(&waasv1alpha2.Workspace{}, &appsv1.Deployment{}, &appsv1.StatefulSet{}, &corev1.Pod{}).
		WithInterceptorFuncs(interceptor.Funcs{
			Create: func(ctx context.Context, cl client.WithWatch, obj client.Object, opts ...client.CreateOption) error {
				if err := refuse(obj); err != nil {
					return err
				}
				return cl.Create(ctx, obj, opts...)
			},
			Update: func(ctx context.Context, cl client.WithWatch, obj client.Object, opts ...client.UpdateOption) error {
				if err := refuse(obj); err != nil {
					return err
				}
				return cl.Update(ctx, obj, opts...)
			},
			SubResourceUpdate: func(ctx context.Context, cl client.Client, sub string, obj client.Object, opts ...client.SubResourceUpdateOption) error {
				if _, ok := obj.(*waasv1alpha2.Workspace); ok && f.statusConflicts > 0 {
					f.statusConflicts--
					return apierrors.NewConflict(schema.GroupResource{Resource: "workspaces"}, obj.GetName(), errors.New("stale read"))
				}
				return cl.SubResource(sub).Update(ctx, obj, opts...)
			},
		}).Build()
	f.r = &WorkspaceReconciler{Client: f.c, Recorder: f.rec, Probe: func(string) error { return nil }}
	return f
}

func (f *refusalFixture) reconcile() ctrl.Result {
	f.t.Helper()
	return reconcile(f.t, f.r, f.ws)
}

func (f *refusalFixture) editWorkspace(mutate func()) {
	f.t.Helper()
	ctx := context.Background()
	if err := f.c.Get(ctx, client.ObjectKeyFromObject(f.ws), f.ws); err != nil {
		f.t.Fatal(err)
	}
	mutate()
	if err := f.c.Update(ctx, f.ws); err != nil {
		f.t.Fatal(err)
	}
}

func (f *refusalFixture) pause(paused bool) {
	f.t.Helper()
	f.editWorkspace(func() { f.ws.Spec.Paused = paused })
}

func (f *refusalFixture) requestReload(at string) {
	f.t.Helper()
	f.editWorkspace(func() {
		f.ws.Annotations = map[string]string{waasv1alpha2.AnnotationReloadRequestedAt: at}
	})
}

func (f *refusalFixture) image(image string) {
	f.t.Helper()
	f.tpl.Spec.Image = image
	if err := f.c.Update(context.Background(), f.tpl); err != nil {
		f.t.Fatal(err)
	}
}

// workload reads the Deployment or StatefulSet, nil when there is none.
func (f *refusalFixture) workload() client.Object {
	f.t.Helper()
	obj := workloadKinds[f.kind]()
	if err := f.c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, obj); err != nil {
		if apierrors.IsNotFound(err) {
			return nil
		}
		f.t.Fatal(err)
	}
	return obj
}

// lagReady makes the workload still count a ready pod, as its status does
// right after a scale to 0.
func (f *refusalFixture) lagReady() {
	f.t.Helper()
	obj := f.workload()
	switch o := obj.(type) {
	case *appsv1.Deployment:
		o.Status.ReadyReplicas = 1
	case *appsv1.StatefulSet:
		o.Status.ReadyReplicas = 1
	}
	if err := f.c.Status().Update(context.Background(), obj); err != nil {
		f.t.Fatal(err)
	}
}

// state returns the replica count, the workspace and its refusal condition.
func (f *refusalFixture) state() (int32, *waasv1alpha2.Workspace, *metav1.Condition) {
	f.t.Helper()
	replicas, _ := workloadParts(f.workload())
	ws := &waasv1alpha2.Workspace{}
	if err := f.c.Get(context.Background(), client.ObjectKeyFromObject(f.ws), ws); err != nil {
		f.t.Fatal(err)
	}
	return *replicas, ws, meta.FindStatusCondition(ws.Status.Conditions, waasv1alpha2.ConditionWorkloadUpdateRejected)
}

// announced counts the refusal events since the last call.
func (f *refusalFixture) announced() int {
	return strings.Count(drainEvents(f.rec), "Warning "+waasv1alpha2.ConditionWorkloadUpdateRejected)
}

func forEachWorkloadKind(t *testing.T, test func(t *testing.T, f *refusalFixture)) {
	for kind := range workloadKinds {
		t.Run(string(kind), func(t *testing.T) {
			f := newRefusalFixture(t, kind)
			f.reconcile()
			test(t, f)
		})
	}
}

func TestRefusedPauseIsNeverReportedPaused(t *testing.T) {
	for _, drifted := range []bool{false, true} {
		forEachWorkloadKind(t, func(t *testing.T, f *refusalFixture) {
			f.lagReady()
			f.deny = everyWrite
			if drifted {
				f.image("v2")
			}
			f.editWorkspace(func() {
				f.ws.Spec.Paused = true
				f.ws.Annotations = map[string]string{waasv1alpha2.AnnotationReloadRequestedAt: "t1"}
			})
			for range 2 {
				if res := f.reconcile(); res.RequeueAfter != requeueMissing {
					t.Fatalf("requeue = %v", res.RequeueAfter)
				}
			}
			replicas, ws, cond := f.state()
			if replicas != 1 || ws.Status.Phase != waasv1alpha2.PhaseRunning || cond == nil || cond.Reason != reasonPauseRefused {
				t.Fatalf("replicas=%d phase=%s cond=%+v", replicas, ws.Status.Phase, cond)
			}
			if n := f.announced(); n != 1 {
				t.Fatalf("events = %d, want one per occurrence", n)
			}
			if reloadRequested(ws) {
				t.Fatal("a reload pending at a refused pause must not restart the desktop later")
			}

			f.deny = refusedImageOnly
			f.reconcile()
			if replicas, ws, cond := f.state(); replicas != 0 || ws.Status.Phase != waasv1alpha2.PhasePaused || cond != nil {
				t.Fatalf("replicas=%d phase=%s cond=%+v", replicas, ws.Status.Phase, cond)
			}
		})
	}
}

func TestRefusedResumeStaysDownUntilItPasses(t *testing.T) {
	forEachWorkloadKind(t, func(t *testing.T, f *refusalFixture) {
		f.pause(true)
		f.reconcile()
		f.lagReady()
		down := func(step string) {
			t.Helper()
			for range 2 {
				if res := f.reconcile(); res.RequeueAfter != requeueMissing {
					t.Fatalf("%s: requeue = %v", step, res.RequeueAfter)
				}
			}
			replicas, ws, cond := f.state()
			ready := findCondition(ws, waasv1alpha2.ConditionReady)
			if replicas != 0 || ws.Status.Phase != waasv1alpha2.PhaseFailed || ready.Status != metav1.ConditionFalse ||
				cond == nil || cond.Reason != reasonResumeRefused || !strings.Contains(cond.Message, "admission webhook denied") {
				t.Fatalf("%s: replicas=%d phase=%s ready=%s cond=%+v", step, replicas, ws.Status.Phase, ready.Status, cond)
			}
			if n := f.announced(); n != 1 {
				t.Fatalf("%s: events = %d, want one per occurrence", step, n)
			}
		}

		// The replica count alone is refused.
		f.deny = everyWrite
		f.pause(false)
		f.announced()
		down("replicas")

		// The pod template is refused: the previous one is not started.
		f.deny = refusedImageOnly
		f.image(refusedImage)
		down("template")

		f.image("fixed:v3")
		f.reconcile()
		if replicas, ws, cond := f.state(); replicas != 1 || ws.Status.Phase != waasv1alpha2.PhaseRunning || cond != nil {
			t.Fatalf("replicas=%d phase=%s cond=%+v", replicas, ws.Status.Phase, cond)
		}
	})
}

func TestRefusedReloadIsConsumedAndReportedOncePerRequest(t *testing.T) {
	forEachWorkloadKind(t, func(t *testing.T, f *refusalFixture) {
		f.image(refusedImage)
		f.requestReload("t1")
		// A conflicting status write must not lose the refusal: the request
		// is consumed only once the status carries it.
		f.statusConflicts = 1
		if _, err := f.r.Reconcile(context.Background(), ctrl.Request{NamespacedName: client.ObjectKeyFromObject(f.ws)}); !apierrors.IsConflict(err) {
			t.Fatalf("err = %v, want the status conflict", err)
		}
		if _, ws, _ := f.state(); !reloadRequested(ws) {
			t.Fatal("the request must outlive a failed status write")
		}
		// The second reconcile writes nothing: the refusal must stay.
		f.reconcile()
		f.reconcile()
		replicas, ws, cond := f.state()
		if reloadRequested(ws) {
			t.Fatal("a refused reload must be consumed")
		}
		if replicas != 1 || cond == nil || cond.Reason != reasonReloadRefused {
			t.Fatalf("replicas=%d cond=%+v", replicas, cond)
		}
		if n := f.announced(); n != 1 {
			t.Fatalf("events = %d, want one per occurrence", n)
		}

		// The same shape, asked again: a new occurrence.
		f.requestReload("t2")
		f.reconcile()
		f.reconcile()
		if n := f.announced(); n != 1 {
			t.Fatalf("events of the second request = %d, want 1", n)
		}

		f.image("fixed:v3")
		f.reconcile()
		if _, _, cond := f.state(); cond != nil {
			t.Fatalf("a fixed template must clear the message: %+v", cond)
		}
	})
}

func TestRefusedCreationIsReported(t *testing.T) {
	for _, kind := range []waasv1alpha2.WorkloadKind{waasv1alpha2.WorkloadDeployment, waasv1alpha2.WorkloadStatefulSet, waasv1alpha2.WorkloadPod} {
		t.Run(string(kind), func(t *testing.T) {
			f := newRefusalFixture(t, kind)
			f.image(refusedImage)
			for range 2 {
				if res := f.reconcile(); res.RequeueAfter != requeueMissing {
					t.Fatalf("requeue = %v", res.RequeueAfter)
				}
			}
			ws := &waasv1alpha2.Workspace{}
			if err := f.c.Get(context.Background(), client.ObjectKeyFromObject(f.ws), ws); err != nil {
				t.Fatal(err)
			}
			cond := findCondition(ws, waasv1alpha2.ConditionWorkloadUpdateRejected)
			ready := findCondition(ws, waasv1alpha2.ConditionReady)
			if ws.Status.Phase != waasv1alpha2.PhaseFailed || ready.Status != metav1.ConditionFalse || cond == nil ||
				cond.Reason != reasonCreateRefused || !strings.Contains(cond.Message, "creation refused") {
				t.Fatalf("phase=%s ready=%s cond=%+v", ws.Status.Phase, ready.Status, cond)
			}
			if n := f.announced(); n != 1 {
				t.Fatalf("events = %d, want one per occurrence", n)
			}

			f.image("fixed:v3")
			f.reconcile()
			if err := f.c.Get(context.Background(), client.ObjectKeyFromObject(f.ws), ws); err != nil {
				t.Fatal(err)
			}
			if cond := findCondition(ws, waasv1alpha2.ConditionWorkloadUpdateRejected); cond != nil || ws.Status.Phase != waasv1alpha2.PhaseProvisioning {
				t.Fatalf("phase=%s cond=%+v", ws.Status.Phase, cond)
			}
		})
	}
}

// The refusal's own event tells why the workspace is Failed: the phase
// transition adds no second one.
func TestRefusedStartIsAnnouncedOnce(t *testing.T) {
	f := newRefusalFixture(t, waasv1alpha2.WorkloadDeployment)
	f.image(refusedImage)
	f.reconcile()
	if got := drainEvents(f.rec); strings.Count(got, "Warning ") != 1 {
		t.Fatalf("want the refusal as the only warning, got:\n%s", got)
	}
}

// Down, the boundary converges by itself: a reload asked of a workspace
// that is down and drifted must not wait for its resume.
func TestReloadRequestIsConsumedOnADriftedDownWorkspace(t *testing.T) {
	forEachWorkloadKind(t, func(t *testing.T, f *refusalFixture) {
		f.pause(true)
		f.reconcile()
		f.image(refusedImage)
		f.requestReload("t1")
		f.reconcile()
		_, ws, cond := f.state()
		if drift := findCondition(ws, waasv1alpha2.ConditionTemplateDrifted); cond == nil || cond.Reason != reasonTemplateRefused ||
			drift == nil || drift.Status != metav1.ConditionTrue {
			t.Fatalf("expected a down workspace left drifted, got cond=%+v drift=%+v", cond, drift)
		}
		if reloadRequested(ws) {
			t.Fatal("a reload asked while down must not restart the desktop later")
		}
	})
}

// A label value the API server refuses, on the object as in the pod
// template: reported once, and no obstacle to a pause.
func TestRefusedMetadataIsReportedOnceAndDoesNotBlockPause(t *testing.T) {
	forEachWorkloadKind(t, func(t *testing.T, f *refusalFixture) {
		invalid := func(labels map[string]string) bool { return labels["team"] == "blue team" }
		f.deny = func(obj client.Object) bool {
			_, tmpl := workloadParts(obj)
			return invalid(obj.GetLabels()) || invalid(tmpl.Labels)
		}
		f.tpl.Spec.Workload.Labels = map[string]string{"team": "blue team"}
		f.image(f.tpl.Spec.Image)
		f.reconcile()
		f.reconcile()
		if _, _, cond := f.state(); cond == nil || cond.Reason != reasonMetaRefused {
			t.Fatalf("cond = %+v", cond)
		}
		if n := f.announced(); n != 1 {
			t.Fatalf("events = %d, want one per occurrence", n)
		}

		// The pod template is refused first: the same values are not tried
		// again on the object.
		f.denied = 0
		f.pause(true)
		f.reconcile()
		replicas, ws, cond := f.state()
		if replicas != 0 || ws.Status.Phase != waasv1alpha2.PhasePaused || cond == nil || cond.Reason != reasonTemplateRefused {
			t.Fatalf("replicas=%d phase=%s cond=%+v", replicas, ws.Status.Phase, cond)
		}
		if f.denied != 1 || f.announced() != 1 {
			t.Fatalf("refused writes = %d, want the pod template alone, announced once", f.denied)
		}
	})
}

// A reconcile that stops before the workload has its own message: an
// earlier refusal must not hide it.
func TestEarlierRefusalDoesNotHideALaterFailure(t *testing.T) {
	f := newRefusalFixture(t, waasv1alpha2.WorkloadDeployment)
	f.reconcile()
	refuse := func() {
		t.Helper()
		f.image(refusedImage)
		f.requestReload("t1")
		f.reconcile()
		if _, _, cond := f.state(); cond == nil {
			t.Fatal("expected a refusal")
		}
	}

	refuse()
	f.r.reportTeardownFailure(context.Background(), f.ws, "tearing down placed objects", errors.New("boom"))
	if _, _, cond := f.state(); cond != nil {
		t.Fatalf("teardown failure hidden by %+v", cond)
	}

	f.image("v3")
	refuse()
	if err := f.c.Delete(context.Background(), f.tpl); err != nil {
		t.Fatal(err)
	}
	f.reconcile()
	if _, ws, cond := f.state(); cond != nil || ws.Status.Phase != waasv1alpha2.PhasePending {
		t.Fatalf("phase=%s, missing template hidden by %+v", ws.Status.Phase, cond)
	}
}
