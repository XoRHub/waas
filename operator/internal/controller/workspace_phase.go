package controller

// Phase: this file owns WHAT a reconcile reports once the workload is
// applied: the phase, the events of its transitions, the connection
// state and the requeue, for a workspace that is down (reportDown) or up
// (reportUp). workspace_status.go owns how the status gets written.

import (
	"context"
	"fmt"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	ctrl "sigs.k8s.io/controller-runtime"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// reconcileOutcome is what one reconcile resolved and applied, as its
// report needs it.
type reconcileOutcome struct {
	tpl *waasv1alpha2.WorkspaceTemplate
	// pvcName is the home volume the status names: also one whose
	// deletion waits (homeToDelete), so the deletion dialog still offers
	// to keep it.
	pvcName      string
	homeToDelete string
	power        powerState
	workload     workloadOutcome
	// next is the transition the status announces, nil without one.
	next *waasv1alpha2.ScheduledTransition
	// ignoredSettings is workspaceProtocols'.
	ignoredSettings []string
	// lifetimeRequeue is the delay to the max lifetime's expiry, 0
	// without one.
	lifetimeRequeue time.Duration
}

// reportDown reports a workspace scaled to 0: Paused by its user (or held
// paused by a refused scheduled start), Stopped by its schedule (or held
// stopped by a refused start). The status names no endpoint.
func (r *WorkspaceReconciler) reportDown(ctx context.Context, ws *waasv1alpha2.Workspace, o reconcileOutcome) (ctrl.Result, error) {
	power := o.power
	phase := waasv1alpha2.PhaseStopped
	condReason, condMsg := "ScheduledDowntime", "workspace is in a scheduled downtime window (scaled to 0); resumes at the next uptime edge"
	// A resume of a stopped workspace is manual too: only a pause reads
	// Paused.
	if ws.Spec.Paused && (power.manual || power.held != nil) {
		phase = waasv1alpha2.PhasePaused
		condReason, condMsg = "Paused", "workspace is paused (scaled to 0); workload object and home volume retained"
		if !o.tpl.Spec.HomeEnabled() {
			condMsg = "workspace is paused (scaled to 0); workload object retained, no persistent home"
		}
	}
	if power.held != nil {
		condReason, condMsg = string(power.held.Reason), "scheduled start refused, the workspace stays paused: "+power.held.Message
		if !ws.Spec.Paused {
			condMsg = "start refused, the workspace stays stopped: " + power.held.Message
		}
		power.requeue = earliestRequeue(power.requeue, requeueMissing)
		// Once per refusal, not per retry.
		if ready := meta.FindStatusCondition(ws.Status.Conditions, waasv1alpha2.ConditionReady); ready == nil || ready.Reason != condReason {
			r.recordEvent(ws, corev1.EventTypeWarning, condReason, condMsg)
		}
	} else if ws.Status.Phase != phase {
		// Lifecycle milestone on the TRANSITION only — reconciles are
		// frequent, the event stream must not be.
		r.recordEvent(ws, corev1.EventTypeNormal, string(phase), condMsg)
	}
	if err := r.reportStatus(ctx, ws, o.workload.rejected, o.workload.consumeReload, func(st *waasv1alpha2.WorkspaceStatus) {
		st.Phase = phase
		st.OS = o.tpl.Spec.OS
		st.PVCName = o.pvcName
		st.Address, st.Port, st.Protocol = "", 0, ""
		st.Protocols = nil
		st.NextTransition = o.next
		setCondition(st, metav1.ConditionFalse, condReason, condMsg)
		setDriftCondition(st, o.workload.drifted, o.homeToDelete)
		setSettingsCondition(st, o.ignoredSettings)
	}); err != nil {
		return ctrl.Result{}, err
	}
	// Requeue at the next schedule edge, or on the TTL loop.
	return ctrl.Result{RequeueAfter: earliestRequeue(power.requeue, o.lifetimeRequeue)}, nil
}

// observePhase is the phase of a workspace that is up. failure is why it
// is Failed; detail refines a Provisioning that waits on something known.
func (r *WorkspaceReconciler) observePhase(ctx context.Context, ws *waasv1alpha2.Workspace, o reconcileOutcome) (phase waasv1alpha2.WorkspacePhase, failure *workloadFailure, detail string, err error) {
	wl := o.workload
	switch {
	case wl.startRefused():
		return waasv1alpha2.PhaseFailed, &workloadFailure{Reason: wl.rejected.reason, Message: wl.rejected.Error()}, "", nil
	case wl.ready:
		return waasv1alpha2.PhaseRunning, nil, "", nil
	case o.tpl.Spec.OS == waasv1alpha2.OSWindows:
		// The KubeVirt path stays binary — virt-launcher pod states don't
		// map.
		return waasv1alpha2.PhaseProvisioning, nil, "", nil
	}
	// Not ready: distinguish "still coming up" from a container error
	// state the user must see (crash loop, bad image, eviction).
	failure, detail, err = r.detectWorkloadFailure(ctx, ws)
	if err != nil {
		return "", nil, "", err
	}
	if failure != nil {
		return waasv1alpha2.PhaseFailed, failure, detail, nil
	}
	return waasv1alpha2.PhaseProvisioning, nil, detail, nil
}

// connectionState is the ConnectionReady condition: pod readiness proves
// the container runs, not that the desktop server LISTENS. The service
// endpoint is probed once the workload reports ready.
func (r *WorkspaceReconciler) connectionState(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, ready bool) (listening bool, reason, message string) {
	if !ready {
		return false, "DesktopDown", "workload is not ready"
	}
	def := effectiveProtocol(ws, tpl)
	addr := fmt.Sprintf("%s.%s.svc.cluster.local:%d", computeName(ws), computeNamespace(ws), def.Port)
	if err := r.probe(addr); err != nil {
		return false, "DesktopNotListening", fmt.Sprintf("%s did not accept a TCP connection: %v", addr, err)
	}
	return true, "DesktopListening", fmt.Sprintf("desktop accepts connections on port %d (%s)", def.Port, def.Name)
}

// reportUp reports a workspace whose desktop is wanted up: Provisioning,
// Running or Failed, with its endpoint.
func (r *WorkspaceReconciler) reportUp(ctx context.Context, ws *waasv1alpha2.Workspace, o reconcileOutcome) (ctrl.Result, error) {
	tpl, wl := o.tpl, o.workload
	phase, failure, provisioningDetail, err := r.observePhase(ctx, ws, o)
	if err != nil {
		return ctrl.Result{}, fmt.Errorf("reconciling workspace %s: %w", ws.Name, err)
	}
	// Drift milestone on the TRANSITION only: the events panel and the
	// card badge tell the user their workspace will restart with updates
	// at its next resume (docs/adr/0001).
	if wl.drifted && !hasDriftCondition(ws) {
		r.recordEvent(ws, corev1.EventTypeNormal, "TemplateDrifted",
			fmt.Sprintf("desired configuration changed (template %q or workspace overrides): the workspace picks the new shape up at its next resume, or on manual reload", tpl.Name))
	}

	// Lifecycle milestones on transitions: with the events panel these
	// two lines make the CR tell its own story (provisioning started,
	// desktop up), between the admission events and the pods' own.
	def := effectiveProtocol(ws, tpl)
	if ws.Status.Phase != phase {
		switch phase {
		case waasv1alpha2.PhaseProvisioning:
			r.recordEvent(ws, corev1.EventTypeNormal, "Provisioning",
				fmt.Sprintf("provisioning desktop workload %s/%s", computeNamespace(ws), computeName(ws)))
		case waasv1alpha2.PhaseRunning:
			r.recordEvent(ws, corev1.EventTypeNormal, "Ready",
				fmt.Sprintf("desktop is up (%s protocol on port %d)", def.Name, def.Port))
		case waasv1alpha2.PhaseFailed:
			if wl.startRefused() {
				break // announced with the refusal itself
			}
			r.recordEvent(ws, corev1.EventTypeWarning, failure.Reason, failure.Message)
		}
	}
	connReady, connReason, connMsg := r.connectionState(ws, tpl, wl.ready)

	if err := r.reportStatus(ctx, ws, wl.rejected, wl.consumeReload, func(st *waasv1alpha2.WorkspaceStatus) {
		st.Phase = phase
		st.OS = tpl.Spec.OS
		st.PVCName = o.pvcName
		st.Address = fmt.Sprintf("%s.%s.svc.cluster.local", computeName(ws), computeNamespace(ws))
		st.Port = def.Port
		st.Protocol = def.Name
		protocols := tpl.Spec.Protocols
		st.Protocols = make([]waasv1alpha2.WorkspaceProtocolStatus, 0, len(protocols))
		for _, p := range protocols {
			st.Protocols = append(st.Protocols, waasv1alpha2.WorkspaceProtocolStatus{
				Name: p.Name, Port: p.Port, Default: p.Name == def.Name,
			})
		}
		st.NextTransition = o.next
		switch {
		case wl.ready:
			setCondition(st, metav1.ConditionTrue, "WorkspaceReady", "desktop is up and reachable")
		case failure != nil:
			setCondition(st, metav1.ConditionFalse, failure.Reason, failure.Message)
		case provisioningDetail != "":
			setCondition(st, metav1.ConditionFalse, "Provisioning", "waiting for desktop to become ready: "+provisioningDetail)
		default:
			setCondition(st, metav1.ConditionFalse, "Provisioning", "waiting for desktop to become ready")
		}
		connStatus := metav1.ConditionFalse
		if connReady {
			connStatus = metav1.ConditionTrue
		}
		setTypedCondition(st, waasv1alpha2.ConditionConnectionReady, connStatus, connReason, connMsg)
		setDriftCondition(st, wl.drifted, o.homeToDelete)
		setSettingsCondition(st, o.ignoredSettings)
	}); err != nil {
		return ctrl.Result{}, err
	}

	refused := wl.startRefused() || wl.refusal() == reasonPauseRefused
	return ctrl.Result{RequeueAfter: upRequeue(refused, wl.ready, connReady, o.power.requeue, o.lifetimeRequeue)}, nil
}

// upRequeue is the delay before a workspace that is up is looked at
// again, 0 for no timed requeue. schedule and lifetime are the delays to
// the next schedule edge and to the max lifetime's expiry.
func upRequeue(refused, ready, connReady bool, schedule, lifetime time.Duration) time.Duration {
	switch {
	case refused:
		// Nothing was started or stopped: the slow loop covers a cause
		// fixed elsewhere than in the template (webhook, quota).
		return earliestRequeue(requeueMissing, schedule, lifetime)
	case !ready:
		// Polled until the pod/VM reports ready. The lifetime is left
		// out: this polling meets the expiry within one period.
		return earliestRequeue(requeueTransient, schedule)
	case !connReady:
		// The desktop server is not accepting yet: bounded retry loop
		// until ConnectionReady turns true (rare beyond a few seconds).
		return earliestRequeue(10*time.Second, schedule, lifetime)
	}
	return earliestRequeue(schedule, lifetime)
}
