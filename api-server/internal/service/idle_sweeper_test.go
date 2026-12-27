package service

import (
	"context"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

type stubActivity struct {
	repository.SessionRepository
	activity map[string]repository.WorkspaceActivity
}

func (s stubActivity) Activity(context.Context) (map[string]repository.WorkspaceActivity, error) {
	return s.activity, nil
}

func TestIdleSweeper(t *testing.T) {
	now := time.Now().UTC()
	ago := func(d time.Duration) time.Time { return now.Add(-d) }
	stamp := func(d time.Duration) string { return ago(d).Format(time.RFC3339) }

	cases := []struct {
		name       string
		created    time.Duration // ago
		resumed    string        // manual-state annotation
		activity   *repository.WorkspaceActivity
		wantPaused bool
	}{
		{name: "just created", created: time.Minute},
		{name: "never connected", created: 24 * time.Hour, wantPaused: true},
		{name: "just resumed", created: 24 * time.Hour, resumed: stamp(time.Minute)},
		{name: "resumed after old session", created: 24 * time.Hour, resumed: stamp(time.Minute),
			activity: &repository.WorkspaceActivity{LastActivity: ago(5 * time.Hour)}},
		{name: "resumed long ago", created: 24 * time.Hour, resumed: stamp(3 * time.Hour), wantPaused: true},
		{name: "future stamp", created: 24 * time.Hour, resumed: stamp(-time.Hour), wantPaused: true},
		{name: "malformed stamp", created: 24 * time.Hour, resumed: "yesterday", wantPaused: true},
		{name: "recent session", created: 24 * time.Hour, resumed: stamp(5 * time.Hour),
			activity: &repository.WorkspaceActivity{LastActivity: ago(time.Minute)}},
		{name: "old session", created: 24 * time.Hour,
			activity: &repository.WorkspaceActivity{LastActivity: ago(3 * time.Hour)}, wantPaused: true},
		{name: "open session", created: 24 * time.Hour,
			activity: &repository.WorkspaceActivity{LastActivity: ago(3 * time.Hour), ActiveNow: true}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			pol := waasv1alpha2.WorkspacePolicy{
				ObjectMeta: metav1.ObjectMeta{Name: "default"},
				Spec: waasv1alpha2.WorkspacePolicySpec{Lifecycle: &waasv1alpha2.PolicyLifecycle{
					IdleSuspendAfter: &metav1.Duration{Duration: 2 * time.Hour},
				}},
			}
			f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{pol})
			ctx := context.Background()

			ws := &waasv1alpha2.Workspace{
				ObjectMeta: metav1.ObjectMeta{Name: "desk", Namespace: testNS, UID: types.UID("uid-desk"),
					CreationTimestamp: metav1.NewTime(ago(tc.created))},
				Spec: waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1"},
			}
			if tc.resumed != "" {
				ws.Annotations = map[string]string{waasv1alpha2.AnnotationManualStateAt: tc.resumed}
			}
			if err := f.kube.Create(ctx, ws); err != nil {
				t.Fatal(err)
			}

			activity := map[string]repository.WorkspaceActivity{}
			if tc.activity != nil {
				activity["uid-desk"] = *tc.activity
			}
			sweeper := NewIdleSweeper(f.kube, testNS, stubActivity{activity: activity}, f.audit(), time.Minute)
			if err := sweeper.sweep(ctx); err != nil {
				t.Fatalf("sweep: %v", err)
			}

			got := &waasv1alpha2.Workspace{}
			if err := f.kube.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
				t.Fatal(err)
			}
			if got.Spec.Paused != tc.wantPaused {
				t.Fatalf("paused=%v, want %v", got.Spec.Paused, tc.wantPaused)
			}
		})
	}
}
