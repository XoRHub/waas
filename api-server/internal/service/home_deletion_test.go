package service

import (
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// The portal warns before a reload only if this flag reaches it.
func TestWorkspaceToModelReportsPendingHomeDeletion(t *testing.T) {
	ws := &waasv1alpha2.Workspace{}
	if workspaceToModel(ws, nil, nil).HomeDeletionPending {
		t.Fatal("nothing pending on a fresh workspace")
	}
	ws.Status.Conditions = []metav1.Condition{{
		Type: waasv1alpha2.ConditionTemplateDrifted, Status: metav1.ConditionTrue,
		Reason: waasv1alpha2.ReasonHomeDeletionPending,
	}}
	m := workspaceToModel(ws, nil, nil)
	if !m.HomeDeletionPending || !m.TemplateDrifted || m.ProtocolSettingsIgnored {
		t.Fatalf("expected drifted and pending deletion, got %+v", m)
	}
	// So does the card's notice of settings the desktop does not get.
	ws.Status.Conditions[0] = metav1.Condition{Type: waasv1alpha2.ConditionProtocolSettingsIgnored, Status: metav1.ConditionTrue}
	if m := workspaceToModel(ws, nil, nil); !m.ProtocolSettingsIgnored || m.TemplateDrifted {
		t.Fatalf("expected ignored settings only, got %+v", m)
	}
}

func TestWorkloadRefusalIsTheMessageOfARunningWorkspace(t *testing.T) {
	ws := &waasv1alpha2.Workspace{}
	ws.Status.Conditions = []metav1.Condition{
		{Type: waasv1alpha2.ConditionReady, Status: metav1.ConditionTrue, Message: "desktop is up"},
		{Type: waasv1alpha2.ConditionWorkloadUpdateRejected, Status: metav1.ConditionTrue, Message: "reload refused: no"},
	}
	if got := workspaceToModel(ws, nil, nil).Message; got != "reload refused: no" {
		t.Fatalf("message = %q", got)
	}
	// A crash since then comes first, the refusal stays visible.
	ws.Status.Phase = waasv1alpha2.PhaseFailed
	ws.Status.Conditions[0] = metav1.Condition{Type: waasv1alpha2.ConditionReady, Status: metav1.ConditionFalse, Message: "crash loop"}
	if got := workspaceToModel(ws, nil, nil).Message; got != "crash loop — reload refused: no" {
		t.Fatalf("message of a failed workspace = %q", got)
	}
	// A refused start is both conditions: said once.
	ws.Status.Conditions[0].Message = "reload refused: no"
	if got := workspaceToModel(ws, nil, nil).Message; got != "reload refused: no" {
		t.Fatalf("message of a refused start = %q", got)
	}
}
