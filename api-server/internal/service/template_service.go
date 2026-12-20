package service

import (
	"context"
	"fmt"
	"slices"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"sigs.k8s.io/controller-runtime/pkg/client"

	corev1 "k8s.io/api/core/v1"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/metakeys"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/schedule"
	"github.com/xorhub/waas/shared/auth"
)

// TemplateService manages WorkspaceTemplate CRs. Templates live in the
// cluster only (GitOps-first): kubectl-applied and API-created templates are
// the same objects.
type TemplateService struct {
	kube      client.Client
	namespace string
	audit     *AuditService
	// governance decides which templates a non-admin may see.
	governance *GovernanceService
}

func NewTemplateService(kube client.Client, namespace string, audit *AuditService, governance *GovernanceService) *TemplateService {
	return &TemplateService{kube: kube, namespace: namespace, audit: audit, governance: governance}
}

// TemplateInput is the create/update payload. It deliberately reuses the
// CR types (corev1.EnvVar, WorkspaceWorkload) for the pod-spec facets:
// the API accepts exactly what the CR schema accepts, so new CR fields
// never need a parallel DTO — the "no duplicated schema" decision.
type TemplateInput struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Description string `json:"description"`
	// Logo is the CR field verbatim (https URL, `file:<path>`, or
	// dashboard-icons slug) — unvalidated here, like on the CR.
	Logo               string `json:"logo,omitempty"`
	OS                 string `json:"os"`
	Image              string `json:"image"`
	Port               int32  `json:"port"`
	HomeSize           string `json:"homeSize"`
	HomeMountPath      string `json:"homeMountPath,omitempty"`
	KasmVNCShowSidebar bool   `json:"kasmvncShowSidebar,omitempty"`
	// KasmVNCConfig is the raw ~/.vnc/kasmvnc.yaml content (opaque,
	// admin-only; requires a kasmvnc protocol entry).
	KasmVNCConfig    string            `json:"kasmvncConfig,omitempty"`
	StorageClassName string            `json:"storageClassName"`
	Requests         map[string]string `json:"requests"`
	Limits           map[string]string `json:"limits"`

	// Env is the CR field verbatim — valueFrom/secretKeyRef included, so
	// credentials can reference Secrets instead of carrying literals.
	Env []corev1.EnvVar `json:"env,omitempty"`
	// Workload is the CR field verbatim (kind, security contexts,
	// volumes, nodeSelector, tolerations, serviceAccountName).
	Workload *waasv1alpha1.WorkspaceWorkload `json:"workload,omitempty"`

	Protocols []TemplateProtocolInput `json:"protocols,omitempty"`
	Overrides *TemplateOverridesInput `json:"overrides,omitempty"`

	// Schedule is the CR field verbatim (timezone + uptime/downtime crons).
	Schedule *waasv1alpha1.WorkspaceSchedule `json:"schedule,omitempty"`

	// Placement is the CR field verbatim (target-namespace pattern,
	// namespace metadata, cleanup policy).
	Placement *waasv1alpha1.WorkspacePlacement `json:"placement,omitempty"`

	// HomeVolume is the CR field verbatim (home PVC labels/annotations,
	// e.g. Longhorn recurring-job enrollment).
	HomeVolume *waasv1alpha1.WorkspaceHomeVolume `json:"homeVolume,omitempty"`
}

// TemplateProtocolInput mirrors WorkspaceProtocol.
type TemplateProtocolInput struct {
	Name    string            `json:"name"`
	Port    int32             `json:"port"`
	Default bool              `json:"default"`
	Params  map[string]string `json:"params,omitempty"`
	// UserParams entries are exact parameter names or cat: category
	// selectors — stored on the CR verbatim (the raw list is the
	// configuration being edited).
	UserParams           []string `json:"userParams,omitempty"`
	CredentialsSecretRef string   `json:"credentialsSecretRef,omitempty"`
	ExposeAudioPort      bool     `json:"exposeAudioPort,omitempty"`
}

// TemplateOverridesInput mirrors TemplateOverrides.
type TemplateOverridesInput struct {
	AllowedFields []string `json:"allowedFields,omitempty"`
	Owner         string   `json:"owner,omitempty"`
}

// visible returns the templates the actor may see. Admins see everything.
// A user sees the templates whose image their policy allows (same
// computation as the catalog, so the list is exactly what the admission
// webhook would accept), plus the ones their existing workspaces
// reference: a workspace outlives a policy change and its card and
// settings still resolve its template.
func (s *TemplateService) visible(ctx context.Context, actor Actor) ([]waasv1alpha1.WorkspaceTemplate, error) {
	if actor.Role == string(auth.RoleAdmin) {
		list := &waasv1alpha1.WorkspaceTemplateList{}
		if err := s.kube.List(ctx, list, client.InNamespace(s.namespace)); err != nil {
			return nil, fmt.Errorf("listing workspace templates: %w", err)
		}
		return list.Items, nil
	}
	allowed, templatesByEntry, templates, err := s.governance.allowedCatalog(ctx, actor)
	if err != nil {
		return nil, err
	}
	visible := map[string]bool{}
	for i := range allowed {
		for _, name := range templatesByEntry[allowed[i].Name] {
			visible[name] = true
		}
	}
	workspaces := &waasv1alpha1.WorkspaceList{}
	if err := s.kube.List(ctx, workspaces, client.InNamespace(s.namespace),
		client.MatchingLabels{ownerLabel: actor.ID}); err != nil {
		return nil, fmt.Errorf("listing workspaces: %w", err)
	}
	for i := range workspaces.Items {
		visible[workspaces.Items[i].Spec.TemplateRef] = true
	}
	return slices.DeleteFunc(templates, func(tpl waasv1alpha1.WorkspaceTemplate) bool {
		return !visible[tpl.Name]
	}), nil
}

// fetchVisible loads one template on behalf of the actor: a template the
// actor may not see answers the same 404 as a missing one (no existence
// leak). Every endpoint resolving a caller-supplied template name goes
// through here.
func (s *TemplateService) fetchVisible(ctx context.Context, actor Actor, name string) (*waasv1alpha1.WorkspaceTemplate, error) {
	if actor.Role == string(auth.RoleAdmin) {
		return s.fetch(ctx, name)
	}
	templates, err := s.visible(ctx, actor)
	if err != nil {
		return nil, err
	}
	for i := range templates {
		if templates[i].Name == name {
			return &templates[i], nil
		}
	}
	return nil, templateNotFound(name)
}

// List returns the templates the actor may see (see visible).
func (s *TemplateService) List(ctx context.Context, actor Actor) ([]model.WorkspaceTemplate, error) {
	templates, err := s.visible(ctx, actor)
	if err != nil {
		return nil, err
	}
	out := make([]model.WorkspaceTemplate, 0, len(templates))
	for i := range templates {
		out = append(out, templateToModel(&templates[i]))
	}
	return out, nil
}

// Get returns one template the actor may see (see fetchVisible).
func (s *TemplateService) Get(ctx context.Context, actor Actor, name string) (*model.WorkspaceTemplate, error) {
	tpl, err := s.fetchVisible(ctx, actor, name)
	if err != nil {
		return nil, err
	}
	m := templateToModel(tpl)
	return &m, nil
}

func (s *TemplateService) Create(ctx context.Context, actor Actor, in TemplateInput) (*model.WorkspaceTemplate, error) {
	if errs := validation.IsDNS1123Subdomain(in.Name); in.Name == "" || len(errs) > 0 {
		return nil, apierror.BadRequest("name must be a valid DNS-1123 subdomain")
	}
	spec, err := specFromInput(in)
	if err != nil {
		return nil, err
	}
	tpl := &waasv1alpha1.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: in.Name, Namespace: s.namespace},
		Spec:       *spec,
	}
	if err := s.kube.Create(ctx, tpl); err != nil {
		if apierrors.IsAlreadyExists(err) {
			return nil, apierror.Conflict(fmt.Sprintf("template %q already exists", in.Name))
		}
		return nil, fmt.Errorf("creating template %s: %w", in.Name, err)
	}
	s.audit.Record(ctx, actor, "workspace_template.created", "workspace_template", in.Name, "")
	m := templateToModel(tpl)
	return &m, nil
}

func (s *TemplateService) Update(ctx context.Context, actor Actor, name string, in TemplateInput) (*model.WorkspaceTemplate, error) {
	tpl, err := s.fetch(ctx, name)
	if err != nil {
		return nil, err
	}
	in.Name = name
	spec, err := specFromInput(in)
	if err != nil {
		return nil, err
	}
	tpl.Spec = *spec
	if err := s.kube.Update(ctx, tpl); err != nil {
		return nil, fmt.Errorf("updating template %s: %w", name, err)
	}
	s.audit.Record(ctx, actor, "workspace_template.updated", "workspace_template", name, "")
	m := templateToModel(tpl)
	return &m, nil
}

func (s *TemplateService) Delete(ctx context.Context, actor Actor, name string) error {
	tpl, err := s.fetch(ctx, name)
	if err != nil {
		return err
	}

	// Refuse to delete a template still referenced by workspaces.
	workspaces := &waasv1alpha1.WorkspaceList{}
	if err := s.kube.List(ctx, workspaces, client.InNamespace(s.namespace)); err != nil {
		return fmt.Errorf("listing workspaces: %w", err)
	}
	for i := range workspaces.Items {
		if workspaces.Items[i].Spec.TemplateRef == name {
			return apierror.Conflict(fmt.Sprintf("template %q is used by workspace %q", name, workspaces.Items[i].Name))
		}
	}

	if err := s.kube.Delete(ctx, tpl); err != nil {
		return fmt.Errorf("deleting template %s: %w", name, err)
	}
	s.audit.Record(ctx, actor, "workspace_template.deleted", "workspace_template", name, "")
	return nil
}

func (s *TemplateService) fetch(ctx context.Context, name string) (*waasv1alpha1.WorkspaceTemplate, error) {
	tpl := &waasv1alpha1.WorkspaceTemplate{}
	err := s.kube.Get(ctx, types.NamespacedName{Namespace: s.namespace, Name: name}, tpl)
	if apierrors.IsNotFound(err) {
		return nil, templateNotFound(name)
	}
	if err != nil {
		return nil, fmt.Errorf("fetching template %s: %w", name, err)
	}
	return tpl, nil
}

func templateNotFound(name string) error {
	return apierror.NotFound(fmt.Sprintf("template %q not found", name))
}

func specFromInput(in TemplateInput) (*waasv1alpha1.WorkspaceTemplateSpec, error) {
	if in.DisplayName == "" || in.Image == "" {
		return nil, apierror.BadRequest("displayName and image are required")
	}
	os := waasv1alpha1.OSType(in.OS)
	if os != waasv1alpha1.OSLinux && os != waasv1alpha1.OSWindows {
		return nil, apierror.BadRequest("os must be linux or windows")
	}
	spec := &waasv1alpha1.WorkspaceTemplateSpec{
		DisplayName: in.DisplayName,
		Description: in.Description,
		Logo:        in.Logo,
		OS:          os,
		Image:       in.Image,
		Port:        in.Port,
		Env:         in.Env,
		Workload:    in.Workload,
	}
	if in.HomeMountPath != "" {
		if !strings.HasPrefix(in.HomeMountPath, "/") {
			return nil, apierror.BadRequest("homeMountPath must be an absolute path")
		}
		spec.HomeMountPath = in.HomeMountPath
	}
	spec.KasmVNCConfig = in.KasmVNCConfig
	spec.KasmVNCShowSidebar = in.KasmVNCShowSidebar
	if in.HomeSize != "" {
		qty, err := resource.ParseQuantity(in.HomeSize)
		if err != nil {
			return nil, apierror.BadRequest("homeSize must be a valid quantity (e.g. 10Gi)")
		}
		spec.HomeSize = &qty
	}
	if in.StorageClassName != "" {
		sc := in.StorageClassName
		spec.StorageClassName = &sc
	}
	requests, err := resourceList(in.Requests)
	if err != nil {
		return nil, err
	}
	limits, err := resourceList(in.Limits)
	if err != nil {
		return nil, err
	}
	spec.Resources = corev1.ResourceRequirements{Requests: requests, Limits: limits}

	// Protocols: same registry and structural gates as the admission
	// webhook, but with 400s and field-level messages instead of a
	// denied kubectl apply.
	seen := map[string]bool{}
	defaults := 0
	for _, p := range in.Protocols {
		if p.Name == "" || p.Port <= 0 {
			return nil, apierror.BadRequest("each protocol needs a name and a port")
		}
		if seen[p.Name] {
			return nil, apierror.BadRequest(fmt.Sprintf("protocol %q is declared twice", p.Name))
		}
		seen[p.Name] = true
		if p.Default {
			defaults++
		}
		if v := params.ValidateTemplateParams(p.Name, p.Params); v != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s].params: %v", p.Name, v))
		}
		if v := params.ValidateUserParamNames(p.Name, p.UserParams); v != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s].userParams: %v", p.Name, v))
		}
		// Same gates as the admission webhook, same wording: a KubeVirt
		// VM runs no kasmweb image, and in-cluster RDP only exists for
		// those VMs.
		if p.Name == string(waasv1alpha1.ProtocolKasmVNC) && os == waasv1alpha1.OSWindows {
			return nil, apierror.BadRequest("protocol kasmvnc is not available on windows templates")
		}
		if p.Name == string(waasv1alpha1.ProtocolRDP) && os != waasv1alpha1.OSWindows {
			return nil, apierror.BadRequest("protocol rdp is only available on windows templates: in-cluster RDP is served by KubeVirt Windows VMs, linux templates use vnc or kasmvnc")
		}
		// Same gate as the admission webhook: the PulseAudio port only
		// serves guacd's VNC audio path.
		if p.ExposeAudioPort && p.Name != string(waasv1alpha1.ProtocolVNC) {
			return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s].exposeAudioPort: only the vnc protocol can expose the PulseAudio port", p.Name))
		}
		spec.Protocols = append(spec.Protocols, waasv1alpha1.WorkspaceProtocol{
			Name:                 p.Name,
			Port:                 p.Port,
			Default:              p.Default,
			Params:               p.Params,
			UserParams:           p.UserParams,
			CredentialsSecretRef: p.CredentialsSecretRef,
			ExposeAudioPort:      p.ExposeAudioPort,
		})
	}
	if defaults > 1 {
		return nil, apierror.BadRequest("at most one protocol may be marked default")
	}
	// kasmvnc is exclusive: it bypasses guacd, and its generated-password
	// mechanism clashes with the vnc/rdp one (same pod-copy Secret name).
	// Same message as the webhook so the admin sees one vocabulary.
	if seen[string(waasv1alpha1.ProtocolKasmVNC)] && len(seen) > 1 {
		return nil, apierror.BadRequest("protocol kasmvnc cannot be combined with vnc/rdp: it bypasses guacd and must be the template's only protocol")
	}
	if spec.AudioPortExposed() {
		for _, p := range spec.Protocols {
			if p.Port == waasv1alpha1.PulseAudioPort {
				return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s].port: %d collides with the exposed PulseAudio port", p.Name, waasv1alpha1.PulseAudioPort))
			}
		}
	}

	// kasmvncConfig gates, same as the admission webhook but with a clean
	// 400 and the reason — an admission denial would otherwise reach the
	// admin as a wrapped 500. The clipboard DLP and watermark keys are
	// policy-owned; the managed-key list is shared with the webhook
	// (operator/pkg/kasmcfg).
	hasKasm := seen[string(waasv1alpha1.ProtocolKasmVNC)]
	if in.KasmVNCConfig != "" {
		if !hasKasm {
			return nil, apierror.BadRequest("kasmvncConfig requires a kasmvnc protocol entry")
		}
		if bad, err := kasmcfg.PolicyManagedKeys(in.KasmVNCConfig); err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("kasmvncConfig is %v", err))
		} else if len(bad) > 0 {
			return nil, apierror.BadRequest(fmt.Sprintf(
				"kasmvncConfig must not set %s: these keys are derived from the WorkspacePolicy (clipboard, watermark), not the template",
				strings.Join(bad, ", ")))
		}
	}
	if in.KasmVNCShowSidebar && !hasKasm {
		return nil, apierror.BadRequest("kasmvncShowSidebar requires a kasmvnc protocol entry")
	}
	if hasKasm {
		if bad := kasmcfg.ManagedEnvNames(in.Env); len(bad) > 0 {
			return nil, apierror.BadRequest(fmt.Sprintf(
				"env must not set %s: operator-owned on kasmvnc containers (the kasmweb side services are forced off, PULSE_SERVER points at the kasmvnc-sidecar)",
				strings.Join(bad, ", ")))
		}
	}

	if in.Overrides != nil {
		ov := &waasv1alpha1.TemplateOverrides{Owner: in.Overrides.Owner}
		for _, f := range in.Overrides.AllowedFields {
			field := waasv1alpha1.OverridableField(f)
			if !slices.Contains(waasv1alpha1.AllOverridableFields(), field) {
				return nil, apierror.BadRequest(fmt.Sprintf("unknown overridable field %q (known: %v)",
					f, waasv1alpha1.AllOverridableFields()))
			}
			ov.AllowedFields = append(ov.AllowedFields, field)
		}
		spec.Overrides = ov
	}

	if in.Schedule != nil {
		if v := (schedule.Spec{Timezone: in.Schedule.Timezone, Uptime: in.Schedule.Uptime, Downtime: in.Schedule.Downtime}).Validate(); v != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("schedule: %v", v))
		}
		spec.Schedule = in.Schedule
	}

	// Placement + metadata: same gates as the admission webhook, with
	// 400s instead of a denied apply.
	if in.Placement != nil {
		if in.Placement.Namespace != "" {
			// Static gate, same as the admission webhook: unknown
			// placeholders (typos) fail here with a 400, never resolve to
			// an empty string.
			if err := naming.ValidatePattern(in.Placement.Namespace); err != nil {
				return nil, apierror.BadRequest(fmt.Sprintf("placement.namespace: %v", err))
			}
		}
		if err := metakeys.Check(in.Placement.NamespaceLabels); err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("placement.namespaceLabels: %v", err))
		}
		if err := metakeys.Check(in.Placement.NamespaceAnnotations); err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("placement.namespaceAnnotations: %v", err))
		}
		spec.Placement = in.Placement
	}
	if in.Workload != nil {
		if err := metakeys.Check(in.Workload.Labels); err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("workload.labels: %v", err))
		}
		if err := metakeys.Check(in.Workload.Annotations); err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("workload.annotations: %v", err))
		}
	}
	if in.HomeVolume != nil {
		if err := metakeys.Check(in.HomeVolume.Labels); err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("homeVolume.labels: %v", err))
		}
		if err := metakeys.Check(in.HomeVolume.Annotations); err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("homeVolume.annotations: %v", err))
		}
		spec.HomeVolume = in.HomeVolume
	}
	return spec, nil
}

func resourceList(in map[string]string) (corev1.ResourceList, error) {
	if len(in) == 0 {
		return nil, nil
	}
	out := corev1.ResourceList{}
	for name, value := range in {
		qty, err := resource.ParseQuantity(value)
		if err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("invalid quantity %q for %s", value, name))
		}
		out[corev1.ResourceName(name)] = qty
	}
	return out, nil
}

func templateToModel(tpl *waasv1alpha1.WorkspaceTemplate) model.WorkspaceTemplate {
	m := model.WorkspaceTemplate{
		ID:          string(tpl.UID),
		Name:        tpl.Name,
		DisplayName: tpl.Spec.DisplayName,
		Description: tpl.Spec.Description,
		Logo:        tpl.Spec.Logo,
		OS:          string(tpl.Spec.OS),
		Image:       tpl.Spec.Image,
		Port:        tpl.Spec.DesktopPort(),
		CreatedAt:   tpl.CreationTimestamp.Time,
	}
	if tpl.Spec.HomeSize != nil {
		m.HomeSize = tpl.Spec.HomeSize.String()
	}
	m.HomeMountPath = tpl.Spec.HomeMountPath
	m.KasmVNCConfig = tpl.Spec.KasmVNCConfig
	m.KasmVNCShowSidebar = tpl.Spec.KasmVNCShowSidebar
	if len(tpl.Spec.Resources.Requests) > 0 {
		m.Requests = map[string]string{}
		for name, qty := range tpl.Spec.Resources.Requests {
			m.Requests[string(name)] = qty.String()
		}
	}
	if len(tpl.Spec.Resources.Limits) > 0 {
		m.Limits = map[string]string{}
		for name, qty := range tpl.Spec.Resources.Limits {
			m.Limits[string(name)] = qty.String()
		}
	}
	m.Workload = string(tpl.Spec.WorkloadKindOrDefault())
	m.WorkloadSpec = tpl.Spec.Workload
	m.Env = tpl.Spec.Env
	if tpl.Spec.StorageClassName != nil {
		m.StorageClassName = *tpl.Spec.StorageClassName
	}
	def := tpl.Spec.DefaultProtocol()
	for _, p := range tpl.Spec.EffectiveProtocols() {
		m.Protocols = append(m.Protocols, model.WorkspaceProtocol{
			Name:    p.Name,
			Port:    p.Port,
			Default: p.Name == def.Name,
			Params:  p.Params,
			// Raw list for the editor, resolved list for the connect
			// forms (CreateWorkspaceDialog reads the template model).
			UserParams:           p.UserParams,
			ResolvedUserParams:   params.ResolveUserParamNames(p.Name, p.UserParams),
			CredentialsSecretRef: p.CredentialsSecretRef,
			ExposeAudioPort:      p.ExposeAudioPort,
		})
	}
	if tpl.Spec.Overrides != nil {
		for _, f := range tpl.Spec.Overrides.AllowedFields {
			m.AllowedOverrides = append(m.AllowedOverrides, string(f))
		}
		m.OverridesOwner = tpl.Spec.Overrides.Owner
	}
	m.Schedule = tpl.Spec.Schedule
	m.Placement = tpl.Spec.Placement
	m.HomeVolume = tpl.Spec.HomeVolume
	return m
}
