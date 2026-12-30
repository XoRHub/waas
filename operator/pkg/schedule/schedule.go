// Package schedule evaluates a workspace's uptime/downtime cron schedule.
// It is shared by the operator (which enforces the resulting up/down
// state) and the api-server (which displays the next transition), so both
// agree by construction.
//
// A schedule is two sets of standard 5-field cron expressions in an
// explicit IANA timezone: uptime crons fire "start" edges, downtime crons
// fire "stop" edges. The workspace's scheduled state at any instant is
// decided by the most recent edge.
package schedule

import (
	"fmt"
	"time"

	"github.com/robfig/cron/v3"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// Spec is a template's (or workspace's) schedule. Empty = no schedule.
type Spec struct {
	Timezone string
	Uptime   []string
	Downtime []string
}

// Edge is one scheduled transition.
type Edge struct {
	Time time.Time
	Up   bool // true = uptime/start edge, false = downtime/stop edge
}

// Decision is the resolved lifecycle intent at a given instant.
type Decision struct {
	// Down: should the workspace be scaled to 0?
	Down bool
	// Manual: is the current state driven by a still-winning manual
	// action (vs the schedule)? Drives Paused (manual) vs Stopped
	// (scheduled) in the operator.
	Manual bool
	// NextEdge is the next edge of either kind, if any: when to resolve
	// again. It may change nothing; NextTransition is the one to show.
	NextEdge *Edge
}

// Of resolves the workspace's schedule: its override when present (the
// webhook vets the "schedule" override right), else the template's. tpl
// is nil for a vanished template.
func Of(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) Spec {
	var src *waasv1alpha2.WorkspaceSchedule
	if tpl != nil {
		src = tpl.Spec.Schedule
	}
	if ws.Spec.Overrides != nil && ws.Spec.Overrides.Schedule != nil {
		src = ws.Spec.Overrides.Schedule
	}
	return FromAPI(src)
}

// FromAPI converts the CRD's schedule; nil is no schedule.
func FromAPI(src *waasv1alpha2.WorkspaceSchedule) Spec {
	if src == nil {
		return Spec{}
	}
	return Spec{Timezone: src.Timezone, Uptime: src.Uptime, Downtime: src.Downtime}
}

func (s Spec) IsZero() bool { return len(s.Uptime) == 0 && len(s.Downtime) == 0 }

// standardParser accepts the classic 5 fields (minute hour dom month dow).
var standardParser = cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)

// scanHorizon bounds the backward scan for the last edge; 62 days covers
// monthly schedules, those of the 29th to the 31st included: they skip the
// shorter months. The portal's preview scans as far (SCAN_DAYS).
const scanHorizon = 62 * 24 * time.Hour

// Validate checks the timezone and every cron expression. A schedule with
// crons but no timezone is rejected (the controller must never fall back
// to its own TZ).
func (s Spec) Validate() error {
	if s.IsZero() {
		return nil
	}
	if _, err := s.location(); err != nil {
		return err
	}
	for _, expr := range append(append([]string{}, s.Uptime...), s.Downtime...) {
		if _, err := standardParser.Parse(expr); err != nil {
			return fmt.Errorf("invalid cron %q: %w", expr, err)
		}
	}
	return nil
}

func (s Spec) location() (*time.Location, error) {
	if s.Timezone == "" {
		return nil, fmt.Errorf("schedule.timezone is required when uptime/downtime crons are set")
	}
	loc, err := time.LoadLocation(s.Timezone)
	if err != nil {
		return nil, fmt.Errorf("invalid timezone %q: %w", s.Timezone, err)
	}
	return loc, nil
}

func parseAll(exprs []string) []cron.Schedule {
	out := make([]cron.Schedule, 0, len(exprs))
	for _, e := range exprs {
		if sc, err := standardParser.Parse(e); err == nil {
			out = append(out, sc)
		}
	}
	return out
}

// nextOf returns the earliest activation strictly after t across scheds.
func nextOf(scheds []cron.Schedule, t time.Time) (time.Time, bool) {
	var best time.Time
	found := false
	for _, sc := range scheds {
		n := sc.Next(t)
		if n.IsZero() {
			continue
		}
		if !found || n.Before(best) {
			best, found = n, true
		}
	}
	return best, found
}

// lastOf returns the latest activation at-or-before t across scheds,
// within scanHorizon. robfig cron exposes no Prev, so we scan forward,
// from further and further back: a dense cron is found in the first
// window, without iterating over the whole horizon.
func lastOf(scheds []cron.Schedule, t time.Time) (time.Time, bool) {
	var last time.Time
	found := false
	for _, sc := range scheds {
		for back := time.Hour; ; back *= 2 {
			start := t.Add(-min(back, scanHorizon))
			cur := start
			for n := sc.Next(cur); !n.IsZero() && !n.After(t); n = sc.Next(cur) {
				cur = n
			}
			if cur.After(start) && (!found || cur.After(last)) {
				last, found = cur, true
			}
			if cur.After(start) || back >= scanHorizon {
				break
			}
		}
	}
	return last, found
}

// ScheduledDown reports whether the schedule wants the workspace DOWN at
// t: the most recent edge decides. ok=false when the schedule is empty or
// no edge falls within the scan window (no opinion → not down).
func (s Spec) ScheduledDown(t time.Time) (down bool, ok bool) {
	if s.IsZero() {
		return false, false
	}
	loc, err := s.location()
	if err != nil {
		return false, false
	}
	lastUp, okUp := s.LastUp(t)
	lastDn, okDn := lastOf(parseAll(s.Downtime), t.In(loc))
	switch {
	case !okUp && !okDn:
		return false, false
	case okUp && !okDn:
		return false, true
	case !okUp && okDn:
		return true, true
	default:
		return lastDn.After(lastUp), true
	}
}

// LastUp returns the most recent uptime edge at or before t, within
// scanHorizon.
func (s Spec) LastUp(t time.Time) (time.Time, bool) {
	loc, err := s.location()
	if err != nil {
		return time.Time{}, false
	}
	return lastOf(parseAll(s.Uptime), t.In(loc))
}

// NextEdge returns the next transition strictly after t.
func (s Spec) NextEdge(t time.Time) (Edge, bool) {
	if s.IsZero() {
		return Edge{}, false
	}
	loc, err := s.location()
	if err != nil {
		return Edge{}, false
	}
	tt := t.In(loc)
	nUp, okUp := nextOf(parseAll(s.Uptime), tt)
	nDn, okDn := nextOf(parseAll(s.Downtime), tt)
	switch {
	case !okUp && !okDn:
		return Edge{}, false
	case okUp && (!okDn || !nDn.Before(nUp)):
		return Edge{Time: nUp, Up: true}, true
	default:
		return Edge{Time: nDn, Up: false}, true
	}
}

// nextEdgeOfKind returns the next edge after t whose Up matches wantUp.
func (s Spec) nextEdgeOfKind(t time.Time, wantUp bool) (time.Time, bool) {
	loc, err := s.location()
	if err != nil {
		return time.Time{}, false
	}
	exprs := s.Downtime
	if wantUp {
		exprs = s.Uptime
	}
	return nextOf(parseAll(exprs), t.In(loc))
}

// NextTransition returns the next edge that changes the state of a
// workspace that is down (or up) at now. manualAt is Resolve's.
func (s Spec) NextTransition(now time.Time, down bool, manualAt *time.Time) (Edge, bool) {
	// A manual action stamped ahead (clock skew) holds until an edge after
	// its stamp.
	if manualAt != nil && manualAt.After(now) {
		now = *manualAt
	}
	// A stop at the same minute as a start has no effect, and they may
	// coincide forever.
	// shortcut: after 100 such stops in a row none is announced, even if a
	// later one is free. Scan by time instead if a real schedule gets there.
	for range 100 {
		at, ok := s.nextEdgeOfKind(now, down)
		if !ok {
			break
		}
		if downAt, _ := s.ScheduledDown(at); downAt != down {
			return Edge{Time: at, Up: down}, true
		}
		now = at
	}
	return Edge{}, false
}

// Resolve applies conflict rule B: a manual action wins until the next
// scheduled edge OPPOSITE to it, after which the schedule regains control.
// So a pause holds until the next planned start, whoever made it (user,
// creation paused, idle suspension), as long as it was stamped.
//
//	manualPaused: the current pause flag (spec.paused).
//	manualAt:     when it was last toggled (nil = unknown, as after a
//	              kubectl edit: follow the schedule).
//
// The operator never mutates spec.paused: a stale manualPaused simply
// stops winning once its opposite edge passes. That is why the quota
// reads Workspace.HoldsCompute and never spec.paused alone.
func (s Spec) Resolve(now time.Time, manualPaused bool, manualAt *time.Time) Decision {
	var nextP *Edge
	if next, ok := s.NextEdge(now); ok {
		nextP = &next
	}

	schedDown, hasSched := s.ScheduledDown(now)
	if !hasSched {
		return Decision{Down: manualPaused, Manual: manualPaused, NextEdge: nextP}
	}
	if manualAt != nil {
		// Opposite edge kind: a manual pause (down) waits for an up edge,
		// a manual resume (up) waits for a down edge — wantUp == manualPaused.
		if opp, ok := s.nextEdgeOfKind(*manualAt, manualPaused); ok && now.Before(opp) {
			return Decision{Down: manualPaused, Manual: true, NextEdge: nextP}
		}
	}
	return Decision{Down: schedDown, Manual: false, NextEdge: nextP}
}
