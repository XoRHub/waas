package service

// Who may delete what, and what a deletion takes with it: retained
// volumes, the home volume of a deleted workspace, templates and
// accounts.

import (
	"context"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// auditDetails returns the detail of every audit line of one action.
func auditDetails(t *testing.T, f *remoteFixture, action string) []string {
	t.Helper()
	logs, _, err := f.auditSvc.List(context.Background(), repository.AuditFilter{Action: action}, 1, 50)
	if err != nil {
		t.Fatalf("listing %s audit lines: %v", action, err)
	}
	out := make([]string, 0, len(logs))
	for _, l := range logs {
		out = append(out, l.Detail)
	}
	return out
}

func TestDeleteRetainedVolumeRights(t *testing.T) {
	ctx := context.Background()
	alice := Actor{ID: "u-alice", Username: "alice", Role: string(auth.RoleUser)}
	admin := Actor{ID: "u-admin", Username: "boss", Role: string(auth.RoleAdmin)}
	retained := map[string]string{
		waasv1alpha2.LabelManagedBy: waasv1alpha2.ManagerName,
		waasv1alpha2.LabelRetained:  "true",
	}
	live := map[string]string{waasv1alpha2.LabelManagedBy: waasv1alpha2.ManagerName}
	unmanaged := map[string]string{waasv1alpha2.LabelRetained: "true"}

	for name, tc := range map[string]struct {
		labels  map[string]string
		owner   string
		actor   Actor
		asAdmin bool
		deleted bool
		audit   string
	}{
		"own retained volume":                    {retained, "u-alice", alice, false, true, "owner=u-alice"},
		"another user's volume":                  {retained, "u-bob", alice, false, false, ""},
		"admin role on the personal route":       {retained, "u-bob", admin, false, false, ""},
		"admin route, any owner":                 {retained, "u-bob", admin, true, true, "owner=u-bob via=admin"},
		"own volume still attached":              {live, "u-alice", alice, false, false, ""},
		"admin route, volume still attached":     {live, "u-bob", admin, true, false, ""},
		"admin route, volume not the platform's": {unmanaged, "u-bob", admin, true, false, ""},
	} {
		t.Run(name, func(t *testing.T) {
			f := newRemoteFixture(t, nil, nil)
			labels := map[string]string{waasv1alpha2.LabelOwner: tc.owner}
			for k, v := range tc.labels {
				labels[k] = v
			}
			pvc := &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: "home", Namespace: testNS, Labels: labels}}
			if err := f.kube.Create(ctx, pvc); err != nil {
				t.Fatalf("seeding volume: %v", err)
			}

			err := f.workspace.DeleteRetainedVolume(ctx, tc.actor, testNS, "home", tc.asAdmin)
			getErr := f.kube.Get(ctx, client.ObjectKeyFromObject(pvc), &corev1.PersistentVolumeClaim{})
			lines := auditDetails(t, f, "volume.deleted")
			if !tc.deleted {
				// Refused like a volume that does not exist, and nothing moved.
				status(t, err, 404)
				if getErr != nil || len(lines) != 0 {
					t.Fatalf("a refused deletion must leave the volume and no audit line, got %v / %v", getErr, lines)
				}
				return
			}
			if err != nil || !apierrors.IsNotFound(getErr) {
				t.Fatalf("expected the volume gone, got %v / %v", err, getErr)
			}
			if len(lines) != 1 || !strings.Contains(lines[0], tc.audit) || strings.Contains(lines[0], "via=admin") != tc.asAdmin {
				t.Fatalf("audit lines = %v, want one carrying %q", lines, tc.audit)
			}
		})
	}

	f := newRemoteFixture(t, nil, nil)
	status(t, f.workspace.DeleteRetainedVolume(ctx, admin, testNS, "nope", true), 404)
}

// holdDeleted keeps a deleted workspace readable, as the operator's
// teardown finalizer does on a cluster: the fake client drops an object
// without finalizer at once, and what the deletion stamped with it.
func holdDeleted(t *testing.T, f *remoteFixture, name string) {
	t.Helper()
	ctx := context.Background()
	ws := &waasv1alpha2.Workspace{}
	if err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: name}, ws); err != nil {
		t.Fatal(err)
	}
	ws.Finalizers = append(ws.Finalizers, "waas.xorhub.io/test-hold")
	if err := f.kube.Update(ctx, ws); err != nil {
		t.Fatal(err)
	}
}

// deletedWorkspace returns a workspace holdDeleted kept, once deleted.
func deletedWorkspace(t *testing.T, f *remoteFixture, name string) *waasv1alpha2.Workspace {
	t.Helper()
	ws := &waasv1alpha2.Workspace{}
	if err := f.kube.Get(context.Background(), client.ObjectKey{Namespace: testNS, Name: name}, ws); err != nil {
		t.Fatalf("fetching the deleted workspace: %v", err)
	}
	if ws.DeletionTimestamp.IsZero() {
		t.Fatalf("workspace %s was not deleted", name)
	}
	return ws
}

// The home volume goes with the workspace only when the caller asked for
// it, on the personal route and on the admin one alike.
func TestDeleteStampsTheHomeDeletionOnlyWhenAsked(t *testing.T) {
	ctx := context.Background()
	for name, tc := range map[string]struct {
		actor               Actor
		keepVolume, asAdmin bool
	}{
		"owner keeps the volume":   {Actor{ID: "u1", Role: string(auth.RoleUser)}, true, false},
		"owner deletes the volume": {Actor{ID: "u1", Role: string(auth.RoleUser)}, false, false},
		"admin keeps the volume":   {Actor{ID: "admin1", Role: string(auth.RoleAdmin)}, true, true},
		"admin deletes the volume": {Actor{ID: "admin1", Role: string(auth.RoleAdmin)}, false, true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newRemoteFixture(t, []model.User{{ID: "admin1", Username: "boss", Role: auth.RoleAdmin}, {ID: "u1", Username: "alice"}}, nil)
			seedOwnedWorkspace(t, f, "alices", "u1")
			holdDeleted(t, f, "alices")

			if err := f.workspace.Delete(ctx, tc.actor, "uid-alices", tc.keepVolume, tc.asAdmin); err != nil {
				t.Fatalf("delete: %v", err)
			}
			stamped := deletedWorkspace(t, f, "alices").Annotations[waasv1alpha2.AnnotationDeleteHome] == "true"
			if stamped == tc.keepVolume {
				t.Fatalf("keepVolume=%t but home deletion stamped=%t", tc.keepVolume, stamped)
			}
			lines := auditDetails(t, f, "workspace.deleted")
			want := "keepVolume=true"
			if !tc.keepVolume {
				want = "keepVolume=false"
			}
			if len(lines) != 1 || !strings.Contains(lines[0], want) {
				t.Fatalf("audit lines = %v, want one carrying %q", lines, want)
			}
		})
	}
}

func TestTemplateDeleteRefusesATemplateInUse(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, nil, nil)
	svc := NewTemplateService(f.kube, testNS, f.auditSvc, NewGovernanceService(f.kube, testNS, f.users, f.auditSvc, nil))
	admin := Actor{ID: "u-admin", Role: string(auth.RoleAdmin)}
	for _, name := range []string{"xfce", "unused"} {
		tpl := &waasv1alpha2.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: testNS}}
		if err := f.kube.Create(ctx, tpl); err != nil {
			t.Fatalf("seeding template %s: %v", name, err)
		}
	}
	seedOwnedWorkspace(t, f, "alices", "u1") // from template xfce
	exists := func(name string) bool {
		err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: name}, &waasv1alpha2.WorkspaceTemplate{})
		if err != nil && !apierrors.IsNotFound(err) {
			t.Fatal(err)
		}
		return err == nil
	}

	err := svc.Delete(ctx, admin, "xfce")
	status(t, err, 409)
	if !strings.Contains(err.Error(), "alices") {
		t.Fatalf("the refusal must name the workspace, got %v", err)
	}
	if !exists("xfce") || len(auditDetails(t, f, "workspace_template.deleted")) != 0 {
		t.Fatal("a refused deletion must leave the template and no audit line")
	}

	if err := svc.Delete(ctx, admin, "unused"); err != nil || exists("unused") {
		t.Fatalf("an unused template must be deleted, got %v", err)
	}
	if len(auditDetails(t, f, "workspace_template.deleted")) != 1 {
		t.Fatal("expected one workspace_template.deleted audit line")
	}
	status(t, svc.Delete(ctx, admin, "nope"), 404)
}

func TestUserDeleteRefusesTheCallersOwnAccount(t *testing.T) {
	ctx := context.Background()
	svc, users := newUserFixture(t, []model.User{
		{ID: "u-admin", Username: "boss", Role: auth.RoleAdmin, PasswordHash: "argon2:x"},
		{ID: "u-alice", Username: "alice", PasswordHash: "argon2:x"},
	})
	admin := Actor{ID: "u-admin", Username: "boss", Role: string(auth.RoleAdmin)}

	status(t, svc.Delete(ctx, admin, "u-admin"), 400)
	if _, err := users.FindByID(ctx, "u-admin"); err != nil {
		t.Fatalf("the refused account must still exist: %v", err)
	}

	if err := svc.Delete(ctx, admin, "u-alice"); err != nil {
		t.Fatalf("deleting another account: %v", err)
	}
	if _, err := users.FindByID(ctx, "u-alice"); err == nil {
		t.Fatal("the deleted account is still there")
	}
	status(t, svc.Delete(ctx, admin, "u-alice"), 404)
}
