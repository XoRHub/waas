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
