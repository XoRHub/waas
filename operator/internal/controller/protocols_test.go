package controller

import (
	"context"
	"errors"
	"reflect"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/internal/protocol/kasmvnc"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/policy"
)

// The goldens read the config hash by its annotation key.
const annotationKasmConfigHash = kasmvnc.ConfigHashAnnotation

// buildPodTemplate is the pod template a reconcile would build right now:
// the catalog read, the drivers' side resolved, then the builder, as
// Reconcile chains them.
func (r *WorkspaceReconciler) buildPodTemplate(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string) corev1.PodTemplateSpec {
	catalog := &waasv1alpha2.WorkspaceImageList{}
	_ = r.List(ctx, catalog, client.InNamespace(ws.Namespace))
	protocols := r.resolveProtocols(ctx, ws, tpl)
	protocols.catalogImage = policy.FindImage(catalog.Items, tpl.Spec.Image)
	return r.podTemplate(ws, tpl, pvcName, protocols)
}

// listCounter counts the lists of kind L a reconciler issues; a non-nil
// listErr fails them.
func listCounter[L client.ObjectList](t *testing.T, listErr error, objs ...client.Object) (*WorkspaceReconciler, *int) {
	t.Helper()
	lists := 0
	c := fake.NewClientBuilder().
		WithScheme(newScheme(t)).
		WithObjects(objs...).
		WithStatusSubresource(&waasv1alpha2.Workspace{}, &appsv1.Deployment{}).
		WithInterceptorFuncs(interceptor.Funcs{
			List: func(ctx context.Context, cl client.WithWatch, list client.ObjectList, opts ...client.ListOption) error {
				if _, ok := list.(L); ok {
					lists++
					if listErr != nil {
						return listErr
					}
				}
				return cl.List(ctx, list, opts...)
			},
		}).
		Build()
	return &WorkspaceReconciler{Client: c, Probe: func(string) error { return nil }, Agent: testAgent}, &lists
}

// The owner's policy costs one WorkspacePolicy list: it is resolved only
// for a template with a driver that needs it, and then ONCE for the
// ConfigMap, the pod template and the Service together.
func TestOwnerPolicyResolvedOnlyWhenADriverNeedsIt(t *testing.T) {
	ctx := context.Background()
	for name, tc := range map[string]struct {
		tpl  *waasv1alpha2.WorkspaceTemplate
		want int
	}{
		"vnc+rdp": {desktopTemplate(), 0},
		"vnc":     {linuxTemplate(), 0},
		"kasmvnc": {kasmTemplate(), 1},
	} {
		ws := workspace()
		ws.Spec.TemplateRef = tc.tpl.Name
		r, lists := listCounter[*waasv1alpha2.WorkspacePolicyList](t, nil, tc.tpl, ws)
		protocols := r.resolveProtocols(ctx, ws, tc.tpl)
		if err := r.ensureProtocolConfig(ctx, ws, protocols); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		r.podTemplate(ws, tc.tpl, "home", protocols)
		if err := r.ensureService(ctx, ws, tc.tpl, protocols); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if *lists != tc.want {
			t.Errorf("%s: %d WorkspacePolicy list(s), want %d", name, *lists, tc.want)
		}
	}
}

// A policy that cannot be listed fails closed, like a denial, even when
// the owner's policy would allow everything: clipboard off both ways and
// printing off.
func TestOwnerPolicyFailsClosedWhenTheListFails(t *testing.T) {
	ctx := context.Background()
	tpl := kasmTemplate()
	ws := workspace()
	ws.Spec.TemplateRef = tpl.Name
	allowAll := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: "default"},
		Spec:       waasv1alpha2.WorkspacePolicySpec{FileTransfer: &waasv1alpha2.FileTransferPolicy{Download: true}},
	}
	r, _ := listCounter[*waasv1alpha2.WorkspacePolicyList](t, errors.New("apiserver unavailable"), tpl, ws, allowAll)
	protocols := r.resolveProtocols(ctx, ws, tpl)
	if !reflect.DeepEqual(protocols.policy, protocol.PolicyDecision{}) {
		t.Fatalf("a failed policy list must give the zero decision, got %+v", protocols.policy)
	}
	if copyE, pasteE, _ := clipboardEnabled(t, protocols.configs[0][kasmcfg.ConfigKey]); copyE || pasteE {
		t.Fatalf("a failed policy list must deny the clipboard: copy=%v paste=%v", copyE, pasteE)
	}
	built := r.podTemplate(ws, tpl, "home", protocols)
	if e := protocol.FindEnv(built.Spec.Containers[0].Env, "KASM_SVC_PRINTER"); e == nil || e.Value != "0" {
		t.Fatalf("a failed policy list must turn printing off, got %+v", e)
	}
}

// What the drivers get is resolved once: the policy the ConfigMap was
// rendered under is the one the pod template is built with, even if the
// policy changes in between.
func TestProtocolsAreResolvedOncePerReconcile(t *testing.T) {
	ctx := context.Background()
	tpl := kasmTemplate()
	ws := workspace()
	ws.Spec.TemplateRef = tpl.Name
	pol := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: "default"},
		Spec:       waasv1alpha2.WorkspacePolicySpec{FileTransfer: &waasv1alpha2.FileTransferPolicy{Download: true}},
	}
	r, c := newFixture(t, tpl, ws, pol)
	protocols := r.resolveProtocols(ctx, ws, tpl)
	if err := r.ensureProtocolConfig(ctx, ws, protocols); err != nil {
		t.Fatal(err)
	}
	if err := c.Delete(ctx, pol); err != nil {
		t.Fatal(err)
	}
	built := r.podTemplate(ws, tpl, "home", protocols)

	cm := &corev1.ConfigMap{}
	if err := c.Get(ctx, computeKey(ws), cm); err != nil {
		t.Fatal(err)
	}
	if got, want := built.Annotations[annotationKasmConfigHash], kasmvnc.ConfigHash(cm.Data[kasmcfg.ConfigKey]); got != want {
		t.Fatalf("pod hash %q is not the hash of the ConfigMap (%q)", got, want)
	}
	if e := protocol.FindEnv(built.Spec.Containers[0].Env, "KASM_SVC_PRINTER"); e == nil || e.Value != "1" {
		t.Fatalf("the printer toggle must follow the policy the config was rendered under, got %+v", e)
	}
}

// A driver's contribution only reaches the templates it is Enabled on:
// nothing of kasmvnc on a vnc pod, even with the sidecar configured.
func TestDriverContributionStaysOnItsOwnTemplates(t *testing.T) {
	ws := workspace()
	tpl := desktopTemplate()
	r, _ := newFixture(t, tpl, ws)
	r.Agent = testAgent
	built := r.buildPodTemplate(context.Background(), ws, tpl, "home")
	desktop := built.Spec.Containers[0]
	if len(built.Spec.Containers) != 1 || len(built.Spec.Volumes) != 1 || len(desktop.VolumeMounts) != 1 ||
		len(desktop.Env) != 1 || desktop.Env[0].Name != "WAAS_DESKTOP_PASSWORD" || len(built.Annotations) != 1 {
		t.Fatalf("a vnc pod must only carry the home volume, the generated password and the fingerprint, got %+v", built)
	}
}

// The env order of the driver contract (protocol.BuildInput.Env): the
// merged env minus every managed entry, the drivers' stamps, the
// generated password LAST.
func TestDesktopEnvOrder(t *testing.T) {
	tpl := kasmTemplate()
	tpl.Spec.Env = []corev1.EnvVar{{Name: "A", Value: "1"}, {Name: "KASM_SVC_AUDIO", Value: "1"}, {Name: "B", Value: "1"}}
	ws := workspace()
	ws.Spec.TemplateRef = tpl.Name
	r, _ := newFixture(t, tpl, ws)
	r.Agent = testAgent
	var got []string
	for _, e := range r.buildPodTemplate(context.Background(), ws, tpl, "home").Spec.Containers[0].Env {
		got = append(got, e.Name)
	}
	want := append(append([]string{"A", "B"}, r.enabledDrivers(tpl)[0].ManagedEnv()...), "VNC_PW")
	if len(got) != len(want) {
		t.Fatalf("env = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("env = %v, want %v", got, want)
		}
	}
	// The template's own list is read, never edited in place.
	if tpl.Spec.Env[1].Name != "KASM_SVC_AUDIO" || len(tpl.Spec.Env) != 3 {
		t.Fatalf("the builder modified the template env: %+v", tpl.Spec.Env)
	}
}

// Admission is not the only way in: the builder drops refused env too.
func TestRefusedEnvDropped(t *testing.T) {
	tpl := kasmTemplate()
	tpl.Spec.Env = []corev1.EnvVar{{Name: "VNCOPTIONS", Value: "-x"}, {Name: "HOME", Value: "/tmp"}, {Name: "MAX_FRAME_RATE", Value: "60 -x"}}
	tpl.Spec.Overrides = &waasv1alpha2.TemplateOverrides{AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldEnv}}
	ws := workspace()
	ws.Spec.TemplateRef = tpl.Name
	ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Env: []corev1.EnvVar{{Name: "KVNC_NETWORK_PROTOCOL", Value: "http"}, {Name: "VNC_RESOLUTION", Value: "800x600"}}}
	r, _ := newFixture(t, tpl, ws)
	got := map[string]bool{}
	for _, e := range r.buildPodTemplate(context.Background(), ws, tpl, "home").Spec.Containers[0].Env {
		got[e.Name] = true
	}
	for _, name := range []string{"VNCOPTIONS", "HOME", "MAX_FRAME_RATE", "KVNC_NETWORK_PROTOCOL"} {
		if got[name] {
			t.Errorf("%s reached the desktop", name)
		}
	}
	if !got["VNC_RESOLUTION"] {
		t.Error("an acceptable override must stay")
	}
}
