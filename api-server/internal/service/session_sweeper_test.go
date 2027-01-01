package service

// Session hygiene at deletion: no session row may stay "open" once its
// target is gone — whichever path deleted the target (API with its
// immediate close, kubectl/ArgoCD covered by the sweeper).

import (
	"context"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"

	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/waasagent"
)

func openSession(t *testing.T, f *remoteFixture, id, workspaceID, kind string) {
	t.Helper()
	err := f.sessions().Create(context.Background(), &model.Session{
		ID: id, UserID: "u1", WorkspaceID: workspaceID, WorkspaceName: "ws-" + id,
		Protocol: "vnc", StartedAt: time.Now().UTC().Add(-time.Hour), Kind: kind,
	})
	if err != nil {
		t.Fatalf("seeding session %s: %v", id, err)
	}
}

func assertEnded(t *testing.T, f *remoteFixture, id string, wantEnded bool) {
	t.Helper()
	s, err := f.sessions().FindByID(context.Background(), id)
	if err != nil {
		t.Fatalf("finding session %s: %v", id, err)
	}
	if (s.EndedAt != nil) != wantEnded {
		t.Fatalf("session %s: ended=%v, want ended=%v", id, s.EndedAt != nil, wantEnded)
	}
}

func TestSessionSweeperEndsOrphanedSessions(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
	ctx := context.Background()

	// A live workspace CR and a live remote row.
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "alive", Namespace: testNS, UID: types.UID("uid-alive")},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1"},
	}
	if err := f.kube.Create(ctx, ws); err != nil {
		t.Fatal(err)
	}
	rw := &model.RemoteWorkspace{ID: "rw-alive", OwnerID: "u1", Name: "nas", Hostname: "nas.local",
		Protocols: []model.RemoteProtocol{{Name: "ssh", Port: 22, Default: true}},
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
	if err := f.remotes.Create(ctx, rw); err != nil {
		t.Fatal(err)
	}

	openSession(t, f, "s-live", "uid-alive", model.SessionKindWorkspace)
	openSession(t, f, "s-orphan", "uid-deleted", model.SessionKindWorkspace)
	openSession(t, f, "s-remote-live", "rw-alive", model.SessionKindRemote)
	openSession(t, f, "s-remote-orphan", "rw-deleted", model.SessionKindRemote)

	sweeper := NewSessionSweeper(f.kube, testNS, f.sessions(), f.remotes, f.audit(), time.Minute)
	if err := sweeper.sweep(ctx); err != nil {
		t.Fatalf("sweep: %v", err)
	}

	assertEnded(t, f, "s-live", false)
	assertEnded(t, f, "s-orphan", true)
	assertEnded(t, f, "s-remote-live", false)
	assertEnded(t, f, "s-remote-orphan", true)
	// The name is written quoted: a machine's may hold anything.
	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "session.orphan_ended"}, 1, 10)
	if err != nil || len(logs) != 2 || !strings.HasPrefix(logs[0].Detail, `workspace="ws-s-`) {
		t.Fatalf("audit of the orphans: %+v (%v)", logs, err)
	}

	// Idempotence: a second pass must not fail nor re-touch anything.
	if err := sweeper.sweep(ctx); err != nil {
		t.Fatalf("second sweep must be a no-op: %v", err)
	}
}

// A kasmvnc session ends once its heartbeats stop for the reconnect
// grace; a fresh heartbeat, or none at all (guacd), keeps it open.
func TestSessionSweeperEndsStaleHeartbeats(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
	ctx := context.Background()
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "alive", Namespace: testNS, UID: types.UID("uid-alive")},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1"},
	}
	if err := f.kube.Create(ctx, ws); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		id        string
		lastSeen  time.Duration // ago; 0 = never heartbeated
		wantEnded bool
	}{
		{"s-stale", waasagent.ReconnectGrace + time.Minute, true},
		{"s-fresh", time.Second, false},
		{"s-never", 0, false},
	}
	now := time.Now().UTC()
	for _, tc := range cases {
		openSession(t, f, tc.id, "uid-alive", model.SessionKindWorkspace)
		if tc.lastSeen > 0 {
			if err := f.sessions().Touch(ctx, tc.id, now.Add(-tc.lastSeen)); err != nil {
				t.Fatal(err)
			}
		}
	}

	sweeper := NewSessionSweeper(f.kube, testNS, f.sessions(), f.remotes, f.audit(), time.Minute)
	if err := sweeper.sweep(ctx); err != nil {
		t.Fatalf("sweep: %v", err)
	}
	for _, tc := range cases {
		assertEnded(t, f, tc.id, tc.wantEnded)
	}
	// Stamped at the last proof of life, not at the sweep tick.
	stale, err := f.sessions().FindByID(ctx, "s-stale")
	if err != nil {
		t.Fatal(err)
	}
	if !stale.EndedAt.Equal(*stale.LastSeenAt) {
		t.Fatalf("stale session must end at its last heartbeat %v, got %v", stale.LastSeenAt, stale.EndedAt)
	}
}

// touchAfterList simulates a heartbeat landing between the sweeper's
// ListOpen and its end of the session.
type touchAfterList struct {
	repository.SessionRepository
	id string
}

func (r touchAfterList) ListOpen(ctx context.Context) ([]model.Session, error) {
	open, err := r.SessionRepository.ListOpen(ctx)
	if err == nil {
		err = r.Touch(ctx, r.id, time.Now().UTC())
	}
	return open, err
}

func TestSessionSweeperSparesHeartbeatAfterList(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
	ctx := context.Background()
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "alive", Namespace: testNS, UID: types.UID("uid-alive")},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1"},
	}
	if err := f.kube.Create(ctx, ws); err != nil {
		t.Fatal(err)
	}
	openSession(t, f, "s-race", "uid-alive", model.SessionKindWorkspace)
	if err := f.sessions().Touch(ctx, "s-race", time.Now().UTC().Add(-waasagent.ReconnectGrace-time.Minute)); err != nil {
		t.Fatal(err)
	}

	repo := touchAfterList{SessionRepository: f.sessions(), id: "s-race"}
	sweeper := NewSessionSweeper(f.kube, testNS, repo, f.remotes, f.audit(), time.Minute)
	if err := sweeper.sweep(ctx); err != nil {
		t.Fatalf("sweep: %v", err)
	}
	assertEnded(t, f, "s-race", false)
}

// A session both stale and orphaned is ended — and audited — once.
func TestSessionSweeperStaleOrphanAuditedOnce(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
	ctx := context.Background()
	openSession(t, f, "s-both", "uid-deleted", model.SessionKindWorkspace)
	if err := f.sessions().Touch(ctx, "s-both", time.Now().UTC().Add(-waasagent.ReconnectGrace-time.Minute)); err != nil {
		t.Fatal(err)
	}

	sweeper := NewSessionSweeper(f.kube, testNS, f.sessions(), f.remotes, f.audit(), time.Minute)
	if err := sweeper.sweep(ctx); err != nil {
		t.Fatalf("sweep: %v", err)
	}
	assertEnded(t, f, "s-both", true)
	for action, want := range map[string]int{"session.stream_ended": 1, "session.orphan_ended": 0} {
		logs, n, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: action}, 1, 10)
		if err != nil || n != want {
			t.Fatalf("%s audit entries: want %d, got %d (err=%v)", action, want, n, err)
		}
		if n == 1 && logs[0].Detail != `workspace="ws-s-both" protocol=vnc` {
			t.Fatalf("%s detail: %q", action, logs[0].Detail)
		}
	}
}

func TestWorkspaceDeleteEndsItsOpenSessions(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
	ctx := context.Background()

	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "doomed", Namespace: testNS, UID: types.UID("uid-doomed")},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1"},
	}
	if err := f.kube.Create(ctx, ws); err != nil {
		t.Fatal(err)
	}
	openSession(t, f, "s-open", "uid-doomed", model.SessionKindWorkspace)

	admin := Actor{ID: "u1", Role: string(auth.RoleAdmin)}
	if err := f.workspace.Delete(ctx, admin, "uid-doomed", true, false); err != nil {
		t.Fatalf("delete: %v", err)
	}
	assertEnded(t, f, "s-open", true)
}

func TestRemoteWorkspaceDeleteEndsItsOpenSessions(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	ctx := context.Background()
	actor := Actor{ID: "u1", Role: string(auth.RoleUser)}

	rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{Name: "nas", Hostname: "nas.local", Protocol: "ssh", Port: 22})
	if err != nil {
		t.Fatal(err)
	}
	openSession(t, f, "s-remote", rw.ID, model.SessionKindRemote)

	if err := f.remote.Delete(ctx, actor, rw.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	assertEnded(t, f, "s-remote", true)
}
