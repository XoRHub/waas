package controller

import (
	"context"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

const psaEnforce = "pod-security.kubernetes.io/enforce"

// psaTemplate is linuxTemplate with an explicit placement.podSecurity.
func psaTemplate(levels *waasv1alpha2.PodSecuritySpec) *waasv1alpha2.WorkspaceTemplate {
	tpl := linuxTemplate()
	if levels != nil {
		tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{PodSecurity: levels}
	}
	return tpl
}

// aliceNamespaceWith is the existing target namespace carrying PSA labels.
func aliceNamespaceWith(labels map[string]string) *corev1.Namespace {
	ns := aliceNamespace()
	for k, v := range labels {
		ns.Labels[k] = v
	}
	return ns
}

// reconcilePSA reconciles ws once and returns the stored workspace,
// whether the desktop Deployment exists and the recorded events.
func reconcilePSA(t *testing.T, ws *waasv1alpha2.Workspace, objs ...client.Object) (*waasv1alpha2.Workspace, bool, string, client.Client) {
	t.Helper()
	r, c := newFixture(t, append(objs, ws)...)
	rec := record.NewFakeRecorder(64)
	r.Recorder = rec
	reconcile(t, r, ws)
	ctx := context.Background()
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, types.NamespacedName{Namespace: ws.Namespace, Name: ws.Name}, got); err != nil {
		t.Fatal(err)
	}
	err := c.Get(ctx, computeKey(ws), &appsv1.Deployment{})
	return got, err == nil, drainEvents(rec), c
}

func mismatchCondition(ws *waasv1alpha2.Workspace) string {
	for _, c := range ws.Status.Conditions {
		if c.Reason == string(ReasonNamespacePodSecurityMismatch) {
			return c.Message
		}
	}
	return ""
}

func TestNamespacePodSecurityMismatchFailsClosed(t *testing.T) {
	restricted := &waasv1alpha2.PodSecuritySpec{Enforce: waasv1alpha2.PodSecurityRestricted}
	for name, labels := range map[string]map[string]string{
		"weaker level":      {psaEnforce: "baseline"},
		"much weaker level": {psaEnforce: "privileged"},
		"no label":          nil,
	} {
		t.Run(name, func(t *testing.T) {
			tpl := psaTemplate(restricted)
			got, deployed, events, _ := reconcilePSA(t, placedWorkspace(), tpl, aliceNamespaceWith(labels))
			if deployed {
				t.Fatal("no compute may be created in a namespace of another enforce level")
			}
			msg := mismatchCondition(got)
			if got.Status.Phase != waasv1alpha2.PhaseFailed || msg == "" {
				t.Fatalf("want PhaseFailed with %s, got %s %+v", ReasonNamespacePodSecurityMismatch, got.Status.Phase, got.Status.Conditions)
			}
			for _, want := range []string{`"waas-alice"`, `"xfce"`, "restricted", "relabel", "recreate the workspace"} {
				if !strings.Contains(msg, want) {
					t.Errorf("message %q must contain %q", msg, want)
				}
			}
			if labels == nil && !strings.Contains(msg, psaEnforce+"=restricted") {
				t.Errorf("a missing label must name the label to set, got %q", msg)
			}
			if labels != nil && !strings.Contains(msg, "enforce="+labels[psaEnforce]) {
				t.Errorf("message must name the namespace's level, got %q", msg)
			}
			if !strings.Contains(events, "Warning "+string(ReasonNamespacePodSecurityMismatch)) {
				t.Errorf("want a Warning event, got %q", events)
			}
		})
	}
}

func TestNamespacePodSecurityCheckAdmits(t *testing.T) {
	restricted := &waasv1alpha2.PodSecuritySpec{Enforce: waasv1alpha2.PodSecurityRestricted}
	weak := map[string]string{psaEnforce: "privileged"}
	running := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "cad-station", Namespace: "waas-alice", Labels: workspaceLabels(placedWorkspace())}}
	unplacedNs := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "default"}}
	cases := []struct {
		name string
		ws   *waasv1alpha2.Workspace
		objs []client.Object
	}{
		{"same level", placedWorkspace(), []client.Object{psaTemplate(restricted), aliceNamespaceWith(map[string]string{psaEnforce: "restricted"})}},
		// Opt-in: without an explicit enforce, today's behavior.
		{"template without podSecurity", placedWorkspace(), []client.Object{psaTemplate(nil), aliceNamespaceWith(weak)}},
		{"template with warn only", placedWorkspace(), []client.Object{psaTemplate(&waasv1alpha2.PodSecuritySpec{Warn: "restricted"}), aliceNamespaceWith(weak)}},
		// ensureNamespace creates it with the template's levels.
		{"namespace absent", placedWorkspace(), []client.Object{psaTemplate(restricted)}},
		// Grandfathering: running compute is never failed by the check.
		{"existing compute", placedWorkspace(), []client.Object{psaTemplate(restricted), aliceNamespaceWith(weak), running}},
		{"unplaced workspace", workspace(), []client.Object{psaTemplate(restricted), unplacedNs}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, deployed, events, _ := reconcilePSA(t, tc.ws, tc.objs...)
			if msg := mismatchCondition(got); msg != "" || got.Status.Phase == waasv1alpha2.PhaseFailed || !deployed {
				t.Fatalf("want the workspace provisioned, got phase %s, deployed %v, %q", got.Status.Phase, deployed, msg)
			}
			if strings.Contains(events, string(ReasonNamespacePodSecurityMismatch)) {
				t.Fatalf("no mismatch event expected, got %q", events)
			}
		})
	}
}

// A namespace stricter than the template would get its pods refused.
func TestNamespacePodSecurityStricterLevelFails(t *testing.T) {
	tpl := psaTemplate(&waasv1alpha2.PodSecuritySpec{Enforce: waasv1alpha2.PodSecurityBaseline})
	got, deployed, _, _ := reconcilePSA(t, placedWorkspace(), tpl, aliceNamespaceWith(map[string]string{psaEnforce: "restricted"}))
	if deployed || got.Status.Phase != waasv1alpha2.PhaseFailed || !strings.Contains(mismatchCondition(got), "enforce=restricted") {
		t.Fatalf("want PhaseFailed naming enforce=restricted, got %s, deployed %v, %+v", got.Status.Phase, deployed, got.Status.Conditions)
	}
}

// Relabelling the namespace unblocks the Failed workspace on the next
// reconcile.
func TestNamespacePodSecurityRecoversAfterRelabel(t *testing.T) {
	ws := placedWorkspace()
	r, c := newFixture(t, psaTemplate(&waasv1alpha2.PodSecuritySpec{Enforce: waasv1alpha2.PodSecurityRestricted}), ws,
		aliceNamespaceWith(map[string]string{psaEnforce: "baseline"}))
	r.Recorder = record.NewFakeRecorder(64)
	ctx := context.Background()
	reconcile(t, r, ws)
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil || got.Status.Phase != waasv1alpha2.PhaseFailed {
		t.Fatalf("want PhaseFailed first, got %s (%v)", got.Status.Phase, err)
	}

	ns := &corev1.Namespace{}
	if err := c.Get(ctx, types.NamespacedName{Name: "waas-alice"}, ns); err != nil {
		t.Fatal(err)
	}
	ns.Labels[psaEnforce] = "restricted"
	if err := c.Update(ctx, ns); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)

	if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase == waasv1alpha2.PhaseFailed {
		t.Fatalf("the relabelled namespace must unblock the workspace, got %+v", got.Status.Conditions)
	}
	if err := c.Get(ctx, computeKey(ws), &appsv1.Deployment{}); err != nil {
		t.Fatalf("want the workload created after the relabel: %v", err)
	}
}

// A workspace created paused gets no compute in a mismatching namespace
// either: its 0-replica Deployment would grandfather it at resume.
func TestNamespacePodSecurityCheckedWhilePaused(t *testing.T) {
	tpl := psaTemplate(&waasv1alpha2.PodSecuritySpec{Enforce: waasv1alpha2.PodSecurityRestricted})
	weak := map[string]string{psaEnforce: "baseline"}
	paused := placedWorkspace()
	paused.Spec.Paused = true

	got, deployed, _, _ := reconcilePSA(t, paused, tpl, aliceNamespaceWith(weak))
	if deployed || got.Status.Phase != waasv1alpha2.PhaseFailed || mismatchCondition(got) == "" {
		t.Fatalf("want PhaseFailed with %s and no Deployment, got %s, deployed %v", ReasonNamespacePodSecurityMismatch, got.Status.Phase, deployed)
	}

	// Grandfathering holds while paused too.
	paused = placedWorkspace()
	paused.Spec.Paused = true
	running := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "cad-station", Namespace: "waas-alice", Labels: workspaceLabels(placedWorkspace())}}
	got, _, _, _ = reconcilePSA(t, paused, tpl, aliceNamespaceWith(weak), running)
	if got.Status.Phase != waasv1alpha2.PhasePaused || mismatchCondition(got) != "" {
		t.Fatalf("a paused workspace with compute is untouched, got %s %+v", got.Status.Phase, got.Status.Conditions)
	}
}

// A namespace created by a concurrent reconcile is not in the cache yet:
// the check sees NotFound, then Create says AlreadyExists. An opt-in
// template must not land in that unchecked namespace; others carry on.
func TestNamespacePodSecurityNamespaceCreatedConcurrently(t *testing.T) {
	for name, tc := range map[string]struct {
		levels   *waasv1alpha2.PodSecuritySpec
		deployed bool
	}{
		"explicit enforce retries": {&waasv1alpha2.PodSecuritySpec{Enforce: waasv1alpha2.PodSecurityRestricted}, false},
		"no explicit enforce":      {nil, true},
	} {
		t.Run(name, func(t *testing.T) {
			ws := placedWorkspace()
			c := fake.NewClientBuilder().
				WithScheme(newScheme(t)).
				WithObjects(psaTemplate(tc.levels), ws, aliceNamespaceWith(map[string]string{psaEnforce: "baseline"})).
				WithStatusSubresource(&waasv1alpha2.Workspace{}, &appsv1.Deployment{}).
				WithInterceptorFuncs(interceptor.Funcs{
					Get: func(ctx context.Context, cl client.WithWatch, key client.ObjectKey, obj client.Object, opts ...client.GetOption) error {
						if _, ok := obj.(*corev1.Namespace); ok {
							return apierrors.NewNotFound(corev1.Resource("namespaces"), key.Name)
						}
						return cl.Get(ctx, key, obj, opts...)
					},
				}).
				Build()
			rec := record.NewFakeRecorder(64)
			r := &WorkspaceReconciler{Client: c, Recorder: rec, Probe: func(string) error { return nil }}
			_, err := r.Reconcile(context.Background(), ctrl.Request{NamespacedName: client.ObjectKeyFromObject(ws)})
			deployErr := c.Get(context.Background(), computeKey(ws), &appsv1.Deployment{})
			if (err == nil) != tc.deployed || (deployErr == nil) != tc.deployed {
				t.Fatalf("want deployed=%v, got reconcile err %v, deployment err %v", tc.deployed, err, deployErr)
			}
			if events := drainEvents(rec); strings.Contains(events, "NamespaceCreated") {
				t.Fatalf("no NamespaceCreated event for a namespace that already existed, got %q", events)
			}
		})
	}
}

// warn/audit mismatches only say so: the workspace proceeds and the
// namespace keeps its labels.
func TestNamespacePodSecurityWarnAuditMismatchOnlyWarns(t *testing.T) {
	tpl := psaTemplate(&waasv1alpha2.PodSecuritySpec{Enforce: "baseline", Warn: "baseline", Audit: "restricted"})
	labels := map[string]string{psaEnforce: "baseline", "pod-security.kubernetes.io/warn": "restricted"}
	got, deployed, events, c := reconcilePSA(t, placedWorkspace(), tpl, aliceNamespaceWith(labels))
	if got.Status.Phase == waasv1alpha2.PhaseFailed || !deployed {
		t.Fatalf("warn/audit mismatches must not block, got %s %+v", got.Status.Phase, got.Status.Conditions)
	}
	for _, want := range []string{"warn=restricted", "pod-security.kubernetes.io/audit"} {
		if !strings.Contains(events, want) {
			t.Errorf("want a Warning event mentioning %q, got %q", want, events)
		}
	}
	ns := &corev1.Namespace{}
	if err := c.Get(context.Background(), types.NamespacedName{Name: "waas-alice"}, ns); err != nil {
		t.Fatal(err)
	}
	if ns.Labels["pod-security.kubernetes.io/warn"] != "restricted" || ns.Labels["pod-security.kubernetes.io/audit"] != "" {
		t.Fatalf("the check is read-only, got %v", ns.Labels)
	}
}
