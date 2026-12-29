package service

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// seedWorkspace creates a Workspace CR straight in the fake cluster (the
// fake client assigns the UID the API exposes as the workspace ID).
func seedWorkspace(t *testing.T, f *remoteFixture, name, owner string) *waasv1alpha2.Workspace {
	t.Helper()
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: testNS},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: owner},
	}
	if err := f.kube.Create(context.Background(), ws); err != nil {
		t.Fatalf("seeding workspace %s: %v", name, err)
	}
	return ws
}

// TestUpdateOverridesReplacesProvidedFields pins the PATCH semantics:
// each provided field replaces the stored override wholesale (empty =
// clear), absent fields stay untouched, and the audit line carries
// field names and env var NAMES only — never values.
func TestUpdateOverridesReplacesProvidedFields(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	ws := seedWorkspace(t, f, "marc-box", "u1")
	id := string(ws.UID)

	// No field at all: nothing to do, explicit 400.
	if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{}); !apierror.IsBadRequest(err) {
		t.Fatalf("empty payload must be a bad request, got %v", err)
	}

	env := []corev1.EnvVar{{Name: "WAAS_DESKTOP_PASSWORD", Value: "super-secret"}, {Name: "HTTP_PROXY", Value: "http://proxy:3128"}}
	sel := map[string]string{"zone": "a"}
	res := map[string]string{"cpu": "2", "memory": "4Gi"}
	got, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{
		Env: &env, NodeSelector: &sel, Resources: &res,
	})
	if err != nil {
		t.Fatalf("update overrides: %v", err)
	}
	if got.Runtime == nil || len(got.Runtime.Env) != 2 || got.Runtime.NodeSelector["zone"] != "a" ||
		got.Runtime.Resources["cpu"] != "2" || got.Runtime.Resources["memory"] != "4Gi" {
		t.Fatalf("the projection must echo the applied runtime, got %+v", got.Runtime)
	}

	fresh := &waasv1alpha2.Workspace{}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides == nil || len(fresh.Spec.Overrides.Env) != 2 || fresh.Spec.Overrides.NodeSelector["zone"] != "a" {
		t.Fatalf("CR overrides not applied: %+v", fresh.Spec.Overrides)
	}
	if fresh.Spec.Resources == nil || fresh.Spec.Resources.Requests.Cpu().String() != "2" {
		t.Fatalf("CR resources not applied: %+v", fresh.Spec.Resources)
	}
	if !fresh.Spec.Resources.Limits.Memory().Equal(*fresh.Spec.Resources.Requests.Memory()) {
		t.Fatal("resources must keep the requests == limits contract of creation")
	}

	// Replacement, not merge: an empty env clears it; nodeSelector and
	// resources are ABSENT from this call and must survive untouched.
	empty := []corev1.EnvVar{}
	if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Env: &empty}); err != nil {
		t.Fatalf("clearing env: %v", err)
	}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides == nil || len(fresh.Spec.Overrides.Env) != 0 || fresh.Spec.Overrides.NodeSelector["zone"] != "a" {
		t.Fatalf("env must clear, nodeSelector must survive: %+v", fresh.Spec.Overrides)
	}
	if fresh.Spec.Resources == nil {
		t.Fatal("resources must survive an env-only update")
	}

	// Clearing the LAST override drops the block entirely (nil, as a
	// creation without overrides), and an empty resources map reverts to
	// the template sizing (presence = override).
	noSel := map[string]string{}
	noRes := map[string]string{}
	if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{NodeSelector: &noSel, Resources: &noRes}); err != nil {
		t.Fatalf("clearing the rest: %v", err)
	}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides != nil {
		t.Fatalf("an all-empty overrides block must store nil, got %+v", fresh.Spec.Overrides)
	}
	if fresh.Spec.Resources != nil {
		t.Fatalf("an empty resources map must revert to the template sizing, got %+v", fresh.Spec.Resources)
	}

	// Audit safety: names yes, values never.
	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "workspace.overrides_updated"}, 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(logs) == 0 {
		t.Fatal("expected workspace.overrides_updated audit entries")
	}
	joined := ""
	for _, l := range logs {
		joined += l.Detail + "\n"
	}
	if !strings.Contains(joined, "env=WAAS_DESKTOP_PASSWORD,HTTP_PROXY") {
		t.Fatalf("audit must name the env vars, got %q", joined)
	}
	if strings.Contains(joined, "super-secret") || strings.Contains(joined, "proxy:3128") {
		t.Fatalf("audit leaks env values: %q", joined)
	}
}

// TestUpdateOverridesMetadataAndSchedule pins the same PATCH semantics
// for the metadata (labels/annotations) and schedule overrides: a
// provided field replaces the stored override, absent fields survive,
// and an empty map / zero schedule struct clears — "cleared" and "never
// set" are the same CR state.
func TestUpdateOverridesMetadataAndSchedule(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	ws := seedWorkspace(t, f, "marc-box", "u1")
	id := string(ws.UID)

	env := []corev1.EnvVar{{Name: "X", Value: "y"}}
	sched := &waasv1alpha2.WorkspaceSchedule{Timezone: "Europe/Paris", Uptime: []string{"0 8 * * 1-5"}}
	if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Env: &env, Schedule: sched}); err != nil {
		t.Fatalf("seeding env+schedule overrides: %v", err)
	}

	// Labels alone: env and schedule must survive untouched.
	labels := map[string]string{"team": "blue"}
	got, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Labels: &labels})
	if err != nil {
		t.Fatalf("patching labels: %v", err)
	}
	if got.Runtime == nil || got.Runtime.Labels["team"] != "blue" ||
		len(got.Runtime.Env) != 1 || got.Runtime.Schedule == nil {
		t.Fatalf("labels must land, env and schedule must survive: %+v", got.Runtime)
	}

	fresh := &waasv1alpha2.Workspace{}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides.Labels["team"] != "blue" || fresh.Spec.Overrides.Schedule == nil {
		t.Fatalf("CR must carry labels AND the untouched schedule: %+v", fresh.Spec.Overrides)
	}

	// Annotations set + labels cleared with an empty map in one call.
	ann := map[string]string{"waas.example.com/note": "hi"}
	noLabels := map[string]string{}
	if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Annotations: &ann, Labels: &noLabels}); err != nil {
		t.Fatalf("annotations + label clear: %v", err)
	}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides.Labels != nil || fresh.Spec.Overrides.Annotations["waas.example.com/note"] != "hi" {
		t.Fatalf("labels must clear to nil, annotations must land: %+v", fresh.Spec.Overrides)
	}

	// A ZERO schedule struct clears the override (absent would leave it).
	if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Schedule: &waasv1alpha2.WorkspaceSchedule{}}); err != nil {
		t.Fatalf("clearing schedule: %v", err)
	}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides == nil || fresh.Spec.Overrides.Schedule != nil {
		t.Fatalf("zero schedule must clear the override only: %+v", fresh.Spec.Overrides)
	}
	if len(fresh.Spec.Overrides.Env) != 1 || fresh.Spec.Overrides.Annotations == nil {
		t.Fatalf("env and annotations must survive the schedule clear: %+v", fresh.Spec.Overrides)
	}
}

// denyingUpdate simulates the governance webhook: every Update comes
// back Forbidden with the webhook's "[Reason] message" denial format.
type denyingUpdate struct {
	client.Client
	denial string
}

func (d *denyingUpdate) Update(_ context.Context, _ client.Object, _ ...client.UpdateOption) error {
	return apierrors.NewForbidden(
		schema.GroupResource{Group: "waas.xorhub.io", Resource: "workspaces"}, "marc-box",
		errors.New(d.denial))
}

// TestUpdateOverridesWebhookDenial: the service never judges override
// rights itself — a webhook denial surfaces as a 403 carrying the
// "[Reason] message" tail, and the denial is audited.
func TestUpdateOverridesWebhookDenial(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	ws := seedWorkspace(t, f, "marc-box", "u1")

	denial := `admission webhook "vworkspace.kb.io" denied the request: [OverrideNotAllowed] template does not allow overriding "metadata"`
	svc := NewWorkspaceService(&denyingUpdate{Client: f.kube, denial: denial}, testNS,
		f.users, f.sessionsDB, f.auditSvc, f.signer, f.workspace.templates, "waas-test", time.Minute)

	labels := map[string]string{"team": "blue"}
	_, err := svc.UpdateOverrides(ctx, actor, string(ws.UID), UpdateOverridesInput{Labels: &labels})
	if !apierror.IsForbidden(err) {
		t.Fatalf("webhook denial must surface as a 403, got %v", err)
	}
	if !strings.Contains(err.Error(), `[OverrideNotAllowed] template does not allow overriding "metadata"`) {
		t.Fatalf("the denial must keep the webhook's [Reason] message, got %q", err.Error())
	}

	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "workspace.denied"}, 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(logs) != 1 {
		t.Fatalf("expected one workspace.denied audit entry, got %d", len(logs))
	}
}

// The other workspace writers answer a webhook denial the same way: an
// audited 403, never a 500.
func TestReloadAndDeleteWebhookDenial(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	ws := seedWorkspace(t, f, "marc-box", "u1")
	ws.Status.Phase = waasv1alpha2.PhaseRunning
	if err := f.kube.Status().Update(ctx, ws); err != nil {
		t.Fatal(err)
	}
	denial := `admission webhook "vworkspace.waas.xorhub.io" denied the request: [QuotaExceeded] quota reached`
	svc := NewWorkspaceService(&denyingUpdate{Client: f.kube, denial: denial}, testNS,
		f.users, f.sessionsDB, f.auditSvc, f.signer, f.workspace.templates, "waas-test", time.Minute)

	_, reloadErr := svc.Reload(ctx, actor, string(ws.UID))
	deleteErr := svc.Delete(ctx, actor, string(ws.UID), false, false)
	for name, err := range map[string]error{"reload": reloadErr, "delete": deleteErr} {
		if !apierror.IsForbidden(err) || !strings.Contains(err.Error(), "[QuotaExceeded] quota reached") {
			t.Fatalf("%s: want a 403 carrying the webhook's message, got %v", name, err)
		}
	}
	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "workspace.denied"}, 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(logs) != 2 {
		t.Fatalf("expected two workspace.denied audit entries, got %d", len(logs))
	}
}

// conflictingUpdate simulates the operator's reconciler status-patching
// the CR between the service's fetch and its Update: the first `fail`
// Updates come back 409 Conflict, later ones reach the fake cluster.
type conflictingUpdate struct {
	client.Client
	fail  int
	calls int
}

func (c *conflictingUpdate) Update(ctx context.Context, obj client.Object, opts ...client.UpdateOption) error {
	c.calls++
	if c.calls <= c.fail {
		return apierrors.NewConflict(
			schema.GroupResource{Group: "waas.xorhub.io", Resource: "workspaces"}, obj.GetName(),
			errors.New("the object has been modified; please apply your changes to the latest version and try again"))
	}
	return c.Client.Update(ctx, obj, opts...)
}

// TestLifecycleUpdatesRetryTransientConflicts pins the fix for the
// pentest's non-deterministic 500 on PATCH /overrides: a
// resourceVersion conflict with a concurrent reconcile is retried
// against a fresh fetch, so the request succeeds and the change lands.
// Covers all three lifecycle writers (overrides, reload, pause).
func TestLifecycleUpdatesRetryTransientConflicts(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	ws := seedWorkspace(t, f, "marc-box", "u1")
	id := string(ws.UID)
	ws.Status.Phase = waasv1alpha2.PhaseRunning
	if err := f.kube.Status().Update(ctx, ws); err != nil {
		t.Fatal(err)
	}

	kube := &conflictingUpdate{Client: f.kube, fail: 2}
	svc := NewWorkspaceService(kube, testNS, f.users, f.sessionsDB, f.auditSvc, f.signer, f.workspace.templates, "waas-test", time.Minute)

	env := []corev1.EnvVar{{Name: "X", Value: "y"}}
	if _, err := svc.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Env: &env}); err != nil {
		t.Fatalf("a transient conflict must be retried to success, got %v", err)
	}
	fresh := &waasv1alpha2.Workspace{}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides == nil || len(fresh.Spec.Overrides.Env) != 1 {
		t.Fatalf("the override must land after the retry: %+v", fresh.Spec.Overrides)
	}

	kube.calls = 0
	if _, err := svc.Reload(ctx, actor, id); err != nil {
		t.Fatalf("Reload must retry a transient conflict, got %v", err)
	}
	kube.calls = 0
	if _, err := svc.SetPaused(ctx, actor, id, true); err != nil {
		t.Fatalf("SetPaused must retry a transient conflict, got %v", err)
	}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if !fresh.Spec.Paused {
		t.Fatal("the pause must land after the retry")
	}
}

// TestLifecycleUpdateConflictOutlivingRetriesIs409: when the object
// keeps moving for every attempt, the client gets a 409 problem asking
// to retry — never the raw conflict, which would render as a 500.
func TestLifecycleUpdateConflictOutlivingRetriesIs409(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	ws := seedWorkspace(t, f, "marc-box", "u1")
	id := string(ws.UID)

	// Conflict on every attempt: the object never stops moving.
	kube := &conflictingUpdate{Client: f.kube, fail: 1 << 30}
	svc := NewWorkspaceService(kube, testNS, f.users, f.sessionsDB, f.auditSvc, f.signer, f.workspace.templates, "waas-test", time.Minute)

	env := []corev1.EnvVar{{Name: "X", Value: "y"}}
	if _, err := svc.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Env: &env}); !apierror.IsConflict(err) {
		t.Fatalf("a conflict outliving the retries must surface as 409, got %v", err)
	}
	if _, err := svc.SetPaused(ctx, actor, id, true); !apierror.IsConflict(err) {
		t.Fatalf("SetPaused: a conflict outliving the retries must surface as 409, got %v", err)
	}
	// DefaultRetry bounds the attempts: both requests above must give up
	// after a handful of updates, not spin forever.
	if kube.calls > 20 {
		t.Fatalf("retries must be bounded, saw %d update calls", kube.calls)
	}
}

// TestDeleteAndImageWritesRetryConflicts: the delete-home stamp and the
// catalog image writers share the lifecycle writers' contract — a
// transient conflict is retried, a lasting one is a 409.
func TestDeleteAndImageWritesRetryConflicts(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	gov := newGovernanceFixture(t, nil, nil)
	if _, err := gov.AdminUpsertImage(ctx, actor, "img", registryImageInput(nil)); err != nil {
		t.Fatal(err)
	}
	govKube := gov.kube

	for _, fail := range []int{2, 1 << 30} {
		lasting := fail > 2
		check := func(what string, err error) {
			t.Helper()
			if lasting && !apierror.IsConflict(err) {
				t.Fatalf("%s: a conflict outliving the retries must surface as 409, got %v", what, err)
			}
			if !lasting && err != nil {
				t.Fatalf("%s: a transient conflict must be retried to success, got %v", what, err)
			}
		}
		ws := seedWorkspace(t, f, "marc-box", "u1")
		svc := NewWorkspaceService(&conflictingUpdate{Client: f.kube, fail: fail}, testNS, f.users, f.sessionsDB, f.auditSvc, f.signer, f.workspace.templates, "waas-test", time.Minute)
		check("Delete", svc.Delete(ctx, actor, string(ws.UID), false, false))

		gov.kube = &conflictingUpdate{Client: govKube, fail: fail}
		_, err := gov.AdminSetImageEnabled(ctx, actor, "img", false)
		check("AdminSetImageEnabled", err)
		gov.kube = &conflictingUpdate{Client: govKube, fail: fail}
		_, err = gov.AdminUpsertImage(ctx, actor, "img", registryImageInput(nil))
		check("AdminUpsertImage", err)
	}
}

// TestUpdateOverridesScoping: someone else's workspace is invisible
// (404, not 403 — existence must not leak).
func TestUpdateOverridesScoping(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}, {ID: "u2", Username: "eve"}}, nil)
	ws := seedWorkspace(t, f, "marc-box", "u1")
	env := []corev1.EnvVar{{Name: "X", Value: "y"}}
	if _, err := f.workspace.UpdateOverrides(ctx, Actor{ID: "u2", Username: "eve", Role: "user"},
		string(ws.UID), UpdateOverridesInput{Env: &env}); !apierror.IsNotFound(err) {
		t.Fatalf("other owner's workspace must be a 404, got %v", err)
	}
}

// TestReloadStampsTheOneShotAnnotation pins the reload contract: only a
// Running workspace reloads, the dedicated annotation is stamped, and
// neither spec.paused nor the manual-state-at annotation move (schedule
// conflict rule B must stay undisturbed).
func TestReloadStampsTheOneShotAnnotation(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	ws := seedWorkspace(t, f, "marc-box", "u1")
	id := string(ws.UID)

	// Not running yet: nothing to reload.
	if _, err := f.workspace.Reload(ctx, actor, id); err == nil || !strings.Contains(err.Error(), "not Running") {
		t.Fatalf("reload of a non-running workspace must conflict, got %v", err)
	}

	ws.Status.Phase = waasv1alpha2.PhaseRunning
	if err := f.kube.Status().Update(ctx, ws); err != nil {
		t.Fatal(err)
	}
	if _, err := f.workspace.Reload(ctx, actor, id); err != nil {
		t.Fatalf("reload: %v", err)
	}

	fresh := &waasv1alpha2.Workspace{}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Annotations[waasv1alpha2.AnnotationReloadRequestedAt] == "" {
		t.Fatal("reload must stamp the one-shot annotation")
	}
	if fresh.Spec.Paused {
		t.Fatal("reload must never touch spec.paused")
	}
	if _, ok := fresh.Annotations[waasv1alpha2.AnnotationManualStateAt]; ok {
		t.Fatal("reload must never stamp manual-state-at (schedule rule B)")
	}

	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "workspace.reloaded"}, 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(logs) != 1 {
		t.Fatalf("expected one workspace.reloaded audit entry, got %d", len(logs))
	}
}

// TestOverrideEnvValueFromRejected pins the api-server side of the
// exfiltration guard (audit finding #3): an override env entry carrying
// a valueFrom reference is a 400 on BOTH input paths — PATCH /overrides
// and workspace creation — before anything reaches the CR. The webhook
// stays the canonical barrier; this is the early, readable rejection.
func TestOverrideEnvValueFromRejected(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	ws := seedWorkspace(t, f, "marc-box", "u1")
	id := string(ws.UID)

	steal := []corev1.EnvVar{{Name: "STEAL", ValueFrom: &corev1.EnvVarSource{
		SecretKeyRef: &corev1.SecretKeySelector{
			LocalObjectReference: corev1.LocalObjectReference{Name: "waas-postgres"},
			Key:                  "password",
		},
	}}}

	// Update path.
	_, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Env: &steal})
	if !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "valueFrom") {
		t.Fatalf("valueFrom override env must be a 400 naming valueFrom, got %v", err)
	}
	fresh := &waasv1alpha2.Workspace{}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides != nil {
		t.Fatalf("a rejected update must leave the CR untouched, got %+v", fresh.Spec.Overrides)
	}

	// Create path: rejected before the template is even fetched.
	_, err = f.workspace.Create(ctx, actor, CreateWorkspaceInput{
		TemplateRef: "xfce",
		Overrides:   &waasv1alpha2.WorkspaceOverrides{Env: steal},
	})
	if !apierror.IsBadRequest(err) || !strings.Contains(err.Error(), "valueFrom") {
		t.Fatalf("valueFrom override env at creation must be a 400 naming valueFrom, got %v", err)
	}

	// Regression: a literal env override keeps working unchanged.
	literal := []corev1.EnvVar{{Name: "HTTP_PROXY", Value: "http://proxy:3128"}}
	if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{Env: &literal}); err != nil {
		t.Fatalf("literal override env must stay accepted, got %v", err)
	}
}

// TestUpdateOverridesProtocolSettings: the settings land on the CR and in
// the projection, the audit line names them without their values, an
// empty map clears them, and a name or value the catalogue refuses is a
// 400 before the webhook is asked.
func TestUpdateOverridesProtocolSettings(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}}, nil)
	actor := Actor{ID: "u1", Username: "marc", Role: "user"}
	if err := f.kube.Create(ctx, &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901}},
		},
	}); err != nil {
		t.Fatal(err)
	}
	id := string(seedWorkspace(t, f, "marc-box", "u1").UID)

	settings := map[string]string{"encoding.max_frame_rate": "30"}
	got, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{ProtocolSettings: &settings})
	if err != nil {
		t.Fatalf("setting the frame rate: %v", err)
	}
	if got.Runtime == nil || got.Runtime.ProtocolSettings["encoding.max_frame_rate"] != "30" {
		t.Fatalf("the projection must echo the settings, got %+v", got.Runtime)
	}
	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "workspace.overrides_updated"}, 1, 10)
	if err != nil || len(logs) != 1 || !strings.HasSuffix(logs[0].Detail, "updated: protocolSettings=encoding.max_frame_rate") {
		t.Fatalf("audit: %+v, %v", logs, err)
	}

	for name, value := range map[string]string{"encoding.max_frame_rate": "0", "network.protocol": "http"} {
		bad := map[string]string{name: value}
		if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{ProtocolSettings: &bad}); !apierror.IsBadRequest(err) {
			t.Errorf("%s=%s must be a bad request, got %v", name, value, err)
		}
	}

	none := map[string]string{}
	if _, err := f.workspace.UpdateOverrides(ctx, actor, id, UpdateOverridesInput{ProtocolSettings: &none}); err != nil {
		t.Fatalf("clearing: %v", err)
	}
	fresh := &waasv1alpha2.Workspace{}
	if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Spec.Overrides != nil {
		t.Fatalf("an empty map must clear the settings, got %+v", fresh.Spec.Overrides)
	}
}

// unreadableTemplates fails every template read, like an API server
// that does not answer.
type unreadableTemplates struct{ client.Client }

func (c unreadableTemplates) Get(ctx context.Context, key client.ObjectKey, obj client.Object, opts ...client.GetOption) error {
	if _, ok := obj.(*waasv1alpha2.WorkspaceTemplate); ok {
		return errors.New("apiserver unreachable")
	}
	return c.Client.Get(ctx, key, obj, opts...)
}

// TestUpdateOverridesJudgedByCurrentRole: the admin role frozen on a
// workspace no longer opens every override once its owner is a plain
// user. What the admin stored stays and never blocks an allowed edit;
// changing it needs the right, removing it does not.
func TestUpdateOverridesJudgedByCurrentRole(t *testing.T) {
	const minQuality, maxQuality = "encoding.rect_encoding_mode.min_quality", "encoding.rect_encoding_mode.max_quality"
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "marc"}},
		[]waasv1alpha2.WorkspacePolicy{{ObjectMeta: metav1.ObjectMeta{Name: "everyone"}}})
	tpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901,
				Config:     "encoding: {rect_encoding_mode: {max_quality: 5}}",
				UserParams: []string{"encoding.max_frame_rate", minQuality}}},
			Overrides: &waasv1alpha2.TemplateOverrides{
				AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldEnv, waasv1alpha2.FieldProtocolParams},
			},
		},
	}
	if err := f.kube.Create(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	adminSel := map[string]string{"pool": "gpu"}
	twoCPU := corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("2")}
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "marc-box", Namespace: testNS,
			Labels:      map[string]string{waasv1alpha2.LabelOwner: "u1"},
			Annotations: map[string]string{waasv1alpha2.AnnotationRole: "admin"}},
		Spec: waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1",
			Resources: &corev1.ResourceRequirements{Requests: twoCPU, Limits: twoCPU},
			Overrides: &waasv1alpha2.WorkspaceOverrides{
				NodeSelector:     adminSel,
				ProtocolSettings: map[string]string{"desktop.resolution.width": "1920", maxQuality: "9"},
			}},
	}
	if err := f.kube.Create(ctx, ws); err != nil {
		t.Fatal(err)
	}
	id := string(ws.UID)
	demoted := Actor{ID: "u1", Username: "marc", Role: "user"}

	// The portal is told what the owner may still set, and what is kept.
	list, err := f.workspace.List(ctx, demoted, false)
	if err != nil || len(list) != 1 {
		t.Fatalf("listing: %v", err)
	}
	view, err := f.workspace.Get(ctx, demoted, id)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range []model.Workspace{*view, list[0]} {
		if !slices.Equal(m.SettableProtocolSettings, []string{"encoding.max_frame_rate", minQuality}) ||
			!slices.Equal(m.KeptProtocolSettings, []string{"desktop.resolution.width", maxQuality}) {
			t.Fatalf("settable = %v, kept = %v", m.SettableProtocolSettings, m.KeptProtocolSettings)
		}
	}
	stored := func() *waasv1alpha2.Workspace {
		t.Helper()
		fresh := &waasv1alpha2.Workspace{}
		if err := f.kube.Get(ctx, types.NamespacedName{Namespace: testNS, Name: "marc-box"}, fresh); err != nil {
			t.Fatal(err)
		}
		return fresh
	}

	for name, in := range map[string]UpdateOverridesInput{
		"nodeSelector":     {NodeSelector: &map[string]string{"node-role.kubernetes.io/control-plane": ""}},
		"tolerations":      {Tolerations: &[]corev1.Toleration{{Operator: corev1.TolerationOpExists}}},
		"resources":        {Resources: &map[string]string{"cpu": "8"}},
		"protocolSettings": {ProtocolSettings: &map[string]string{"desktop.resolution.width": "1920", "desktop.resolution.height": "1080"}},
	} {
		if _, err := f.workspace.UpdateOverrides(ctx, demoted, id, in); !apierror.IsForbidden(err) ||
			!strings.Contains(err.Error(), "[OverrideNotAllowed]") {
			t.Errorf("%s: a demoted admin must be refused with the policy denial, got %v", name, err)
		}
	}
	if got := stored(); got.Spec.Overrides.NodeSelector["pool"] != "gpu" || len(got.Spec.Overrides.Tolerations) != 0 ||
		got.Spec.Resources.Requests.Cpu().String() != "2" || len(got.Spec.Overrides.ProtocolSettings) != 2 {
		t.Fatalf("a refused change must leave the workspace untouched: %+v", got.Spec)
	}
	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "workspace.denied"}, 1, 10)
	if err != nil || len(logs) != 4 {
		t.Fatalf("every refusal must be audited, got %d entries (%v)", len(logs), err)
	}

	// The portal form resends what it shows: the stored admin overrides,
	// unchanged, ride along with an edit the user is entitled to. The
	// quality rule is judged on the whole map: a min of 7 stands under
	// the admin's stored max of 9, whatever the template's own max.
	env := []corev1.EnvVar{{Name: "HTTP_PROXY", Value: "http://proxy:3128"}}
	if _, err := f.workspace.UpdateOverrides(ctx, demoted, id, UpdateOverridesInput{
		Env: &env, NodeSelector: &adminSel, Resources: &map[string]string{"cpu": "2000m"},
		ProtocolSettings: &map[string]string{"desktop.resolution.width": "1920", maxQuality: "9", "encoding.max_frame_rate": "30", minQuality: "7"},
	}); err != nil {
		t.Fatalf("an allowed edit must pass beside the stored admin overrides: %v", err)
	}
	if got := stored(); len(got.Spec.Overrides.Env) != 1 || got.Spec.Overrides.NodeSelector["pool"] != "gpu" ||
		len(got.Spec.Overrides.ProtocolSettings) != 4 {
		t.Fatalf("the edit must land and the admin overrides stay: %+v", got.Spec.Overrides)
	}

	// A template that cannot be read is no verdict; a template that is
	// gone refuses a change, never a removal (nothing is left to judge).
	change := UpdateOverridesInput{Env: &[]corev1.EnvVar{{Name: "NO_PROXY", Value: "*"}}}
	unreadable := NewWorkspaceService(unreadableTemplates{f.kube}, testNS, f.users, f.sessionsDB, f.auditSvc, f.signer, f.workspace.templates, "waas-test", time.Minute)
	if _, err := unreadable.UpdateOverrides(ctx, demoted, id, change); err == nil || apierror.IsConflict(err) {
		t.Fatalf("an unreadable template must surface as the failure it is, got %v", err)
	}
	if err := f.kube.Delete(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	if _, err := f.workspace.UpdateOverrides(ctx, demoted, id, change); !apierror.IsConflict(err) {
		t.Fatalf("a change cannot be judged without its template, got %v", err)
	}
	none := map[string]string{}
	if _, err := f.workspace.UpdateOverrides(ctx, demoted, id, UpdateOverridesInput{NodeSelector: &none, Resources: &none}); err != nil {
		t.Fatalf("giving an admin override up needs no right: %v", err)
	}

	// Still an admin: the webhook judges, on the role the workspace carries.
	admin := Actor{ID: "u1", Username: "marc", Role: "admin"}
	if _, err := f.workspace.UpdateOverrides(ctx, admin, id, UpdateOverridesInput{NodeSelector: &adminSel}); err != nil {
		t.Fatalf("an admin keeps every override: %v", err)
	}
}

// TestCreateRefusesAnotherOwner: nobody creates a workspace for someone
// else, an admin included, and the request fails instead of landing on
// the caller.
func TestCreateRefusesAnotherOwner(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "a1", Username: "root", Role: auth.RoleAdmin}, {ID: "u2", Username: "alice"}}, nil)
	admin := Actor{ID: "a1", Username: "root", Role: "admin"}
	if err := f.kube.Create(ctx, &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec:       waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}}},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.workspace.Create(ctx, admin, CreateWorkspaceInput{TemplateRef: "xfce", OwnerID: "u2"}); !apierror.IsBadRequest(err) ||
		!strings.Contains(err.Error(), "ownerId") {
		t.Fatalf("creating for another user must be a bad request naming ownerId, got %v", err)
	}
	all := &waasv1alpha2.WorkspaceList{}
	if err := f.kube.List(ctx, all, client.InNamespace(testNS)); err != nil || len(all.Items) != 0 {
		t.Fatalf("nothing must be created, got %d (%v)", len(all.Items), err)
	}
	// Naming oneself is the default spelled out.
	own, err := f.workspace.Create(ctx, admin, CreateWorkspaceInput{TemplateRef: "xfce", OwnerID: "a1"})
	if err != nil || own.OwnerID != "a1" {
		t.Fatalf("creating for oneself must succeed, got %+v, %v", own, err)
	}
	// The name becomes a label value on the workload: 63 characters at most.
	if _, err := f.workspace.Create(ctx, admin, CreateWorkspaceInput{TemplateRef: "xfce", Name: strings.Repeat("a", 64)}); !apierror.IsBadRequest(err) ||
		!strings.Contains(err.Error(), "at most 63 characters") {
		t.Fatalf("a 64-character name must be a bad request, got %v", err)
	}
}

// A workspace created paused is stamped as a pause is: unstamped, the
// template's schedule would start it at once.
func TestCreatePausedIsStamped(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "a1", Username: "root", Role: auth.RoleAdmin}}, nil)
	if err := f.kube.Create(ctx, &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec:       waasv1alpha2.WorkspaceTemplateSpec{Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}}},
	}); err != nil {
		t.Fatal(err)
	}
	admin := Actor{ID: "a1", Username: "root", Role: "admin"}
	for _, paused := range []bool{true, false} {
		if _, err := f.workspace.Create(ctx, admin, CreateWorkspaceInput{TemplateRef: "xfce", Paused: paused,
			Resources: map[string]string{"memory": "2Gi", "cpu": "1"}}); err != nil {
			t.Fatal(err)
		}
		// The chosen sizing is part of the creation's audit line.
		if a := lastAudit(t, f.auditSvc); a == nil || a.Action != "workspace.created" || !strings.HasSuffix(a.Detail, " resources=cpu=1,memory=2Gi") {
			t.Fatalf("creation audit must carry the sizing, got %+v", a)
		}
	}
	all := &waasv1alpha2.WorkspaceList{}
	if err := f.kube.List(ctx, all, client.InNamespace(testNS)); err != nil || len(all.Items) != 2 {
		t.Fatalf("expected 2 workspaces, got %d (%v)", len(all.Items), err)
	}
	for i := range all.Items {
		if ws := &all.Items[i]; (ws.ManualStateAt() != nil) != ws.Spec.Paused {
			t.Fatalf("paused=%v, stamp=%v", ws.Spec.Paused, ws.ManualStateAt())
		}
	}
}
