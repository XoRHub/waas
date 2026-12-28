package service

// This file owns creation, listing/fetching and deletion of workspaces
// plus their connect flow. Do NOT add new responsibilities here: they
// live in a dedicated workspace_<feature>.go satellite (see
// workspace_events.go, workspace_resize.go, workspace_lifecycle.go).

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/driver"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/internalapi"
	"github.com/xorhub/waas/shared/protocol"
)

const ownerLabel = "waas.xorhub.io/owner"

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
}

// WithDesktopsHost wires the desktops' own hostname (same optional-setter
// style as WithRemoteWorkspaces).
func (s *WorkspaceService) WithDesktopsHost(host string) *WorkspaceService {
	s.desktopsHost = host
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

// ConnectInput is the optional connect-time payload: a protocol choice and
// guacd parameter overrides among the template's user-tunable names. What
// no longer fits is ignored with a warning (see Connect).
type ConnectInput struct {
	Protocol string            `json:"protocol,omitempty"`
	Params   map[string]string `json:"params,omitempty"`
}

// ConnectResult carries what the frontend needs to open the desktop stream.
type ConnectResult struct {
	SessionID       string `json:"sessionId"`
	ConnectionToken string `json:"connectionToken"`
	Protocol        string `json:"protocol"`
	// Capabilities mirror what the token/policy actually enforce, so the
	// in-session overlay can show or grey out its toggles truthfully.
	Capabilities *model.SessionCapabilities `json:"capabilities,omitempty"`
	// DesktopsHost is the hostname the session's page is served at when
	// the protocol's client is a page of the desktop and the platform
	// keeps those on a hostname of their own (a bare hostname: the
	// portal's scheme and port apply). Empty: the portal's.
	DesktopsHost string `json:"desktopsHost,omitempty"`
	// Warnings travel in the response envelope, not in the result.
	Warnings []string `json:"-"`
}

// List returns the caller's own workspaces (all=false — the personal
// "My Workspaces" listing, admins included: their role never widens this
// view), or every workspace in the namespace for the admin fleet
// (all=true, /admin route only). Same contract as ListRetainedVolumes.
func (s *WorkspaceService) List(ctx context.Context, actor Actor, all bool) ([]model.Workspace, error) {
	opts := []client.ListOption{client.InNamespace(s.namespace)}
	if !all {
		opts = append(opts, client.MatchingLabels{ownerLabel: actor.ID})
	}
	list := &waasv1alpha2.WorkspaceList{}
	if err := s.kube.List(ctx, list, opts...); err != nil {
		return nil, fmt.Errorf("listing workspaces: %w", err)
	}
	// One template list feeds the protocol/userParams enrichment of every
	// workspace row (best-effort: nil template just means no enrichment).
	templates := map[string]*waasv1alpha2.WorkspaceTemplate{}
	tplList := &waasv1alpha2.WorkspaceTemplateList{}
	if err := s.kube.List(ctx, tplList, client.InNamespace(s.namespace)); err == nil {
		for i := range tplList.Items {
			templates[tplList.Items[i].Name] = &tplList.Items[i]
		}
	}
	policies, policiesErr := s.policies(ctx)
	// Owners are looked up once per request, for their rights and (fleet
	// listing only, it groups by owner) their username. Best-effort: a
	// deleted owner just leaves the field empty, same as
	// RemoteWorkspaceService.AdminList.
	owners := map[string]*model.User{}
	out := make([]model.Workspace, 0, len(list.Items))
	for i := range list.Items {
		ws := workspaceToModel(&list.Items[i], templates[list.Items[i].Spec.TemplateRef], policies)
		owner, ok := owners[ws.OwnerID]
		if !ok {
			owner, _ = s.users.FindByID(ctx, ws.OwnerID)
			owners[ws.OwnerID] = owner
		}
		if all && owner != nil {
			ws.OwnerUsername = owner.Username
		}
		offerSettings(&ws, &list.Items[i], templates[list.Items[i].Spec.TemplateRef], owner, policies)
		offerUserParams(&ws, templates[list.Items[i].Spec.TemplateRef], paramRightsOf(owner, policies, policiesErr))
		out = append(out, ws)
	}
	return out, nil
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
		targetNamespace, err = s.resolveDefaultNamespace(tpl, owner.Username, owner.ID, in.DisplayName)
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
			Labels:      map[string]string{ownerLabel: owner.ID},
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
		if denial, ok := policyDenial(err); ok {
			s.audit.Record(ctx, actor, "workspace.denied", "workspace", name, denial)
			return nil, apierror.Forbidden(denial)
		}
		return nil, fmt.Errorf("creating workspace %s: %w", name, err)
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

// Delete removes the Workspace CR. The operator tears down compute; the home
// volume is intentionally retained.
// Delete removes a workspace. keepVolume carries the user's home-volume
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
	var err error
	if keepVolume {
		ws, err = fetch()
	} else {
		ws, err = retryUpdate(ctx, s.kube, "workspace", fetch, func(ws *waasv1alpha2.Workspace) error {
			if ws.Annotations == nil {
				ws.Annotations = map[string]string{}
			}
			ws.Annotations[waasv1alpha2.AnnotationDeleteHome] = "true"
			return nil
		})
	}
	if err != nil {
		return err
	}
	if err := s.kube.Delete(ctx, ws); err != nil {
		return fmt.Errorf("deleting workspace %s: %w", ws.Name, err)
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
	if asAdmin {
		detail += fmt.Sprintf(" owner=%s via=admin", ws.Spec.Owner)
	}
	s.audit.Record(ctx, actor, "workspace.deleted", "workspace", id, detail)
	return nil
}

// Connect opens a desktop session: it records the session and issues the
// short-lived connection token the WebSocket proxy will validate before
// dialing guacd. The caller may pick any protocol the template declares
// and override the guacd parameters the template allow-lists.
func (s *WorkspaceService) Connect(ctx context.Context, actor Actor, id string, in ConnectInput) (*ConnectResult, error) {
	ws, err := s.fetchByID(ctx, actor, id)
	if err != nil {
		return nil, err
	}
	if ws.Status.Phase != waasv1alpha2.PhaseRunning {
		return nil, apierror.Conflict(fmt.Sprintf("workspace is %s, not Running", ws.Status.Phase))
	}

	protocol := ws.Status.Protocol
	if in.Protocol != "" {
		protocol = in.Protocol
	}
	// The template is resolved on EVERY connect, not only when overrides
	// need vetting: its locked params (disable-copy/disable-paste) feed
	// the clipboard clamp below even on a plain no-override connect.
	tpl, entry, tplErr := s.templateEntry(ctx, ws, protocol)
	requested := in.Params
	var warnings []string
	// A saved preference outlives what it was saved against: whatever no
	// longer fits is ignored and named, the desktop opens anyway.
	if len(requested) > 0 || in.Protocol != "" {
		// A template gone since Running (the operator has not yet moved the
		// workspace to Pending) is one of those; a failed lookup is not.
		if tplErr != nil && !apierrors.IsNotFound(tplErr) {
			return nil, fmt.Errorf("fetching template %s: %w", ws.Spec.TemplateRef, tplErr)
		}
		if entry == nil && protocol != ws.Status.Protocol {
			warnings = append(warnings, protocolFallbackWarning(protocol, ws.Status.Protocol, requested))
			protocol, requested = ws.Status.Protocol, nil
			entry = tpl.Spec.ProtocolNamed(protocol) // empty spec when the template is gone
		}
	}
	var applied map[string]string
	switch {
	case len(requested) == 0:
	case entry == nil:
		warnings = append(warnings, paramsNotApplied(slices.Sorted(maps.Keys(requested)),
			fmt.Sprintf("the workspace's template no longer describes protocol %q", protocol)))
	default:
		// Locked parameters stay locked (the template's userParams expanded
		// to flat names — cat: selectors resolved — admins bypass it).
		isAdmin := actor.Role == string(auth.RoleAdmin)
		allowList := params.ResolveUserParamNames(protocol, entry.UserParams)
		if !isAdmin {
			var denied []string
			requested, denied = s.delegatedParams(ctx, actor, tpl, protocol, allowList, requested)
			warnings = append(warnings, denied...)
		}
		// The registry gates what remains, names AND values: platform-owned
		// parameters are dropped for everyone.
		var invalid []string
		applied, invalid = validParams(requested, func(one map[string]string) *params.Violation {
			return params.ValidateUserOverrides(protocol, one, allowList, isAdmin)
		})
		warnings = append(warnings, invalid...)
	}

	session := &model.Session{
		ID:            uuid.NewString(),
		UserID:        actor.ID,
		WorkspaceID:   string(ws.UID),
		WorkspaceName: ws.Name,
		Protocol:      protocol,
		ClientIP:      actor.ClientIP,
		StartedAt:     time.Now().UTC(),
		Params:        applied,
	}
	if err := s.sessions.Create(ctx, session); err != nil {
		return nil, fmt.Errorf("recording session: %w", err)
	}
	result, err := s.connectResult(ctx, actor, ws, session, tpl, entry)
	if err != nil {
		return nil, err
	}
	result.Warnings = warnings
	s.audit.Record(ctx, actor, "session.started", "session", session.ID, "workspace="+ws.Name+" protocol="+protocol)
	return result, nil
}

// RefreshConnectionToken mints a fresh connection token for one of the
// caller's OPEN sessions, with the grants re-resolved: the kasmvnc data
// plane authenticates every request with the token (as a session cookie),
// and a desktop outlives the token's TTL many times over — without this
// the client's own reconnect and the Files section stop working a few
// minutes in. Same scope as Connect: the workspace's owner, who also
// started the session; an ended session is 409 like ConnectionInfo. No
// audit line — the session was audited when it started, and this runs
// every few minutes for its whole lifetime.
func (s *WorkspaceService) RefreshConnectionToken(ctx context.Context, actor Actor, id, sessionID string) (*ConnectResult, error) {
	ws, err := s.fetchByID(ctx, actor, id)
	if err != nil {
		return nil, err
	}
	session, err := s.sessions.FindByID(ctx, sessionID)
	if err != nil && !errors.Is(err, repository.ErrSessionNotFound) {
		return nil, fmt.Errorf("finding session %s: %w", sessionID, err)
	}
	// Another workspace's or another user's session: not found, never a
	// 403 that confirms the id exists.
	if err != nil || session.WorkspaceID != string(ws.UID) || session.UserID != actor.ID {
		return nil, apierror.NotFound("session not found")
	}
	if session.EndedAt != nil {
		return nil, apierror.Conflict("session already ended")
	}
	tpl, entry, _ := s.templateEntry(ctx, ws, session.Protocol)
	return s.connectResult(ctx, actor, ws, session, tpl, entry)
}

// templateEntry resolves the workspace's template and the protocol entry
// a session uses on it; tplErr is the template lookup's outcome. entry is
// nil when the lookup failed or the template no longer declares protocol.
func (s *WorkspaceService) templateEntry(ctx context.Context, ws *waasv1alpha2.Workspace, protocol string) (tpl *waasv1alpha2.WorkspaceTemplate, entry *waasv1alpha2.WorkspaceProtocol, tplErr error) {
	tpl = &waasv1alpha2.WorkspaceTemplate{}
	tplErr = s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: ws.Spec.TemplateRef}, tpl)
	if tplErr == nil {
		entry = tpl.Spec.ProtocolNamed(protocol)
	}
	return tpl, entry, tplErr
}

// connectResult resolves the connecting user's grants and signs the
// session's connection token: the one minting path, so a refreshed token
// carries exactly what a fresh connect would.
//
// Clipboard rights come from the CONNECTING user's policy. On guacd
// protocols they travel inside the token and wwt enforces them per
// tunnel (disable-copy/disable-paste). On kasmvnc there is no guacd
// tunnel: the operator bakes the same policy decision into the
// container's kasmvnc.yaml (data_loss_prevention), so the grant here is
// only reported as capabilities for the overlay — the container is what
// actually enforces it. The two agree on personal kasmvnc workspaces
// (owner == connecting user); the operator follows the workspace owner
// because container-level DLP is one-per-workload.
//
// The policy grant is then clamped by the session's effective
// disable-copy/disable-paste params — template values overlaid with
// the vetted connect-time overrides, the same precedence guacd sees
// via ConnectionInfo. Params only ever restrict, never grant. A
// template that failed to resolve, or no longer declares the protocol
// (its locks are unknown), fails closed like every other resolution
// failure here: session yes, clipboard no.
// File transfer rides the same resolution: policy-only (no params
// clamp it), carried in the token and the capabilities for the
// routes that will enforce it. A template whose waas-agent does not
// serve the session (turned off on kasmvnc, not declared on vnc)
// drops the rights the agent alone serves (file transfer and audio on
// kasmvnc, file transfer on vnc), from the token as from the
// capabilities; so does a desktop whose pod runs without the sidecar.
func (s *WorkspaceService) connectResult(ctx context.Context, actor Actor, ws *waasv1alpha2.Workspace, session *model.Session, tpl *waasv1alpha2.WorkspaceTemplate, entry *waasv1alpha2.WorkspaceProtocol) (*ConnectResult, error) {
	grants := resolvePolicyGrants(ctx, s.kube, s.namespace, s.users, actor)
	if entry == nil {
		// Rights are dropped; the idle bound is an obligation and stays,
		// when the policy resolved (none otherwise, see resolvePolicyGrants).
		grants = driver.Grants{IdleDisconnectAfter: grants.IdleDisconnectAfter}
	} else {
		grants.Clipboard = clampClipboardGrant(grants.Clipboard, mergeParams(entry.Params, session.Params))
		grants = grants.WithoutAgent(entry, s.agentServes(ctx, ws, tpl, entry.Name))
	}
	token, err := s.signer.Sign(auth.NewConnectionClaims(s.issuer, actor.ID, session.ID, string(ws.UID), grants.Clipboard, grants.Files, grants.Audio, s.connectionTTL))
	if err != nil {
		return nil, fmt.Errorf("issuing connection token: %w", err)
	}
	drv := driver.For(session.Protocol)
	capabilities := drv.Capabilities(grants)
	if entry != nil {
		drv.Extras(tpl, capabilities)
	}
	return &ConnectResult{
		SessionID:       session.ID,
		ConnectionToken: token,
		Protocol:        session.Protocol,
		Capabilities:    capabilities,
		DesktopsHost:    s.desktopsHost,
	}, nil
}

// EffectiveProtocolConfig returns the config the operator actually
// materialized for one of this workspace's protocols (kasmvnc's
// kasmvnc.yaml): the per-workspace ConfigMap built by the operator from
// the protocol driver's RenderConfig (admin template config + policy
// enforcement) and mounted read-only in the pod. This is what a "show me
// the applied config" view must display — the template's raw field alone
// misses the policy layer. Same authorization scope as Get: strictly
// the workspace's owner, like every by-ID action. The ConfigMap is
// addressed with the SAME CRD naming helpers the operator uses
// (EffectiveWorkloadName/EffectiveTargetNamespace), never a re-derived
// convention. One 404 for every "nothing to show": a protocol the
// workspace's template does not declare (or a template that is gone), a
// protocol with no config, a ConfigMap not reconciled yet.
func (s *WorkspaceService) EffectiveProtocolConfig(ctx context.Context, actor Actor, id, protocolName string) (string, error) {
	ws, err := s.fetchByID(ctx, actor, id)
	if err != nil {
		return "", err
	}
	notFound := apierror.NotFound(fmt.Sprintf("this workspace has no configuration for protocol %q", protocolName))
	_, entry, tplErr := s.templateEntry(ctx, ws, protocolName)
	if tplErr != nil && !apierrors.IsNotFound(tplErr) {
		return "", fmt.Errorf("fetching template %s: %w", ws.Spec.TemplateRef, tplErr)
	}
	dataKey := driver.For(protocolName).ConfigMapKey()
	if entry == nil || dataKey == "" {
		return "", notFound
	}
	cm := &corev1.ConfigMap{}
	key := client.ObjectKey{Namespace: ws.EffectiveTargetNamespace(), Name: ws.EffectiveWorkloadName()}
	if err := s.kube.Get(ctx, key, cm); err != nil {
		if apierrors.IsNotFound(err) {
			return "", notFound
		}
		return "", fmt.Errorf("fetching %s config %s/%s: %w", protocolName, key.Namespace, key.Name, err)
	}
	content, ok := cm.Data[dataKey]
	if !ok {
		return "", notFound
	}
	return content, nil
}

// protocolFallbackWarning says a connect used another protocol than asked,
// and that the params tuned for the asked one did not follow.
func protocolFallbackWarning(asked, used string, requested map[string]string) string {
	msg := fmt.Sprintf("protocol %q is no longer offered: connected with %q", asked, used)
	if len(requested) > 0 {
		msg += "; " + paramsNotApplied(slices.Sorted(maps.Keys(requested)), fmt.Sprintf("saved for %q", asked))
	}
	return msg
}

// paramsNotApplied is the warning naming the connect params left out, and why.
func paramsNotApplied(names []string, reason string) string {
	return fmt.Sprintf("connection parameters not applied: %s (%s)", strings.Join(names, ", "), reason)
}

// validParams keeps the params `check` accepts, judged one at a time (the
// validators stop at their first violation), and warns about each other.
func validParams(requested map[string]string, check func(map[string]string) *params.Violation) (map[string]string, []string) {
	kept := map[string]string{}
	var warnings []string
	for _, name := range slices.Sorted(maps.Keys(requested)) {
		if v := check(map[string]string{name: requested[name]}); v != nil {
			warnings = append(warnings, paramsNotApplied([]string{name}, v.Message))
			continue
		}
		kept[name] = requested[name]
	}
	return kept, warnings
}

// delegatedParams keeps what a non-admin may override among a connect's
// params and names the rest in a warning. Dropped, not refused: a saved
// preference outlives its grant, and must not make the desktop unreachable.
func (s *WorkspaceService) delegatedParams(ctx context.Context, actor Actor, tpl *waasv1alpha2.WorkspaceTemplate, protocol string, allowList []string, requested map[string]string) (map[string]string, []string) {
	policies, policiesErr := s.policies(ctx)
	user, userErr := s.users.FindByID(ctx, actor.ID)
	reason := "not user-configurable for protocol " + protocol
	if rights := paramRightsOf(user, policies, policiesErr); rights == nil {
		slog.Error("resolving connection parameter rights failed", "user", actor.ID, "error", errors.Join(userErr, policiesErr))
		allowList, reason = nil, "your rights could not be verified"
	} else if denial := policy.ConnectParamsRight(tpl, rights.pol, rights.id); denial != nil {
		allowList, reason = nil, denial.Message
	}
	kept := map[string]string{}
	var dropped []string
	for _, name := range slices.Sorted(maps.Keys(requested)) {
		if slices.Contains(allowList, name) {
			kept[name] = requested[name]
		} else {
			dropped = append(dropped, name)
		}
	}
	if len(dropped) == 0 {
		return kept, nil
	}
	return kept, []string{paramsNotApplied(dropped, reason)}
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
	id := userIdentity(user)
	pol, _, _ := policy.Resolve(policies, id)
	return &paramRights{id: id, pol: pol}
}

func userIdentity(u *model.User) policy.Identity {
	return policy.Identity{Owner: u.ID, Username: u.Username, Groups: u.Groups}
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

// resolvePolicyGrants reads the connecting user's session rights off
// their WorkspacePolicy: the shared policy resolution used by both
// workspace and remote-workspace connects. The clipboard comes back
// unclamped (the caller applies the session's params). Resolution failure
// (no user record, no matching policy) fails closed on the zero value:
// session yes, rights no. The idle bound goes with it, and that one
// fails open: without a resolved policy nothing declares a bound.
func resolvePolicyGrants(ctx context.Context, kube client.Client, namespace string, users repository.UserRepository, actor Actor) driver.Grants {
	user, err := users.FindByID(ctx, actor.ID)
	if err != nil {
		return driver.Grants{}
	}
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := kube.List(ctx, policies, client.InNamespace(namespace)); err != nil {
		return driver.Grants{}
	}
	pol, _, denial := policy.Resolve(policies.Items, userIdentity(user))
	if denial != nil {
		return driver.Grants{}
	}
	var g driver.Grants
	g.PolicyClipboard.Copy, g.PolicyClipboard.Paste = policy.ClipboardOf(pol)
	g.Clipboard = g.PolicyClipboard
	g.Files.Upload, g.Files.Download = policy.FileTransferOf(pol)
	g.Files.MaxUploadBytes = policy.MaxUploadBytesOf(pol)
	g.Audio.Playback, g.Audio.Microphone = policy.AudioOf(pol)
	g.IdleDisconnectAfter = policy.IdleDisconnectOf(pol)
	return g
}

// clampClipboardGrant applies the disable-copy/disable-paste connection
// parameters on top of the policy grant. Params only ever restrict:
// true forces the direction off whatever the policy says, absent/false
// leaves the policy's decision alone. A malformed value blocks too —
// fail closed, the same doctrine as grant resolution itself.
func clampClipboardGrant(grant auth.ClipboardGrant, params map[string]string) auth.ClipboardGrant {
	if clipboardParamBlocks(params["disable-copy"]) {
		grant.Copy = false
	}
	if clipboardParamBlocks(params["disable-paste"]) {
		grant.Paste = false
	}
	return grant
}

func clipboardParamBlocks(value string) bool {
	if value == "" {
		return false
	}
	block, err := strconv.ParseBool(value)
	return err != nil || block
}

// mergeParams overlays connect-time overrides on the locked base params
// (template entry or remote registration) — the single precedence rule
// shared by the guacd resolution and the clipboard clamp, so wwt
// enforcement and the session menu always see the same effective values.
func mergeParams(base, overrides map[string]string) map[string]string {
	merged := make(map[string]string, len(base)+len(overrides))
	for k, v := range base {
		merged[k] = v
	}
	for k, v := range overrides {
		merged[k] = v
	}
	return merged
}

// EndSession closes a session record (called by the proxy on disconnect via
// the internal API, or by the frontend).
func (s *WorkspaceService) EndSession(ctx context.Context, sessionID string) error {
	if err := s.sessions.End(ctx, sessionID, time.Now().UTC()); err != nil {
		return err
	}
	return nil
}

// HeartbeatSession records that a kasmvnc desktop stream of the session is
// still live (called by wwt on a ticker); the SessionSweeper ends the
// session once the heartbeats stop.
func (s *WorkspaceService) HeartbeatSession(ctx context.Context, sessionID string) error {
	return s.sessions.Touch(ctx, sessionID, time.Now().UTC())
}

// ConnectionInfo resolves a session into the guacd connection parameters.
// Internal endpoint only: this is where desktop credentials would surface,
// so it must never be reachable from outside the cluster.
func (s *WorkspaceService) ConnectionInfo(ctx context.Context, sessionID string) (*internalapi.ConnectionInfo, error) {
	session, err := s.sessions.FindByID(ctx, sessionID)
	if err != nil {
		if errors.Is(err, repository.ErrSessionNotFound) {
			return nil, apierror.NotFound("session not found")
		}
		return nil, fmt.Errorf("finding session %s: %w", sessionID, err)
	}
	if session.EndedAt != nil {
		return nil, apierror.Conflict("session already ended")
	}

	// Remote-workspace sessions resolve against the remote registry, not
	// the cluster: the machine lives outside, guacd dials it directly.
	if session.Kind == model.SessionKindRemote {
		return s.remoteConnectionInfo(ctx, session)
	}

	ws, err := s.findByUID(ctx, session.WorkspaceID)
	if err != nil {
		return nil, err
	}
	if ws.Status.Phase != waasv1alpha2.PhaseRunning || ws.Status.Address == "" {
		return nil, apierror.Conflict("workspace is not running")
	}

	info := &internalapi.ConnectionInfo{
		Protocol: ws.Status.Protocol,
		Hostname: ws.Status.Address,
		Port:     ws.Status.Port,
	}
	// The session may target any protocol the workspace serves, not just
	// the default one recorded in status.
	if session.Protocol != "" && session.Protocol != info.Protocol {
		for _, p := range ws.Status.Protocols {
			if p.Name == session.Protocol {
				info.Protocol, info.Port = p.Name, p.Port
				break
			}
		}
	}
	// Desktop credentials stay server-side: resolved from Secrets only
	// (credentialsSecretRef or the operator-generated fallback) and handed
	// to guacd by the proxy, never exposed to the browser. Literal env
	// passwords in the template/overrides are deliberately NOT read.
	tpl := &waasv1alpha2.WorkspaceTemplate{}
	if err := s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: ws.Spec.TemplateRef}, tpl); err == nil {
		// Template params first (locked), then the session's vetted user
		// overrides.
		entry := tpl.Spec.ProtocolNamed(info.Protocol)
		if entry != nil {
			info.Params = mergeParams(entry.Params, session.Params)
		} else if len(session.Params) > 0 {
			info.Params = session.Params
		}
		// Credentials Secret (username/password): the platform-blessed
		// source. Resolution failure is a hard error —
		// silently connecting with stale credentials would be worse.
		if entry != nil && entry.CredentialsSecretRef != "" {
			if _, err := s.applyCredentialsSecret(ctx, entry.CredentialsSecretRef, info); err != nil {
				return nil, err
			}
		}
	}
	// Generated credentials: when no explicit source provided a password
	// (credentialsSecretRef), the operator generated one; its resolver
	// copy lives next to the CR, under the name the protocol's driver
	// shares with the operator. Resolution failure is a hard error —
	// connecting with a password the pod does not run with would be worse.
	if secret := driver.For(info.Protocol).GeneratedSecretName(ws.Name); secret != "" && info.Password == "" {
		// The operator never generates for a windows VM (it injects
		// nothing into it — the drivers' Credentials report no generated
		// password there), so the Secret lookup below could only fail
		// with a bare NotFound: name the actual fix instead.
		if tpl.Spec.OS == waasv1alpha2.OSWindows {
			return nil, apierror.Conflict(fmt.Sprintf("template %q declares %s on a windows VM without a credentialsSecretRef: the operator injects no credentials into a KubeVirt VM, so the protocol entry must name the Secret holding the VM's own account", tpl.Name, info.Protocol))
		}
		if _, err := s.applyCredentialsSecret(ctx, secret, info); err != nil {
			return nil, err
		}
	}
	profileDefaults(info, tpl.Spec.ImageProfile)
	// Only ever set here, for a desktop pod of this cluster that runs the
	// sidecar: a remote machine has none, and wwt must never send the
	// session password to whatever else listens on port 4800.
	info.Agent = s.agentServes(ctx, ws, tpl, info.Protocol)
	return info, nil
}

// profileDefaults fills the image profile's user: the template's
// imageProfile.user, else the driver default (protocol.Info.DefaultUser)
// — the in-cluster images run a fixed account, only the credential is
// per-workspace. For kasmvnc it is KasmVNC's HTTP Basic user (wwt
// injects it), not a unix account. A credentials Secret with an
// explicit username still wins. A protocol without a default user
// (in-cluster rdp is a windows VM) keeps the Secret's username or none
// (guacd then prompts): the profile invents none. Never applied to a
// remote workspace, whose machine is outside the image contract.
func profileDefaults(info *internalapi.ConnectionInfo, profile *waasv1alpha2.ImageProfile) {
	p, known := protocol.Lookup(info.Protocol)
	if !known || info.Username != "" || p.DefaultUser == "" {
		return
	}
	info.Username = p.DefaultUser
	if profile != nil && profile.User != "" {
		info.Username = profile.User
	}
}

// remoteConnectionInfo resolves a remote-workspace session: target from
// the registry row, credentials from its dedicated Secret, parameters =
// stored params merged with the session's vetted connect-time tweaks.
func (s *WorkspaceService) remoteConnectionInfo(ctx context.Context, session *model.Session) (*internalapi.ConnectionInfo, error) {
	if s.remotes == nil {
		return nil, apierror.NotFound("remote workspaces are not configured on this server")
	}
	rw, err := s.remotes.FindByID(ctx, session.WorkspaceID)
	if errors.Is(err, repository.ErrRemoteWorkspaceNotFound) {
		return nil, apierror.NotFound("remote workspace not found")
	}
	if err != nil {
		return nil, err
	}
	// The session recorded which endpoint was chosen at connect time;
	// resolve port and stored params from that entry (default when the
	// session predates multi-protocol remotes).
	entry := rw.DefaultProtocol()
	if session.Protocol != "" {
		if chosen := rw.ProtocolNamed(session.Protocol); chosen != nil {
			entry = *chosen
		}
	}
	info := &internalapi.ConnectionInfo{
		Protocol: entry.Name,
		Hostname: rw.Hostname,
		Port:     entry.Port,
		Params:   mergeParams(entry.Params, session.Params),
		SFTP:     servesFiles(rw, entry),
	}
	secret, err := s.applyCredentialsSecret(ctx, rw.SecretName, info)
	if err != nil {
		return nil, err
	}
	if p, _ := protocol.Lookup(entry.Name); info.SFTP && p.RemoteSFTPLogin {
		info.SFTPLogin = sftpLogin(secret, entry)
		info.SFTP = info.SFTPLogin != nil
	}
	return info, nil
}

// sftpLogin resolves the SSH side of an endpoint's SFTP from the sftp-*
// keys of its credentials Secret; nil when the Secret holds no complete
// login (the row's key list said otherwise), which turns the SFTP off.
func sftpLogin(secret *corev1.Secret, entry model.RemoteProtocol) *internalapi.SFTPLogin {
	if !sftpLoginStored(func(key string) bool { return len(secret.Data[key]) > 0 }) {
		return nil
	}
	login := &internalapi.SFTPLogin{
		Username:   string(secret.Data[sftpUsernameKey]),
		Password:   string(secret.Data[sftpPasswordKey]),
		PrivateKey: string(secret.Data[sftpPrivateKeyKey]),
		Passphrase: string(secret.Data[sftpPassphraseKey]),
	}
	if entry.SFTP != nil {
		login.Port, login.HostKey = entry.SFTP.Port, entry.SFTP.HostKey
	}
	return login
}

// applyCredentialsSecret loads a protocol's credentials Secret into the
// connection info. Key names follow the guacd vocabulary: username,
// password, private-key, passphrase. One resolver serves cluster and
// remote workspaces alike, which is why the ssh keys are still read
// here: no in-cluster protocol consumes them (vnc and windows rdp are
// username/password only), remote ssh sessions do. It returns the Secret
// for what else a caller reads from it (a remote endpoint's SFTP login).
func (s *WorkspaceService) applyCredentialsSecret(ctx context.Context, name string, info *internalapi.ConnectionInfo) (*corev1.Secret, error) {
	secret := &corev1.Secret{}
	if err := s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: name}, secret); err != nil {
		return nil, fmt.Errorf("resolving credentials secret %s: %w", name, err)
	}
	if v, ok := secret.Data["username"]; ok {
		info.Username = string(v)
	}
	if v, ok := secret.Data["password"]; ok {
		info.Password = string(v)
	}
	if info.Params == nil {
		info.Params = map[string]string{}
	}
	if v, ok := secret.Data["private-key"]; ok {
		info.Params["private-key"] = string(v)
	}
	if v, ok := secret.Data["passphrase"]; ok {
		info.Params["passphrase"] = string(v)
	}
	return secret, nil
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
	// authoritative status one (adopted volumes included); the size comes
	// from the template (display-only — enforcement reads the PVC).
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
func (s *WorkspaceService) resolveDefaultNamespace(tpl *waasv1alpha2.WorkspaceTemplate, username, userID, displayName string) (string, error) {
	pattern := naming.EffectivePattern(tpl.Spec.PlacementNamespacePattern(), s.defaultNamespacePattern)
	return naming.ResolveNamespace(pattern, naming.PatternValues{
		User:         username,
		UserID:       userID,
		Workspace:    displayName,
		TemplateName: tpl.Name,
		OS:           string(tpl.Spec.OS),
	})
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
	return s.resolveDefaultNamespace(tpl, owner.Username, owner.ID, displayName)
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
