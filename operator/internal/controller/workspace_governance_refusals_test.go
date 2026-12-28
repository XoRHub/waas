package controller

import (
	"context"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/policy"
)

// Before granting compute the reconciler takes the webhook's decision
// again, from the objects as they are now: each rule the webhook applies
// refuses here too, with the same reason and before any workload exists.
func TestReconcileRefusesWhatAdmissionWouldRefuse(t *testing.T) {
	type world struct {
		ws    *waasv1alpha2.Workspace
		tpl   *waasv1alpha2.WorkspaceTemplate
		image *waasv1alpha2.WorkspaceImage
		pol   *waasv1alpha2.WorkspacePolicy
		extra []client.Object
	}
	for name, tc := range map[string]struct {
		change func(*world)
		want   policy.Reason
	}{
		"nothing to refuse": {func(*world) {}, ""},
		"no policy for the owner": {func(w *world) {
			w.pol.Spec.Subjects = []waasv1alpha2.PolicySubject{{Kind: waasv1alpha2.SubjectGroup, Name: "ops"}}
		}, policy.ReasonNoPolicy},
		"image left the catalog": {func(w *world) {
			w.image.Spec.Image = "ghcr.io/xorhub/waas/another:latest"
		}, policy.ReasonImageNotInCatalog},
		"image reserved to other groups": {func(w *world) {
			w.image.Spec.AllowedGroups = []string{"ops"}
		}, policy.ReasonImageNotAllowed},
		"template reserved to other groups": {func(w *world) {
			w.tpl.Spec.AllowedGroups = []string{"ops"}
		}, policy.ReasonImageNotAllowed},
		"image outside the policy's list": {func(w *world) {
			w.pol.Spec.Images = []string{"another"}
		}, policy.ReasonImageNotAllowed},
		"catalog entry now wants a digest": {func(w *world) {
			w.image.Spec.TagPolicy = waasv1alpha2.TagPolicyDigest
		}, policy.ReasonImageTagPolicy},
		"image no longer serves the protocol": {func(w *world) {
			w.image.Spec.Protocols = []waasv1alpha2.Protocol{waasv1alpha2.ProtocolRDP}
		}, policy.ReasonProtocolMismatch},
		"sizing without the right": {func(w *world) {
			w.ws.Spec.Resources = &corev1.ResourceRequirements{}
		}, policy.ReasonOverrideNotAllowed},
		"compute capped, none declared": {func(w *world) {
			w.pol.Spec.Limits.PerWorkspace = &waasv1alpha2.PerWorkspaceCaps{CPU: ptr.To(resource.MustParse("1"))}
		}, policy.ReasonResourcesInvalid},
		"owner already at the workspace cap": {func(w *world) {
			w.pol.Spec.Limits.MaxWorkspaces = ptr.To(int32(1))
			sibling := workspace()
			sibling.Name = "first"
			w.extra = append(w.extra, sibling)
		}, policy.ReasonQuotaExceeded},
	} {
		t.Run(name, func(t *testing.T) {
			w := &world{ws: workspace(), tpl: linuxTemplate(), image: catalogEntry(true), pol: openPolicy(nil)}
			tc.change(w)
			objs := append([]client.Object{w.tpl, w.ws, w.image, w.pol}, w.extra...)
			r, c := newFixture(t, objs...)
			ctx := context.Background()

			reconcile(t, r, w.ws)

			got := &waasv1alpha2.Workspace{}
			if err := c.Get(ctx, client.ObjectKeyFromObject(w.ws), got); err != nil {
				t.Fatal(err)
			}
			workload := c.Get(ctx, client.ObjectKey{Namespace: "default", Name: "ws-marc"}, &appsv1.Deployment{})
			if tc.want == "" {
				if got.Status.Phase == waasv1alpha2.PhaseFailed || workload != nil {
					t.Fatalf("expected a workload, got phase %s, %v, conditions %+v", got.Status.Phase, workload, got.Status.Conditions)
				}
				return
			}
			if !apierrors.IsNotFound(workload) {
				t.Fatalf("no workload may exist for a refused workspace, got err=%v", workload)
			}
			if got.Status.Phase != waasv1alpha2.PhaseFailed || len(got.Status.Conditions) == 0 ||
				got.Status.Conditions[0].Reason != string(tc.want) {
				t.Fatalf("expected Failed with reason %s, got phase %s, conditions %+v", tc.want, got.Status.Phase, got.Status.Conditions)
			}
		})
	}
}
