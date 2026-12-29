package v1alpha2

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

// Identity annotations stamped on Workspace objects. They carry the
// IdP-derived (OIDC) identity used for policy resolution and are part of
// the trusted-writer contract: the admission webhook honours them from
// the api-server's ServiceAccount and from policy bypass subjects, and
// freezes them afterwards (immutable on update, whoever the caller is).
// For any other creator (direct kubectl), the webhook rejects a Workspace
// carrying them and derives identity from the Kubernetes request userInfo
// instead.
const (
	// AnnotationUsername is the human identity (OIDC preferred_username /
	// sub) of the workspace owner. spec.owner stays the opaque platform
	// UUID; policy User subjects match either.
	AnnotationUsername = "waas.xorhub.io/username"

	// AnnotationGroups is the comma-separated list of IdP (OIDC) groups
	// the owner belonged to at creation time.
	AnnotationGroups = "waas.xorhub.io/groups"

	// AnnotationRole is the platform role ("admin" or "user") the
	// workspace's creator had at creation time: a workspace created by a
	// platform admin may override any template field. Honoured from
	// trusted writers and bypass subjects only, rejected for any other
	// caller and frozen after creation, like the other identity
	// annotations. Frozen means it outlives the role itself: the
	// api-server judges later override changes by the caller's current
	// role.
	AnnotationRole = "waas.xorhub.io/role"

	// AnnotationManualStateAt is the RFC3339 timestamp of the last
	// pause/resume made through the api-server: a portal action, a
	// creation paused, an idle suspension (a kubectl pause/resume does not
	// stamp it). The schedule evaluator uses it to apply conflict rule B
	// (the action wins until the next opposite scheduled edge: a pause
	// holds until the next planned start), and the idle sweeper counts it
	// as activity. Without it a schedule alone decides. Not part of the
	// trusted-identity contract.
	AnnotationManualStateAt = "waas.xorhub.io/manual-state-at"

	// AnnotationDeleteHome, stamped by the api-server just before a
	// workspace deletion, carries the user's EXPLICIT choice to delete the
	// home volume with the workspace. Absent (the default) the finalizer
	// detaches the volume instead: it survives as a retained volume, owned
	// by the user and still counted against their storage quota. No volume
	// is ever deleted without this explicit opt-in.
	AnnotationDeleteHome = "waas.xorhub.io/delete-home"

	// AnnotationReloadRequestedAt is the RFC3339 timestamp of a manual
	// reload request (POST /workspaces/{id}/reload): the user asks for ONE
	// immediate convergence boundary — the running workload restarts on
	// the up-to-date pod template (docs/adr/0001) and the operator removes
	// the annotation once consumed. Deliberately disjoint from spec.paused
	// and AnnotationManualStateAt: a reload must never disturb the pause
	// intent or the schedule conflict resolution (rule B).
	AnnotationReloadRequestedAt = "waas.xorhub.io/reload-requested-at"
)

// IdentityAnnotations lists the annotations covered by the trusted-writer
// contract: immutable after creation and rejected from untrusted callers.
var IdentityAnnotations = []string{AnnotationUsername, AnnotationGroups, AnnotationRole}

// Platform labels stamped on every object the operator manages (workloads,
// services, PVCs, bootstrapped namespaces). Shared between the operator
// (stamping), the webhook (namespace-ownership enforcement) and the
// api-server; user metadata can never carry these keys (pkg/metakeys).
const (
	// LabelManagedBy marks operator-managed objects
	// (app.kubernetes.io/managed-by = waas-operator).
	LabelManagedBy = "app.kubernetes.io/managed-by"

	// LabelWorkspace carries the owning Workspace CR name.
	LabelWorkspace = "waas.xorhub.io/workspace"

	// LabelWorkspaceNamespace carries the namespace of the Workspace CR
	// itself (the platform namespace). Needed on cross-namespace workloads,
	// where owner references are illegal: the controller maps watch events
	// back to the CR through this label.
	LabelWorkspaceNamespace = "waas.xorhub.io/workspace-namespace"

	// LabelOwner carries the platform user (UUID) owning the object. On a
	// bootstrapped namespace it is the ownership proof the webhook checks
	// before letting a workspace target it.
	LabelOwner = "waas.xorhub.io/owner"

	// LabelDeletedOwner marks, on a Secret of the platform namespace, the
	// account id of a user the api-server just deleted. The operator reads
	// it to reclaim that owner's empty personal namespaces (a later account
	// of the same name gets another id and would be refused there), then
	// removes the Secret. Written only once the account row is gone.
	LabelDeletedOwner = "waas.xorhub.io/deleted-owner"

	// ManagerName is the LabelManagedBy value.
	ManagerName = "waas-operator"

	// LabelRetained marks a home PVC detached from a deleted workspace
	// ("true"). The volume stays the user's property (LabelOwner) and
	// keeps counting against their storage quota until deleted or adopted
	// by a new workspace (spec.homeVolumeName).
	LabelRetained = "waas.xorhub.io/retained"

	// AnnotationOriginWorkspace preserves, on a retained volume, the
	// display name of the workspace it came from (provenance in the
	// volumes dashboards).
	AnnotationOriginWorkspace = "waas.xorhub.io/origin-workspace"

	// AnnotationRetainedAt is the RFC3339 timestamp of the detachment.
	AnnotationRetainedAt = "waas.xorhub.io/retained-at"
)

// WorkspaceKeyOf reads the Workspace an object is labeled for (empty
// name: none): the CR name from the workspace label, the CR namespace
// from the workspace-namespace label, falling back to the object's own
// namespace for legacy objects, which always sit beside their CR.
func WorkspaceKeyOf(obj metav1.Object) types.NamespacedName {
	labels := obj.GetLabels()
	ns := labels[LabelWorkspaceNamespace]
	if ns == "" {
		ns = obj.GetNamespace()
	}
	return types.NamespacedName{Namespace: ns, Name: labels[LabelWorkspace]}
}
