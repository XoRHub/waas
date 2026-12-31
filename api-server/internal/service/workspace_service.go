package service

// This file owns creation, listing/fetching and deletion of workspaces. The
// connect flow lives in workspace_connect.go. Do NOT add new responsibilities
// here: they live in a dedicated workspace_<feature>.go satellite (see
// workspace_events.go, workspace_resize.go, workspace_lifecycle.go).

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/util/retry"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/shared/auth"
)

// WorkspaceService is the business logic around Workspace CRs: quota, RBAC
// scoping, lifecycle actions and desktop connections. It only ever creates
// CRs — the operator turns them into pods/VMs.
type WorkspaceService struct {
	kube      client.Client
	namespace string
	users     repository.UserRepository
	sessions  repository.SessionRepository
	audit     *AuditService
	signer    *auth.Signer
	// templates resolves a caller-supplied template name, scoped to what
	// the caller may see.
	templates *TemplateService

	// remotes resolves remote-workspace sessions in ConnectionInfo; nil
	// in deployments without the feature (older tests, minimal wiring).
	remotes repository.RemoteWorkspaceRepository

	// exec runs the fixed waas-resize command in workspace pods
	// (pods/exec); nil in dev mode — the resize endpoint answers 503.
	exec PodExecutor

	// defaultNamespacePattern is the operator-wide placement pattern
	// (WAAS_DEFAULT_NAMESPACE_PATTERN); empty = built-in. Must match the
	// operator/webhook value (one Helm values key feeds both).
	defaultNamespacePattern string

	issuer        string
	connectionTTL time.Duration
	// desktopsHost is config.DesktopsHost, for ConnectResult.
	desktopsHost string
	// sharedOrigin is config.DesktopsSharedOrigin.
	sharedOrigin bool
}

// WithDesktopsHost wires the desktops' own hostname (same optional-setter
// style as WithRemoteWorkspaces).
func (s *WorkspaceService) WithDesktopsHost(host string) *WorkspaceService {
	s.desktopsHost = host
	return s
}

// WithSharedOrigin accepts annex pages on the portal's own origin (same
// optional-setter style as WithRemoteWorkspaces); refused by default.
func (s *WorkspaceService) WithSharedOrigin(allowed bool) *WorkspaceService {
	s.sharedOrigin = allowed
	return s
}

// WithDefaultNamespacePattern wires the global placement pattern (same
// optional-setter style as WithRemoteWorkspaces).
func (s *WorkspaceService) WithDefaultNamespacePattern(pattern string) *WorkspaceService {
	s.defaultNamespacePattern = pattern
	return s
}

func NewWorkspaceService(kube client.Client, namespace string, users repository.UserRepository,
	sessions repository.SessionRepository, audit *AuditService, signer *auth.Signer,
	templates *TemplateService, issuer string, connectionTTL time.Duration) *WorkspaceService {
	return &WorkspaceService{
		kube: kube, namespace: namespace, users: users, sessions: sessions,
		audit: audit, signer: signer, templates: templates, issuer: issuer, connectionTTL: connectionTTL,
	}
}

// WithRemoteWorkspaces wires the remote registry into the connection
// resolver (kept out of the constructor to leave existing call sites
// untouched).
func (s *WorkspaceService) WithRemoteWorkspaces(remotes repository.RemoteWorkspaceRepository) *WorkspaceService {
	s.remotes = remotes
	return s
}

// CreateWorkspaceInput is the user-facing creation payload.
type CreateWorkspaceInput struct {
	Name        string `json:"name"`
	TemplateRef string `json:"templateRef"`
	DisplayName string `json:"displayName"`
	// OwnerID is read only to be refused when it names someone else: a
	// workspace is created by its owner, whatever the caller's role.
	OwnerID string `json:"ownerId,omitempty"`
	// Resources is the user-chosen sizing ("cpu"/"memory" quantities).
	// Bounds are enforced by the admission webhook, not here.
	Resources map[string]string `json:"resources"`
	// Overrides are template deviations (env, security contexts, volumes,
	// protocol...). Passed verbatim to the CR: the admission webhook is
	// the single judge of what this creator may override.
	Overrides *waasv1alpha2.WorkspaceOverrides `json:"overrides,omitempty"`
	// TargetNamespace overrides the template's placement pattern (needs
	// the "placement" override right; ownership is webhook-enforced).
	// Empty = the template pattern resolved for the owner.
	TargetNamespace string `json:"targetNamespace,omitempty"`
	// HomeVolumeName reattaches a RETAINED volume as this workspace's
	// home ("start from an existing volume"). The webhook enforces
	// ownership, namespace and retained state.
	HomeVolumeName string `json:"homeVolumeName,omitempty"`
	// Paused creates the workspace without starting it: it takes no
	// maxRunningWorkspaces slot until resumed.
	Paused bool `json:"paused,omitempty"`
}

// List returns the caller's own workspaces (all=false — the personal
// "My Workspaces" listing, admins included: their role never widens this
// view), or every workspace in the namespace for the admin fleet
// (all=true, /admin route only). Same contract as ListRetainedVolumes.
func (s *WorkspaceService) List(ctx context.Context, actor Actor, all bool) ([]model.Workspace, error) {
	opts := []client.ListOption{client.InNamespace(s.namespace)}
	if !all {
		opts = append(opts, client.MatchingLabels{waasv1alpha2.LabelOwner: actor.ID})
	}
	list := &waasv1alpha2.WorkspaceList{}
	if err := s.kube.List(ctx, list, opts...); err != nil {
		return nil, fmt.Errorf("listing workspaces: %w", err)
	}
	// One template list feeds the protocol/userParams enrichment of every
	// workspace row (best-effort: nil template just means no enrichment).
	templates := map[string]*waasv1alpha2.WorkspaceTemplate{}
	tplList := &waasv1alpha2.WorkspaceTemplateList{}
	tplErr := s.kube.List(ctx, tplList, client.InNamespace(s.namespace))
	if tplErr == nil {
		for i := range tplList.Items {
			templates[tplList.Items[i].Name] = &tplList.Items[i]
		}
	}
	policies, policiesErr := s.policies(ctx)
	// Owners give their rights and (fleet listing only, it groups by owner)
	// their names.
	ownerOf := ownerLookup(ctx, s.users)
	out := make([]model.Workspace, 0, len(list.Items))
	for i := range list.Items {
		ws := workspaceToModel(&list.Items[i], templates[list.Items[i].Spec.TemplateRef], policies)
		owner := ownerOf(ws.OwnerID)
		if all && owner != nil {
			ws.OwnerUsername, ws.OwnerDisplayName = owner.Username, owner.DisplayName
		}
		offerSettings(&ws, &list.Items[i], templates[list.Items[i].Spec.TemplateRef], owner, policies)
		offerUserParams(&ws, templates[list.Items[i].Spec.TemplateRef], paramRightsOf(owner, policies, policiesErr))
		out = append(out, ws)
	}
	if all && tplErr == nil {
		s.flagOversizedHomes(ctx, list.Items, tplList.Items, out)
	}
	return out, nil
}

// ownerLookup finds users once each per request. Best-effort: a deleted
// owner is nil.
func ownerLookup(ctx context.Context, users repository.UserRepository) func(id string) *model.User {
	cache := map[string]*model.User{}
	return func(id string) *model.User {
		u, ok := cache[id]
		if !ok {
			u, _ = users.FindByID(ctx, id)
			cache[id] = u
		}
		return u
	}
}

// flagOversizedHomes gives the admin fleet the real size of the home
// volumes larger than their template's. It lists every home PVC: not for
// user-facing paths. Best-effort, the listing stands without it.
func (s *WorkspaceService) flagOversizedHomes(ctx context.Context, items []waasv1alpha2.Workspace,
	templates []waasv1alpha2.WorkspaceTemplate, rows []model.Workspace) {
	volumes, err := policy.ListHomeVolumes(ctx, s.kube, "")
	if err != nil {
		slog.Warn("checking home volume sizes failed", "error", err)
		return
	}
	inv := policy.NewInventory(items, templates, volumes)
	type oversized struct {
		declared resource.Quantity
		over     map[string]resource.Quantity
	}
	byTemplate := map[string]oversized{}
	for i := range rows {
		ws := &rows[i]
		found, ok := byTemplate[ws.TemplateRef]
		if !ok {
			found.declared, found.over = inv.OversizedHomes(ws.TemplateRef)
			byTemplate[ws.TemplateRef] = found
		}
		if size, ok := found.over[ws.Name]; ok && ws.HomeVolume != nil {
			ws.HomeVolume.Size, ws.HomeVolume.TemplateSize = size.String(), found.declared.String()
		}
	}
}

// Create stamps a new Workspace CR after checking quota.
func (s *WorkspaceService) Create(ctx context.Context, actor Actor, in CreateWorkspaceInput) (*model.Workspace, error) {
	if in.OwnerID != "" && in.OwnerID != actor.ID {
		return nil, apierror.BadRequest("ownerId: a workspace can only be created for yourself")
	}
	owner, err := s.users.FindByID(ctx, actor.ID)
	if err != nil {
		if errors.Is(err, repository.ErrUserNotFound) {
			return nil, apierror.NotFound("owner user not found")
		}
		return nil, fmt.Errorf("looking up owner %s: %w", actor.ID, err)
	}
	if in.TemplateRef == "" {
		return nil, apierror.BadRequest("templateRef is required")
	}
	// Same guard as UpdateOverrides: override env entries are literal-only
	// (the webhook is the canonical barrier; this is the early 400).
	if in.Overrides != nil {
		if err := rejectValueFromEnv(in.Overrides.Env); err != nil {
			return nil, err
		}
	}

	// The API path requires the template to exist up front (kubectl/GitOps
	// users get the more permissive eventually-consistent behavior instead).
	// A template the caller may not see answers like a missing one.
	tpl, err := s.templates.fetchVisible(ctx, actor, in.TemplateRef)
	if err != nil {
		if apierror.IsNotFound(err) {
			return nil, apierror.BadRequest(fmt.Sprintf("template %q does not exist", in.TemplateRef))
		}
		return nil, err
	}

	name := in.Name
	if name == "" {
		name = generateWorkspaceName(owner.Username)
	}
	if errs := validation.IsDNS1123Subdomain(name); len(errs) > 0 {
		return nil, apierror.BadRequest("name must be a valid DNS-1123 subdomain")
	}
	// The name is also the value of the label that ties the workload to
	// its workspace.
	if len(name) > validation.LabelValueMaxLength {
		return nil, apierror.BadRequest(fmt.Sprintf("name must be at most %d characters", validation.LabelValueMaxLength))
	}

	// Placement + workload naming are resolved HERE, once, and frozen into
	// the spec (the webhook enforces immutability and ownership; it
	// recomputes the same precedence chain — template pattern > global
	// pattern > built-in — so UI display and enforcement cannot diverge).
	targetNamespace := in.TargetNamespace
	if targetNamespace == "" {
		targetNamespace, err = s.resolveDefaultNamespace(tpl, owner, in.DisplayName)
		if err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("template placement: %v", err))
		}
	}
	workloadName, err := s.resolveWorkloadName(ctx, name, in.DisplayName, targetNamespace)
	if err != nil {
		return nil, err
	}

	// Quota and catalog rules are enforced by the admission webhook (the
	// single enforcement point shared with kubectl), not re-implemented
	// here. The identity annotations below feed its policy resolution:
	// the webhook only accepts them because this service's SA is a
	// configured trusted writer, and freezes them afterwards.
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{
			Name:        name,
			Namespace:   s.namespace,
			Labels:      map[string]string{waasv1alpha2.LabelOwner: owner.ID},
			Annotations: identityAnnotations(owner),
		},
		Spec: waasv1alpha2.WorkspaceSpec{
			TemplateRef:     in.TemplateRef,
			Owner:           owner.ID,
			DisplayName:     in.DisplayName,
			Overrides:       in.Overrides,
			TargetNamespace: targetNamespace,
			WorkloadName:    workloadName,
			HomeVolumeName:  in.HomeVolumeName,
		},
	}
	if in.Paused {
		setPaused(ws, true)
	}
	// The creator's platform role: it lets the webhook grant admins full
	// override rights on any template.
	ws.Annotations[waasv1alpha2.AnnotationRole] = actor.Role
	rr, err := requirementsFrom(in.Resources)
	if err != nil {
		return nil, err
	}
	ws.Spec.Resources = rr
	if err := rejectUnknownSettings(ws, tpl); err != nil {
		return nil, err
	}
	if err := s.kube.Create(ctx, ws); err != nil {
		if apierrors.IsAlreadyExists(err) {
			return nil, apierror.Conflict(fmt.Sprintf("workspace %q already exists", name))
		}
		return nil, s.refused(ctx, actor, name, fmt.Errorf("creating workspace %s: %w", name, err))
	}
	detail := "name=" + name
	if len(in.Resources) > 0 {
		sizing := make([]string, 0, len(in.Resources))
		for _, k := range slices.Sorted(maps.Keys(in.Resources)) {
			sizing = append(sizing, k+"="+in.Resources[k])
		}
		detail += " resources=" + strings.Join(sizing, ",")
	}
	s.audit.Record(ctx, actor, "workspace.created", "workspace", string(ws.UID), detail)
	// Overrides get their own audit line: "who deviated from the template,
	// on what" must be answerable without diffing CRs. Values are omitted
	// on purpose (an env override may carry a credential).
	if summary := overridesSummary(in.Overrides); summary != "" {
		s.audit.Record(ctx, actor, "workspace.overrides_applied", "workspace", string(ws.UID),
			"name="+name+" "+summary)
	}
	m := s.view(ctx, ws, tpl)
	return &m, nil
}

// overridesSummary renders an audit-safe description of template
// deviations: field names and env var NAMES, never values.
func overridesSummary(ov *waasv1alpha2.WorkspaceOverrides) string {
	if ov == nil {
		return ""
	}
	var parts []string
	if len(ov.Env) > 0 {
		names := make([]string, 0, len(ov.Env))
		for _, e := range ov.Env {
			names = append(names, e.Name)
		}
		parts = append(parts, "env="+strings.Join(names, ","))
	}
	if ov.SecurityContext != nil {
		parts = append(parts, "securityContext")
	}
	if ov.PodSecurityContext != nil {
		parts = append(parts, "podSecurityContext")
	}
	if len(ov.Volumes) > 0 || len(ov.VolumeMounts) > 0 {
		parts = append(parts, fmt.Sprintf("volumes=%d mounts=%d", len(ov.Volumes), len(ov.VolumeMounts)))
	}
	if len(ov.NodeSelector) > 0 {
		parts = append(parts, "nodeSelector")
	}
	if len(ov.Tolerations) > 0 {
		parts = append(parts, "tolerations")
	}
	if ov.Protocol != "" {
		parts = append(parts, "protocol="+ov.Protocol)
	}
	if len(ov.ProtocolSettings) > 0 {
		parts = append(parts, "protocolSettings="+strings.Join(slices.Sorted(maps.Keys(ov.ProtocolSettings)), ","))
	}
	if ov.Schedule != nil {
		parts = append(parts, "schedule")
	}
	if len(ov.Labels) > 0 {
		parts = append(parts, "labels")
	}
	if len(ov.Annotations) > 0 {
		parts = append(parts, "annotations")
	}
	if len(parts) == 0 {
		return ""
	}
	return "overrides: " + strings.Join(parts, " ")
}

// Get returns one workspace by ID, enforcing ownership for non-admins.
func (s *WorkspaceService) Get(ctx context.Context, actor Actor, id string) (*model.Workspace, error) {
	ws, err := s.fetchByID(ctx, actor, id)
	if err != nil {
		return nil, err
	}
	m := s.view(ctx, ws, s.templateOf(ctx, ws))
	return &m, nil
}

// templateOf resolves a workspace's template, best-effort (nil when gone).
func (s *WorkspaceService) templateOf(ctx context.Context, ws *waasv1alpha2.Workspace) *waasv1alpha2.WorkspaceTemplate {
	tpl := &waasv1alpha2.WorkspaceTemplate{}
	if err := s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: ws.Spec.TemplateRef}, tpl); err != nil {
		return nil
	}
	return tpl
}

// policies lists the namespace's policies.
func (s *WorkspaceService) policies(ctx context.Context) ([]waasv1alpha2.WorkspacePolicy, error) {
	list := &waasv1alpha2.WorkspacePolicyList{}
	if err := s.kube.List(ctx, list, client.InNamespace(s.namespace)); err != nil {
		return nil, fmt.Errorf("listing policies: %w", err)
	}
	return list.Items, nil
}

// view is the model of one workspace, with the params its owner may override.
func (s *WorkspaceService) view(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) model.Workspace {
	policies, policiesErr := s.policies(ctx)
	owner, _ := s.users.FindByID(ctx, ws.Spec.Owner)
	m := workspaceToModel(ws, tpl, policies)
	offerSettings(&m, ws, tpl, owner, policies)
	offerUserParams(&m, tpl, paramRightsOf(owner, policies, policiesErr))
	return m
}

// Delete removes the Workspace CR; the operator tears down compute. keepVolume carries the user's home-volume
// choice: true (the default) detaches it as a retained volume — still
// owned, still counted against the storage quota; false stamps the
// explicit opt-in annotation the operator's finalizer requires before
// deleting user state. No volume is ever deleted without that opt-in.
// asAdmin skips the ownership check (the /admin route middleware already
// guarantees the role) and marks the audit line — fleet cleanup of any
// user's workspace, same contract as DeleteRetainedVolume.
func (s *WorkspaceService) Delete(ctx context.Context, actor Actor, id string, keepVolume, asAdmin bool) error {
	fetch := func() (*waasv1alpha2.Workspace, error) {
		if asAdmin {
			return s.findByUID(ctx, id)
		}
		return s.fetchByID(ctx, actor, id)
	}
	var ws *waasv1alpha2.Workspace
	homeUnknown := false
	err := retry.RetryOnConflict(retry.DefaultRetry, func() error {
		var err error
		if ws, err = fetch(); err != nil {
			return err
		}
		stamped := ws.Annotations[waasv1alpha2.AnnotationDeleteHome] == "true"
		// Already being deleted with its home: the operator may have erased it.
		homeUnknown = homeUnknown || (keepVolume && stamped && !ws.DeletionTimestamp.IsZero())
		// A delete that failed can leave its stamp behind, and the operator
		// would still erase the home on it.
		if stamped == keepVolume {
			setDeleteHome(ws, !keepVolume)
			if err := s.kube.Update(ctx, ws); err != nil {
				return s.refused(ctx, actor, id, fmt.Errorf("updating workspace %s: %w", ws.Name, err))
			}
		}
		only := client.Preconditions{UID: &ws.UID}
		if keepVolume {
			// An erase request may stamp the workspace since the read above.
			only.ResourceVersion = &ws.ResourceVersion
		}
		if err := s.kube.Delete(ctx, ws, only); err != nil {
			if !keepVolume {
				s.dropDeleteHome(ctx, id)
			}
			return fmt.Errorf("deleting workspace %s: %w", ws.Name, err)
		}
		return nil
	})
	if apierrors.IsConflict(err) {
		return apierror.Conflict("workspace was modified concurrently; retry the request")
	}
	if err != nil {
		return err
	}
	// Close the workspace's open sessions NOW rather than leaving them
	// "active" on a dead target. Failure is logged, not returned: the CR
	// is already gone, and the session sweeper re-covers this on its next
	// pass (it also covers kubectl/ArgoCD deletions that never hit this
	// code path).
	if n, err := s.sessions.EndAllForWorkspace(ctx, string(ws.UID), time.Now().UTC()); err != nil {
		slog.Error("ending sessions of deleted workspace failed; the session sweeper will retry",
			"workspace", ws.Name, "error", err)
	} else if n > 0 {
		s.audit.Record(ctx, actor, "session.ended_with_workspace", "workspace", id,
			fmt.Sprintf("name=%s openSessions=%d", ws.Name, n))
	}
	detail := fmt.Sprintf("name=%s keepVolume=%t", ws.Name, keepVolume)
	if homeUnknown {
		detail = fmt.Sprintf("name=%s keepVolume=unknown", ws.Name)
	}
	if asAdmin {
		detail += fmt.Sprintf(" owner=%s via=admin", ws.Spec.Owner)
	}
	s.audit.Record(ctx, actor, "workspace.deleted", "workspace", id, detail)
	return nil
}

// setDeleteHome adds or removes the stamp the operator erases the home on.
func setDeleteHome(ws *waasv1alpha2.Workspace, erase bool) {
	if !erase {
		delete(ws.Annotations, waasv1alpha2.AnnotationDeleteHome)
		return
	}
	if ws.Annotations == nil {
		ws.Annotations = map[string]string{}
	}
	ws.Annotations[waasv1alpha2.AnnotationDeleteHome] = "true"
}

// dropDeleteHome takes the stamp back after a failed delete, best-effort and
// even when the request is gone. A workspace being deleted all the same keeps
// it: the user asked for that erase.
func (s *WorkspaceService) dropDeleteHome(ctx context.Context, id string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	_, err := retryUpdate(ctx, s.kube, "workspace", func() (*waasv1alpha2.Workspace, error) {
		ws, err := s.findByUID(ctx, id)
		if err == nil && !ws.DeletionTimestamp.IsZero() {
			return nil, apierror.NotFound("workspace is being deleted")
		}
		return ws, err
	}, func(ws *waasv1alpha2.Workspace) error {
		setDeleteHome(ws, false)
		return nil
	})
	if err != nil && !apierror.IsNotFound(err) && !apierrors.IsNotFound(err) {
		slog.Error("removing the delete-home stamp of a failed delete failed", "workspace", id, "error", err)
	}
}

// paramRights is what the protocolParams right is judged on: the user as
// they are now, never the identity frozen on a workspace. Shared by connect
// and the workspace views.
type paramRights struct {
	id  policy.Identity
	pol *waasv1alpha2.WorkspacePolicy
}

// paramRightsOf returns nil when the rights are unknown (user or policy
// lookup failed). A nil pol (none matches) means no restriction beyond the
// template, the same contract as CheckOverrides.
func paramRightsOf(user *model.User, policies []waasv1alpha2.WorkspacePolicy, policiesErr error) *paramRights {
	if user == nil || policiesErr != nil {
		return nil
	}
	id := identityFor(user)
	pol, _, _ := policy.Resolve(policies, id)
	return &paramRights{id: id, pol: pol}
}

// identityAnnotations is a user's identity as a workspace carries it.
func identityAnnotations(u *model.User) map[string]string {
	return map[string]string{
		waasv1alpha2.AnnotationUsername: u.Username,
		waasv1alpha2.AnnotationGroups:   strings.Join(u.Groups, ","),
	}
}

// settableSettings lists the settings the identity ws carries may set.
// No policy resolved = no setting rendered by the operator either.
func settableSettings(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, policies []waasv1alpha2.WorkspacePolicy) []string {
	pol, _, denial := policy.Resolve(policies, policy.IdentityOf(ws))
	if denial != nil {
		return nil
	}
	return policy.SettableProtocolSettings(ws, tpl, pol)
}

// offerSettings re-lists the settable settings of a workspace that carries
// the admin role when its owner no longer holds it, the way
// checkChangeAsCaller judges their changes: under the owner's identity of
// today. The stored settings left out are the kept ones. An unknown owner
// changes nothing: the API still refuses what the portal then over-offers.
func offerSettings(m *model.Workspace, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, owner *model.User, policies []waasv1alpha2.WorkspacePolicy) {
	if tpl == nil || owner == nil || owner.Role == auth.RoleAdmin || ws.Annotations[waasv1alpha2.AnnotationRole] != string(auth.RoleAdmin) {
		return
	}
	today := &waasv1alpha2.Workspace{Spec: ws.Spec}
	today.Annotations = identityAnnotations(owner)
	m.SettableProtocolSettings = settableSettings(today, tpl, policies)
	if ws.Spec.Overrides == nil {
		return
	}
	for _, name := range slices.Sorted(maps.Keys(ws.Spec.Overrides.ProtocolSettings)) {
		if !slices.Contains(m.SettableProtocolSettings, name) {
			m.KeptProtocolSettings = append(m.KeptProtocolSettings, name)
		}
	}
}

// offerUserParams fills each protocol's connect-time allow-list. Left nil
// (omitted from the JSON) when unknown, so the portal purges nothing; empty
// when nothing is allowed. Judged as the non-admin owner: the portal ignores
// the list for admins.
func offerUserParams(m *model.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, rights *paramRights) {
	if tpl == nil || rights == nil {
		return
	}
	mayTune := policy.ConnectParamsRight(tpl, rights.pol, rights.id) == nil
	for i := range m.Protocols {
		offered := []string{}
		if entry := tpl.Spec.ProtocolNamed(m.Protocols[i].Name); entry != nil && mayTune {
			offered = append(offered, params.ResolveUserParamNames(entry.Name, entry.UserParams)...)
		}
		m.Protocols[i].ResolvedUserParams = offered
	}
}

func (s *WorkspaceService) fetchByID(ctx context.Context, actor Actor, id string) (*waasv1alpha2.Workspace, error) {
	ws, err := s.findByUID(ctx, id)
	if err != nil {
		return nil, err
	}
	// Ownership is strict, no role bypass — a workspace is a personal,
	// live session (same contract as RemoteWorkspaceService.fetchOwned).
	// Admins manage the fleet through the dedicated /admin routes (list,
	// delete), never by acting inside another user's workspace.
	if ws.Spec.Owner != actor.ID {
		// 404, not 403: don't leak the existence of other users' workspaces.
		return nil, apierror.NotFound("workspace not found")
	}
	return ws, nil
}

func (s *WorkspaceService) findByUID(ctx context.Context, uid string) (*waasv1alpha2.Workspace, error) {
	list := &waasv1alpha2.WorkspaceList{}
	if err := s.kube.List(ctx, list, client.InNamespace(s.namespace)); err != nil {
		return nil, fmt.Errorf("listing workspaces: %w", err)
	}
	for i := range list.Items {
		if string(list.Items[i].UID) == uid {
			return &list.Items[i], nil
		}
	}
	return nil, apierror.NotFound("workspace not found")
}

func workspaceToModel(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, policies []waasv1alpha2.WorkspacePolicy) model.Workspace {
	phase := string(ws.Status.Phase)
	// A CR being deleted keeps its last phase until the finalizer/GC
	// finishes: surface the truth so the portal shows "Terminating"
	// instead of a live-looking card that vanishes seconds later.
	if !ws.DeletionTimestamp.IsZero() {
		phase = string(waasv1alpha2.PhaseTerminating)
	}
	m := model.Workspace{
		ID:                      string(ws.UID),
		Name:                    ws.Name,
		DisplayName:             ws.Spec.DisplayName,
		TemplateRef:             ws.Spec.TemplateRef,
		OwnerID:                 ws.Spec.Owner,
		Phase:                   phase,
		OS:                      string(ws.Status.OS),
		Protocol:                ws.Status.Protocol,
		Paused:                  pauseHolds(ws, tpl, time.Now()),
		CreatedAt:               ws.CreationTimestamp.Time,
		TemplateDrifted:         meta.IsStatusConditionTrue(ws.Status.Conditions, waasv1alpha2.ConditionTemplateDrifted),
		ProtocolSettingsIgnored: meta.IsStatusConditionTrue(ws.Status.Conditions, waasv1alpha2.ConditionProtocolSettingsIgnored),

		Namespace:    ws.Spec.TargetNamespace,
		WorkloadName: ws.Spec.WorkloadName,
	}
	for _, p := range ws.Status.Protocols {
		m.Protocols = append(m.Protocols, model.WorkspaceProtocol{
			Name: p.Name, Port: p.Port, Default: p.Default,
		})
	}
	m.HomeDeletionPending = ws.HomeDeletionPending()
	// Home volume: what the deletion dialog announces. The name is the
	// authoritative status one (adopted volumes included); the size is the
	// template's (display-only — enforcement reads the PVC), until the admin
	// fleet listing replaces it on an oversized volume.
	if pvcName := ws.Status.PVCName; pvcName != "" {
		vol := &model.HomeVolumeInfo{Name: pvcName}
		if tpl != nil {
			if size, ok := tpl.Spec.HomeClaimTemplate().Spec.Resources.Requests[corev1.ResourceStorage]; ok {
				vol.Size = size.String()
			}
		}
		m.HomeVolume = vol
	}
	if tpl != nil {
		if len(m.Protocols) == 0 {
			// Not provisioned yet: surface the template's declared
			// protocols so the UI can already offer the choice.
			def := tpl.Spec.DefaultProtocol()
			for _, p := range tpl.Spec.Protocols {
				m.Protocols = append(m.Protocols, model.WorkspaceProtocol{
					Name: p.Name, Port: p.Port, Default: p.Name == def.Name,
				})
			}
		}
		for i := range m.Protocols {
			if entry := tpl.Spec.ProtocolNamed(m.Protocols[i].Name); entry != nil {
				// Connect-time forms get the RESOLVED allow-list (flat
				// names, cat: expanded server-side); the raw list rides
				// along for symmetry with the template projection.
				// The locked params are the session's inherited values
				// (ConnectionInfo merges them under the user's overrides):
				// the forms label their "Default" option with them.
				m.Protocols[i].Params = entry.Params
				m.Protocols[i].UserParams = entry.UserParams
				m.Protocols[i].ExposeAudioPort = entry.ExposeAudioPort
			}
		}
		m.SettableProtocolSettings = settableSettings(ws, tpl, policies)
		// Effective schedule: the workspace override wins over the
		// template's (the webhook vetted the override right).
		m.Schedule = tpl.Spec.Schedule
	}
	if ws.Spec.Overrides != nil && ws.Spec.Overrides.Schedule != nil {
		m.Schedule = ws.Spec.Overrides.Schedule
	}
	if nt := ws.Status.NextTransition; nt != nil {
		m.NextTransition = &model.ScheduledTransition{Time: nt.Time.Time, Up: nt.Up}
	}
	// Runtime deviations: what the runtime settings tab edits. Resources
	// echo the requests as the {"cpu","memory"} strings the PATCH accepts.
	runtime := &model.WorkspaceRuntime{}
	if ov := ws.Spec.Overrides; ov != nil {
		runtime.Env = ov.Env
		runtime.NodeSelector = ov.NodeSelector
		runtime.Tolerations = ov.Tolerations
		runtime.Labels = ov.Labels
		runtime.Annotations = ov.Annotations
		runtime.Schedule = ov.Schedule
		runtime.ProtocolSettings = ov.ProtocolSettings
	}
	if ws.Spec.Resources != nil {
		runtime.Resources = map[string]string{}
		for name, qty := range ws.Spec.Resources.Requests {
			runtime.Resources[string(name)] = qty.String()
		}
	}
	if !reflect.DeepEqual(*runtime, model.WorkspaceRuntime{}) {
		m.Runtime = runtime
	}
	if m.Phase == "" {
		m.Phase = string(waasv1alpha2.PhasePending)
	}
	for _, cond := range ws.Status.Conditions {
		if cond.Type == waasv1alpha2.ConditionReady && cond.Status != metav1.ConditionTrue {
			m.Message = cond.Message
		}
	}
	// A refused workload write says more than the phase does, on a
	// Running desktop too. A Failed one may have crashed since: the cause
	// comes first, unless it is the refusal itself.
	if cond := meta.FindStatusCondition(ws.Status.Conditions, waasv1alpha2.ConditionWorkloadUpdateRejected); cond != nil {
		if m.Phase != string(waasv1alpha2.PhaseFailed) || m.Message == "" {
			m.Message = cond.Message
		} else if m.Message != cond.Message {
			m.Message += " — " + cond.Message
		}
	}
	return m
}

// refused turns the workspace webhook's denial of a write into the
// caller's 403, audited; any other error comes back untouched.
func (s *WorkspaceService) refused(ctx context.Context, actor Actor, target string, err error) error {
	denial, ok := policyDenial(err)
	if !ok {
		return err
	}
	s.audit.Record(ctx, actor, "workspace.denied", "workspace", target, denial)
	return apierror.Forbidden(denial)
}

// policyDenial extracts the governance webhook's message from a
// Forbidden admission error, so the portal shows "denied by policy X:
// quota reached (3/3)" instead of a raw Kubernetes error dump.
func policyDenial(err error) (string, bool) {
	if !apierrors.IsForbidden(err) {
		return "", false
	}
	msg := err.Error()
	// The webhook formats denials as `[Reason] message`; keep that tail.
	if idx := strings.Index(msg, "["); idx >= 0 {
		msg = msg[idx:]
	}
	return msg, true
}

// resolveDefaultNamespace applies the placement precedence chain for one
// creation: template pattern > global pattern > built-in.
func (s *WorkspaceService) resolveDefaultNamespace(tpl *waasv1alpha2.WorkspaceTemplate, owner *model.User, displayName string) (string, error) {
	ws := &waasv1alpha2.Workspace{Spec: waasv1alpha2.WorkspaceSpec{DisplayName: displayName}}
	return policy.ResolvedDefaultNamespace(ws, tpl, identityFor(owner), s.defaultNamespacePattern)
}

// NamespacePreview resolves the namespace a workspace WOULD land in for
// the calling user — what the creation dialog and the template editor
// display. Display-only: creation re-resolves and the webhook re-checks,
// the UI never computes placement on its own.
func (s *WorkspaceService) NamespacePreview(ctx context.Context, actor Actor, templateRef, displayName string) (string, error) {
	owner, err := s.users.FindByID(ctx, actor.ID)
	if err != nil {
		return "", apierror.NotFound("user not found")
	}
	// Hidden and missing templates answer the same 404.
	tpl, err := s.templates.fetchVisible(ctx, actor, templateRef)
	if err != nil {
		return "", err
	}
	return s.resolveDefaultNamespace(tpl, owner, displayName)
}

// resolveWorkloadName derives the frozen workload name from the display
// name (fallback: the CR name), deterministically suffixed when the
// sanitized form is already taken in the target namespace. Two distinct
// display names that normalize identically ("Zoé" / "zoe") therefore get
// distinct Deployments.
func (s *WorkspaceService) resolveWorkloadName(ctx context.Context, crName, displayName, targetNamespace string) (string, error) {
	base := displayName
	if base == "" {
		base = crName
	}
	// Reserve room for the "-xxxxx" collision suffix.
	candidate := naming.SanitizeWithLimit(base, naming.MaxLabel-6)

	all := &waasv1alpha2.WorkspaceList{}
	if err := s.kube.List(ctx, all, client.InNamespace(s.namespace)); err != nil {
		return "", fmt.Errorf("listing workspaces: %w", err)
	}
	effectiveNS := targetNamespace
	if effectiveNS == "" {
		effectiveNS = s.namespace
	}
	taken := func(name string) bool {
		for i := range all.Items {
			sib := &all.Items[i]
			if sib.EffectiveTargetNamespace() == effectiveNS && sib.EffectiveWorkloadName() == name {
				return true
			}
		}
		// A PVC squatting "<name>-home" also takes the name: a retained
		// volume (possibly another user's, in a shared namespace) or the
		// terminating volume of a just-deleted same-named workspace —
		// reusing it would make the operator adopt or mount a volume this
		// workspace has no right to.
		pvc := &corev1.PersistentVolumeClaim{}
		err := s.kube.Get(ctx, client.ObjectKey{Namespace: effectiveNS, Name: name + "-home"}, pvc)
		return err == nil
	}
	if !taken(candidate) {
		return candidate, nil
	}
	suffixed := candidate + naming.Suffix(crName)
	if taken(suffixed) {
		return "", apierror.Conflict(fmt.Sprintf("workload name %q is already in use in namespace %q", suffixed, effectiveNS))
	}
	return suffixed, nil
}

func generateWorkspaceName(username string) string {
	sanitized := strings.ToLower(username)
	sanitized = strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' {
			return r
		}
		return '-'
	}, sanitized)
	sanitized = strings.Trim(sanitized, "-")
	if sanitized == "" {
		sanitized = "user"
	}
	if len(sanitized) > 40 {
		sanitized = sanitized[:40]
	}
	return fmt.Sprintf("%s-%s", sanitized, uuid.NewString()[:8])
}
