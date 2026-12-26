package v1alpha2

import (
	"context"
	"fmt"
	"slices"

	"k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/webhook/admission"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/metakeys"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/operator/pkg/protocolrules"
	"github.com/xorhub/waas/operator/pkg/schedule"
)

// +kubebuilder:webhook:path=/validate-waas-xorhub-io-v1alpha2-workspacetemplate,mutating=false,failurePolicy=Fail,sideEffects=None,groups=waas.xorhub.io,resources=workspacetemplates,verbs=create;update,versions=v1alpha2,name=vworkspacetemplate.waas.xorhub.io,admissionReviewVersions=v1

// WorkspaceTemplateValidator gates template specs against the guacd
// parameter registry (operator/pkg/params): unknown parameters, malformed
// values and platform-owned parameters (credentials, gateways, repeaters)
// are rejected at admission — kubectl/GitOps goes through the exact same
// gate as the portal's template editor.
type WorkspaceTemplateValidator struct {
	// Client reads the namespace's other templates (Pod Security
	// warning only).
	Client client.Reader
}

var _ admission.Validator[*waasv1alpha2.WorkspaceTemplate] = &WorkspaceTemplateValidator{}

// SetupWorkspaceTemplateWebhookWithManager registers the validating webhook.
func SetupWorkspaceTemplateWebhookWithManager(mgr ctrl.Manager) error {
	return ctrl.NewWebhookManagedBy(mgr, &waasv1alpha2.WorkspaceTemplate{}).
		WithValidator(&WorkspaceTemplateValidator{Client: mgr.GetClient()}).
		Complete()
}

// homeDeletionWarning announces every admission that drops a persistent home.
const homeDeletionWarning = "homeVolume.enabled false PERMANENTLY DELETES the home volumes of the workspaces using this template " +
	"(at once when stopped, at their next pause, scheduled stop or reload otherwise); retained volumes are not touched"

// ValidateCreate implements admission.Validator.
func (v *WorkspaceTemplateValidator) ValidateCreate(ctx context.Context, tpl *waasv1alpha2.WorkspaceTemplate) (admission.Warnings, error) {
	warnings, err := v.validate(ctx, nil, tpl)
	if err != nil || tpl.Spec.HomeEnabled() || v.Client == nil {
		return warnings, err
	}
	// A template re-created under a name workspaces still reference.
	list := &waasv1alpha2.WorkspaceList{}
	listErr := v.Client.List(ctx, list, client.InNamespace(tpl.Namespace))
	if listErr != nil || slices.ContainsFunc(list.Items, func(ws waasv1alpha2.Workspace) bool {
		return ws.Spec.TemplateRef == tpl.Name
	}) {
		warnings = append(warnings, homeDeletionWarning)
	}
	return warnings, nil
}

// ValidateUpdate implements admission.Validator.
func (v *WorkspaceTemplateValidator) ValidateUpdate(ctx context.Context, old, tpl *waasv1alpha2.WorkspaceTemplate) (admission.Warnings, error) {
	// Shared with the api-server template service, like the protocol rules.
	if message := waasv1alpha2.HomeClaimUpdateViolation(&old.Spec, &tpl.Spec); message != "" {
		return nil, v.deny(tpl, message)
	}
	warnings, err := v.validate(ctx, old, tpl)
	if err == nil && old.Spec.HomeEnabled() && !tpl.Spec.HomeEnabled() {
		warnings = append(warnings, homeDeletionWarning)
	}
	return warnings, err
}

// ValidateDelete implements admission.Validator.
func (v *WorkspaceTemplateValidator) ValidateDelete(context.Context, *waasv1alpha2.WorkspaceTemplate) (admission.Warnings, error) {
	return nil, nil
}

// validate judges tpl; old is the stored template on update, nil on
// create.
func (v *WorkspaceTemplateValidator) validate(ctx context.Context, old, tpl *waasv1alpha2.WorkspaceTemplate) (admission.Warnings, error) {
	// The protocol rules are shared with the api-server template service.
	// An unchanged spec is not judged again: a template stored before a
	// rule must stay updatable (finalizers, metadata).
	if old == nil || !equality.Semantic.DeepEqual(old.Spec, tpl.Spec) {
		if violation := protocolrules.ValidateTemplate(&tpl.Spec); violation != nil {
			return nil, v.deny(tpl, violation.Message)
		}
	}
	if s := tpl.Spec.Schedule; s != nil {
		if err := (schedule.Spec{Timezone: s.Timezone, Uptime: s.Uptime, Downtime: s.Downtime}).Validate(); err != nil {
			return nil, v.deny(tpl, fmt.Sprintf("schedule: %v", err))
		}
	}
	if p := tpl.Spec.Placement; p != nil {
		if p.Namespace != "" {
			// Static validation: unknown placeholders (typos) are rejected
			// here, never resolved to an empty string; the literal part of
			// the pattern is the admin's to get right.
			if err := naming.ValidatePattern(p.Namespace); err != nil {
				return nil, v.deny(tpl, fmt.Sprintf("placement.namespace: %v", err))
			}
		}
		if err := metakeys.Check(p.NamespaceLabels); err != nil {
			return nil, v.deny(tpl, fmt.Sprintf("placement.namespaceLabels: %v", err))
		}
		if err := metakeys.Check(p.NamespaceAnnotations); err != nil {
			return nil, v.deny(tpl, fmt.Sprintf("placement.namespaceAnnotations: %v", err))
		}
	}
	if w := tpl.Spec.Workload; w != nil {
		if err := metakeys.Check(w.Labels); err != nil {
			return nil, v.deny(tpl, fmt.Sprintf("workload.labels: %v", err))
		}
		if err := metakeys.Check(w.Annotations); err != nil {
			return nil, v.deny(tpl, fmt.Sprintf("workload.annotations: %v", err))
		}
		// Shared with the api-server template service.
		if message := waasv1alpha2.WorkloadContainersViolation(&tpl.Spec); message != "" {
			return nil, v.deny(tpl, message)
		}
	}
	// Shared with the api-server template service, like the update rules.
	var oldSpec *waasv1alpha2.WorkspaceTemplateSpec
	if old != nil {
		oldSpec = &old.Spec
	}
	if message := waasv1alpha2.HomeClaimViolation(oldSpec, &tpl.Spec); message != "" {
		return nil, v.deny(tpl, message)
	}
	meta := tpl.Spec.HomeClaimTemplate().Meta()
	if err := metakeys.Check(meta.Labels); err != nil {
		return nil, v.deny(tpl, fmt.Sprintf("homeVolume.volumeClaimTemplate.metadata.labels: %v", err))
	}
	if err := metakeys.Check(meta.Annotations); err != nil {
		return nil, v.deny(tpl, fmt.Sprintf("homeVolume.volumeClaimTemplate.metadata.annotations: %v", err))
	}
	// Admitted, but which policy applies depends on each workspace's
	// owner: say now what an aggregate cap will refuse later.
	var warnings admission.Warnings
	if warning := tpl.Spec.Workload.UnboundedContainersWarning(); warning != "" {
		warnings = append(warnings, warning)
	}
	// Shared with the api-server template service.
	if warning := policy.PodSecurityConflictWarning(tpl.Name, tpl.Spec.Placement, func() ([]waasv1alpha2.WorkspaceTemplate, error) {
		list := &waasv1alpha2.WorkspaceTemplateList{}
		if v.Client == nil { // client-less validators (seed tests): no other templates
			return nil, nil
		}
		err := v.Client.List(ctx, list, client.InNamespace(tpl.Namespace))
		return list.Items, err
	}); warning != "" {
		warnings = append(warnings, warning)
	}
	return warnings, nil
}

func (v *WorkspaceTemplateValidator) deny(tpl *waasv1alpha2.WorkspaceTemplate, message string) error {
	return apierrors.NewForbidden(
		waasv1alpha2.GroupVersion.WithResource("workspacetemplates").GroupResource(), tpl.Name,
		fmt.Errorf("[InvalidTemplate] %s", message))
}
