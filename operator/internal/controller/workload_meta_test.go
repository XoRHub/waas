package controller

import (
	"context"
	"reflect"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

var workloadKinds = map[waasv1alpha2.WorkloadKind]func() client.Object{
	waasv1alpha2.WorkloadDeployment:  func() client.Object { return &appsv1.Deployment{} },
	waasv1alpha2.WorkloadStatefulSet: func() client.Object { return &appsv1.StatefulSet{} },
}

func workloadParts(obj client.Object) (*int32, corev1.PodTemplateSpec) {
	if d, ok := obj.(*appsv1.Deployment); ok {
		return d.Spec.Replicas, d.Spec.Template
	}
	s := obj.(*appsv1.StatefulSet)
	return s.Spec.Replicas, s.Spec.Template
}

func TestWorkloadObjectMetaFollowsTemplate(t *testing.T) {
	for kind, newObj := range workloadKinds {
		t.Run(string(kind), func(t *testing.T) {
			ctx := context.Background()
			tpl := linuxTemplate()
			tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{
				Kind:        kind,
				Labels:      map[string]string{"team": "blue", "tier": "gold"},
				Annotations: map[string]string{"backup/policy": "daily"},
			}
			ws := workspace()
			r, c := newFixture(t, tpl, ws)
			get := func() client.Object {
				t.Helper()
				obj := newObj()
				if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "ws-marc"}, obj); err != nil {
					t.Fatal(err)
				}
				return obj
			}
			reconcile(t, r, ws)

			obj := get()
			_, before := workloadParts(obj)
			if _, ok := before.Annotations[waasv1alpha2.AnnotationTemplateMeta]; ok {
				t.Fatal("the ledger must not leak into the pod template")
			}
			obj.GetLabels()["hand"] = "set"
			if err := c.Update(ctx, obj); err != nil {
				t.Fatal(err)
			}
			tpl.Spec.Workload.Labels = map[string]string{"team": "red", "new": "yes"}
			tpl.Spec.Workload.Annotations = nil
			if err := c.Update(ctx, tpl); err != nil {
				t.Fatal(err)
			}
			reconcile(t, r, ws)

			obj = get()
			labels := obj.GetLabels()
			if labels["team"] != "red" || labels["new"] != "yes" || labels["hand"] != "set" || labels[labelWorkspace] != "marc" {
				t.Fatalf("labels = %v", labels)
			}
			if _, ok := labels["tier"]; ok {
				t.Fatalf("removed label must go: %v", labels)
			}
			if _, ok := obj.GetAnnotations()["backup/policy"]; ok {
				t.Fatalf("removed annotation must go: %v", obj.GetAnnotations())
			}
			replicas, after := workloadParts(obj)
			if *replicas != 1 || !reflect.DeepEqual(before, after) {
				t.Fatal("a running pod template must not change")
			}

			reconcile(t, r, ws)
			if got := get().GetResourceVersion(); got != obj.GetResourceVersion() {
				t.Fatal("steady state must write nothing")
			}
		})
	}
}
