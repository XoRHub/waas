package controller

// Lifecycle-schedule tests: they prove the uptime/downtime crons actually
// scale the workload (spec.replicas 0/1), not just compute a phase. The
// reconciler clock is injected so every case runs at a chosen instant:
// plain windows, a missed tick (controller down when the edge fired),
// manual pause/resume against the schedule (conflict rule B), timezones.

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/kubevirt"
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

// Once started, a workspace is never stopped by policy, paused or not,
// whatever its phase says: crash-looping (Failed) it still holds its
// desktop.
func TestStartedWorkspaceIsNeverStoppedByPolicy(t *testing.T) {
	for _, mode := range []string{"quota", "image", "quota/unpaused", "image/unpaused"} {
		t.Run(mode, func(t *testing.T) {
			ctx := context.Background()
			ws := workspace()
			ws.Spec.Paused = !strings.HasSuffix(mode, "/unpaused")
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

			if strings.HasPrefix(mode, "quota") {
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

// A workspace its schedule stopped starts again, at the next uptime edge or
// by a manual resume, under the rules of the moment, as a paused one does.
// Refused, it stays Stopped with the reason, announced once, and starts
// once the rule allows it again.
func TestStartOfStoppedWorkspaceIsAdmitted(t *testing.T) {
	ctx := context.Background()
	for _, rule := range []string{"image disabled", "catalog entry removed", "template groups changed", "quota lowered"} {
		for _, manual := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/manual=%v", rule, manual), func(t *testing.T) {
				ws, other := workspace(), workspace()
				other.Name = "other"
				tpl, img, pol := scheduledTemplate(), catalogEntry(true), openPolicy(nil)
				r, c := newFixture(t, tpl, ws, other, img, pol)
				rec := record.NewFakeRecorder(16)
				r.Recorder = rec
				must := func(err error) {
					t.Helper()
					if err != nil {
						t.Fatal(err)
					}
				}
				// The rule changes while the workspace is stopped; the
				// returned function sets it back.
				change := map[string]func() func(){
					"image disabled": func() func() {
						img.Spec.Enabled = false
						must(c.Update(ctx, img))
						return func() { img.Spec.Enabled = true; must(c.Update(ctx, img)) }
					},
					"catalog entry removed": func() func() {
						must(c.Delete(ctx, img))
						return func() { must(c.Create(ctx, catalogEntry(true))) }
					},
					"template groups changed": func() func() {
						tpl.Spec.AllowedGroups = []string{"ops"}
						must(c.Update(ctx, tpl))
						return func() { tpl.Spec.AllowedGroups = nil; must(c.Update(ctx, tpl)) }
					},
					"quota lowered": func() func() {
						one := int32(1)
						pol.Spec.Limits.MaxRunningWorkspaces = &one
						must(c.Update(ctx, pol))
						return func() { pol.Spec.Limits.MaxRunningWorkspaces = nil; must(c.Update(ctx, pol)) }
					},
				}[rule]

				reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
				reconcileAt(t, r, ws, paris(t, "2026-07-06 23:00"))
				if got := phaseOf(t, c); got != waasv1alpha2.PhaseStopped {
					t.Fatalf("expected Stopped in the downtime window, got %s", got)
				}
				restore := change()

				// The next uptime edge, or a resume during the downtime.
				at := paris(t, "2026-07-07 08:30")
				if manual {
					at = paris(t, "2026-07-06 23:30")
					ws = setManualState(t, c, false, paris(t, "2026-07-06 23:10"))
				}
				drainEvents(rec)
				res := reconcileAt(t, r, ws, at)
				if got := replicasOf(t, c); got != 0 {
					t.Fatalf("refused start: expected 0 replicas, got %d", got)
				}
				if res.RequeueAfter != requeueMissing {
					t.Fatalf("a refused start is retried on the slow loop, got %+v", res)
				}
				got := &waasv1alpha2.Workspace{}
				must(c.Get(ctx, client.ObjectKeyFromObject(ws), got))
				cond := findCondition(got, waasv1alpha2.ConditionReady)
				if got.Status.Phase != waasv1alpha2.PhaseStopped || cond == nil || cond.Reason == "ScheduledDowntime" ||
					!strings.Contains(cond.Message, "stays stopped") {
					t.Fatalf("expected Stopped with the denial, got %s %+v", got.Status.Phase, cond)
				}
				// The retries do not repeat the event.
				reconcileAt(t, r, ws, at)
				if n := strings.Count(drainEvents(rec), cond.Reason); n != 1 {
					t.Fatalf("expected one %s event per refusal, got %d", cond.Reason, n)
				}

				restore()
				reconcileAt(t, r, ws, at.Add(time.Minute))
				if got := replicasOf(t, c); got != 1 {
					t.Fatalf("rule allows it again: expected 1 replica, got %d", got)
				}
			})
		}
	}
}

// startedOf reports whether the compute the template asks for is started:
// the VM runs, the Deployment or StatefulSet is not scaled to 0.
func startedOf(t *testing.T, c client.Client, tpl *waasv1alpha2.WorkspaceTemplate) bool {
	t.Helper()
	key := types.NamespacedName{Namespace: "default", Name: "ws-marc"}
	if tpl.Spec.OS == waasv1alpha2.OSWindows {
		vm := &unstructured.Unstructured{}
		vm.SetGroupVersionKind(kubevirt.VirtualMachineGVK)
		if err := c.Get(context.Background(), key, vm); err != nil {
			t.Fatalf("fetching virtualmachine: %v", err)
		}
		running, _, _ := unstructured.NestedBool(vm.Object, "spec", "running")
		return running
	}
	obj := workloadKinds[tpl.Spec.WorkloadKindOrDefault()]()
	if err := c.Get(context.Background(), key, obj); err != nil {
		t.Fatalf("fetching workload: %v", err)
	}
	replicas, _ := workloadParts(obj)
	return *replicas > 0
}

// The check at the start of a stopped workspace holds whatever carries
// the desktop.
func TestRefusedStartOfStoppedWorkspaceByKind(t *testing.T) {
	ctx := context.Background()
	for name, shape := range map[string]func(*waasv1alpha2.WorkspaceTemplate){
		"StatefulSet": func(tpl *waasv1alpha2.WorkspaceTemplate) {
			tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{Kind: waasv1alpha2.WorkloadStatefulSet}
		},
		"VirtualMachine": func(tpl *waasv1alpha2.WorkspaceTemplate) { tpl.Spec.OS = waasv1alpha2.OSWindows },
	} {
		t.Run(name, func(t *testing.T) {
			ws, tpl, img := workspace(), scheduledTemplate(), catalogEntry(true)
			shape(tpl)
			r, c := newFixture(t, tpl, ws, img, openPolicy(nil))
			r.KubeVirtAvailable = true
			enable := func(enabled bool) {
				t.Helper()
				img.Spec.Enabled = enabled
				if err := c.Update(ctx, img); err != nil {
					t.Fatal(err)
				}
			}

			reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
			if !startedOf(t, c, tpl) {
				t.Fatal("expected a started desktop in the uptime window")
			}
			reconcileAt(t, r, ws, paris(t, "2026-07-06 23:00"))
			enable(false)

			res := reconcileAt(t, r, ws, paris(t, "2026-07-07 08:30"))
			if startedOf(t, c, tpl) {
				t.Fatal("refused start: the desktop must stay down")
			}
			if got := phaseOf(t, c); got != waasv1alpha2.PhaseStopped || res.RequeueAfter != requeueMissing {
				t.Fatalf("expected Stopped and a retry on the slow loop, got %s %+v", got, res)
			}

			enable(true)
			reconcileAt(t, r, ws, paris(t, "2026-07-07 08:31"))
			if !startedOf(t, c, tpl) {
				t.Fatal("rule allows it again: the desktop must start")
			}
		})
	}
}

// A template that changed its workload kind keeps the object of the
// previous kind: whether the workspace is started is read on the current
// one, whatever state the previous one was left in.
func TestStartedIsReadOnTheCurrentWorkloadKind(t *testing.T) {
	ctx := context.Background()
	for _, previousUp := range []bool{false, true} {
		t.Run(fmt.Sprintf("previous kind up=%v", previousUp), func(t *testing.T) {
			ws, tpl, img := workspace(), scheduledTemplate(), catalogEntry(true)
			r, c := newFixture(t, tpl, ws, img, openPolicy(nil))
			toStatefulSet := func() {
				t.Helper()
				tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{Kind: waasv1alpha2.WorkloadStatefulSet}
				if err := c.Update(ctx, tpl); err != nil {
					t.Fatal(err)
				}
			}
			disableImage := func() {
				t.Helper()
				img.Spec.Enabled = false
				if err := c.Update(ctx, img); err != nil {
					t.Fatal(err)
				}
			}

			reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
			if previousUp {
				// The Deployment stays up, the StatefulSet stops at night.
				toStatefulSet()
				reconcileAt(t, r, ws, paris(t, "2026-07-06 10:01"))
				reconcileAt(t, r, ws, paris(t, "2026-07-06 23:00"))
				disableImage()
				reconcileAt(t, r, ws, paris(t, "2026-07-07 08:30"))
				if startedOf(t, c, tpl) {
					t.Fatal("the start of a stopped workload must be checked")
				}
				return
			}
			// The Deployment stays at 0, the StatefulSet runs.
			reconcileAt(t, r, ws, paris(t, "2026-07-06 23:00"))
			toStatefulSet()
			reconcileAt(t, r, ws, paris(t, "2026-07-07 08:30"))
			if !startedOf(t, c, tpl) {
				t.Fatal("expected the StatefulSet started at the uptime edge")
			}
			disableImage()
			reconcileAt(t, r, ws, paris(t, "2026-07-07 08:31"))
			if !startedOf(t, c, tpl) {
				t.Fatal("a started workload was stopped by governance")
			}
		})
	}
}

// The placement of a stopped workspace was judged at its admission and
// cannot change: a namespace pattern changed since does not hold its
// start back. New compute is still judged in full.
func TestStartOfStoppedWorkspaceDoesNotJudgePlacementAgain(t *testing.T) {
	ctx := context.Background()
	ws := placedWorkspace()
	r, c := newFixture(t, scheduledTemplate(), ws, catalogEntry(true), openPolicy(nil))
	reconcileAt(t, r, ws, paris(t, "2026-07-06 10:00"))
	reconcileAt(t, r, ws, paris(t, "2026-07-06 23:00"))
	if got := phaseOf(t, c); got != waasv1alpha2.PhaseStopped {
		t.Fatalf("expected Stopped in the downtime window, got %s", got)
	}

	r.DefaultNamespacePattern = "waas-{os}-pool"
	reconcileAt(t, r, ws, paris(t, "2026-07-07 08:30"))
	dep := &appsv1.Deployment{}
	if err := c.Get(ctx, computeKey(ws), dep); err != nil {
		t.Fatal(err)
	}
	if dep.Spec.Replicas == nil || *dep.Spec.Replicas != 1 {
		t.Fatal("a changed namespace pattern held back the start of a stopped workspace")
	}

	created := placedWorkspace()
	created.Name, created.Spec.WorkloadName = "created", "created"
	if err := c.Create(ctx, created); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, created)
	if phase, cond := readyCondition(t, c, created); phase != waasv1alpha2.PhaseFailed || cond.Reason != "OverrideNotAllowed" {
		t.Fatalf("a first compute is judged on its placement, got %s %+v", phase, cond)
	}
}

// Two stopped workspaces over a running quota lowered since: neither
// starts, each holds its slot, until one is paused.
func TestStoppedWorkspacesOverALoweredQuotaStartOnceOneIsPaused(t *testing.T) {
	ctx := context.Background()
	ws, other := workspace(), workspace()
	other.Name = "other"
	pol := openPolicy(nil)
	r, c := newFixture(t, scheduledTemplate(), ws, other, catalogEntry(true), pol)
	both := func(at time.Time) {
		t.Helper()
		reconcileAt(t, r, ws, at)
		reconcileAt(t, r, other, at)
	}
	both(paris(t, "2026-07-06 10:00"))
	both(paris(t, "2026-07-06 23:00"))
	one := int32(1)
	pol.Spec.Limits.MaxRunningWorkspaces = &one
	if err := c.Update(ctx, pol); err != nil {
		t.Fatal(err)
	}

	at := paris(t, "2026-07-07 08:30")
	both(at)
	if err := c.Get(ctx, client.ObjectKeyFromObject(other), other); err != nil {
		t.Fatal(err)
	}
	if got := replicasOf(t, c); got != 0 || other.Status.Phase != waasv1alpha2.PhaseStopped {
		t.Fatalf("over the quota: expected both stopped, got %d replicas and %s", got, other.Status.Phase)
	}

	other.Spec.Paused = true
	other.Annotations = map[string]string{waasv1alpha2.AnnotationManualStateAt: at.UTC().Format(time.RFC3339)}
	if err := c.Update(ctx, other); err != nil {
		t.Fatal(err)
	}
	both(at.Add(time.Minute))
	// The pause is reported by the first pass, the slot is free at the next.
	reconcileAt(t, r, ws, at.Add(time.Minute))
	if got := replicasOf(t, c); got != 1 {
		t.Fatalf("one paused: expected the other started, got %d replicas", got)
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
