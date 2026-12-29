package service

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"

	apiequality "k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"sigs.k8s.io/controller-runtime/pkg/client"

	corev1 "k8s.io/api/core/v1"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/metakeys"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/operator/pkg/protocolrules"
	"github.com/xorhub/waas/operator/pkg/schedule"
	"github.com/xorhub/waas/shared/auth"
)

var homeMountPathRE = regexp.MustCompile(waasv1alpha2.HomeMountPathPattern)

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
	Logo string `json:"logo,omitempty"`
	// AllowedGroups is the CR field verbatim (IdP group names).
	AllowedGroups []string `json:"allowedGroups,omitempty"`
	OS            string   `json:"os"`
	Image         string   `json:"image"`
	// The pre-v1alpha2 fields, now under the kasmvnc protocol entry and
	// the homeVolume block: decoded only so a request still setting them
	// is refused with their new place rather than silently dropped
	// (their empty values are accepted, see legacyCarriesData).
	LegacyKasmVNCConfig      json.RawMessage   `json:"kasmvncConfig,omitempty"`
	LegacyKasmVNCShowSidebar json.RawMessage   `json:"kasmvncShowSidebar,omitempty"`
	LegacyHomeSize           json.RawMessage   `json:"homeSize,omitempty"`
	LegacyStorageClassName   json.RawMessage   `json:"storageClassName,omitempty"`
	LegacyHomeMountPath      json.RawMessage   `json:"homeMountPath,omitempty"`
	Requests                 map[string]string `json:"requests"`
	Limits                   map[string]string `json:"limits"`

	// Env is the CR field verbatim — valueFrom/secretKeyRef included, so
	// credentials can reference Secrets instead of carrying literals.
	Env []corev1.EnvVar `json:"env,omitempty"`
	// Workload is the CR field verbatim (kind, security contexts,
	// volumes, nodeSelector, tolerations, serviceAccountName).
	Workload *waasv1alpha2.WorkspaceWorkload `json:"workload,omitempty"`

	// Protocols is required: at least one entry.
	Protocols []TemplateProtocolInput `json:"protocols"`
	Overrides *TemplateOverridesInput `json:"overrides,omitempty"`

	// Schedule is the CR field verbatim (timezone + uptime/downtime crons).
	Schedule *waasv1alpha2.WorkspaceSchedule `json:"schedule,omitempty"`

	// Placement is the CR field verbatim (target-namespace pattern,
	// namespace metadata, cleanup policy).
	Placement *waasv1alpha2.WorkspacePlacement `json:"placement,omitempty"`

	// HomeVolume is the CR field verbatim (mount path and the home PVC's
	// claim template: metadata and the whole PersistentVolumeClaimSpec),
	// except an empty storage class, read as unset (see restHomeVolume).
	HomeVolume *waasv1alpha2.WorkspaceHomeVolume `json:"homeVolume,omitempty"`
	// The pre-v1alpha2 homeVolume.labels/.annotations (see UnmarshalJSON).
	legacyHomeLabels, legacyHomeAnnotations json.RawMessage

	// ImageProfile is the CR field verbatim (user, uid, gid); judged by
	// protocolrules.ValidateTemplate like on the CR.
	ImageProfile *waasv1alpha2.ImageProfile `json:"imageProfile,omitempty"`
}

// UnmarshalJSON also reads the pre-v1alpha2 homeVolume.labels/.annotations,
// which the CR type would drop and so wipe the whole block on a stale
// payload; specFromInput refuses them. The legacy keys stay out of
// HomeVolume and of the read model. The home volume block is free YAML in
// the portal: an unknown (misspelled, misplaced) key is refused, not
// dropped. It is checked first, so that its errors carry their own path.
func (in *TemplateInput) UnmarshalJSON(b []byte) error {
	var raw struct {
		HomeVolume json.RawMessage `json:"homeVolume"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	// The raw fields shadow the embedded ones: one level is decoded at a time.
	var home struct {
		waasv1alpha2.WorkspaceHomeVolume
		EmptyDir            json.RawMessage `json:"emptyDir"`
		VolumeClaimTemplate json.RawMessage `json:"volumeClaimTemplate"`
		Labels              json.RawMessage `json:"labels"`
		Annotations         json.RawMessage `json:"annotations"`
	}
	if err := strictDecode("homeVolume", raw.HomeVolume, &home); err != nil {
		return err
	}
	in.legacyHomeLabels, in.legacyHomeAnnotations = home.Labels, home.Annotations
	if err := strictDecode("homeVolume.emptyDir", home.EmptyDir, &corev1.EmptyDirVolumeSource{}); err != nil {
		var dir struct {
			SizeLimit json.RawMessage `json:"sizeLimit"`
		}
		_ = json.Unmarshal(home.EmptyDir, &dir) // best effort: only to name the field
		return cmp.Or(quantityError("homeVolume.emptyDir.sizeLimit", dir.SizeLimit), err)
	}
	var claim struct {
		Metadata json.RawMessage `json:"metadata"`
		Spec     json.RawMessage `json:"spec"`
	}
	if err := strictDecode("homeVolume.volumeClaimTemplate", home.VolumeClaimTemplate, &claim); err != nil {
		return err
	}
	if err := strictDecode("homeVolume.volumeClaimTemplate.metadata", claim.Metadata, &waasv1alpha2.HomeVolumeMetadata{}); err != nil {
		return err
	}
	const specPath = "homeVolume.volumeClaimTemplate.spec"
	if err := strictDecode(specPath, claim.Spec, &corev1.PersistentVolumeClaimSpec{}); err != nil {
		var spec struct {
			Resources struct {
				Requests map[string]json.RawMessage `json:"requests"`
				Limits   map[string]json.RawMessage `json:"limits"`
			} `json:"resources"`
		}
		_ = json.Unmarshal(claim.Spec, &spec) // best effort: only to name the field
		return cmp.Or(
			quantityError(specPath+".resources.requests.storage", spec.Resources.Requests["storage"]),
			quantityError(specPath+".resources.limits.storage", spec.Resources.Limits["storage"]),
			err)
	}
	type plain TemplateInput // no methods: no recursion
	return json.Unmarshal(b, (*plain)(in))
}

// strictDecode refuses a key v does not know; an absent block passes.
func strictDecode(path string, raw json.RawMessage, v any) error {
	if raw == nil {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

func quantityError(path string, raw json.RawMessage) error {
	if raw != nil && json.Unmarshal(raw, &resource.Quantity{}) != nil {
		return fmt.Errorf("%s must be a valid quantity (e.g. 10Gi)", path)
	}
	return nil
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
	// Config and Options are the CR fields verbatim (the protocol's own
	// config file; its viewer options).
	Config  string            `json:"config,omitempty"`
	Options map[string]string `json:"options,omitempty"`
	// Agent is the CR field verbatim; judged by
	// protocolrules.ValidateTemplate like on the CR.
	Agent *waasv1alpha2.ProtocolAgent `json:"agent,omitempty"`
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
func (s *TemplateService) visible(ctx context.Context, actor Actor) ([]waasv1alpha2.WorkspaceTemplate, error) {
	if actor.Role == string(auth.RoleAdmin) {
		list := &waasv1alpha2.WorkspaceTemplateList{}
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
	workspaces := &waasv1alpha2.WorkspaceList{}
	if err := s.kube.List(ctx, workspaces, client.InNamespace(s.namespace),
		client.MatchingLabels{ownerLabel: actor.ID}); err != nil {
		return nil, fmt.Errorf("listing workspaces: %w", err)
	}
	for i := range workspaces.Items {
		visible[workspaces.Items[i].Spec.TemplateRef] = true
	}
	return slices.DeleteFunc(templates, func(tpl waasv1alpha2.WorkspaceTemplate) bool {
		return !visible[tpl.Name]
	}), nil
}

// fetchVisible loads one template on behalf of the actor: a template the
// actor may not see answers the same 404 as a missing one (no existence
// leak). Every endpoint resolving a caller-supplied template name goes
// through here.
func (s *TemplateService) fetchVisible(ctx context.Context, actor Actor, name string) (*waasv1alpha2.WorkspaceTemplate, error) {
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
	tpl := &waasv1alpha2.WorkspaceTemplate{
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
	// The webhook's home-claim update rules, as a 400.
	if violation := waasv1alpha2.HomeClaimUpdateViolation(&tpl.Spec, spec); violation != "" {
		return nil, apierror.BadRequest(violation)
	}
	tpl.Spec = *spec
	if err := s.kube.Update(ctx, tpl); err != nil {
		return nil, fmt.Errorf("updating template %s: %w", name, err)
	}
	s.audit.Record(ctx, actor, "workspace_template.updated", "workspace_template", name, "")
	m := templateToModel(tpl)
	return &m, nil
}

// restHomeVolume is a template's homeVolume as the REST carries it, in
// both directions: the CR block, where an empty storage class is unset
// (on a PVC "" is not the cluster default but "no class, no dynamic
// provisioning", which a home volume cannot use and the portal never
// means) and a block left with nothing in it is absent.
func restHomeVolume(home *waasv1alpha2.WorkspaceHomeVolume) *waasv1alpha2.WorkspaceHomeVolume {
	if home == nil {
		return nil
	}
	out := home.DeepCopy()
	if claim := out.VolumeClaimTemplate; claim != nil {
		if claim.Spec.StorageClassName != nil && *claim.Spec.StorageClassName == "" {
			claim.Spec.StorageClassName = nil
		}
		// A block with no label and no annotation is absent, never a non-nil
		// empty one: encoding/json would write it as {}.
		if claim.Metadata != nil && claim.Metadata.Empty() {
			claim.Metadata = nil
		}
		if apiequality.Semantic.DeepEqual(*claim, waasv1alpha2.HomeVolumeClaimTemplate{}) {
			out.VolumeClaimTemplate = nil
		}
	}
	if *out == (waasv1alpha2.WorkspaceHomeVolume{}) {
		return nil
	}
	return out
}

func (s *TemplateService) Delete(ctx context.Context, actor Actor, name string) error {
	tpl, err := s.fetch(ctx, name)
	if err != nil {
		return err
	}

	// Refuse to delete a template still referenced by workspaces.
	workspaces := &waasv1alpha2.WorkspaceList{}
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

func (s *TemplateService) fetch(ctx context.Context, name string) (*waasv1alpha2.WorkspaceTemplate, error) {
	tpl := &waasv1alpha2.WorkspaceTemplate{}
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

// legacyCarriesData reports whether a pre-v1alpha2 field holds anything
// but its empty value: a pre-upgrade frontend sends `zero` (or null) on
// every save, which is accepted; any other value is refused.
func legacyCarriesData(raw json.RawMessage, zero string) bool {
	return raw != nil && string(raw) != "null" && string(raw) != zero
}

func specFromInput(in TemplateInput) (*waasv1alpha2.WorkspaceTemplateSpec, error) {
	// Moved fields first: tell the caller about them before the displayName/image/os checks.
	if legacyCarriesData(in.LegacyKasmVNCConfig, `""`) {
		return nil, apierror.BadRequest("kasmvncConfig moved to protocols[].config: set it as the config of the kasmvnc protocol entry")
	}
	if legacyCarriesData(in.LegacyKasmVNCShowSidebar, `false`) {
		return nil, apierror.BadRequest(`kasmvncShowSidebar moved to protocols[].options: set options.showSidebar ("true" or "false") on the kasmvnc protocol entry`)
	}
	for _, moved := range []struct {
		raw             json.RawMessage
		zero, from, now string
	}{
		{in.LegacyHomeSize, `""`, "homeSize", "homeVolume.volumeClaimTemplate.spec.resources.requests.storage"},
		{in.LegacyStorageClassName, `""`, "storageClassName", "homeVolume.volumeClaimTemplate.spec.storageClassName"},
		{in.LegacyHomeMountPath, `""`, "homeMountPath", "homeVolume.mountPath"},
		{in.legacyHomeLabels, `{}`, "homeVolume.labels", "homeVolume.volumeClaimTemplate.metadata.labels"},
		{in.legacyHomeAnnotations, `{}`, "homeVolume.annotations", "homeVolume.volumeClaimTemplate.metadata.annotations"},
	} {
		if legacyCarriesData(moved.raw, moved.zero) {
			return nil, apierror.BadRequest(moved.from + " moved to " + moved.now)
		}
	}
	if in.DisplayName == "" || in.Image == "" {
		return nil, apierror.BadRequest("displayName and image are required")
	}
	os := waasv1alpha2.OSType(in.OS)
	if os != waasv1alpha2.OSLinux && os != waasv1alpha2.OSWindows {
		return nil, apierror.BadRequest("os must be linux or windows")
	}
	spec := &waasv1alpha2.WorkspaceTemplateSpec{
		DisplayName:   in.DisplayName,
		Description:   in.Description,
		Logo:          in.Logo,
		AllowedGroups: in.AllowedGroups,
		OS:            os,
		Image:         in.Image,
		Env:           in.Env,
		Workload:      in.Workload,
		ImageProfile:  in.ImageProfile,
	}
	// The home volume: the admission webhook's refusals, as 400s. Every
	// claim field is passed through; what volumeName, selector and
	// dataSource may point at is the cluster's to control.
	spec.HomeVolume = restHomeVolume(in.HomeVolume)
	if spec.HomeVolume != nil && spec.HomeVolume.MountPath != "" && !homeMountPathRE.MatchString(spec.HomeVolume.MountPath) {
		return nil, apierror.BadRequest("homeVolume.mountPath must be an absolute path of at least 3 characters, without a trailing slash")
	}
	// No previous spec to pass: the REST grandfathers nothing (a stored
	// empty storage class has just been unset by restHomeVolume).
	if violation := waasv1alpha2.HomeClaimViolation(nil, spec); violation != "" {
		return nil, apierror.BadRequest(violation)
	}
	claimMeta := spec.HomeClaimTemplate().Meta()
	if err := metakeys.Check(claimMeta.Labels); err != nil {
		return nil, apierror.BadRequest(fmt.Sprintf("homeVolume.volumeClaimTemplate.metadata.labels: %v", err))
	}
	if err := metakeys.Check(claimMeta.Annotations); err != nil {
		return nil, apierror.BadRequest(fmt.Sprintf("homeVolume.volumeClaimTemplate.metadata.annotations: %v", err))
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

	for _, p := range in.Protocols {
		if p.Name == "" || p.Port <= 0 {
			return nil, apierror.BadRequest("each protocol needs a name and a port")
		}
		spec.Protocols = append(spec.Protocols, waasv1alpha2.WorkspaceProtocol{
			Name:                 p.Name,
			Port:                 p.Port,
			Default:              p.Default,
			Params:               p.Params,
			UserParams:           p.UserParams,
			CredentialsSecretRef: p.CredentialsSecretRef,
			ExposeAudioPort:      p.ExposeAudioPort,
			Config:               p.Config,
			Options:              p.Options,
			Agent:                p.Agent,
		})
	}
	// The admission webhook's own protocol rules, with a clean 400 and the
	// reason: an admission denial would otherwise reach the admin as a
	// wrapped 500.
	if v := protocolrules.ValidateTemplate(spec); v != nil {
		return nil, apierror.BadRequest(v.Message)
	}

	if in.Overrides != nil {
		ov := &waasv1alpha2.TemplateOverrides{Owner: in.Overrides.Owner}
		for _, f := range in.Overrides.AllowedFields {
			field := waasv1alpha2.OverridableField(f)
			if !slices.Contains(waasv1alpha2.AllOverridableFields(), field) {
				return nil, apierror.BadRequest(fmt.Sprintf("unknown overridable field %q (known: %v)",
					f, waasv1alpha2.AllOverridableFields()))
			}
			ov.AllowedFields = append(ov.AllowedFields, field)
		}
		spec.Overrides = ov
	}

	if in.Schedule != nil {
		if v := schedule.FromAPI(in.Schedule).Validate(); v != nil {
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
		if violation := waasv1alpha2.WorkloadContainersViolation(spec); violation != "" {
			return nil, apierror.BadRequest(violation)
		}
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

// Warnings is what a saved template's author should know although the
// save succeeded: the admission webhook's own warnings, for the REST
// caller who never sees those.
func (s *TemplateService) Warnings(ctx context.Context, tpl *model.WorkspaceTemplate) []string {
	var warnings []string
	if warning := tpl.WorkloadSpec.UnboundedContainersWarning(); warning != "" {
		warnings = append(warnings, warning)
	}
	if warning := policy.PodSecurityConflictWarning(tpl.Name, tpl.Placement, func() ([]waasv1alpha2.WorkspaceTemplate, error) {
		list := &waasv1alpha2.WorkspaceTemplateList{}
		err := s.kube.List(ctx, list, client.InNamespace(s.namespace))
		return list.Items, err
	}); warning != "" {
		warnings = append(warnings, warning)
	}
	return warnings
}

func templateToModel(tpl *waasv1alpha2.WorkspaceTemplate) model.WorkspaceTemplate {
	m := model.WorkspaceTemplate{
		ID:            string(tpl.UID),
		Name:          tpl.Name,
		DisplayName:   tpl.Spec.DisplayName,
		Description:   tpl.Spec.Description,
		Logo:          tpl.Spec.Logo,
		AllowedGroups: tpl.Spec.AllowedGroups,
		OS:            string(tpl.Spec.OS),
		Image:         tpl.Spec.Image,
		CreatedAt:     tpl.CreationTimestamp.Time,
	}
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
	// The quota math's own figure (policy.Load adds the same one).
	if cpu, mem := policy.SidecarFootprintOf(tpl).Overhead(); !cpu.IsZero() || !mem.IsZero() {
		m.SidecarOverhead = map[string]string{"cpu": cpu.String(), "memory": mem.String()}
	}
	m.Env = tpl.Spec.Env
	def := tpl.Spec.DefaultProtocol()
	for _, p := range tpl.Spec.Protocols {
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
			Config:               p.Config,
			Options:              p.Options,
			Agent:                p.Agent,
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
	m.HomeVolume = restHomeVolume(tpl.Spec.HomeVolume)
	m.ImageProfile = tpl.Spec.ImageProfile
	return m
}
