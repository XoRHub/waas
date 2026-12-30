package schedule

import (
	"testing"
	"time"

	"github.com/robfig/cron/v3"
)

func mustTime(t *testing.T, s string) time.Time {
	t.Helper()
	ts, err := time.Parse(time.RFC3339, s)
	if err != nil {
		t.Fatalf("parsing time %q: %v", s, err)
	}
	return ts
}

// Business-hours schedule: up at 08:00, down at 20:00, Europe/Paris.
func businessHours() Spec {
	return Spec{
		Timezone: "Europe/Paris",
		Uptime:   []string{"0 8 * * *"},
		Downtime: []string{"0 20 * * *"},
	}
}

func TestValidate(t *testing.T) {
	if err := (Spec{}).Validate(); err != nil {
		t.Fatalf("empty schedule must be valid: %v", err)
	}
	if err := businessHours().Validate(); err != nil {
		t.Fatalf("valid schedule rejected: %v", err)
	}
	if err := (Spec{Uptime: []string{"0 8 * * *"}}).Validate(); err == nil {
		t.Fatal("crons without timezone must be rejected")
	}
	if err := (Spec{Timezone: "Europe/Paris", Uptime: []string{"nope"}}).Validate(); err == nil {
		t.Fatal("invalid cron must be rejected")
	}
	if err := (Spec{Timezone: "Mars/Olympus", Uptime: []string{"0 8 * * *"}}).Validate(); err == nil {
		t.Fatal("invalid timezone must be rejected")
	}
}

func TestScheduledDown(t *testing.T) {
	s := businessHours()
	// 10:00 Paris -> within uptime window -> up.
	down, ok := s.ScheduledDown(mustTime(t, "2026-07-06T10:00:00+02:00"))
	if !ok || down {
		t.Fatalf("10:00 must be scheduled up, got down=%v ok=%v", down, ok)
	}
	// 22:00 Paris -> after downtime edge -> down.
	down, ok = s.ScheduledDown(mustTime(t, "2026-07-06T22:00:00+02:00"))
	if !ok || !down {
		t.Fatalf("22:00 must be scheduled down, got down=%v ok=%v", down, ok)
	}
	// 06:00 Paris -> after last night's downtime, before morning uptime -> down.
	down, ok = s.ScheduledDown(mustTime(t, "2026-07-06T06:00:00+02:00"))
	if !ok || !down {
		t.Fatalf("06:00 must be scheduled down, got down=%v ok=%v", down, ok)
	}
}

func TestNextEdge(t *testing.T) {
	s := businessHours()
	// From 10:00 the next edge is the 20:00 downtime.
	e, ok := s.NextEdge(mustTime(t, "2026-07-06T10:00:00+02:00"))
	if !ok || e.Up || e.Time.In(time.UTC).Hour() != 18 { // 20:00 Paris == 18:00 UTC
		t.Fatalf("next edge from 10:00 must be the 20:00 downtime, got %+v", e)
	}
	// From 22:00 the next edge is tomorrow's 08:00 uptime.
	e, ok = s.NextEdge(mustTime(t, "2026-07-06T22:00:00+02:00"))
	if !ok || !e.Up {
		t.Fatalf("next edge from 22:00 must be an uptime edge, got %+v", e)
	}
}

// Rule B: a manual action wins until the next OPPOSITE scheduled edge.
func TestResolveConflictRuleB(t *testing.T) {
	s := businessHours()

	// Manual resume at 22:00 (during scheduled downtime): stays up until
	// the next downtime edge (tomorrow 20:00), not just the next tick.
	manualAt := mustTime(t, "2026-07-06T22:00:00+02:00")
	d := s.Resolve(mustTime(t, "2026-07-06T23:00:00+02:00"), false, &manualAt)
	if d.Down || !d.Manual {
		t.Fatalf("manual resume must keep it up (manual), got %+v", d)
	}
	// Next morning 09:00 (a scheduled uptime edge passed, but that AGREES
	// with the manual up — the opposite downtime edge has not passed yet).
	d = s.Resolve(mustTime(t, "2026-07-07T09:00:00+02:00"), false, &manualAt)
	if d.Down {
		t.Fatalf("still up the morning after a manual resume, got %+v", d)
	}
	// After tomorrow's 20:00 downtime edge, the schedule regains control.
	d = s.Resolve(mustTime(t, "2026-07-07T21:00:00+02:00"), false, &manualAt)
	if !d.Down || d.Manual {
		t.Fatalf("schedule must reclaim control after the opposite edge, got %+v", d)
	}

	// Manual pause at 10:00 (during uptime): stays down until the next
	// uptime edge (tomorrow 08:00).
	pauseAt := mustTime(t, "2026-07-06T10:00:00+02:00")
	d = s.Resolve(mustTime(t, "2026-07-06T12:00:00+02:00"), true, &pauseAt)
	if !d.Down || !d.Manual {
		t.Fatalf("manual pause must hold it down (manual), got %+v", d)
	}
	// After tomorrow's 08:00 uptime edge, schedule reclaims -> up.
	d = s.Resolve(mustTime(t, "2026-07-07T09:00:00+02:00"), true, &pauseAt)
	if d.Down {
		t.Fatalf("schedule must reclaim and start it after the up edge, got %+v", d)
	}
}

func TestResolveNoSchedule(t *testing.T) {
	// No schedule: purely manual.
	var s Spec
	d := s.Resolve(time.Now(), true, nil)
	if !d.Down || !d.Manual || d.NextEdge != nil {
		t.Fatalf("no schedule must be manual-only, got %+v", d)
	}
	d = s.Resolve(time.Now(), false, nil)
	if d.Down {
		t.Fatalf("no schedule, not paused -> up, got %+v", d)
	}
}

func TestLastUp(t *testing.T) {
	got, ok := businessHours().LastUp(mustTime(t, "2026-07-06T23:00:00+02:00"))
	if want := mustTime(t, "2026-07-06T08:00:00+02:00"); !ok || !got.Equal(want) {
		t.Fatalf("LastUp = %v %v, want %v", got, ok, want)
	}
	if _, ok := (Spec{}).LastUp(time.Now()); ok {
		t.Fatal("no schedule, no uptime edge")
	}
}

// Several crons of one kind: the latest edge wins, not the last listed.
func TestLastEdgeAcrossSeveralCrons(t *testing.T) {
	s := Spec{Timezone: "UTC", Uptime: []string{"0 8 * * 1-5", "0 10 * * 6"}, Downtime: []string{"0 19 * * *"}}
	now := mustTime(t, "2026-07-08T12:00:00Z") // Wednesday
	if up, _ := s.LastUp(now); !up.Equal(mustTime(t, "2026-07-08T08:00:00Z")) {
		t.Fatalf("LastUp = %v, want this morning", up)
	}
	if down, _ := s.ScheduledDown(now); down {
		t.Fatal("up since 08:00, must not be down at noon")
	}
}

// A schedule with one kind of cron only: that kind alone decides.
func TestScheduledDownWithOneKindOfCron(t *testing.T) {
	now := mustTime(t, "2026-07-08T12:00:00Z")
	for _, tc := range []struct {
		name string
		spec Spec
		down bool
	}{
		{"start only", Spec{Timezone: "UTC", Uptime: []string{"0 8 * * *"}}, false},
		{"stop only", Spec{Timezone: "UTC", Downtime: []string{"0 8 * * *"}}, true},
	} {
		if down, ok := tc.spec.ScheduledDown(now); !ok || down != tc.down {
			t.Errorf("%s: ScheduledDown = %v %v, want %v true", tc.name, down, ok, tc.down)
		}
		if edge, ok := tc.spec.NextEdge(now); !ok || !edge.Time.Equal(mustTime(t, "2026-07-09T08:00:00Z")) {
			t.Errorf("%s: NextEdge = %+v %v, want tomorrow 08:00", tc.name, edge, ok)
		}
	}
}

// Only the edges that change the state are announced: the others pass
// without an effect.
func TestNextTransition(t *testing.T) {
	const day, evening = "2026-07-06T10:00:00Z", "2026-07-06T21:00:00Z" // Monday
	// Two stops a night: at 21:00 the next edge is a stop.
	twoStops := Spec{Timezone: "UTC", Uptime: []string{"0 8 * * *"}, Downtime: []string{"0 20 * * *", "0 22 * * *"}}
	// A start and a stop at the same minute on weekdays: the start wins.
	tied := Spec{Timezone: "UTC", Uptime: []string{"0 8 * * 1-5"}, Downtime: []string{"0 8 * * *"}}
	for _, tc := range []struct {
		name     string
		spec     Spec
		now      string
		down     bool
		manualAt string
		want     string // empty: none
	}{
		{"stopped skips the next stop", twoStops, evening, true, "", "2026-07-07T08:00:00Z"},
		{"running skips the next start", twoStops, "2026-07-07T07:00:00Z", false, "2026-07-06T23:00:00Z", "2026-07-07T20:00:00Z"},
		{"paused by hand in the day", twoStops, day, true, "2026-07-06T09:00:00Z", "2026-07-07T08:00:00Z"},
		{"pause stamped ahead holds past the first start", twoStops, day, true, "2026-07-07T09:00:00Z", "2026-07-08T08:00:00Z"},
		{"stop tied with a start", tied, day, false, "", "2026-07-11T08:00:00Z"},
		{"stop always tied", Spec{Timezone: "UTC", Uptime: []string{"0 8 * * *"}, Downtime: []string{"0 8 * * *"}}, day, false, "", ""},
		{"start only, down", Spec{Timezone: "UTC", Uptime: []string{"0 8 * * *"}}, day, true, "", "2026-07-07T08:00:00Z"},
		{"start only, up", Spec{Timezone: "UTC", Uptime: []string{"0 8 * * *"}}, day, false, "", ""},
		{"stop only, down", Spec{Timezone: "UTC", Downtime: []string{"0 20 * * *"}}, evening, true, "", ""},
		{"stop only, up", Spec{Timezone: "UTC", Downtime: []string{"0 20 * * *"}}, day, false, "", "2026-07-06T20:00:00Z"},
		{"no schedule", Spec{}, day, true, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var manualAt *time.Time
			if tc.manualAt != "" {
				at := mustTime(t, tc.manualAt)
				manualAt = &at
			}
			got, ok := tc.spec.NextTransition(mustTime(t, tc.now), tc.down, manualAt)
			if tc.want == "" {
				if ok {
					t.Fatalf("got %+v, want none", got)
				}
				return
			}
			if !ok || got.Up != tc.down || !got.Time.Equal(mustTime(t, tc.want)) {
				t.Fatalf("got %+v %v, want %s", got, ok, tc.want)
			}
		})
	}
}

// A monthly edge still decides at the end of a 31-day month.
func TestMonthlyScheduleIsSeen(t *testing.T) {
	now := mustTime(t, "2026-07-31T23:00:00Z")
	stop := Spec{Timezone: "UTC", Downtime: []string{"0 20 1 * *"}}
	if d := stop.Resolve(now, false, nil); !d.Down {
		t.Errorf("stopped on the 1st, must still be down on the 31st, got %+v", d)
	}
	start := Spec{Timezone: "UTC", Uptime: []string{"0 8 1 * *"}}
	if d := start.Resolve(now, true, nil); d.Down {
		t.Errorf("started on the 1st, must still be up on the 31st, got %+v", d)
	}
}

// A cron of the 31st skips the short months: its edge decides until the
// next one, up to 61 days and the hour of a clock change later.
func TestMonthEndScheduleSurvivesShortMonths(t *testing.T) {
	s := Spec{Timezone: "Europe/Paris", Downtime: []string{"0 20 31 * *"}}
	for _, now := range []string{
		"2026-03-10T12:00:00+01:00", // January's, across February
		"2026-03-31T19:59:00+02:00",
		"2026-10-31T19:59:00+01:00", // August's
	} {
		if d := s.Resolve(mustTime(t, now), false, nil); !d.Down {
			t.Errorf("%s: stopped on the last 31st, must still be down, got %+v", now, d)
		}
	}
}

// The growing windows give what one scan of the whole horizon gives.
func TestLastOfMatchesAPlainScan(t *testing.T) {
	plain := func(scheds []cron.Schedule, at time.Time) (last time.Time, found bool) {
		for _, sc := range scheds {
			for n := sc.Next(at.Add(-scanHorizon)); !n.IsZero() && !n.After(at); n = sc.Next(n) {
				if !found || n.After(last) {
					last, found = n, true
				}
			}
		}
		return last, found
	}
	for _, exprs := range [][]string{
		{"0 */6 * * *"},
		{"30 2 * * *"}, // skipped, then repeated, by the clock changes
		{"0 8 * * 1-5"},
		{"0 20 31 * *"},
		{"0 0 30 2 *"}, // never
		// Only one falls in the first windows, whatever the order.
		{"0 20 31 * *", "0 */6 * * *"},
		{"0 */6 * * *", "0 20 31 * *"},
		{"0 0 30 2 *", "0 9 1 * *", "0 8 * * 1"},
	} {
		scheds := parseAll(exprs)
		if len(scheds) != len(exprs) {
			t.Fatalf("invalid cron in %v", exprs)
		}
		for _, tz := range []string{"UTC", "Europe/Paris", "America/New_York"} {
			loc, err := time.LoadLocation(tz)
			if err != nil {
				t.Fatal(err)
			}
			for _, day := range []string{"2026-03-08", "2026-03-29", "2026-10-25", "2026-11-01", "2026-12-31"} {
				from := mustTime(t, day+"T00:00:00Z")
				for at := from; at.Before(from.Add(24 * time.Hour)); at = at.Add(97 * time.Minute) {
					got, ok := lastOf(scheds, at.In(loc))
					want, wantOK := plain(scheds, at.In(loc))
					if ok != wantOK || !got.Equal(want) {
						t.Fatalf("%v at %s: got %v %v, want %v %v", exprs, at.In(loc), got, ok, want, wantOK)
					}
				}
			}
		}
	}
}

func BenchmarkResolveEveryMinute(b *testing.B) {
	s := Spec{Timezone: "Europe/Paris", Uptime: []string{"* * * * *"}, Downtime: []string{"* * * * *"}}
	for b.Loop() {
		s.Resolve(time.Now(), false, nil)
	}
}
