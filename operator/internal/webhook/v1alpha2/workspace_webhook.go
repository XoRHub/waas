// Package v1alpha2 contains the admission webhooks for the waas API group.
package v1alpha2

import (
	"context"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/webhook/admission"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/metakeys"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/operator/pkg/schedule"
)

// +kubebuilder:webhook:path=/validate-waas-xorhub-io-v1alpha2-workspace,mutating=false,failurePolicy=Fail,sideEffects=None,groups=waas.xorhub.io,resources=workspaces,verbs=create;update,versions=v1alpha2,name=vworkspace.waas.xorhub.io,admissionReviewVersions=v1
// +kubebuilder:rbac:groups=waas.xorhub.io,resources=workspaceimages,verbs=get;list;watch
// +kubebuilder:rbac:groups=waas.xorhub.io,resources=workspacepolicies,verbs=get;list;watch
// +kubebuilder:rbac:groups="",resources=namespaces,verbs=get;list;watch

// WorkspaceValidator is the enforcement point for workspace governance.
// FailurePolicy=Fail: if this webhook is down nobody creates workspaces —
// governance is fail-closed by construction, and kubectl goes through the
// exact same gate as the portal.
//
// Identity model (trusted-writer, validated design decision): the
// api-server authenticates users against the OIDC IdP and is the only caller
// whose spec.owner and identity annotations are believed (policy bypass
// subjects are exempt from the identity-source checks too). Any other
// caller gets its identity from the Kubernetes request userInfo:
// spec.owner must equal the authenticated username and the identity
// annotations must be absent. Either way identity is frozen at creation —
// owner and identity annotations are immutable for every caller.
type WorkspaceValidator struct {
	Client            client.Client
	KubeVirtAvailable bool

	// TrustedWriters are exact usernames (in practice: the api-server's
	// ServiceAccount) allowed to set owner and identity annotations.
	TrustedWriters []string

	// BypassSubjects are usernames or groups exempt from policy checks —
	// the GitOps applier and break-glass admins. They still cannot touch
	// identity immutability, and the KubeVirt capability check still
	// applies (cluster fact, not policy).
	BypassSubjects []string

	// DefaultNamespacePattern is the operator-wide placement pattern
	// (WAAS_DEFAULT_NAMESPACE_PATTERN). MUST match the api-server's value
	// (one Helm values key feeds both), or platform-resolved defaults
	// would be denied as unauthorized overrides.
	DefaultNamespacePattern string
}

var _ admission.Validator[*waasv1alpha2.Workspace] = &WorkspaceValidator{}

// SetupWorkspaceWebhookWithManager registers the validating webhook.
func SetupWorkspaceWebhookWithManager(mgr ctrl.Manager, kubeVirtAvailable bool, trustedWriters, bypassSubjects []string, defaultNamespacePattern string) error {
	return ctrl.NewWebhookManagedBy(mgr, &waasv1alpha2.Workspace{}).
		WithValidator(&WorkspaceValidator{
			Client:                  mgr.GetClient(),
			KubeVirtAvailable:       kubeVirtAvailable,
			TrustedWriters:          trustedWriters,
			BypassSubjects:          bypassSubjects,
			DefaultNamespacePattern: defaultNamespacePattern,
		}).
		Complete()
}

// ValidateCreate implements admission.Validator.
func (v *WorkspaceValidator) ValidateCreate(ctx context.Context, ws *waasv1alpha2.Workspace) (admission.Warnings, error) {
	return v.validate(ctx, nil, ws)
}

// ValidateUpdate implements admission.Validator.
func (v *WorkspaceValidator) ValidateUpdate(ctx context.Context, oldWS, newWS *waasv1alpha2.Workspace) (admission.Warnings, error) {
	return v.validate(ctx, oldWS, newWS)
}

// ValidateDelete implements admission.Validator.
func (v *WorkspaceValidator) ValidateDelete(context.Context, *waasv1alpha2.Workspace) (admission.Warnings, error) {
	return nil, nil
}

func (v *WorkspaceValidator) validate(ctx context.Context, oldWS, ws *waasv1alpha2.Workspace) (admission.Warnings, error) {
	log := logf.FromContext(ctx).WithName("workspace-webhook").WithValues("workspace", ws.Name)
	req, err := admission.RequestFromContext(ctx)
	if err != nil {
		return nil, fmt.Errorf("no admission request in context: %w", err)
	}
	caller := req.UserInfo.Username

	// Identity integrity first: it binds everything else and applies to
	// every caller — trusted, bypassed or not.
	if oldWS != nil {
		if ws.Spec.Owner != oldWS.Spec.Owner {
			return nil, v.deny(ws, policy.ReasonIdentityViolation,
				fmt.Sprintf("spec.owner is immutable (was %q); a workspace cannot change hands", oldWS.Spec.Owner))
		}
		for _, ann := range waasv1alpha2.IdentityAnnotations {
			if ws.Annotations[ann] != oldWS.Annotations[ann] {
				return nil, v.deny(ws, policy.ReasonIdentityViolation,
					fmt.Sprintf("identity annotation %s is immutable", ann))
			}
		}
		// Placement and workload naming are frozen at creation: moving
		// compute or renaming it is a recreate, never a mutation (the
		// operator's cleanup/watch model depends on it).
		if ws.Spec.TargetNamespace != oldWS.Spec.TargetNamespace {
			return nil, v.deny(ws, policy.ReasonPlacementDenied,
				fmt.Sprintf("spec.targetNamespace is immutable (was %q)", oldWS.Spec.TargetNamespace))
		}
		if ws.Spec.WorkloadName != oldWS.Spec.WorkloadName {
			return nil, v.deny(ws, policy.ReasonPlacementDenied,
				fmt.Sprintf("spec.workloadName is immutable (was %q)", oldWS.Spec.WorkloadName))
		}
		if ws.Spec.HomeVolumeName != oldWS.Spec.HomeVolumeName {
			return nil, v.deny(ws, policy.ReasonPlacementDenied,
				fmt.Sprintf("spec.homeVolumeName is immutable (was %q); attach a volume at creation only", oldWS.Spec.HomeVolumeName))
		}
	}
	// Volume adoption: only a RETAINED volume of the SAME owner, in the
	// workspace's target namespace, may become its home. Checked for every
	// caller — hijacking another user's data must be impossible even for
	// bypass subjects (like the kube-*/platform namespace shape rules).
	if oldWS == nil && ws.Spec.HomeVolumeName != "" {
		if denial := v.checkHomeVolumeAdoption(ctx, ws); denial != nil {
			return nil, v.deny(ws, denial.Reason, denial.Message)
		}
	}

	// Structural validity of placement/naming/metadata: not policy —
	// applies to every caller, bypass subjects included.
	if denial := v.validateShape(oldWS, ws); denial != nil {
		return nil, v.deny(ws, denial.Reason, denial.Message)
	}

	// Grandfathering (validated design): pre-governance workspaces keep
	// running; compliance is demanded at the next spec change. Metadata
	// and status churn must never re-trigger policy evaluation, or GitOps
	// sync and controller updates would break existing workspaces.
	if oldWS != nil && reflect.DeepEqual(oldWS.Spec, ws.Spec) {
		return nil, nil
	}
	// Pausing is exempt too: it only FREES compute, so denying it can
	// never protect anything — and it must stay possible on a workspace
	// that no longer complies (image disabled since, override right
	// revoked...), otherwise the idle sweeper and the user are both stuck
	// with a desktop that burns quota. Resuming re-runs the full check.
	if oldWS != nil && !oldWS.Spec.Paused && ws.Spec.Paused {
		rest := ws.Spec
		rest.Paused = oldWS.Spec.Paused
		if reflect.DeepEqual(oldWS.Spec, rest) {
			return nil, nil
		}
	}

	// Identity claims are checked before the template lookup, so a
	// missing template cannot be a way around them. Bypass subjects
	// skip it.
	denied := func(d *policy.Denial) (admission.Warnings, error) {
		log.Info("workspace denied", "caller", caller, "owner", ws.Spec.Owner,
			"reason", d.Reason, "message", d.Message)
		return nil, v.deny(ws, d.Reason, d.Message)
	}
	bypassed := v.bypassed(req.UserInfo.Username, req.UserInfo.Groups)
	var id policy.Identity
	if !bypassed {
		var denial *policy.Denial
		if id, denial = v.resolveIdentity(req, ws); denial != nil {
			return denied(denial)
		}
	}

	tpl := &waasv1alpha2.WorkspaceTemplate{}
	err = v.Client.Get(ctx, types.NamespacedName{Namespace: ws.Namespace, Name: ws.Spec.TemplateRef}, tpl)
	if apierrors.IsNotFound(err) {
		// GitOps may apply the workspace before its template. Admit with
		// a warning: the reconciler re-checks policy before creating any
		// compute, so this is a deferral, not a hole.
		return admission.Warnings{fmt.Sprintf(
			"workspace template %q does not exist yet; the workspace stays Pending and policy will be enforced when it appears",
			ws.Spec.TemplateRef)}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("fetching template %s: %w", ws.Spec.TemplateRef, err)
	}

	// Cluster capability, not policy: applies to everyone, bypass included.
	if tpl.Spec.OS == waasv1alpha2.OSWindows && !v.KubeVirtAvailable {
		return nil, v.deny(ws, policy.ReasonProtocolMismatch,
			fmt.Sprintf("template %q requires a windows VM, but KubeVirt is not installed in this cluster", tpl.Name))
	}

	// Bypass included, like the same refusal on a template's env. Each is
	// judged only when this request brings it or the template: a workspace
	// stored with such a name or value must still resume.
	settingsBrought := false
	if ov := ws.Spec.Overrides; ov != nil {
		judged := &waasv1alpha2.WorkspaceOverrides{}
		if oldWS != nil && oldWS.Spec.TemplateRef == ws.Spec.TemplateRef && oldWS.Spec.Overrides != nil {
			judged = oldWS.Spec.Overrides
		}
		if !reflect.DeepEqual(judged.Env, ov.Env) {
			for _, p := range tpl.Spec.Protocols {
				if bad := params.RefusedEnv(p.Name, ov.Env); len(bad) > 0 {
					return denied(&policy.Denial{
						Reason:  policy.ReasonOverrideNotAllowed,
						Message: "overrides.env must not set " + strings.Join(bad, ", "),
					})
				}
			}
		}
		settingsBrought = !reflect.DeepEqual(judged.ProtocolSettings, ov.ProtocolSettings)
	}

	// Structural, bypass included: the volume would never be mounted.
	if oldWS == nil && ws.Spec.HomeVolumeName != "" && !tpl.Spec.HomeEnabled() {
		return nil, v.deny(ws, policy.ReasonVolumeDenied,
			fmt.Sprintf("template %q keeps no persistent home (homeVolume.enabled false): no volume can be attached", tpl.Name))
	}

	// Moving to a template without a persistent home drops the volume.
	var homeWarnings admission.Warnings
	if oldWS != nil && oldWS.Spec.TemplateRef != ws.Spec.TemplateRef && !tpl.Spec.HomeEnabled() {
		homeWarnings = admission.Warnings{homeDeletionWarning}
	}

	if bypassed {
		// The operator renders the settings its own judgment admits,
		// whoever wrote them: what it would leave out is refused here, the
		// policy's side of the right excepted (no policy is resolved for a
		// bypass subject).
		if settingsBrought {
			if d := policy.CheckProtocolSettings(ws, tpl, nil, policy.IdentityOf(ws), false); d != nil {
				return denied(d)
			}
		}
		log.Info("policy enforcement bypassed", "caller", caller)
		return append(homeWarnings, fmt.Sprintf("workspace policy enforcement bypassed for %q", caller)), nil
	}

	warnings, denial := v.enforce(ctx, ws, tpl, id, settingsBrought, oldWS == nil)
	if denial == nil {
		return append(warnings, homeWarnings...), nil
	}
	return denied(denial)
}

// resolveIdentity produces the trusted identity of the workspace owner.
func (v *WorkspaceValidator) resolveIdentity(req admission.Request, ws *waasv1alpha2.Workspace) (policy.Identity, *policy.Denial) {
	if slices.Contains(v.TrustedWriters, req.UserInfo.Username) {
		return policy.Identity{
			Owner:    ws.Spec.Owner,
			Username: ws.Annotations[waasv1alpha2.AnnotationUsername],
			Groups:   splitGroups(ws.Annotations[waasv1alpha2.AnnotationGroups]),
		}, nil
	}

	// Untrusted caller: identity comes from the Kubernetes request, and
	// the object must not carry self-granted identity claims.
	for _, ann := range waasv1alpha2.IdentityAnnotations {
		if _, found := ws.Annotations[ann]; found {
			return policy.Identity{}, &policy.Denial{
				Reason: policy.ReasonIdentityViolation,
				Message: fmt.Sprintf("annotation %s may only be set by the platform api-server (caller %q is not a trusted writer)",
					ann, req.UserInfo.Username),
			}
		}
	}
	if ws.Spec.Owner != req.UserInfo.Username {
		return policy.Identity{}, &policy.Denial{
			Reason: policy.ReasonIdentityViolation,
			Message: fmt.Sprintf("spec.owner %q does not match your authenticated identity %q; direct API access requires owner == username",
				ws.Spec.Owner, req.UserInfo.Username),
		}
	}
	return policy.Identity{
		Owner:    req.UserInfo.Username,
		Username: req.UserInfo.Username,
		Groups:   req.UserInfo.Groups,
	}, nil
}

// validateShape rejects structurally invalid placement, workload naming
// and reserved metadata keys. These are validity rules, not policy: they
// hold for every caller.
func (v *WorkspaceValidator) validateShape(oldWS, ws *waasv1alpha2.Workspace) *policy.Denial {
	// The name and the owner are stamped as label values on everything the
	// workspace owns. Creation only: a stored workspace must stay editable
	// and deletable.
	if oldWS == nil {
		for field, value := range map[string]string{"metadata.name": ws.Name, "spec.owner": ws.Spec.Owner} {
			if errs := validation.IsValidLabelValue(value); len(errs) > 0 {
				return &policy.Denial{Reason: policy.ReasonPlacementDenied, Message: fmt.Sprintf(
					"%s %q cannot be used as a label value: %s", field, value, strings.Join(errs, "; "))}
			}
		}
	}
	if tns := ws.Spec.TargetNamespace; tns != "" {
		if err := naming.ValidateLabel(tns); err != nil {
			return &policy.Denial{Reason: policy.ReasonPlacementDenied, Message: fmt.Sprintf("spec.targetNamespace: %v", err)}
		}
		// The platform namespace holds the CRs and governance; explicit
		// placement must go elsewhere ("" already means "platform").
		if tns == ws.Namespace || strings.HasPrefix(tns, "kube-") {
			return &policy.Denial{Reason: policy.ReasonPlacementDenied,
				Message: fmt.Sprintf("spec.targetNamespace %q is a platform or system namespace", tns)}
		}
	}
	if wn := ws.Spec.WorkloadName; wn != "" {
		if err := naming.ValidateLabel(wn); err != nil {
			return &policy.Denial{Reason: policy.ReasonPlacementDenied, Message: fmt.Sprintf("spec.workloadName: %v", err)}
		}
	}
	if ov := ws.Spec.Overrides; ov != nil {
		// Judged only when this request brings them: the denylist is
		// configurable, and a stored key added to it later must not block
		// finalizer removal or pause. The reconciler drops it anyway.
		stored := &waasv1alpha2.WorkspaceOverrides{}
		if oldWS != nil && oldWS.Spec.Overrides != nil {
			stored = oldWS.Spec.Overrides
		}
		if err := metakeys.Check(ov.Labels); err != nil && !maps.Equal(stored.Labels, ov.Labels) {
			return &policy.Denial{Reason: policy.ReasonOverrideNotAllowed, Message: fmt.Sprintf("overrides.labels: %v", err)}
		}
		if err := metakeys.Check(ov.Annotations); err != nil && !maps.Equal(stored.Annotations, ov.Annotations) {
			return &policy.Denial{Reason: policy.ReasonOverrideNotAllowed, Message: fmt.Sprintf("overrides.annotations: %v", err)}
		}
		// Override env entries must be literal values. valueFrom in a
		// tenant override resolves ANY co-located Secret/ConfigMap (or pod
		// metadata) into the desktop's environment — an exfiltration
		// channel, never a legitimate need: secret injection is a
		// template/admin channel (tpl.Spec.Env keeps valueFrom).
		for i := range ov.Env {
			if ov.Env[i].ValueFrom != nil {
				return &policy.Denial{
					Reason:  policy.ReasonOverrideNotAllowed,
					Message: fmt.Sprintf("overrides.env[%q]: valueFrom is not permitted in an override; only a literal value is allowed (inject Secrets via a WorkspaceTemplate)", ov.Env[i].Name),
				}
			}
		}
	}
	return nil
}

// checkPlacementOwnership guarantees a user can only target a namespace
// that is theirs to use. Admitted, in order:
//  1. the RESOLVED DEFAULT for this workspace (template pattern > global
//     pattern > built-in), recomputed server-side from the trusted
//     identity — this is the platform's own decision, and it may be a
//     SHARED namespace (an admin-chosen literal like "waas-workspaces"
//     or an {os}/{templateName} pattern), so no per-user rule applies to
//     it, UNLESS, at creation, it already exists labeled for another
//     owner. Under the built-in "waas-{user}" default this branch
//     coincides with (2) in the nominal case; it stays necessary for the
//     shared patterns an admin opts into;
//  2. a deviation to an existing namespace carrying this owner's
//     ownership label;
//  3. a deviation matching the identity-derived personal-namespace
//     prefix, UNLESS that namespace already exists and belongs to
//     someone else (the prefix is a name rule, not proof of ownership).
//
// Admins may place anywhere.
func (v *WorkspaceValidator) checkPlacementOwnership(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, id policy.Identity, creating bool) *policy.Denial {
	tns := ws.Spec.TargetNamespace
	if tns == "" || ws.Annotations[waasv1alpha2.AnnotationRole] == "admin" {
		return nil
	}
	existing := &corev1.Namespace{}
	err := v.Client.Get(ctx, types.NamespacedName{Name: tns}, existing)
	if err != nil && !apierrors.IsNotFound(err) {
		return &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("fetching namespace %s: %v", tns, err)}
	}
	nsExists := err == nil
	nsOwner := existing.Labels[waasv1alpha2.LabelOwner]
	// A name is not proof of ownership, whichever rule produced it: a
	// namespace labeled for another owner is refused.
	foreign := &policy.Denial{Reason: policy.ReasonPlacementDenied, Message: fmt.Sprintf(
		"spec.targetNamespace %q is the personal namespace of another user", tns)}
	if def, err := policy.ResolvedDefaultNamespace(ws, tpl, id, v.DefaultNamespacePattern); err == nil && tns == def {
		// The operator labels personal namespaces only, but a pattern can
		// resolve to the name of one, and an admin can label any namespace.
		// Creation only: the placement is frozen, and a stored workspace
		// must still resume and be edited.
		if creating && nsExists && nsOwner != "" && nsOwner != ws.Spec.Owner {
			return &policy.Denial{Reason: policy.ReasonPlacementDenied, Message: fmt.Sprintf(
				"the default namespace %q is labeled for another owner; an administrator must set its %s label to %s, or change the placement pattern",
				tns, waasv1alpha2.LabelOwner, ws.Spec.Owner)}
		}
		return nil
	}
	if nsExists && nsOwner == ws.Spec.Owner {
		return nil
	}
	// Shared resolution (naming): a hand-made "waas-"+Sanitize(user)
	// diverges from what the api-server froze for a long username, and
	// the user would be denied their OWN namespace. userNS is for the
	// denial message; the rule itself is the shared predicate.
	userNS := naming.PersonalNamespace(id.Username, id.Owner)
	if naming.IsPersonalNamespaceOf(id.Username, id.Owner, tns) {
		// An existing namespace owned by someone else is refused, a free
		// name stays this user's to create.
		if nsExists && nsOwner != "" {
			return foreign
		}
		return nil
	}
	return &policy.Denial{Reason: policy.ReasonPlacementDenied, Message: fmt.Sprintf(
		"spec.targetNamespace %q does not belong to you (expected the resolved default, %q, or a namespace labeled %s=%s)",
		tns, userNS, waasv1alpha2.LabelOwner, ws.Spec.Owner)}
}

// checkHomeVolumeAdoption vets spec.homeVolumeName at creation: the PVC
// must exist in the target namespace, be waas-managed, RETAINED (a live
// workspace's home is never adoptable), belong to the same owner and not be
// the home of another workspace already: the retained label stays until the
// operator adopts the volume.
func (v *WorkspaceValidator) checkHomeVolumeAdoption(ctx context.Context, ws *waasv1alpha2.Workspace) *policy.Denial {
	key := types.NamespacedName{Namespace: ws.EffectiveTargetNamespace(), Name: ws.Spec.HomeVolumeName}
	pvc := &corev1.PersistentVolumeClaim{}
	if err := v.Client.Get(ctx, key, pvc); err != nil {
		if apierrors.IsNotFound(err) {
			return &policy.Denial{Reason: policy.ReasonVolumeDenied,
				Message: fmt.Sprintf("volume %q does not exist in namespace %q (retained volumes are only reusable in the namespace they were left in)", key.Name, key.Namespace)}
		}
		return &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("fetching volume %s: %v", key.Name, err)}
	}
	if pvc.Labels[waasv1alpha2.LabelManagedBy] != waasv1alpha2.ManagerName ||
		pvc.Labels[waasv1alpha2.LabelRetained] != "true" {
		return &policy.Denial{Reason: policy.ReasonVolumeDenied,
			Message: fmt.Sprintf("volume %q is not a retained WaaS volume; only volumes kept from a deleted workspace can be attached", key.Name)}
	}
	if pvc.Labels[waasv1alpha2.LabelOwner] != ws.Spec.Owner {
		return &policy.Denial{Reason: policy.ReasonVolumeDenied,
			Message: fmt.Sprintf("volume %q belongs to another user", key.Name)}
	}
	all, d := v.listWorkspaces(ctx, ws.Namespace)
	if d != nil {
		return d
	}
	for i := range all.Items {
		sib := &all.Items[i]
		if sib.Name == ws.Name || sib.Spec.Owner != ws.Spec.Owner || !sib.DeletionTimestamp.IsZero() ||
			sib.EffectiveTargetNamespace() != key.Namespace || sib.EffectiveHomeVolumeName() != key.Name {
			continue
		}
		// A template without a home attaches no claim; a missing one still
		// counts as holding it.
		tpl := &waasv1alpha2.WorkspaceTemplate{}
		err := v.Client.Get(ctx, types.NamespacedName{Namespace: sib.Namespace, Name: sib.Spec.TemplateRef}, tpl)
		if err != nil && !apierrors.IsNotFound(err) {
			return &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("fetching template %s: %v", sib.Spec.TemplateRef, err)}
		}
		if err == nil && !tpl.Spec.HomeEnabled() {
			continue
		}
		return &policy.Denial{Reason: policy.ReasonVolumeDenied,
			Message: fmt.Sprintf("volume %q is already the home of workspace %q", key.Name, sib.Name)}
	}
	return nil
}

func (v *WorkspaceValidator) listWorkspaces(ctx context.Context, namespace string) (*waasv1alpha2.WorkspaceList, *policy.Denial) {
	all := &waasv1alpha2.WorkspaceList{}
	if err := v.Client.List(ctx, all, client.InNamespace(namespace)); err != nil {
		return nil, &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("listing workspaces: %v", err)}
	}
	return all, nil
}

// checkWorkloadNameCollision refuses two workspaces sharing a workload
// name inside the same target namespace (their Deployment/Service/PVC
// names would collide). Legacy names ("ws-<CR name>") are covered too.
func (v *WorkspaceValidator) checkWorkloadNameCollision(ctx context.Context, ws *waasv1alpha2.Workspace) *policy.Denial {
	all, d := v.listWorkspaces(ctx, ws.Namespace)
	if d != nil {
		return d
	}
	name, namespace := ws.EffectiveWorkloadName(), ws.EffectiveTargetNamespace()
	for i := range all.Items {
		sib := &all.Items[i]
		if sib.Name == ws.Name {
			continue
		}
		if sib.EffectiveTargetNamespace() == namespace && sib.EffectiveWorkloadName() == name {
			return &policy.Denial{Reason: policy.ReasonPlacementDenied, Message: fmt.Sprintf(
				"workload name %q is already used in namespace %q by workspace %q", name, namespace, sib.Name)}
		}
	}
	return nil
}

// enforce runs the full governance decision for one workspace.
func (v *WorkspaceValidator) enforce(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, id policy.Identity, settingsBrought, creating bool) (admission.Warnings, *policy.Denial) {
	if d := v.checkPlacementOwnership(ctx, ws, tpl, id, creating); d != nil {
		return nil, d
	}
	if d := v.checkWorkloadNameCollision(ctx, ws); d != nil {
		return nil, d
	}
	catalog := &waasv1alpha2.WorkspaceImageList{}
	if err := v.Client.List(ctx, catalog, client.InNamespace(ws.Namespace)); err != nil {
		return nil, &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("listing workspace images: %v", err)}
	}
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := v.Client.List(ctx, policies, client.InNamespace(ws.Namespace)); err != nil {
		return nil, &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("listing workspace policies: %v", err)}
	}

	pol, warns, denial := policy.Resolve(policies.Items, id)
	if denial != nil {
		return admission.Warnings(warns), denial
	}
	warnings := admission.Warnings(warns)

	img := policy.FindImage(catalog.Items, tpl.Spec.Image)
	if img == nil {
		return warnings, &policy.Denial{
			Reason: policy.ReasonImageNotInCatalog,
			Message: fmt.Sprintf("image %q (template %q) is not in the catalog; an admin must approve it as a WorkspaceImage first",
				tpl.Spec.Image, tpl.Name),
		}
	}
	if d := policy.ImageAllowed(img, pol, id); d != nil {
		return warnings, d
	}
	if d := policy.TemplateAllowed(tpl, id); d != nil {
		return warnings, d
	}
	if d := policy.CheckTagDiscipline(img, tpl.Spec.Image); d != nil {
		return warnings, d
	}
	if d := policy.CheckProtocol(tpl, img); d != nil {
		return warnings, d
	}
	if d := policy.CheckOverrides(ws, tpl, pol, id, v.DefaultNamespacePattern); d != nil {
		return warnings, d
	}
	if settingsBrought {
		if d := policy.CheckProtocolSettings(ws, tpl, pol, id, false); d != nil {
			return warnings, d
		}
	}
	if ws.Spec.Overrides != nil && ws.Spec.Overrides.Schedule != nil {
		if err := schedule.FromAPI(ws.Spec.Overrides.Schedule).Validate(); err != nil {
			return warnings, &policy.Denial{Reason: policy.ReasonOverrideNotAllowed, Message: fmt.Sprintf("schedule override: %v", err)}
		}
	}

	inv, err := policy.ListInventory(ctx, v.Client, ws.Namespace, id.Owner)
	if err != nil {
		return warnings, &policy.Denial{Reason: policy.ReasonInternalError, Message: fmt.Sprintf("computing current usage: %v", err)}
	}
	load, known := inv.LoadOf(ws, tpl, img)
	others := inv.OwnerLoads(id.Owner, ws, tpl, catalog.Items)
	if d := policy.CheckLimits(load, known, img, pol, others); d != nil {
		return warnings, d
	}
	return warnings, nil
}

func (v *WorkspaceValidator) bypassed(username string, groups []string) bool {
	if slices.Contains(v.BypassSubjects, username) {
		return true
	}
	for _, g := range groups {
		if slices.Contains(v.BypassSubjects, g) {
			return true
		}
	}
	return false
}

// deny wraps a policy denial into a Forbidden error whose message —
// "[Reason] human explanation with numbers" — reaches kubectl verbatim
// and is parsed by the portal for display.
func (v *WorkspaceValidator) deny(ws *waasv1alpha2.Workspace, reason policy.Reason, message string) error {
	return apierrors.NewForbidden(
		waasv1alpha2.GroupVersion.WithResource("workspaces").GroupResource(), ws.Name,
		fmt.Errorf("[%s] %s", reason, message))
}

func splitGroups(s string) []string {
	if s == "" {
		return nil
	}
	parts := strings.Split(s, ",")
	out := parts[:0]
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
