package controller

// Status: this file owns patching WorkspaceStatus and its conditions
// (Ready, TemplateDrifted, ProtocolSettingsIgnored,
// WorkloadUpdateRejected). workspace_phase.go computes WHAT to report
// (the phase and its transitions) and calls these helpers for HOW the
// status subresource gets written.

import (
	"context"
	"fmt"
	"strings"

	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/log"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// patchStatus re-fetches the workspace fresh before writing status, avoiding
// resource-version conflicts, and only ever uses the status subresource.
func (r *WorkspaceReconciler) patchStatus(ctx context.Context, ws *waasv1alpha2.Workspace, mutate func(*waasv1alpha2.WorkspaceStatus)) error {
	fresh := &waasv1alpha2.Workspace{}
	if err := r.Get(ctx, client.ObjectKeyFromObject(ws), fresh); err != nil {
		return client.IgnoreNotFound(err)
	}
	mutate(&fresh.Status)
	fresh.Status.ObservedGeneration = fresh.Generation
	// Conditions follow the Kubernetes convention: ObservedGeneration is
	// the generation the condition was last evaluated against — every
	// reconcile evaluates them, so stamp them all.
	for i := range fresh.Status.Conditions {
		fresh.Status.Conditions[i].ObservedGeneration = fresh.Generation
	}
	if err := r.Status().Update(ctx, fresh); err != nil {
		return fmt.Errorf("updating status of workspace %s: %w", ws.Name, err)
	}
	return nil
}

func (r *WorkspaceReconciler) setUnready(ctx context.Context, ws *waasv1alpha2.Workspace, phase waasv1alpha2.WorkspacePhase, reason, message string) error {
	return r.patchStatus(ctx, ws, func(st *waasv1alpha2.WorkspaceStatus) {
		st.Phase = phase
		setUnreadyCondition(st, reason, message)
	})
}

// setUnreadyCondition is Ready=False for a reconcile that stopped before
// the workload: a refusal reported earlier would hide its message.
func setUnreadyCondition(st *waasv1alpha2.WorkspaceStatus, reason, message string) {
	setCondition(st, metav1.ConditionFalse, reason, message)
	meta.RemoveStatusCondition(&st.Conditions, waasv1alpha2.ConditionWorkloadUpdateRejected)
}

func setCondition(st *waasv1alpha2.WorkspaceStatus, status metav1.ConditionStatus, reason, message string) {
	setTypedCondition(st, waasv1alpha2.ConditionReady, status, reason, message)
}

// setRejectedCondition reports a refused workload write and returns true
// for one not reported yet; the condition goes once the write passes.
func setRejectedCondition(st *waasv1alpha2.WorkspaceStatus, rejected *workloadRejection) bool {
	prev := meta.FindStatusCondition(st.Conditions, waasv1alpha2.ConditionWorkloadUpdateRejected)
	refused := rejected != nil && rejected.reason != ""
	// A refused reload is not retried mid-session: it stands while its
	// shape is pending, above a metadata refusal (the same values).
	if prev != nil && prev.Reason == reasonReloadRefused && rejected != nil &&
		(!refused || rejected.reason == reasonMetaRefused) && strings.Contains(prev.Message, rejected.marker()) {
		return false
	}
	if !refused {
		meta.RemoveStatusCondition(&st.Conditions, waasv1alpha2.ConditionWorkloadUpdateRejected)
		return false
	}
	isNew := prev == nil || prev.Reason != rejected.reason || prev.Message != rejected.Error()
	setTypedCondition(st, waasv1alpha2.ConditionWorkloadUpdateRejected, metav1.ConditionTrue, rejected.reason, rejected.Error())
	return isNew
}

// reportStatus writes the status, a refused workload write included,
// announces a new refusal (event and log) and only then consumes the
// reload request: a conflicting status write is retried with the request
// still there, so its refusal is not lost.
func (r *WorkspaceReconciler) reportStatus(ctx context.Context, ws *waasv1alpha2.Workspace, rejected *workloadRejection, consumeReload bool, mutate func(*waasv1alpha2.WorkspaceStatus)) error {
	var isNew bool
	if err := r.patchStatus(ctx, ws, func(st *waasv1alpha2.WorkspaceStatus) {
		isNew = setRejectedCondition(st, rejected)
		mutate(st)
	}); err != nil {
		return err
	}
	if isNew {
		r.recordEvent(ws, corev1.EventTypeWarning, waasv1alpha2.ConditionWorkloadUpdateRejected, rejected.Error())
		log.FromContext(ctx).Info("workload write refused", "workspace", ws.Name, "reason", rejected.reason, "error", rejected.Error())
	}
	if consumeReload {
		return r.clearReloadRequest(ctx, ws)
	}
	return nil
}

// setDriftCondition reports docs/adr/0001 drift: True = a pending
// configuration change (template edit or workspace override update)
// awaits the next scale-up boundary or a manual reload. The condition
// type and reason are kept for API compatibility even though the cause
// may be the workspace's own overrides.
// homeToDelete names a home volume the pending shape no longer mounts.
func setDriftCondition(st *waasv1alpha2.WorkspaceStatus, drifted bool, homeToDelete string) {
	if homeToDelete != "" {
		setTypedCondition(st, waasv1alpha2.ConditionTemplateDrifted, metav1.ConditionTrue,
			waasv1alpha2.ReasonHomeDeletionPending, homeDeletionMessage(homeToDelete))
		return
	}
	if drifted {
		setTypedCondition(st, waasv1alpha2.ConditionTemplateDrifted, metav1.ConditionTrue,
			"TemplateChanged", "the desired configuration (template or overrides) changed since this workspace started; the new shape applies at the next resume or on manual reload (the desktop will restart with updates)")
		return
	}
	setTypedCondition(st, waasv1alpha2.ConditionTemplateDrifted, metav1.ConditionFalse,
		"InSync", "the workload matches its desired configuration")
}

// setSettingsCondition tells the owner which of their
// overrides.protocolSettings the desktop does not get; no condition when
// it gets them all.
func setSettingsCondition(st *waasv1alpha2.WorkspaceStatus, ignored []string) {
	if len(ignored) == 0 {
		meta.RemoveStatusCondition(&st.Conditions, waasv1alpha2.ConditionProtocolSettingsIgnored)
		return
	}
	setTypedCondition(st, waasv1alpha2.ConditionProtocolSettingsIgnored, metav1.ConditionTrue, "NotAdmitted",
		"these overrides.protocolSettings are not applied (the protocolParams right was withdrawn, the template no longer opens them to its users, or the value is out of its bounds): "+strings.Join(ignored, ", "))
}

func homeDeletionMessage(volume string) string {
	return fmt.Sprintf("the template no longer keeps a persistent home: volume %q and its data are PERMANENTLY DELETED at the next pause (idle suspend included), scheduled stop or reload", volume)
}

// hasDriftCondition reads the PREVIOUS reconcile's verdict (event
// emission on transitions only).
func hasDriftCondition(ws *waasv1alpha2.Workspace) bool {
	for i := range ws.Status.Conditions {
		c := &ws.Status.Conditions[i]
		if c.Type == waasv1alpha2.ConditionTemplateDrifted {
			return c.Status == metav1.ConditionTrue
		}
	}
	return false
}

func setTypedCondition(st *waasv1alpha2.WorkspaceStatus, condType string, status metav1.ConditionStatus, reason, message string) {
	cond := metav1.Condition{
		Type:               condType,
		Status:             status,
		Reason:             reason,
		Message:            message,
		LastTransitionTime: metav1.Now(),
	}
	for i, existing := range st.Conditions {
		if existing.Type == cond.Type {
			if existing.Status == cond.Status && existing.Reason == cond.Reason && existing.Message == cond.Message {
				return
			}
			// LastTransitionTime tracks STATUS flips only; a reason or
			// message refinement (e.g. Provisioning gaining scheduler
			// detail) keeps the original timestamp.
			if existing.Status == cond.Status {
				cond.LastTransitionTime = existing.LastTransitionTime
			}
			st.Conditions[i] = cond
			return
		}
	}
	st.Conditions = append(st.Conditions, cond)
}
