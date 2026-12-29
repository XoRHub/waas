package service

import (
	"context"
	"slices"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// Only the CR's own events and those of its labelled children come back,
// newest first.
func TestWorkspaceEventsFilterAndOrder(t *testing.T) {
	s, kube, _ := newConnectionFixture(t)
	ctx := context.Background()
	const targetNS = "desktops"
	child := map[string]string{waasv1alpha2.LabelWorkspace: "marc"}
	base := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	event := func(name, ns, kind, object string, minute int) *corev1.Event {
		return &corev1.Event{
			ObjectMeta:     metav1.ObjectMeta{Name: name, Namespace: ns},
			InvolvedObject: corev1.ObjectReference{Kind: kind, Name: object},
			Reason:         name,
			LastTimestamp:  metav1.NewTime(base.Add(time.Duration(minute) * time.Minute)),
		}
	}
	// apps kinds are not in the api-server's scheme: it only lists them
	// unstructured.
	app := func(kind, name string, labels map[string]string) *unstructured.Unstructured {
		u := &unstructured.Unstructured{}
		u.SetAPIVersion("apps/v1")
		u.SetKind(kind)
		u.SetNamespace(targetNS)
		u.SetName(name)
		u.SetLabels(labels)
		return u
	}
	for _, obj := range []client.Object{
		&waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: "marc", Namespace: testNS, UID: "uid-marc"},
			Spec:       waasv1alpha2.WorkspaceSpec{Owner: "u1", TargetNamespace: targetNS},
		},
		app("Deployment", "marc", child),
		app("ReplicaSet", "marc-abc", child),
		app("Deployment", "other", nil),
		event("cr", testNS, "Workspace", "marc", 1),
		event("deployment", targetNS, "Deployment", "marc", 3),
		event("replicaset", targetNS, "ReplicaSet", "marc-abc", 2),
		event("unlabelled", targetNS, "Deployment", "other", 4),
		event("other-workspace", testNS, "Workspace", "zoe", 5),
		event("cr-wrong-namespace", targetNS, "Workspace", "marc", 6),
	} {
		if err := kube.Create(ctx, obj); err != nil {
			t.Fatalf("seeding %s: %v", obj.GetName(), err)
		}
	}

	events, err := s.Events(ctx, Actor{ID: "u1"}, "uid-marc")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, e := range events {
		got = append(got, e.Reason)
	}
	if want := []string{"deployment", "replicaset", "cr"}; !slices.Equal(got, want) {
		t.Fatalf("events = %v, want %v", got, want)
	}
	if _, err := s.Events(ctx, Actor{ID: "u2"}, "uid-marc"); !apierror.IsNotFound(err) {
		t.Fatalf("another user's workspace: want a 404, got %v", err)
	}
}
