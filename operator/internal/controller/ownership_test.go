package controller

// Ownership: the workspace's objects are found by name, and only the
// operator's labels prove one is the workspace's own. Anything else under
// that name is never written nor deleted.

import (
	"context"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	"github.com/xorhub/waas/operator/internal/kubevirt"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func TestOwnedBy(t *testing.T) {
	ws := placedWorkspace()
	for name, tc := range map[string]struct {
		namespace string
		labels    map[string]string
		want      bool
	}{
		"own":                             {"waas-alice", workspaceLabels(ws), true},
		"unlabeled":                       {"waas-alice", nil, false},
		"another workspace":               {"waas-alice", map[string]string{labelWorkspace: "other", labelWorkspaceNS: ws.Namespace}, false},
		"same name, another CR namespace": {"waas-alice", map[string]string{labelWorkspace: ws.Name, labelWorkspaceNS: "elsewhere"}, false},
		// Legacy objects carry no CR-namespace label and sit beside their CR.
		"legacy, beside the CR": {ws.Namespace, map[string]string{labelWorkspace: ws.Name}, true},
		"legacy, elsewhere":     {"waas-alice", map[string]string{labelWorkspace: ws.Name}, false},
	} {
		obj := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Namespace: tc.namespace, Name: "x", Labels: tc.labels}}
		if got := ownedBy(obj, ws); got != tc.want {
			t.Errorf("%s: ownedBy = %v, want %v", name, got, tc.want)
		}
	}
}

// windowsTemplate is the KubeVirt path; the reconciler needs
// KubeVirtAvailable with it.
func windowsTemplate() *waasv1alpha2.WorkspaceTemplate {
	tpl := linuxTemplate()
	tpl.Spec.OS = waasv1alpha2.OSWindows
	return tpl
}

// foreignVM is a stopped VirtualMachine nobody labeled: a reconcile that
// took it for its own would start it.
func foreignVM() *unstructured.Unstructured {
	vm := &unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{"running": false}}}
	vm.SetGroupVersionKind(kubevirt.VirtualMachineGVK)
	return vm
}

// readyCondition is the workspace's phase and Ready condition as stored.
func readyCondition(t *testing.T, c client.Client, ws *waasv1alpha2.Workspace) (waasv1alpha2.WorkspacePhase, metav1.Condition) {
	t.Helper()
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(ws), got); err != nil {
		t.Fatal(err)
	}
	cond := meta.FindStatusCondition(got.Status.Conditions, waasv1alpha2.ConditionReady)
	if cond == nil {
		return got.Status.Phase, metav1.Condition{}
	}
	return got.Status.Phase, *cond
}

// wantNameConflict reconciles ws and expects the visible refusal: slow
// loop, PhaseFailed, a NameConflict condition. Returns its message.
func wantNameConflict(t *testing.T, r *WorkspaceReconciler, c client.Client, ws *waasv1alpha2.Workspace) string {
	t.Helper()
	if res := reconcile(t, r, ws); res.RequeueAfter != requeueMissing {
		t.Fatalf("a name conflict is retried on the slow loop, got %v", res.RequeueAfter)
	}
	phase, cond := readyCondition(t, c, ws)
	if phase != waasv1alpha2.PhaseFailed || cond.Reason != reasonNameConflict {
		t.Fatalf("want PhaseFailed with a %s condition, got %s %+v", reasonNameConflict, phase, cond)
	}
	return cond.Message
}

// An object that is not the workspace's own, under its compute name, is
// left exactly as it is by the reconcile AND by the deletion; the
// workspace says why it is Failed, and its deletion still completes.
func TestForeignObjectIsNeverWrittenNorDeleted(t *testing.T) {
	workload := func(kind waasv1alpha2.WorkloadKind) func() *waasv1alpha2.WorkspaceTemplate {
		return func() *waasv1alpha2.WorkspaceTemplate {
			tpl := linuxTemplate()
			tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{Kind: kind}
			return tpl
		}
	}
	cases := map[string]struct {
		tpl    func() *waasv1alpha2.WorkspaceTemplate
		paused bool // a paused bare Pod is the delete path
		obj    client.Object
	}{
		"secret":      {tpl: linuxTemplate, obj: &corev1.Secret{Data: map[string][]byte{"token": []byte("theirs")}}},
		"configmap":   {tpl: kasmTemplate, obj: &corev1.ConfigMap{Data: map[string]string{"key": "theirs"}}},
		"deployment":  {tpl: linuxTemplate, obj: &appsv1.Deployment{}},
		"statefulset": {tpl: workload(waasv1alpha2.WorkloadStatefulSet), obj: &appsv1.StatefulSet{}},
		"pod":         {tpl: workload(waasv1alpha2.WorkloadPod), paused: true, obj: &corev1.Pod{}},
		"service":     {tpl: linuxTemplate, obj: &corev1.Service{Spec: corev1.ServiceSpec{Ports: []corev1.ServicePort{{Name: "theirs", Port: 1234}}}}},
		"vm":          {tpl: windowsTemplate, obj: foreignVM()},
	}
	ctx := context.Background()
	for name, tc := range cases {
		for placement, ws := range map[string]*waasv1alpha2.Workspace{"local": workspace(), "placed": placedWorkspace()} {
			t.Run(name+"/"+placement, func(t *testing.T) {
				tpl := tc.tpl()
				ws.Spec.TemplateRef, ws.Spec.Paused = tpl.Name, tc.paused
				key := computeKey(ws)
				foreign := tc.obj.DeepCopyObject().(client.Object)
				foreign.SetNamespace(key.Namespace)
				foreign.SetName(key.Name)
				r, c := newFixture(t, tpl, ws, foreign)
				r.KubeVirtAvailable = true
				untouched := func(stage string) {
					t.Helper()
					got := tc.obj.DeepCopyObject().(client.Object)
					if err := c.Get(ctx, key, got); err != nil {
						t.Fatalf("%s: the foreign object must still exist: %v", stage, err)
					}
					if got.GetResourceVersion() != foreign.GetResourceVersion() || len(got.GetLabels()) != 0 {
						t.Fatalf("%s: the foreign object was written: %+v", stage, got)
					}
				}

				wantNameConflict(t, r, c, ws)
				untouched("reconcile")
				got := &waasv1alpha2.Workspace{}
				if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
					t.Fatal(err)
				}

				if err := c.Delete(ctx, got); err != nil {
					t.Fatal(err)
				}
				reconcile(t, r, ws) // finalizer path
				if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); !apierrors.IsNotFound(err) {
					t.Fatalf("the workspace must still be deletable, got %v", err)
				}
				untouched("deletion")
			})
		}
	}
}

// A max lifetime reclaims the workspace's own home volume, not a volume
// under that name the workspace was refused.
func TestExpiredWorkspaceKeepsAVolumeItNeverOwned(t *testing.T) {
	ws := workspace()
	ws.CreationTimestamp = metav1.NewTime(time.Now().Add(-48 * time.Hour))
	ttl := &waasv1alpha2.PolicyLifecycle{MaxLifetime: &metav1.Duration{Duration: 24 * time.Hour}}
	pvc := &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: "ws-marc-home", Namespace: "default"}}
	r, c := newFixture(t, linuxTemplate(), ws, pvc, catalogEntry(true), openPolicy(ttl))

	reconcile(t, r, ws)
	reconcile(t, r, ws)

	if err := c.Get(context.Background(), client.ObjectKeyFromObject(ws), &waasv1alpha2.Workspace{}); !apierrors.IsNotFound(err) {
		t.Fatalf("expired workspace must be deleted, got err=%v", err)
	}
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(pvc), &corev1.PersistentVolumeClaim{}); err != nil {
		t.Fatalf("a volume the workspace never owned must survive its expiry: %v", err)
	}
}

// The live home of another workspace of the same owner is not taken over
// (its deletion would take the volume with it); once that workspace is
// gone, the volume is free.
func TestHomeOfALiveWorkspaceIsNotTakenOver(t *testing.T) {
	ws := workspace()
	other := workspace()
	other.Name, other.Spec.HomeVolumeName = "y", "ws-marc-home"
	pvc := boundHome("ws-marc-home", "5Gi")
	pvc.Labels = workspaceLabels(other)
	r, c, _, writes := expansionFixture(t, nil, linuxTemplate(), ws, other, pvc)

	if msg := wantNameConflict(t, r, c, ws); !strings.Contains(msg, "default/y") {
		t.Fatalf("the refusal must name the workspace holding the volume, got %q", msg)
	}
	if *writes != 0 {
		t.Fatalf("the home of a live workspace must not be written (writes=%d)", *writes)
	}

	if err := c.Delete(context.Background(), other); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)
	if got := getHomePVC(t, c, "ws-marc-home"); !ownedBy(got, ws) {
		t.Fatalf("the volume of a workspace that is gone must be taken over, labels %v", got.Labels)
	}
}

// A Secret under the pull-secret copy's name that the operator did not
// make (both labels) is never overwritten nor recreated.
func TestForeignPullSecretCopyIsNeverWritten(t *testing.T) {
	for name, labels := range map[string]map[string]string{
		"unlabeled":           nil,
		"managed-by only":     {labelManagedBy: managerName},
		"pull-secret only":    {waasv1alpha2.LabelPullSecret: "true"},
		"another managed-by":  {labelManagedBy: "helm", waasv1alpha2.LabelPullSecret: "true"},
		"same type and label": {waasv1alpha2.LabelPullSecret: "true"},
	} {
		t.Run(name, func(t *testing.T) {
			ws := placedWorkspace()
			tpl := linuxTemplate()
			tpl.Spec.Overrides = &waasv1alpha2.TemplateOverrides{
				AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldPlacement},
			}
			theirs := &corev1.Secret{
				ObjectMeta: metav1.ObjectMeta{Name: "waas-pull-acme-pull", Namespace: "waas-alice", Labels: labels},
				Data:       map[string][]byte{"token": []byte("theirs")},
			}
			if name == "same type and label" {
				theirs.Type = corev1.SecretTypeDockerConfigJson
			}
			r, c := newFixture(t, tpl, ws, privateCatalogEntry(), openPolicy(nil), theirs,
				dockerSecret("acme-pull", `{"auths":{"reg.acme":{"auth":"djE="}}}`))

			wantNameConflict(t, r, c, ws)

			got := &corev1.Secret{}
			if err := c.Get(context.Background(), client.ObjectKeyFromObject(theirs), got); err != nil {
				t.Fatalf("the foreign Secret must still exist: %v", err)
			}
			if got.ResourceVersion != theirs.ResourceVersion || string(got.Data["token"]) != "theirs" {
				t.Fatalf("the foreign Secret was written: %+v", got)
			}
			if err := c.Get(context.Background(), computeKey(ws), &appsv1.Deployment{}); !apierrors.IsNotFound(err) {
				t.Fatalf("no compute behind a pull secret that is not ours, got %v", err)
			}
		})
	}
}

// A foreign object under the compute name is not this workspace's
// compute: it grandfathers nothing, the governance check still runs.
func TestForeignComputeDoesNotSkipGovernance(t *testing.T) {
	for name, tc := range map[string]struct {
		tpl func() *waasv1alpha2.WorkspaceTemplate
		obj client.Object
	}{
		"deployment": {linuxTemplate, &appsv1.Deployment{}},
		"vm":         {windowsTemplate, foreignVM()},
	} {
		t.Run(name, func(t *testing.T) {
			ws := workspace()
			tc.obj.SetNamespace(computeKey(ws).Namespace)
			tc.obj.SetName(computeKey(ws).Name)
			r, c := newFixture(t, tc.tpl(), ws, tc.obj, catalogEntry(false), openPolicy(nil))
			r.KubeVirtAvailable = true

			reconcile(t, r, ws)

			if phase, cond := readyCondition(t, c, ws); phase != waasv1alpha2.PhaseFailed || cond.Reason != "ImageDisabled" {
				t.Fatalf("want the governance denial (ImageDisabled), got %s %+v", phase, cond)
			}
		})
	}
}

// The Service is checked before the workload: a workspace that can never
// be reached must not hold compute quota.
func TestServiceConflictCreatesNoWorkload(t *testing.T) {
	ws := workspace()
	svc := &corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: computeKey(ws).Name, Namespace: computeKey(ws).Namespace}}
	r, c := newFixture(t, linuxTemplate(), ws, svc)

	wantNameConflict(t, r, c, ws)

	if err := c.Get(context.Background(), computeKey(ws), &appsv1.Deployment{}); !apierrors.IsNotFound(err) {
		t.Fatalf("no workload may be created behind a Service that is not ours, got %v", err)
	}
}

// A template without protocol config drops the workspace's stale
// ConfigMap, never somebody else's under that name.
func TestStaleProtocolConfigOfSomeoneElseIsKept(t *testing.T) {
	ws := workspace()
	for name, tc := range map[string]struct {
		labels map[string]string
		kept   bool
	}{
		"foreign": {nil, true},
		"own":     {workspaceLabels(ws), false},
	} {
		t.Run(name, func(t *testing.T) {
			cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: computeKey(ws).Name, Namespace: computeKey(ws).Namespace, Labels: tc.labels}}
			r, c := newFixture(t, linuxTemplate(), ws, cm)

			reconcile(t, r, ws)

			err := c.Get(context.Background(), computeKey(ws), &corev1.ConfigMap{})
			if kept := err == nil; kept != tc.kept || client.IgnoreNotFound(err) != nil {
				t.Fatalf("ConfigMap kept = %v (err %v), want %v", kept, err, tc.kept)
			}
		})
	}
}

// The teardown deletes exactly the object it judged its own: the delete
// carries that object's UID, so one recreated under the name in between
// (somebody else's) is refused by the API server.
func TestTeardownDeletesOnlyTheObjectItRead(t *testing.T) {
	ws := placedWorkspace()
	dep := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{
		Name: computeKey(ws).Name, Namespace: computeKey(ws).Namespace, UID: "uid-of-the-one-read", Labels: workspaceLabels(ws),
	}}
	var got *types.UID
	c := fake.NewClientBuilder().
		WithScheme(newScheme(t)).
		WithObjects(linuxTemplate(), ws, dep).
		WithStatusSubresource(&waasv1alpha2.Workspace{}).
		WithInterceptorFuncs(interceptor.Funcs{
			Delete: func(ctx context.Context, cl client.WithWatch, obj client.Object, opts ...client.DeleteOption) error {
				if obj.GetObjectKind().GroupVersionKind().Kind == "Deployment" {
					o := &client.DeleteOptions{}
					o.ApplyOptions(opts)
					if o.Preconditions != nil {
						got = o.Preconditions.UID
					}
				}
				return cl.Delete(ctx, obj, opts...)
			},
		}).
		Build()
	r := &WorkspaceReconciler{Client: c, Probe: func(string) error { return nil }}

	reconcile(t, r, ws) // finalizer
	if err := c.Delete(context.Background(), ws); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)

	if err := c.Get(context.Background(), computeKey(ws), &appsv1.Deployment{}); !apierrors.IsNotFound(err) {
		t.Fatalf("the workspace's own Deployment must be deleted, got %v", err)
	}
	if got == nil || *got != dep.UID {
		t.Fatalf("the delete must carry the UID of the object read, got %v", got)
	}
}
