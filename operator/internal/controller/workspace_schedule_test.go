package controller

// Lifecycle-schedule tests: they prove the uptime/downtime crons actually
// scale the workload (spec.replicas 0/1), not just compute a phase. The
// reconciler clock is injected so every case runs at a chosen instant:
// plain windows, a missed tick (controller down when the edge fired),
// manual pause/resume against the schedule (conflict rule B), timezones.

import (
	"context"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// scheduledTemplate is up 08:00→22:00 every day, Paris time.
func scheduledTemplate() *waasv1alpha2.WorkspaceTemplate {
	tpl := linuxTemplate()
	tpl.Spec.Schedule = &waasv1alpha2.WorkspaceSchedule{
		Timezone: "Europe/Paris",
		Uptime:   []string{"0 8 * * *"},
		Downtime: []string{"0 22 * * *"},
	}
	return tpl
}

func inZone(t *testing.T, tz, value string) time.Time {
	t.Helper()
	loc, err := time.LoadLocation(tz)
	if err != nil {
		t.Fatalf("loading %s: %v", tz, err)
	}
	ts, err := time.ParseInLocation("2006-01-02 15:04", value, loc)
	if err != nil {
		t.Fatalf("parsing %q: %v", value, err)
	}
	return ts
}

func paris(t *testing.T, value string) time.Time { return inZone(t, "Europe/Paris", value) }

func reconcileAt(t *testing.T, r *WorkspaceReconciler, ws *waasv1alpha2.Workspace, at time.Time) ctrl.Result {
	t.Helper()
	r.Now = func() time.Time { return at }
	return reconcile(t, r, ws)
}

func replicasOf(t *testing.T, c client.Client) int32 {
	t.Helper()
	dep := &appsv1.Deployment{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "ws-marc"}, dep); err != nil {
		t.Fatalf("fetching deployment: %v", err)
	}
	if dep.Spec.Replicas == nil {
		t.Fatalf("deployment has nil replicas")
	}
	return *dep.Spec.Replicas
}

func phaseOf(t *testing.T, c client.Client) waasv1alpha2.WorkspacePhase {
	t.Helper()
	ws := &waasv1alpha2.Workspace{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "marc"}, ws); err != nil {
		t.Fatalf("fetching workspace: %v", err)
	}
	return ws.Status.Phase
}

func setManualState(t *testing.T, c client.Client, paused bool, at time.Time) *waasv1alpha2.Workspace {
	t.Helper()
	ws := &waasv1alpha2.Workspace{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "marc"}, ws); err != nil {
		t.Fatalf("fetching workspace: %v", err)
	}
	ws.Spec.Paused = paused
	if ws.Annotations == nil {
		ws.Annotations = map[string]string{}
	}
	ws.Annotations[waasv1alpha2.AnnotationManualStateAt] = at.UTC().Format(time.RFC3339)
	if err := c.Update(context.Background(), ws); err != nil {
		t.Fatalf("updating workspace: %v", err)
	}
	return ws
}

// A downtime edge must scale the Deployment to 0 (phase Stopped) and an
// uptime edge back to 1 — the workload object survives either way.
func TestScheduleEdgesScaleWorkload(t *testing.T) {
	ws := workspace()
	r, c := newFixture(t, scheduledTemplate(), ws)

	// Monday 10:00, inside the uptime window.
	reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
	if got := replicasOf(t, c); got != 1 {
		t.Fatalf("inside uptime window: expected 1 replica, got %d", got)
	}

	// 23:00, past the 22:00 downtime edge.
	res := reconcileAt(t, r, ws, paris(t, "2026-07-06 23:00"))
	if got := replicasOf(t, c); got != 0 {
		t.Fatalf("after downtime edge: expected 0 replicas, got %d", got)
	}
	if got := phaseOf(t, c); got != waasv1alpha2.PhaseStopped {
		t.Fatalf("scheduled downtime must report Stopped (not Paused), got %s", got)
	}
	// The controller must wake up exactly at the next uptime edge (08:00
	// next day = 9h later) to scale back up.
	if want := 9 * time.Hour; res.RequeueAfter != want {
		t.Fatalf("expected requeue at next up edge in %s, got %s", want, res.RequeueAfter)
	}

	// 08:30 next day: scaled back up.
	reconcileAt(t, r, ws, paris(t, "2026-07-07 08:30"))
	if got := replicasOf(t, c); got != 1 {
		t.Fatalf("after uptime edge: expected 1 replica, got %d", got)
	}

	// NextTransition must point at the coming 22:00 downtime edge.
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "marc"}, got); err != nil {
		t.Fatal(err)
	}
	next := got.Status.NextTransition
	if next == nil || next.Up || !next.Time.Time.Equal(paris(t, "2026-07-07 22:00")) {
		t.Fatalf("expected next transition = down edge 2026-07-07 22:00 Paris, got %+v", next)
	}
}

// A tick the controller slept through (restart, downtime) must be applied
// at the NEXT reconcile whenever it happens: the scheduled state derives
// from the most recent edge, never from having observed the tick fire.
func TestScheduleMissedTickIsRecovered(t *testing.T) {
	ws := workspace()
	r, c := newFixture(t, scheduledTemplate(), ws)

	reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
	if got := replicasOf(t, c); got != 1 {
		t.Fatalf("expected 1 replica, got %d", got)
	}

	// No reconcile happened at 22:00 (controller was down). First wake-up
	// at 22:47 must still apply the downtime edge.
	reconcileAt(t, r, ws, paris(t, "2026-07-06 22:47"))
	if got := replicasOf(t, c); got != 0 {
		t.Fatalf("missed downtime tick must be recovered, got %d replicas", got)
	}
}

// Conflict rule B, pause side: a manual pause during an uptime window
// wins (scale to 0, phase Paused) until the next uptime edge, where the
// schedule regains control and brings the workspace back up even though
// spec.paused is still true.
func TestManualPauseWinsUntilNextUpEdge(t *testing.T) {
	ws := workspace()
	r, c := newFixture(t, scheduledTemplate(), ws)

	reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
	ws = setManualState(t, c, true, paris(t, "2026-07-06 10:30"))

	reconcileAt(t, r, ws, paris(t, "2026-07-06 11:00"))
	if got := replicasOf(t, c); got != 0 {
		t.Fatalf("manual pause during uptime must scale to 0, got %d", got)
	}
	if got := phaseOf(t, c); got != waasv1alpha2.PhasePaused {
		t.Fatalf("manual pause must report Paused (not Stopped), got %s", got)
	}

	// Next morning, past the 08:00 uptime edge: the schedule wins again.
	reconcileAt(t, r, ws, paris(t, "2026-07-07 08:30"))
	if got := replicasOf(t, c); got != 1 {
		t.Fatalf("schedule must regain control at the up edge, got %d replicas", got)
	}
}

// Conflict rule B, resume side: a manual resume during a downtime window
// brings the workspace up until the next downtime edge.
func TestManualResumeWinsUntilNextDownEdge(t *testing.T) {
	ws := workspace()
	r, c := newFixture(t, scheduledTemplate(), ws)

	reconcileAt(t, r, ws, paris(t, "2026-07-06 23:00"))
	if got := replicasOf(t, c); got != 0 {
		t.Fatalf("expected 0 replicas in downtime window, got %d", got)
	}

	ws = setManualState(t, c, false, paris(t, "2026-07-06 23:10"))
	reconcileAt(t, r, ws, paris(t, "2026-07-06 23:30"))
	if got := replicasOf(t, c); got != 1 {
		t.Fatalf("manual resume during downtime must scale to 1, got %d", got)
	}

	// Past the next 22:00 downtime edge, the schedule wins again.
	reconcileAt(t, r, ws, paris(t, "2026-07-07 22:05"))
	if got := replicasOf(t, c); got != 0 {
		t.Fatalf("schedule must regain control at the down edge, got %d replicas", got)
	}
}

// The schedule is evaluated in ITS timezone, wherever the controller runs
// (the reconciler clock here is plain UTC).
func TestScheduleHonorsTimezone(t *testing.T) {
	tpl := scheduledTemplate()
	tpl.Spec.Schedule.Timezone = "America/New_York"
	tpl.Spec.Schedule.Downtime = []string{"0 18 * * *"}
	ws := workspace()
	r, c := newFixture(t, tpl, ws)

	// 15:00 UTC = 11:00 New York (EDT): inside the uptime window.
	reconcileAt(t, r, ws, time.Date(2026, 7, 6, 15, 0, 0, 0, time.UTC))
	if got := replicasOf(t, c); got != 1 {
		t.Fatalf("11:00 New York must be up, got %d replicas", got)
	}

	// 23:30 UTC = 19:30 New York: past the 18:00 downtime edge.
	reconcileAt(t, r, ws, time.Date(2026, 7, 6, 23, 30, 0, 0, time.UTC))
	if got := replicasOf(t, c); got != 0 {
		t.Fatalf("19:30 New York must be down, got %d replicas", got)
	}
}

// A workspace override replaces the template schedule entirely.
func TestScheduleOverrideReplacesTemplate(t *testing.T) {
	ws := workspace()
	ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{
		Schedule: &waasv1alpha2.WorkspaceSchedule{
			Timezone: "Europe/Paris",
			Uptime:   []string{"0 6 * * *"},
			Downtime: []string{"0 20 * * *"},
		},
	}
	r, c := newFixture(t, scheduledTemplate(), ws)

	// 21:00 Paris: template says up (until 22:00), override says down
	// (since 20:00) — the override must win.
	reconcileAt(t, r, ws, paris(t, "2026-07-06 21:00"))
	if got := replicasOf(t, c); got != 0 {
		t.Fatalf("override downtime must win over template uptime, got %d replicas", got)
	}
}

// A paused workspace holds no running slot, so the schedule may start it
// only through the same check as a resume. Refused, it stays paused, and
// starts once the slot is free. It covers the pause that held until this
// uptime edge and the one created with kubectl, which carries no stamp.
func TestScheduledStartOfPausedWorkspaceIsAdmitted(t *testing.T) {
	for _, stamped := range []bool{true, false} {
		ws := workspace()
		ws.Spec.Paused = true
		if stamped {
			ws.Annotations = map[string]string{
				waasv1alpha2.AnnotationManualStateAt: paris(t, "2026-07-05 10:00").UTC().Format(time.RFC3339),
			}
		}
		other := workspace()
		other.Name = "other"
		pol := openPolicy(nil)
		one := int32(1)
		pol.Spec.Limits.MaxRunningWorkspaces = &one
		r, c := newFixture(t, scheduledTemplate(), ws, other, catalogEntry(true), pol)
		rec := record.NewFakeRecorder(16)
		r.Recorder = rec
		ctx := context.Background()

		// Monday 10:00, inside the uptime window, the slot taken.
		res := reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
		if got := replicasOf(t, c); got != 0 {
			t.Fatalf("stamped=%v: over the running quota, expected 0 replicas, got %d", stamped, got)
		}
		if res.RequeueAfter != requeueMissing {
			t.Fatalf("stamped=%v: a refused start is retried on the slow loop, got %+v", stamped, res)
		}
		got := &waasv1alpha2.Workspace{}
		if err := c.Get(ctx, client.ObjectKeyFromObject(ws), got); err != nil {
			t.Fatal(err)
		}
		if cond := findCondition(got, waasv1alpha2.ConditionReady); got.Status.Phase != waasv1alpha2.PhasePaused ||
			cond == nil || cond.Reason != "QuotaExceeded" {
			t.Fatalf("stamped=%v: expected Paused with the quota denial, got %s %+v", stamped, got.Status.Phase, cond)
		}
		// The retries do not repeat the event.
		reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
		if n := strings.Count(drainEvents(rec), "QuotaExceeded"); n != 1 {
			t.Fatalf("stamped=%v: expected one event per refusal, got %d", stamped, n)
		}

		if err := c.Delete(ctx, other); err != nil {
			t.Fatal(err)
		}
		reconcileAt(t, r, ws, paris(t, "2026-07-06 10:01"))
		if got := replicasOf(t, c); got != 1 {
			t.Fatalf("stamped=%v: slot free, expected 1 replica, got %d", stamped, got)
		}
	}
}

// Once started, a paused workspace is never stopped by policy, whatever
// its phase says: crash-looping (Failed) it still holds its desktop.
func TestStartedPausedWorkspaceIsNeverStoppedByPolicy(t *testing.T) {
	for _, mode := range []string{"quota", "image"} {
		t.Run(mode, func(t *testing.T) {
			ctx := context.Background()
			ws := workspace()
			ws.Spec.Paused = true
			pol := openPolicy(nil)
			one := int32(1)
			pol.Spec.Limits.MaxRunningWorkspaces = &one
			img := catalogEntry(true)
			r, c := newFixture(t, scheduledTemplate(), ws, img, pol)
			reconcileAt(t, r, ws, paris(t, "2026-07-06 08:00"))
			seedPod(t, c, errorPod(ws, "ws-marc-abc", "CrashLoopBackOff"))
			reconcileAt(t, r, ws, paris(t, "2026-07-06 08:01"))
			if got := phaseOf(t, c); got != waasv1alpha2.PhaseFailed {
				t.Fatalf("expected Failed, got %s", got)
			}

			if mode == "quota" {
				other := workspace()
				other.Name = "other"
				if err := c.Create(ctx, other); err != nil {
					t.Fatal(err)
				}
			} else {
				img.Spec.Enabled = false
				if err := c.Update(ctx, img); err != nil {
					t.Fatal(err)
				}
			}
			reconcileAt(t, r, ws, paris(t, "2026-07-06 08:02"))
			if got := replicasOf(t, c); got != 1 {
				t.Fatalf("a started workload was scaled to %d by governance", got)
			}
		})
	}
}

// Two paused workspaces reach the same uptime edge with one slot: the
// first reconciled starts, the second stays paused.
func TestScheduledStartSharesOneSlot(t *testing.T) {
	ws, other := workspace(), workspace()
	other.Name = "other"
	ws.Spec.Paused, other.Spec.Paused = true, true
	pol := openPolicy(nil)
	one := int32(1)
	pol.Spec.Limits.MaxRunningWorkspaces = &one
	r, c := newFixture(t, scheduledTemplate(), ws, other, catalogEntry(true), pol)

	reconcileAt(t, r, ws, paris(t, "2026-07-06 08:00"))
	reconcileAt(t, r, other, paris(t, "2026-07-06 08:00"))
	if got := replicasOf(t, c); got != 1 {
		t.Fatalf("first at the edge: expected 1 replica, got %d", got)
	}
	got := &waasv1alpha2.Workspace{}
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(other), got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != waasv1alpha2.PhasePaused {
		t.Fatalf("second at the edge: expected Paused, got %s", got.Status.Phase)
	}
}

// The quota is read past the informer cache: a sibling the cache does
// not show yet still takes its slot.
func TestScheduledStartReadsSiblingsUncached(t *testing.T) {
	ws, other := workspace(), workspace()
	other.Name = "other"
	ws.Spec.Paused = true
	pol := openPolicy(nil)
	one := int32(1)
	pol.Spec.Limits.MaxRunningWorkspaces = &one
	r, c := newFixture(t, scheduledTemplate(), ws, catalogEntry(true), pol)
	_, r.APIReader = newFixture(t, scheduledTemplate(), ws.DeepCopy(), other)

	reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
	if got := replicasOf(t, c); got != 0 {
		t.Fatalf("slot taken by an uncached sibling, expected 0 replicas, got %d", got)
	}
}

func nextTransitionOf(t *testing.T, c client.Client) *waasv1alpha2.ScheduledTransition {
	t.Helper()
	ws := &waasv1alpha2.Workspace{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: "default", Name: "marc"}, ws); err != nil {
		t.Fatalf("fetching workspace: %v", err)
	}
	return ws.Status.NextTransition
}

// A paused workspace announces its next start, not the stop that passes
// first. The reconcile still wakes at that stop: a refused start turns
// from Paused to Stopped there.
func TestDownWorkspaceAnnouncesItsStartAndWakesAtEveryEdge(t *testing.T) {
	ws := workspace()
	ws.Spec.Paused = true
	other := workspace()
	other.Name = "other"
	pol := openPolicy(nil)
	one := int32(1)
	pol.Spec.Limits.MaxRunningWorkspaces = &one
	r, c := newFixture(t, scheduledTemplate(), ws, other, catalogEntry(true), pol)
	wantStart := paris(t, "2026-07-07 08:00")

	check := func(at time.Time, phase waasv1alpha2.WorkspacePhase, requeue time.Duration) {
		t.Helper()
		res := reconcileAt(t, r, ws, at)
		if got := phaseOf(t, c); got != phase {
			t.Fatalf("phase = %s, want %s", got, phase)
		}
		if res.RequeueAfter != requeue {
			t.Fatalf("requeue = %s, want %s", res.RequeueAfter, requeue)
		}
		if next := nextTransitionOf(t, c); next == nil || !next.Up || !next.Time.Time.Equal(wantStart) {
			t.Fatalf("next transition = %+v, want the start at %s", next, wantStart)
		}
	}
	// The scheduled start is refused, the slot is taken.
	stop := paris(t, "2026-07-06 22:00")
	check(stop.Add(-time.Second), waasv1alpha2.PhasePaused, time.Second)
	check(stop, waasv1alpha2.PhaseStopped, 10*time.Hour)

	// Paused by hand in the day: held until the start, awake at the stop.
	ws = setManualState(t, c, true, paris(t, "2026-07-06 10:00"))
	check(paris(t, "2026-07-06 11:00"), waasv1alpha2.PhasePaused, 11*time.Hour)
}

// A refused pause leaves the desktop up: it announces its stop.
func TestRefusedPauseAnnouncesTheNextStop(t *testing.T) {
	forEachWorkloadKind(t, func(t *testing.T, f *refusalFixture) {
		f.r.Now = func() time.Time { return paris(t, "2026-07-06 10:00") }
		f.deny = everyWrite
		f.editWorkspace(func() {
			f.ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Schedule: scheduledTemplate().Spec.Schedule}
		})
		setManualState(t, f.c, true, paris(t, "2026-07-06 09:00"))
		f.reconcile()
		_, ws, cond := f.state()
		if cond == nil || cond.Reason != reasonPauseRefused {
			t.Fatalf("expected a refused pause, got %+v", cond)
		}
		if next := ws.Status.NextTransition; next == nil || next.Up || !next.Time.Time.Equal(paris(t, "2026-07-06 22:00")) {
			t.Fatalf("next transition = %+v, want the 22:00 stop", next)
		}
	})
}

// A start the API server refuses leaves the desktop down: it announces its
// next start, while the refused one is retried.
func TestRefusedStartAnnouncesTheNextStart(t *testing.T) {
	for _, tc := range []struct {
		reason string
		// before the refusal: a paused workload to resume, or none.
		exists bool
	}{{reasonResumeRefused, true}, {reasonCreateRefused, false}} {
		for kind := range workloadKinds {
			t.Run(tc.reason+"/"+string(kind), func(t *testing.T) {
				f := newRefusalFixture(t, kind)
				f.r.Now = func() time.Time { return paris(t, "2026-07-06 10:00") }
				f.editWorkspace(func() {
					f.ws.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Schedule: scheduledTemplate().Spec.Schedule}
				})
				if tc.exists {
					setManualState(t, f.c, true, paris(t, "2026-07-06 09:00"))
					f.reconcile()
					setManualState(t, f.c, false, paris(t, "2026-07-06 09:30"))
				}
				f.deny = everyWrite
				if res := f.reconcile(); res.RequeueAfter != requeueMissing {
					t.Fatalf("requeue = %v, want the retry", res.RequeueAfter)
				}
				ws := &waasv1alpha2.Workspace{}
				if err := f.c.Get(context.Background(), client.ObjectKeyFromObject(f.ws), ws); err != nil {
					t.Fatal(err)
				}
				if cond := findCondition(ws, waasv1alpha2.ConditionWorkloadUpdateRejected); cond == nil || cond.Reason != tc.reason {
					t.Fatalf("cond = %+v, want %s", cond, tc.reason)
				}
				if next := ws.Status.NextTransition; next == nil || !next.Up || !next.Time.Time.Equal(paris(t, "2026-07-07 08:00")) {
					t.Fatalf("next transition = %+v, want tomorrow's start", next)
				}
			})
		}
	}
}
