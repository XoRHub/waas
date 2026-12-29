package controller

// What Reconcile reports around the workload: the events of each
// transition, the requeue it asks for and the catalog reads it costs.

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/kubevirt"
	"github.com/xorhub/waas/operator/pkg/policy"
)

// readyDeployment is the workspace's Deployment as its controller reports
// it once the desktop pod is ready (the fake client runs no controller).
func readyDeployment(ws *waasv1alpha2.Workspace) *appsv1.Deployment {
	return &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: "ws-marc", Namespace: "default", Labels: workspaceLabels(ws)},
		Status:     appsv1.DeploymentStatus{ReadyReplicas: 1},
	}
}

func setReadyReplicas(t *testing.T, c client.Client, n int32) {
	t.Helper()
	dep := &appsv1.Deployment{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatal(err)
	}
	dep.Status.ReadyReplicas = n
	if err := c.Status().Update(context.Background(), dep); err != nil {
		t.Fatal(err)
	}
}

// Reconciles are frequent, the event stream must not be: each milestone is
// announced by the reconcile that reaches it, and not by the next one.
func TestReconcileAnnouncesEachTransitionOnce(t *testing.T) {
	ctx := context.Background()
	tpl := linuxTemplate()
	ws := workspace()
	r, c := newFixture(t, tpl, ws, catalogEntry(true), openPolicy(nil))
	rec := record.NewFakeRecorder(64)
	r.Recorder = rec
	// expect reconciles twice and wants every event exactly once.
	expect := func(step string, events ...string) {
		t.Helper()
		reconcile(t, r, ws)
		reconcile(t, r, ws)
		got := drainEvents(rec)
		for _, e := range events {
			if n := strings.Count(got, e+" "); n != 1 {
				t.Fatalf("%s: %d %q event(s) over two reconciles, want 1; events:\n%s", step, n, e, got)
			}
		}
		if n := strings.Count(got, "\n") + 1; got == "" && len(events) != 0 || got != "" && n != len(events) {
			t.Fatalf("%s: want only %v, got:\n%s", step, events, got)
		}
	}

	expect("creation", "Normal PolicyApplied", "Normal Provisioning")

	setReadyReplicas(t, c, 1)
	expect("ready", "Normal Ready")

	tpl.Spec.Env = []corev1.EnvVar{{Name: "A", Value: "1"}}
	if err := c.Update(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	expect("template edit", "Normal TemplateDrifted")

	if err := c.Get(ctx, client.ObjectKeyFromObject(ws), ws); err != nil {
		t.Fatal(err)
	}
	ws.Annotations = map[string]string{waasv1alpha2.AnnotationReloadRequestedAt: "2026-07-10T09:00:00Z"}
	if err := c.Update(ctx, ws); err != nil {
		t.Fatal(err)
	}
	// The desktop restarts: it comes up again.
	expect("reload", "Normal WorkloadReloaded", "Normal Provisioning", "Normal Ready")

	setReadyReplicas(t, c, 0)
	seedPod(t, c, errorPod(ws, "ws-marc-abc", "CrashLoopBackOff"))
	expect("crash loop", "Warning CrashLoopBackOff")
}

// The requeue of each end of a reconcile. A workload still coming up is
// polled on the short loop and leaves the lifetime out: that loop reaches
// the expiry anyway.
func TestReconcileRequeueAfter(t *testing.T) {
	downEdge := paris(t, "2026-07-06 22:00") // scheduledTemplate's
	notListening := func(string) error { return errors.New("connection refused") }
	for name, tc := range map[string]struct {
		// at is the reconcile's instant under scheduledTemplate; zero: no
		// schedule.
		at time.Time
		// ttlLeft is what remains of the policy's max lifetime; zero: none.
		ttlLeft time.Duration
		paused  bool
		ready   bool
		probe   func(string) error
		// The requeue must be in (above, want].
		above, want time.Duration
	}{
		"provisioning":                         {above: requeueTransient - 1, want: requeueTransient},
		"provisioning, edge sooner":            {at: downEdge.Add(-2 * time.Second), above: 2*time.Second - 1, want: 2 * time.Second},
		"provisioning, lifetime left out":      {ttlLeft: 4 * time.Second, above: requeueTransient - 1, want: requeueTransient},
		"not listening":                        {ready: true, probe: notListening, above: 10*time.Second - 1, want: 10 * time.Second},
		"not listening, edge sooner":           {ready: true, probe: notListening, at: downEdge.Add(-2 * time.Second), above: 2*time.Second - 1, want: 2 * time.Second},
		"not listening, lifetime sooner":       {ready: true, probe: notListening, ttlLeft: 8 * time.Second, above: 0, want: 8 * time.Second},
		"running":                              {ready: true, above: -1, want: 0},
		"running, edge":                        {ready: true, at: downEdge.Add(-time.Hour), above: time.Hour - 1, want: time.Hour},
		"running, lifetime sooner":             {ready: true, at: downEdge.Add(-2 * time.Hour), ttlLeft: time.Hour, above: 59 * time.Minute, want: time.Hour},
		"stopped by schedule":                  {ready: true, at: downEdge.Add(time.Hour), above: 9*time.Hour - 1, want: 9 * time.Hour},
		"stopped by schedule, lifetime sooner": {ready: true, at: downEdge.Add(time.Hour), ttlLeft: time.Hour, above: 59 * time.Minute, want: time.Hour},
		"paused":                               {paused: true, above: -1, want: 0},
		"paused, lifetime":                     {paused: true, ttlLeft: time.Hour, above: 59 * time.Minute, want: time.Hour},
	} {
		t.Run(name, func(t *testing.T) {
			ws := workspace()
			ws.Spec.Paused = tc.paused
			var lifecycle *waasv1alpha2.PolicyLifecycle
			if tc.ttlLeft > 0 {
				ttl := 24 * time.Hour
				lifecycle = &waasv1alpha2.PolicyLifecycle{MaxLifetime: &metav1.Duration{Duration: ttl}}
				ws.CreationTimestamp = metav1.NewTime(time.Now().Add(tc.ttlLeft - ttl))
			}
			tpl := linuxTemplate()
			if !tc.at.IsZero() {
				tpl = scheduledTemplate()
			}
			objs := []client.Object{tpl, ws, catalogEntry(true), openPolicy(lifecycle)}
			if tc.ready {
				objs = append(objs, readyDeployment(ws))
			}
			r, _ := newFixture(t, objs...)
			if !tc.at.IsZero() {
				r.Now = func() time.Time { return tc.at }
			}
			if tc.probe != nil {
				r.Probe = tc.probe
			}
			if res := reconcile(t, r, ws); res.RequeueAfter <= tc.above || res.RequeueAfter > tc.want {
				t.Fatalf("requeue = %s, want in (%s, %s]", res.RequeueAfter, tc.above, tc.want)
			}
		})
	}
}

// A refused start is retried on the slow loop, and still wakes up for a
// schedule edge that comes sooner.
func TestRefusedStartRequeuesAtASoonerScheduleEdge(t *testing.T) {
	f := newRefusalFixture(t, waasv1alpha2.WorkloadDeployment)
	f.tpl.Spec.Schedule = scheduledTemplate().Spec.Schedule
	f.image(refusedImage)
	f.r.Now = func() time.Time { return paris(t, "2026-07-06 22:00").Add(-2 * time.Second) }
	if res := f.reconcile(); res.RequeueAfter != 2*time.Second {
		t.Fatalf("requeue = %s, want the edge in 2s", res.RequeueAfter)
	}
}

// Nor does the slow loop of a refusal sleep past the max lifetime's expiry.
func TestRefusedRequeueKeepsTheLifetime(t *testing.T) {
	if got := upRequeue(true, false, false, 0, 4*time.Second); got != 4*time.Second {
		t.Fatalf("requeue = %s, want the expiry in 4s", got)
	}
}

// The KubeVirt path stays binary: a virt-launcher pod in an error state
// does not make the workspace Failed. Down, the status names no endpoint.
func TestReconcileWindowsVMHasNoFailureDetection(t *testing.T) {
	ctx := context.Background()
	ws := workspace()
	r, c := newFixture(t, windowsTemplate(), ws)
	r.KubeVirtAvailable = true

	reconcile(t, r, ws)
	seedPod(t, c, errorPod(ws, "virt-launcher-ws-marc", "CrashLoopBackOff"))
	if res := reconcile(t, r, ws); res.RequeueAfter != requeueTransient {
		t.Fatalf("requeue = %s, want the short loop", res.RequeueAfter)
	}
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
		t.Fatal(err)
	}
	if st := got.Status; st.Phase != waasv1alpha2.PhaseProvisioning || st.Address == "" || st.Port == 0 || len(st.Protocols) == 0 {
		t.Fatalf("expected Provisioning with its endpoint, got %+v", st)
	}

	got.Spec.Paused = true
	if err := c.Update(ctx, got); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)
	if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
		t.Fatal(err)
	}
	if st := got.Status; st.Phase != waasv1alpha2.PhasePaused || st.Address != "" || st.Port != 0 || st.Protocol != "" || st.Protocols != nil {
		t.Fatalf("expected Paused without an endpoint, got %+v", st)
	}
	vm := &unstructured.Unstructured{}
	vm.SetGroupVersionKind(kubevirt.VirtualMachineGVK)
	if err := c.Get(ctx, computeKey(ws), vm); err != nil {
		t.Fatal(err)
	}
	if running, _, _ := unstructured.NestedBool(vm.Object, "spec", "running"); running {
		t.Fatal("a paused VM must be stopped")
	}
}

// The catalog feeds governance, the pull secret and the pod template: one
// read serves them all.
func TestReconcileCatalogLists(t *testing.T) {
	ws := workspace()
	r, lists := listCounter[*waasv1alpha2.WorkspaceImageList](t, nil, linuxTemplate(), ws, catalogEntry(true, "amd64"), openPolicy(nil))
	reconcile(t, r, ws)
	if *lists != 1 {
		t.Fatalf("%d WorkspaceImage list(s) for one reconcile, want 1", *lists)
	}
}

// Without the catalog nothing says the image is allowed: no new compute.
func TestReconcileCatalogListErrorDeniesNewCompute(t *testing.T) {
	ctx := context.Background()
	ws := workspace()
	r, _ := listCounter[*waasv1alpha2.WorkspaceImageList](t, errors.New("apiserver unavailable"), linuxTemplate(), ws, catalogEntry(true), openPolicy(nil))
	if res := reconcile(t, r, ws); res.RequeueAfter != requeueMissing {
		t.Fatalf("requeue = %s, want the slow loop", res.RequeueAfter)
	}
	if err := r.Get(ctx, computeKey(ws), &appsv1.Deployment{}); !apierrors.IsNotFound(err) {
		t.Fatalf("no compute may be created without the catalog, got err=%v", err)
	}
	got := &waasv1alpha2.Workspace{}
	if err := r.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
		t.Fatal(err)
	}
	if cond := findCondition(got, waasv1alpha2.ConditionReady); got.Status.Phase != waasv1alpha2.PhaseFailed || cond == nil || cond.Reason != string(policy.ReasonInternalError) {
		t.Fatalf("expected Failed with the internal error, got %s %+v", got.Status.Phase, cond)
	}
}

// Where governance does not run, a catalog that cannot be read still stops
// the reconcile: a pod template built without its entry would drop the
// pull secret and the arch affinity.
func TestReconcileCatalogListErrorFailsTheReconcile(t *testing.T) {
	listErr := errors.New("apiserver unavailable")
	for name, seed := range map[string]func(*waasv1alpha2.Workspace) []client.Object{
		"existing compute": func(ws *waasv1alpha2.Workspace) []client.Object { return []client.Object{readyDeployment(ws)} },
		"created paused":   func(ws *waasv1alpha2.Workspace) []client.Object { ws.Spec.Paused = true; return nil },
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			ws := workspace()
			objs := append(seed(ws), linuxTemplate(), ws, catalogEntry(true, "amd64"), openPolicy(nil))
			r, _ := listCounter[*waasv1alpha2.WorkspaceImageList](t, listErr, objs...)
			if _, err := r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(ws)}); !errors.Is(err, listErr) {
				t.Fatalf("Reconcile error = %v, want the list error", err)
			}
			dep := &appsv1.Deployment{}
			if err := r.Get(ctx, computeKey(ws), dep); client.IgnoreNotFound(err) != nil {
				t.Fatal(err)
			}
			if len(dep.Spec.Template.Spec.Containers) != 0 {
				t.Fatalf("no workload may be written without the catalog, got %+v", dep.Spec.Template.Spec)
			}
		})
	}
}
