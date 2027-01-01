package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"reflect"
	"slices"
	"sort"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/shared/protocol"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
)

// GovernanceService projects the WorkspaceImage/WorkspacePolicy CRDs into
// the portal: the user-facing catalog+quota views and the admin CRUD.
// It reuses the operator's pkg/policy evaluator, so what the portal
// displays is by construction what the webhook will decide.
//
// Admin writes go straight to the Kubernetes API (validated design
// decision): the CRDs are the source of truth, ArgoCD only bootstraps
// the initial catalog/policies and must not self-heal them.
type GovernanceService struct {
	kube      client.Client
	namespace string
	users     repository.UserRepository
	audit     *AuditService
	catalog   repository.CatalogRepository
	syncer    *CatalogSyncWorker
	// waasVersion is the running platform version, the reference the
	// catalog's per-version `waas` ranges are evaluated against. Empty =
	// unknown: no compatibility hint is produced.
	waasVersion string
}

// NewGovernanceService wires the governance projections.
func NewGovernanceService(kube client.Client, namespace string, users repository.UserRepository, audit *AuditService, catalog repository.CatalogRepository) *GovernanceService {
	return &GovernanceService{kube: kube, namespace: namespace, users: users, audit: audit, catalog: catalog}
}

// WithCatalogSyncer enables the admin force-sync endpoint by sharing
// the sync worker — sharing (not a second instance) is what makes the
// worker's mutex actually serialize manual syncs with the ticker.
func (s *GovernanceService) WithCatalogSyncer(w *CatalogSyncWorker) *GovernanceService {
	s.syncer = w
	return s
}

// WithWaaSVersion sets the platform version the discovered images'
// `waas` ranges are evaluated against (DiscoveredImage.Compatible). A
// display hint only — never enforcement.
func (s *GovernanceService) WithWaaSVersion(v string) *GovernanceService {
	s.waasVersion = v
	return s
}

// identityFor resolves the platform identity of a user record, matching
// exactly what the api-server stamps on Workspace CRs.
func identityFor(u *model.User) policy.Identity {
	return policy.Identity{Owner: u.ID, Username: u.Username, Groups: u.Groups}
}

func (s *GovernanceService) fetchAll(ctx context.Context) (*waasv1alpha2.WorkspaceImageList, *waasv1alpha2.WorkspacePolicyList, error) {
	images := &waasv1alpha2.WorkspaceImageList{}
	if err := s.kube.List(ctx, images, client.InNamespace(s.namespace)); err != nil {
		return nil, nil, fmt.Errorf("listing workspace images: %w", err)
	}
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := s.kube.List(ctx, policies, client.InNamespace(s.namespace)); err != nil {
		return nil, nil, fmt.Errorf("listing workspace policies: %w", err)
	}
	return images, policies, nil
}

// allowedCatalog resolves the actor's policy and returns the catalog
// entries it may deploy — the exact set the admission webhook would
// accept — plus, keyed by entry name, the templates each one approves,
// and every template (the list it had to fetch anyway, so callers do not
// list twice). No applicable policy: no entry, not an error (fail-closed).
// Single source of "what this user may see" for both the catalog and the
// template list.
func (s *GovernanceService) allowedCatalog(ctx context.Context, actor Actor) ([]waasv1alpha2.WorkspaceImage, map[string][]string, []waasv1alpha2.WorkspaceTemplate, error) {
	user, err := s.users.FindByID(ctx, actor.ID)
	if err != nil {
		if errors.Is(err, repository.ErrUserNotFound) {
			return nil, nil, nil, apierror.NotFound("user not found")
		}
		return nil, nil, nil, err
	}
	images, policies, err := s.fetchAll(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	return s.catalogOf(ctx, identityFor(user), images.Items, policies.Items)
}

// catalogOf is allowedCatalog for an identity already resolved, over the
// images and policies its caller read: the admin report of a user runs the
// very computation that user's own catalog does.
func (s *GovernanceService) catalogOf(ctx context.Context, id policy.Identity, images []waasv1alpha2.WorkspaceImage, policies []waasv1alpha2.WorkspacePolicy) ([]waasv1alpha2.WorkspaceImage, map[string][]string, []waasv1alpha2.WorkspaceTemplate, error) {
	templates := &waasv1alpha2.WorkspaceTemplateList{}
	if err := s.kube.List(ctx, templates, client.InNamespace(s.namespace)); err != nil {
		return nil, nil, nil, fmt.Errorf("listing templates: %w", err)
	}

	pol, _, denial := policy.Resolve(policies, id)
	if denial != nil {
		return nil, nil, templates.Items, nil
	}
	// Registry entries approve by prefix, so the template→entry
	// association must use the same matcher as enforcement (exact entry
	// wins, then longest registry prefix), keyed by entry name.
	templatesByEntry := map[string][]string{}
	for i := range templates.Items {
		t := &templates.Items[i]
		// Same AND the admission webhook applies after the image check.
		if policy.TemplateAllowed(t, id) != nil {
			continue
		}
		if entry := policy.FindImage(images, t.Spec.Image); entry != nil {
			templatesByEntry[entry.Name] = append(templatesByEntry[entry.Name], t.Name)
		}
	}
	return policy.AllowedImages(images, pol, id), templatesByEntry, templates.Items, nil
}

// Catalog returns the images the actor may deploy, plus the templates
// that use each image.
func (s *GovernanceService) Catalog(ctx context.Context, actor Actor) ([]model.CatalogImage, error) {
	// No policy: empty catalog, not an error — the portal shows
	// "no template available, contact your administrator".
	allowed, templatesByEntry, _, err := s.allowedCatalog(ctx, actor)
	if err != nil {
		return nil, err
	}
	out := make([]model.CatalogImage, 0, len(allowed))
	for i := range allowed {
		m, err := s.imageToModel(ctx, &allowed[i])
		if err != nil {
			return nil, err
		}
		m.Templates = templatesByEntry[allowed[i].Name]
		// The KasmVNC defaults (a ~4 KB file per kasmweb image) only
		// serve the admin template editor, which reads the admin
		// listing; the end-user catalog is fetched by every portal
		// page and must not carry them.
		for j := range m.Discovered {
			m.Discovered[j].KasmVNC = nil
		}
		out = append(out, m)
	}
	return out, nil
}

// Quota returns the actor's applied policy, limits and live consumption.
func (s *GovernanceService) Quota(ctx context.Context, actor Actor) (*model.QuotaStatus, error) {
	user, err := s.users.FindByID(ctx, actor.ID)
	if err != nil {
		if errors.Is(err, repository.ErrUserNotFound) {
			return nil, apierror.NotFound("user not found")
		}
		return nil, err
	}
	images, policies, err := s.fetchAll(ctx)
	if err != nil {
		return nil, err
	}

	id := identityFor(user)
	pol, _, denial := policy.Resolve(policies.Items, id)
	isAdmin := string(user.Role) == "admin"
	if denial != nil {
		// Fail-closed for self-service — but admins keep their feature
		// flags (they bypass policy gates everywhere else too).
		return &model.QuotaStatus{Policy: "", Features: featureFlags(nil, isAdmin)}, nil
	}

	inv, err := policy.ListInventory(ctx, s.kube, s.namespace, user.ID)
	if err != nil {
		return nil, err
	}
	use := usageOf(inv.OwnerLoads(user.ID, nil, nil, images.Items))

	status := &model.QuotaStatus{
		Policy:               pol.Name,
		PolicyPriority:       pol.Spec.Priority,
		MaxWorkspaces:        pol.Spec.Limits.MaxWorkspaces,
		UsedWorkspaces:       use.workspaces,
		MaxRunningWorkspaces: pol.Spec.Limits.MaxRunningWorkspaces,
		RunningWorkspaces:    use.running,
		Used:                 use.used,
		RetainedVolumes:      use.retainedVolumes,
		RetainedStorage:      use.retainedStorage,
		Features:             featureFlags(pol, isAdmin),
	}
	if pol.Spec.Overrides != nil {
		status.AllowedOverrides = []string{}
		for _, f := range pol.Spec.Overrides.AllowedFields {
			status.AllowedOverrides = append(status.AllowedOverrides, string(f))
		}
	}
	status.Limits = aggregateToModel(pol.Spec.Limits.Aggregate)
	if pw := pol.Spec.Limits.PerWorkspace; pw != nil {
		desktop := perWorkspaceToModel(pw)
		status.PerWorkspace = nonEmpty(map[string]string{"cpu": desktop.CPU, "memory": desktop.Memory, "home": desktop.Home})
	}
	status.Defaults = sizeToMap(pol.Spec.Limits.Defaults)
	status.Lifecycle = lifecycleToModel(pol.Spec.Lifecycle)
	return status, nil
}

// featureFlags projects the policy's opt-in features; admins get them
// all regardless of policy.
func featureFlags(pol *waasv1alpha2.WorkspacePolicy, isAdmin bool) map[string]bool {
	return map[string]bool{
		"remoteWorkspaces": isAdmin || policy.RemoteWorkspacesAllowed(pol),
	}
}

// usage is one owner's live consumption (same math as pkg/policy — the
// displayed numbers can never diverge from what the webhook enforces).
type usage struct {
	workspaces int
	// running excludes paused workspaces and retained volumes — the
	// denominator of the maxRunningWorkspaces limit.
	running int
	used    map[string]string
	// retained volumes: already inside used["storage"], broken out so the
	// UI can say "dont X Gi conservés".
	retainedVolumes int
	retainedStorage string
}

// usageOf sums one owner's loads (same math as pkg/policy). Retained
// volumes weigh on storage exactly as in the admission webhook.
func usageOf(loads []policy.Load) usage {
	var cpu, mem, sto, retainedSto = newQty(), newQty(), newQty(), newQty()
	out := usage{}
	for _, l := range loads {
		if !l.Paused {
			cpu.Add(l.CPU)
			mem.Add(l.Memory)
		}
		sto.Add(l.Storage)
		if l.Detached {
			out.retainedVolumes++
			retainedSto.Add(l.Storage)
		} else {
			out.workspaces++
			if !l.Paused {
				out.running++
			}
		}
	}
	out.used = map[string]string{
		"cpu": cpu.String(), "memory": mem.String(), "storage": sto.String(),
	}
	out.retainedStorage = retainedSto.String()
	return out
}

// ---------------------------------------------------------------- admin

// AdminListImages returns the whole catalog, disabled entries included.
func (s *GovernanceService) AdminListImages(ctx context.Context) ([]model.CatalogImage, error) {
	images := &waasv1alpha2.WorkspaceImageList{}
	if err := s.kube.List(ctx, images, client.InNamespace(s.namespace)); err != nil {
		return nil, fmt.Errorf("listing workspace images: %w", err)
	}
	out := make([]model.CatalogImage, 0, len(images.Items))
	for i := range images.Items {
		m, err := s.imageToModel(ctx, &images.Items[i])
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, nil
}

// UpsertImageInput is the admin payload for a catalog entry.
type UpsertImageInput struct {
	// ObjectVersion is only read by an update.
	model.ObjectVersion

	DisplayName string `json:"displayName"`
	Description string `json:"description"`
	// Exactly one of image (exact reference) / registry (prefix
	// approving everything under it) must be set.
	Image    string `json:"image,omitempty"`
	Registry string `json:"registry,omitempty"`
	// TagPolicy: digest | tag (default — :latest rejected) | any.
	TagPolicy string `json:"tagPolicy,omitempty"`
	// ImagePullSecretRef names an existing dockerconfigjson Secret (in
	// the platform workspace namespace) for this entry's registry.
	ImagePullSecretRef string            `json:"imagePullSecretRef,omitempty"`
	Protocols          []string          `json:"protocols"`
	Architectures      []string          `json:"architectures"`
	Enabled            *bool             `json:"enabled"`
	AllowedGroups      []string          `json:"allowedGroups"`
	Defaults           map[string]string `json:"defaults"`
	Min                map[string]string `json:"min"`
	Max                map[string]string `json:"max"`
	// Catalog configures the catalog-manifest sync source
	// (spec.catalog) of a registry-mode entry. Same wire shape as the
	// echo (model.CatalogImage.CatalogSource) so the governance editor
	// round-trips it; an all-empty block — the untouched scaffold —
	// means "no catalog" and maps to nil.
	Catalog *model.CatalogSourceModel `json:"catalog,omitempty"`
}

// catalogSpecFromInput validates the admin catalog payload and maps it
// onto the CRD block, mirroring the CRD's validations (exactly one
// from source; auth only with from.url; a known registryAPI type).
// Empty leaves (the scaffold's zero values, or scaffold keys deep-merged
// into an edited entry) are normalized away first, so an untouched
// block maps to nil instead of failing validation.
func catalogSpecFromInput(in *model.CatalogSourceModel) (*waasv1alpha2.ImageCatalogSpec, error) {
	if in == nil {
		return nil, nil
	}
	url := strings.TrimSpace(in.From.URL)
	cm := in.From.ConfigMapKeyRef
	if cm != nil && cm.Name == "" {
		cm = nil
	}
	sec := in.From.SecretKeyRef
	if sec != nil && sec.Name == "" {
		sec = nil
	}
	reg := in.From.RegistryAPI
	// A block with a url or channel but no type stays "set", so the type
	// check below rejects it instead of silently dropping the catalog.
	if reg != nil && *reg == (model.CatalogRegistryAPI{}) {
		reg = nil
	}
	token := ""
	if in.Auth != nil && in.Auth.BearerToken != nil {
		token = in.Auth.BearerToken.SecretRef
	}

	sources := 0
	for _, set := range []bool{url != "", cm != nil, sec != nil, reg != nil} {
		if set {
			sources++
		}
	}
	if sources == 0 {
		if token != "" {
			return nil, apierror.BadRequest("catalog.auth is only meaningful when catalog.from.url is set")
		}
		return nil, nil // untouched scaffold block = no catalog
	}
	if sources > 1 {
		return nil, apierror.BadRequest("catalog.from must set exactly one of url, configMapKeyRef, secretKeyRef, or registryAPI")
	}
	if token != "" && url == "" {
		return nil, apierror.BadRequest("catalog.auth is only meaningful when catalog.from.url is set")
	}
	if sec != nil && sec.Key == "" {
		return nil, apierror.BadRequest("catalog.from.secretKeyRef.key is required")
	}
	if reg != nil && !slices.Contains(waasv1alpha2.CatalogRegistryAPITypes, waasv1alpha2.CatalogRegistryAPIType(reg.Type)) {
		return nil, apierror.BadRequest("catalog.from.registryAPI.type must be one of " +
			strings.Join(catalogRegistryAPITypeNames(), ", "))
	}

	out := &waasv1alpha2.ImageCatalogSpec{}
	switch {
	case url != "":
		out.From.URL = url
	case cm != nil:
		out.From.ConfigMapKeyRef = &waasv1alpha2.CatalogConfigMapSource{Name: cm.Name, Key: cm.Key}
	case sec != nil:
		out.From.SecretKeyRef = &waasv1alpha2.CatalogSecretSource{Name: sec.Name, Key: sec.Key}
	default:
		out.From.RegistryAPI = &waasv1alpha2.CatalogRegistryAPISource{
			Type: waasv1alpha2.CatalogRegistryAPIType(reg.Type), URL: strings.TrimSpace(reg.URL), Channel: strings.TrimSpace(reg.Channel),
		}
	}
	if token != "" {
		out.Auth = &waasv1alpha2.ImageCatalogAuth{BearerToken: &waasv1alpha2.BearerTokenAuth{SecretRef: token}}
	}
	return out, nil
}

// catalogSourceToModel is the inverse projection (CR spec → wire echo).
func catalogSourceToModel(c *waasv1alpha2.ImageCatalogSpec) *model.CatalogSourceModel {
	out := &model.CatalogSourceModel{From: model.CatalogSourceFrom{URL: c.From.URL}}
	if cm := c.From.ConfigMapKeyRef; cm != nil {
		out.From.ConfigMapKeyRef = &model.CatalogConfigMapRef{Name: cm.Name, Key: cm.Key}
	}
	if sec := c.From.SecretKeyRef; sec != nil {
		out.From.SecretKeyRef = &model.CatalogSecretRef{Name: sec.Name, Key: sec.Key}
	}
	if reg := c.From.RegistryAPI; reg != nil {
		out.From.RegistryAPI = &model.CatalogRegistryAPI{Type: string(reg.Type), URL: reg.URL, Channel: reg.Channel}
	}
	if c.Auth != nil && c.Auth.BearerToken != nil {
		out.Auth = &model.CatalogSourceAuth{BearerToken: &model.CatalogBearerToken{SecretRef: c.Auth.BearerToken.SecretRef}}
	}
	return out
}

// AdminUpsertImage creates or updates a WorkspaceImage.
func (s *GovernanceService) AdminUpsertImage(ctx context.Context, actor Actor, name string, in UpsertImageInput) (*model.CatalogImage, error) {
	return s.writeImage(ctx, actor, name, in, false)
}

// AdminCreateImage creates a WorkspaceImage under a name that must be free.
func (s *GovernanceService) AdminCreateImage(ctx context.Context, actor Actor, name string, in UpsertImageInput) (*model.CatalogImage, error) {
	return s.writeImage(ctx, actor, name, in, true)
}

func (s *GovernanceService) writeImage(ctx context.Context, actor Actor, name string, in UpsertImageInput, createOnly bool) (*model.CatalogImage, error) {
	if name == "" || in.DisplayName == "" || len(in.Protocols) == 0 {
		return nil, apierror.BadRequest("name, displayName and protocols are required")
	}
	if (in.Image == "") == (in.Registry == "") {
		return nil, apierror.BadRequest("exactly one of image (exact reference) or registry (approved prefix) must be set")
	}
	switch waasv1alpha2.ImageTagPolicy(in.TagPolicy) {
	case "", waasv1alpha2.TagPolicyDigest, waasv1alpha2.TagPolicyTag, waasv1alpha2.TagPolicyAny:
	default:
		return nil, apierror.BadRequest("tagPolicy must be one of digest, tag, any")
	}
	spec := waasv1alpha2.WorkspaceImageSpec{
		DisplayName:        in.DisplayName,
		Description:        in.Description,
		Image:              in.Image,
		Registry:           strings.TrimSuffix(in.Registry, "/"),
		TagPolicy:          waasv1alpha2.ImageTagPolicy(in.TagPolicy),
		Enabled:            in.Enabled == nil || *in.Enabled,
		AllowedGroups:      in.AllowedGroups,
		ImagePullSecretRef: in.ImagePullSecretRef,
		Architectures:      in.Architectures,
	}
	// The shared registry is the single source of protocol names — a
	// hand-written switch here was the 4th copy of the list and nearly
	// missed the kasmvnc addition. A remote-only protocol (ssh) is carved
	// out the same way the remote-workspace side carves out kasmvnc: it
	// only exists for off-cluster machines, and the WorkspaceImage CRD
	// enum would reject it with a wrapped admission error instead of
	// this 400.
	allowed := protocol.InClusterNames()
	for _, p := range in.Protocols {
		if info, known := protocol.Lookup(p); known && !info.InCluster() {
			return nil, apierror.BadRequest(fmt.Sprintf("protocol %q only serves remote workspaces; in-cluster images support one of %v", p, allowed))
		}
		if !slices.Contains(allowed, p) {
			return nil, apierror.BadRequest(fmt.Sprintf("unknown protocol %q (must be one of %v)", p, allowed))
		}
		spec.Protocols = append(spec.Protocols, waasv1alpha2.Protocol(p))
	}
	res, err := computeSizes(in.Defaults, in.Min, in.Max)
	if err != nil {
		return nil, err
	}
	spec.Resources = res
	catalog, err := catalogSpecFromInput(in.Catalog)
	if err != nil {
		return nil, err
	}
	spec.Catalog = catalog

	// Creation always syncs; an update only when spec.catalog itself
	// moved — display-field edits must not refetch (same rule as the
	// watch path's source discriminant).
	var needsSync bool
	// A creation goes straight to the create below, which refuses a taken name.
	var img *waasv1alpha2.WorkspaceImage
	if !createOnly {
		img, err = s.updateImage(ctx, name, func(img *waasv1alpha2.WorkspaceImage) error {
			if err := checkVersion(img, in.ObjectVersion); err != nil {
				return err
			}
			// An entry that was not eligible before (exact-image mode, or no
			// catalog block: nothing forbids carrying one) syncs too — this is
			// the first time it ever could, even if the catalog block itself
			// is byte-identical.
			needsSync = !reflect.DeepEqual(img.Spec.Catalog, spec.Catalog) || !catalogSyncEligible(img)
			img.Spec = spec
			return nil
		})
	}
	switch {
	// An image the caller read and that is gone is not created again.
	case createOnly || (apierror.IsNotFound(err) && in.ObjectVersion == model.ObjectVersion{}):
		needsSync = true
		img = &waasv1alpha2.WorkspaceImage{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: s.namespace},
			Spec:       spec,
		}
		if err := s.kube.Create(ctx, img); err != nil {
			if apierrors.IsAlreadyExists(err) {
				return nil, apierror.Conflict(fmt.Sprintf("catalog image %q already exists", name))
			}
			return nil, fmt.Errorf("creating workspace image %s: %w", name, err)
		}
		s.audit.Record(ctx, actor, "catalog.image_created", "workspaceimage", name, "image="+in.Image)
	case err != nil:
		return nil, err
	default:
		s.audit.Record(ctx, actor, "catalog.image_updated", "workspaceimage", name,
			fmt.Sprintf("enabled=%t image=%s", spec.Enabled, in.Image))
	}
	if needsSync {
		// Best-effort synchronous sync (bounded by catalogFetchTimeout),
		// before imageToModel so the response already carries the
		// discovered entries. The CR is valid regardless of its source's
		// health: a fetch failure never fails the PUT — it is audited,
		// logged, and surfaced through status.catalog.lastSyncError,
		// which the response projects.
		if err := s.syncCatalog(ctx, actor, img); err != nil &&
			!errors.Is(err, errCatalogNotEligible) && !errors.Is(err, errCatalogSyncDisabled) {
			slog.Warn("catalog sync on upsert failed", "workspaceImage", name, "error", err)
		}
	}
	m, err := s.imageToModel(ctx, img)
	if err != nil {
		return nil, err
	}
	return &m, nil
}

// updateImage applies mutate to the named catalog image, retrying a
// conflict with the catalog sync worker's status writes on a fresh copy.
func (s *GovernanceService) updateImage(ctx context.Context, name string, mutate func(*waasv1alpha2.WorkspaceImage) error) (*waasv1alpha2.WorkspaceImage, error) {
	return retryUpdate(ctx, s.kube, "catalog image", func() (*waasv1alpha2.WorkspaceImage, error) {
		img := &waasv1alpha2.WorkspaceImage{}
		if err := s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: name}, img); err != nil {
			if apierrors.IsNotFound(err) {
				return nil, apierror.NotFound("catalog image not found")
			}
			return nil, fmt.Errorf("fetching workspace image %s: %w", name, err)
		}
		return img, nil
	}, mutate)
}

// AdminSetImageEnabled is the one-click kill switch.
func (s *GovernanceService) AdminSetImageEnabled(ctx context.Context, actor Actor, name string, enabled bool) (*model.CatalogImage, error) {
	img, err := s.updateImage(ctx, name, func(img *waasv1alpha2.WorkspaceImage) error {
		img.Spec.Enabled = enabled
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.audit.Record(ctx, actor, "catalog.image_toggled", "workspaceimage", name, fmt.Sprintf("enabled=%t", enabled))
	m, err := s.imageToModel(ctx, img)
	if err != nil {
		return nil, err
	}
	return &m, nil
}

// Sentinels of syncCatalog: "sync does not apply here", as opposed to a
// real fetch failure. Callers map them — the explicit force-sync into
// 400/503 problems, the upsert auto-sync into a silent skip.
var (
	errCatalogNotEligible  = errors.New("image has no catalog source")
	errCatalogSyncDisabled = errors.New("catalog sync is not available")
)

// syncCatalog runs one immediate, synchronous catalog sync of img
// through the shared worker (bounded end to end by
// catalogForceSyncTimeout, including the wait behind another image's
// in-flight sync) and writes
// the catalog.image_synced audit row. Fail-soft semantics come from
// SyncNow: entries stay stale-but-served, lastSyncError is patched, and
// the fetch error is returned for the caller to map.
func (s *GovernanceService) syncCatalog(ctx context.Context, actor Actor, img *waasv1alpha2.WorkspaceImage) error {
	// Same eligibility gate as the ticker's syncAll.
	if !catalogSyncEligible(img) {
		return errCatalogNotEligible
	}
	if s.syncer == nil {
		return errCatalogSyncDisabled
	}
	if err := s.syncer.SyncNow(ctx, img); err != nil {
		s.audit.Record(ctx, actor, "catalog.image_synced", "workspaceimage", img.Name, "error="+err.Error())
		return err
	}
	s.audit.Record(ctx, actor, "catalog.image_synced", "workspaceimage", img.Name, "")
	return nil
}

// AdminSyncImage forces an immediate catalog re-fetch of one entry —
// synchronous (bounded by catalogForceSyncTimeout) so the response
// carries the fresh status and discovered entries. Failure keeps the
// fail-soft doctrine: entries stay stale-but-served, only lastSyncError
// is patched, and the fetch error comes back as a 502 problem — slow and
// hanging sources included. The one 503: the sync never started because
// it gave up waiting behind another image's in-flight sync (errSyncBusy).
func (s *GovernanceService) AdminSyncImage(ctx context.Context, actor Actor, name string) (*model.CatalogImage, error) {
	img := &waasv1alpha2.WorkspaceImage{}
	if err := s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: name}, img); err != nil {
		if apierrors.IsNotFound(err) {
			return nil, apierror.NotFound("catalog image not found")
		}
		return nil, fmt.Errorf("fetching workspace image %s: %w", name, err)
	}
	if err := s.syncCatalog(ctx, actor, img); err != nil {
		switch {
		case errors.Is(err, errCatalogNotEligible):
			return nil, apierror.BadRequest("image has no catalog source (spec.catalog)")
		case errors.Is(err, errCatalogSyncDisabled):
			return nil, apierror.Unavailable("catalog sync is not available")
		case errors.Is(err, errSyncBusy):
			// The force-sync gave up waiting behind another image's
			// in-flight sync — a retryable server condition, not a broken
			// catalog source. Only the wait maps here: a source that hangs
			// until the fetch timeout keeps the 502 below (its error also
			// satisfies errors.Is(err, context.DeadlineExceeded), which is
			// why the match is on the sentinel, not on the ctx error).
			return nil, apierror.Unavailable("another catalog sync is in progress — try again")
		}
		return nil, apierror.BadGateway("catalog sync failed: " + err.Error())
	}
	m, err := s.imageToModel(ctx, img)
	if err != nil {
		return nil, err
	}
	return &m, nil
}

// AdminDeleteImage removes a catalog entry entirely (prefer disabling).
func (s *GovernanceService) AdminDeleteImage(ctx context.Context, actor Actor, name string) error {
	img := &waasv1alpha2.WorkspaceImage{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: s.namespace}}
	if err := s.kube.Delete(ctx, img); err != nil {
		if apierrors.IsNotFound(err) {
			return apierror.NotFound("catalog image not found")
		}
		return fmt.Errorf("deleting workspace image %s: %w", name, err)
	}
	s.audit.Record(ctx, actor, "catalog.image_deleted", "workspaceimage", name, "")
	return nil
}

// AdminListPolicies returns every WorkspacePolicy.
func (s *GovernanceService) AdminListPolicies(ctx context.Context) ([]model.PolicyModel, error) {
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := s.kube.List(ctx, policies, client.InNamespace(s.namespace)); err != nil {
		return nil, fmt.Errorf("listing workspace policies: %w", err)
	}
	out := make([]model.PolicyModel, 0, len(policies.Items))
	for i := range policies.Items {
		out = append(out, policyToModel(&policies.Items[i]))
	}
	return out, nil
}

// UpsertPolicyInput is the admin payload for a policy.
type UpsertPolicyInput struct {
	model.ObjectVersion

	Priority         int32                          `json:"priority"`
	Subjects         []model.PolicySubject          `json:"subjects"`
	Images           []string                       `json:"images"`
	Limits           model.PolicyLimitsModel        `json:"limits"`
	Lifecycle        map[string]string              `json:"lifecycle"`
	Clipboard        *model.ClipboardPolicyModel    `json:"clipboard"`
	FileTransfer     *model.FileTransferPolicyModel `json:"fileTransfer"`
	Audio            *model.AudioPolicyModel        `json:"audio"`
	Watermark        string                         `json:"watermark"`
	Overrides        *model.PolicyOverridesModel    `json:"overrides"`
	RemoteWorkspaces bool                           `json:"remoteWorkspaces"`
}

// AdminUpsertPolicy creates or updates a WorkspacePolicy.
func (s *GovernanceService) AdminUpsertPolicy(ctx context.Context, actor Actor, name string, in UpsertPolicyInput) (*model.PolicyModel, error) {
	if name == "" {
		return nil, apierror.BadRequest("policy name is required")
	}
	spec := waasv1alpha2.WorkspacePolicySpec{Priority: in.Priority, Images: in.Images}
	for _, sub := range in.Subjects {
		kind := waasv1alpha2.SubjectKind(sub.Kind)
		if kind != waasv1alpha2.SubjectUser && kind != waasv1alpha2.SubjectGroup {
			return nil, apierror.BadRequest(fmt.Sprintf("subject kind must be User or Group, got %q", sub.Kind))
		}
		spec.Subjects = append(spec.Subjects, waasv1alpha2.PolicySubject{Kind: kind, Name: sub.Name})
	}
	spec.Limits.MaxWorkspaces = in.Limits.MaxWorkspaces
	spec.Limits.MaxRunningWorkspaces = in.Limits.MaxRunningWorkspaces
	pw, err := parsePerWorkspace(in.Limits.PerWorkspace)
	if err != nil {
		return nil, err
	}
	spec.Limits.PerWorkspace = pw
	agg, err := parseCaps(in.Limits.Aggregate, "aggregate")
	if err != nil {
		return nil, err
	}
	if agg != nil {
		spec.Limits.Aggregate = &waasv1alpha2.AggregateCaps{CPU: agg["cpu"], Memory: agg["memory"], Storage: agg["storage"]}
	}
	defaults, err := parseSize(in.Limits.Defaults, "limits.defaults")
	if err != nil {
		return nil, err
	}
	spec.Limits.Defaults = defaults
	if len(in.Lifecycle) > 0 {
		lc := &waasv1alpha2.PolicyLifecycle{}
		if v := in.Lifecycle["idleSuspendAfter"]; v != "" {
			d, err := time.ParseDuration(v)
			if err != nil {
				return nil, apierror.BadRequest("lifecycle.idleSuspendAfter: invalid duration")
			}
			lc.IdleSuspendAfter = &metav1.Duration{Duration: d}
		}
		if v := in.Lifecycle["idleDisconnectAfter"]; v != "" {
			// Mirrors the CRD rule with a clean 400: a warning precedes
			// the disconnect by one minute.
			d, err := time.ParseDuration(v)
			if err != nil || d < 2*time.Minute {
				return nil, apierror.BadRequest("lifecycle.idleDisconnectAfter: a duration of at least 2m")
			}
			lc.IdleDisconnectAfter = &metav1.Duration{Duration: d}
		}
		if v := in.Lifecycle["maxLifetime"]; v != "" {
			d, err := time.ParseDuration(v)
			if err != nil {
				return nil, apierror.BadRequest("lifecycle.maxLifetime: invalid duration")
			}
			lc.MaxLifetime = &metav1.Duration{Duration: d}
		}
		spec.Lifecycle = lc
	}
	if in.Clipboard != nil {
		// Mirrors the CRD Minimum and Maximum markers with a clean 400:
		// Xvnc reads the size into an int, a larger value wraps.
		for field, v := range map[string]*int64{"maxCopyBytes": in.Clipboard.MaxCopyBytes, "maxPasteBytes": in.Clipboard.MaxPasteBytes} {
			if v != nil && (*v < 1 || *v > math.MaxInt32) {
				return nil, apierror.BadRequest("clipboard." + field + ": must be between 1 and 2147483647 (leave it empty for no limit)")
			}
		}
		spec.Clipboard = &waasv1alpha2.ClipboardPolicy{
			CopyFromWorkspace: in.Clipboard.CopyFromWorkspace,
			PasteToWorkspace:  in.Clipboard.PasteToWorkspace,
			MaxCopyBytes:      in.Clipboard.MaxCopyBytes,
			MaxPasteBytes:     in.Clipboard.MaxPasteBytes,
		}
	}
	if in.FileTransfer != nil {
		// Mirrors the CRD Minimum with a clean 400.
		if v := in.FileTransfer.MaxUploadBytes; v != nil && *v < 1024 {
			return nil, apierror.BadRequest("fileTransfer.maxUploadBytes: must be at least 1024 (leave it empty for no limit)")
		}
		spec.FileTransfer = &waasv1alpha2.FileTransferPolicy{Upload: in.FileTransfer.Upload, Download: in.FileTransfer.Download, MaxUploadBytes: in.FileTransfer.MaxUploadBytes}
	}
	if in.Audio != nil {
		spec.Audio = &waasv1alpha2.AudioPolicy{Playback: in.Audio.Playback, Microphone: in.Audio.Microphone}
	}
	// Mirrors the CRD markers with a 400 worded for the admin rather than
	// by the schema — see kasmcfg.ValidateWatermark.
	if err := kasmcfg.ValidateWatermark(in.Watermark); err != nil {
		return nil, apierror.BadRequest("watermark: " + err.Error())
	}
	spec.Watermark = in.Watermark
	if in.Overrides != nil {
		ov := &waasv1alpha2.PolicyOverrides{}
		for _, f := range in.Overrides.AllowedFields {
			field := waasv1alpha2.OverridableField(f)
			if !slices.Contains(waasv1alpha2.AllOverridableFields(), field) {
				return nil, apierror.BadRequest(fmt.Sprintf("overrides.allowedFields: unknown field %q (known: %v)",
					f, waasv1alpha2.AllOverridableFields()))
			}
			ov.AllowedFields = append(ov.AllowedFields, field)
		}
		spec.Overrides = ov
	}
	spec.RemoteWorkspaces = in.RemoteWorkspaces

	pol, err := retryUpdate(ctx, s.kube, "policy", func() (*waasv1alpha2.WorkspacePolicy, error) {
		pol := &waasv1alpha2.WorkspacePolicy{}
		if err := s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: name}, pol); err != nil {
			if apierrors.IsNotFound(err) {
				return nil, apierror.NotFound("policy not found")
			}
			return nil, fmt.Errorf("fetching workspace policy %s: %w", name, err)
		}
		return pol, nil
	}, func(pol *waasv1alpha2.WorkspacePolicy) error {
		if err := checkVersion(pol, in.ObjectVersion); err != nil {
			return err
		}
		pol.Spec = spec
		return nil
	})
	switch {
	// A policy the caller read and that is gone is not created again.
	case apierror.IsNotFound(err) && in.ObjectVersion == model.ObjectVersion{}:
		pol = &waasv1alpha2.WorkspacePolicy{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: s.namespace},
			Spec:       spec,
		}
		if err := s.kube.Create(ctx, pol); err != nil {
			return nil, fmt.Errorf("creating workspace policy %s: %w", name, err)
		}
		s.audit.Record(ctx, actor, "policy.created", "workspacepolicy", name, "")
	case err != nil:
		return nil, err
	default:
		s.audit.Record(ctx, actor, "policy.updated", "workspacepolicy", name, "")
	}
	m := policyToModel(pol)
	return &m, nil
}

// AdminDeletePolicy removes a policy. Users it governed fall through to
// the next matching policy — or to fail-closed if none remains.
func (s *GovernanceService) AdminDeletePolicy(ctx context.Context, actor Actor, name string) error {
	pol := &waasv1alpha2.WorkspacePolicy{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: s.namespace}}
	if err := s.kube.Delete(ctx, pol); err != nil {
		if apierrors.IsNotFound(err) {
			return apierror.NotFound("policy not found")
		}
		return fmt.Errorf("deleting workspace policy %s: %w", name, err)
	}
	s.audit.Record(ctx, actor, "policy.deleted", "workspacepolicy", name, "")
	return nil
}

// AdminEffectivePolicy is the debug view behind "why is this user stuck on
// that policy": it replays the exact resolution the webhook performs and
// reports every policy's match outcome.
func (s *GovernanceService) AdminEffectivePolicy(ctx context.Context, userID string) (*model.EffectivePolicy, error) {
	user, err := s.users.FindByID(ctx, userID)
	if err != nil {
		if errors.Is(err, repository.ErrUserNotFound) {
			return nil, apierror.NotFound("user not found")
		}
		return nil, err
	}
	images, policies, err := s.fetchAll(ctx)
	if err != nil {
		return nil, err
	}

	id := identityFor(user)
	out := &model.EffectivePolicy{
		UserID:   user.ID,
		Username: user.Username,
		// All non-nil guaranteed (see the model markers): the debug
		// report's consumers iterate them unguarded.
		Groups:    append([]string{}, user.Groups...),
		Evaluated: []model.EvaluatedPolicy{},
		Templates: []string{},
	}
	// What the user's own catalog attaches to the entries it lists.
	allowed, templatesByEntry, _, err := s.catalogOf(ctx, id, images.Items, policies.Items)
	if err != nil {
		return nil, err
	}
	for i := range allowed {
		out.Templates = append(out.Templates, templatesByEntry[allowed[i].Name]...)
	}
	sort.Strings(out.Templates)
	pol, warnings, denial := policy.Resolve(policies.Items, id)
	out.Warnings = warnings
	if denial != nil {
		out.Denial = denial.Message
	} else {
		m := policyToModel(pol)
		out.Effective = &m
	}

	// Same order the resolution sorts by: priority desc, then name.
	items := make([]waasv1alpha2.WorkspacePolicy, len(policies.Items))
	copy(items, policies.Items)
	sort.Slice(items, func(i, j int) bool {
		if items[i].Spec.Priority != items[j].Spec.Priority {
			return items[i].Spec.Priority > items[j].Spec.Priority
		}
		return items[i].Name < items[j].Name
	})
	for i := range items {
		via := policy.MatchedVia(items[i].Spec.Subjects, id)
		out.Evaluated = append(out.Evaluated, model.EvaluatedPolicy{
			Name:     items[i].Name,
			Priority: items[i].Spec.Priority,
			Matched:  via != "",
			Via:      via,
			Selected: pol != nil && pol.Name == items[i].Name,
		})
	}
	return out, nil
}

// AdminKnownGroups lists the group names the platform already knows: the
// Group subjects of every policy plus the groups mirrored onto existing
// users. These are IdP group names (from the OIDC claim / admin
// edits) — the source the admin picks from when creating a user. Not an
// exhaustive IdP directory: it surfaces the groups that actually
// matter here (those a policy targets or a user already has).
func (s *GovernanceService) AdminKnownGroups(ctx context.Context) ([]string, error) {
	set := map[string]bool{}
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := s.kube.List(ctx, policies, client.InNamespace(s.namespace)); err != nil {
		return nil, fmt.Errorf("listing workspace policies: %w", err)
	}
	for i := range policies.Items {
		for _, sub := range policies.Items[i].Spec.Subjects {
			if sub.Kind == waasv1alpha2.SubjectGroup && sub.Name != "" {
				set[sub.Name] = true
			}
		}
	}
	users, err := s.allUsers(ctx)
	if err != nil {
		return nil, err
	}
	for i := range users {
		for _, g := range users[i].Groups {
			if g != "" {
				set[g] = true
			}
		}
	}
	out := make([]string, 0, len(set))
	for g := range set {
		// Not offered: a user's groups take no name containing a comma.
		if !strings.Contains(g, ",") {
			out = append(out, g)
		}
	}
	sort.Strings(out)
	return out, nil
}

// allUsers reads every account, page by page.
func (s *GovernanceService) allUsers(ctx context.Context) ([]model.User, error) {
	const pageSize = 200
	var all []model.User
	for page := 1; ; page++ {
		users, total, err := s.users.List(ctx, page, pageSize)
		if err != nil {
			return nil, fmt.Errorf("listing users: %w", err)
		}
		all = append(all, users...)
		if page*pageSize >= total || len(users) == 0 {
			return all, nil
		}
	}
}

// AdminUsage is the consumption view: one row per account, with the
// policy currently governing it, then one per owner whose account is gone
// and who still holds workspaces.
func (s *GovernanceService) AdminUsage(ctx context.Context) ([]model.UserUsage, error) {
	images, policies, err := s.fetchAll(ctx)
	if err != nil {
		return nil, err
	}
	// One inventory for every owner: listing per owner cost three LISTs
	// per row. The accounts are read whole for the same reason.
	inv, err := policy.ListInventory(ctx, s.kube, s.namespace, "")
	if err != nil {
		return nil, err
	}
	users, err := s.allUsers(ctx)
	if err != nil {
		return nil, err
	}
	owners := inv.Owners()
	out := make([]model.UserUsage, 0, len(users)+len(owners))
	// user is nil for a deleted owner: resolved on the bare ID.
	add := func(ownerID string, user *model.User) {
		row := model.UserUsage{UserID: ownerID}
		id := policy.Identity{Owner: ownerID}
		if user != nil {
			row.Username = user.Username
			row.Groups = user.Groups
			id = identityFor(user)
		}
		if pol, _, denial := policy.Resolve(policies.Items, id); denial == nil {
			row.Policy = pol.Name
			row.MaxWorkspaces = pol.Spec.Limits.MaxWorkspaces
			row.MaxRunningWorkspaces = pol.Spec.Limits.MaxRunningWorkspaces
			row.Limits = aggregateToModel(pol.Spec.Limits.Aggregate)
		}
		use := usageOf(inv.OwnerLoads(ownerID, nil, nil, images.Items))
		row.Workspaces = use.workspaces
		row.Used = use.used
		row.RunningWorkspaces = use.running
		out = append(out, row)
	}
	// Also what keeps an account the pages returned twice (one created
	// meanwhile shifts them) to a single row.
	listed := make(map[string]bool, len(users))
	for i := range users {
		if !listed[users[i].ID] {
			listed[users[i].ID] = true
			add(users[i].ID, &users[i])
		}
	}
	// An owner the pages did not return is not thereby deleted: a deletion
	// elsewhere shifts them past an account.
	for _, ownerID := range owners {
		if listed[ownerID] {
			continue
		}
		user, err := s.users.FindByID(ctx, ownerID)
		if errors.Is(err, repository.ErrUserNotFound) {
			user = nil
		} else if err != nil {
			return nil, err
		}
		add(ownerID, user)
	}
	return out, nil
}

// ------------------------------------------------------------- mapping

// imageToModel projects a WorkspaceImage plus its discovered catalog
// entries (now in Postgres, catalog_entries — see CatalogSyncWorker)
// into the API model. A method, not a free function, because the
// discovered entries require a DB round trip the caller's ctx must
// bound.
func (s *GovernanceService) imageToModel(ctx context.Context, img *waasv1alpha2.WorkspaceImage) (model.CatalogImage, error) {
	m := model.CatalogImage{
		ObjectVersion:      versionOf(img),
		Name:               img.Name,
		DisplayName:        img.Spec.DisplayName,
		Description:        img.Spec.Description,
		Image:              img.Spec.Image,
		Registry:           img.Spec.Registry,
		TagPolicy:          string(img.Spec.TagPolicy),
		Enabled:            img.Spec.Enabled,
		Architectures:      img.Spec.Architectures,
		AllowedGroups:      img.Spec.AllowedGroups,
		ImagePullSecretRef: img.Spec.ImagePullSecretRef,
	}
	for _, p := range img.Spec.Protocols {
		m.Protocols = append(m.Protocols, string(p))
	}
	if r := img.Spec.Resources; r != nil {
		m.Defaults = sizeToMap(r.Default)
		m.Min = sizeToMap(r.Min)
		m.Max = sizeToMap(r.Max)
	}
	if img.Spec.Catalog != nil {
		// Echo the spec source itself so the governance editor can
		// round-trip it (a full-spec PUT would otherwise wipe it).
		m.CatalogSource = catalogSourceToModel(img.Spec.Catalog)
		// Non-nil even before the first sync: presence of spec.catalog is
		// what gates the admin "Sync now" action.
		m.Catalog = &model.CatalogSyncStatus{}
		if st := img.Status.Catalog; st != nil {
			m.Catalog.Source = st.Source
			m.Catalog.LastSyncError = st.LastSyncError
			if st.LastSyncTime != nil {
				m.Catalog.LastSyncTime = &st.LastSyncTime.Time
			}
		}
	}
	entries, err := s.catalog.ListEntries(ctx, img.Name)
	if err != nil {
		return model.CatalogImage{}, fmt.Errorf("listing catalog entries of %s: %w", img.Name, err)
	}
	for _, e := range entries {
		rec := unmarshalHint[model.DeploymentRecommendation](e.Recommended)
		m.Discovered = append(m.Discovered, model.DiscoveredImage{
			Image:         e.Image,
			OS:            e.OS,
			App:           e.App,
			Version:       e.Version,
			Icon:          e.Icon,
			DisplayName:   e.DisplayName,
			Description:   e.Description,
			Profile:       e.Profile,
			Recommended:   rec,
			KasmVNC:       unmarshalHint[model.KasmVNCInfo](e.KasmVNC),
			Architectures: e.Architectures,
			Protocols:     deriveProtocols(rec),
			Channel:       e.Channel,
			Deprecated:    e.Deprecated,
			ReleasedAt:    e.ReleasedAt,
			DefaultImage:  e.DefaultImage,
			Waas:          e.WaasRange,
			Compatible:    waasCompatible(e.WaasRange, s.waasVersion),
		})
	}
	return m, nil
}

// deriveProtocols computes the protocols one discovered image supports:
// the de-duplicated union of the recommendation's env-hint protocol
// tags (EnvHint.protocols in the source catalog), ordered canonically
// (shared registry order, unknown tags last, sorted). A single-app
// image only ships hints for the protocols it actually serves, so the
// union IS its protocol surface. An image with no tagged hints (no
// recommendation, or only unscoped hints — e.g. vendored kasmweb
// entries) derives to nil = unknown; the frontend then falls back to
// the entry-level spec.Protocols, same convention as architectures.
// That fallback is deliberate and load-bearing for kasmvnc: an
// exclusive protocol never derives from hints — it is an exception by
// nature (webhook-enforced exclusivity) — so a kasmvnc image derives
// empty and reaches the template only through its catalog's [kasmvnc]
// spec.Protocols. A remote-only protocol (ssh) never derives either:
// the WorkspaceImage CRD enum does not accept it, so a catalog still
// tagging it (sshd baked into an image) must not poison the prefill.
// Prefill data only, never enforcement — the parent CR's spec.Protocols
// stays the approval boundary.
func deriveProtocols(rec *model.DeploymentRecommendation) []string {
	if rec == nil {
		return nil
	}
	union := map[string]bool{}
	for _, hint := range rec.Env {
		for _, p := range hint.Protocols {
			if info, known := protocol.Lookup(p); known && (info.Exclusive || !info.InCluster()) {
				continue
			}
			union[p] = true
		}
	}
	if len(union) == 0 {
		return nil
	}
	out := make([]string, 0, len(union))
	for _, p := range protocol.Names() {
		if union[p] {
			out = append(out, p)
			delete(union, p)
		}
	}
	// Unknown tags (catalog data is external, never trust the enum):
	// kept rather than dropped, deterministically last.
	rest := slices.Collect(maps.Keys(union))
	slices.Sort(rest)
	return append(out, rest...)
}

// unmarshalHint decodes an opaque hint column (recommended, kasmvnc)
// persisted by CatalogSyncWorker; a nil/malformed column yields nil
// rather than an error — this is display/prefill data, never a reason
// to fail an API response.
func unmarshalHint[T any](raw json.RawMessage) *T {
	if len(raw) == 0 {
		return nil
	}
	var h T
	if err := json.Unmarshal(raw, &h); err != nil {
		return nil
	}
	return &h
}

func policyToModel(pol *waasv1alpha2.WorkspacePolicy) model.PolicyModel {
	m := model.PolicyModel{
		ObjectVersion: versionOf(pol),
		Name:          pol.Name,
		Priority:      pol.Spec.Priority,
		Images:        pol.Spec.Images,
		Limits: model.PolicyLimitsModel{
			MaxWorkspaces:        pol.Spec.Limits.MaxWorkspaces,
			MaxRunningWorkspaces: pol.Spec.Limits.MaxRunningWorkspaces,
		},
	}
	for _, sub := range pol.Spec.Subjects {
		m.Subjects = append(m.Subjects, model.PolicySubject{Kind: string(sub.Kind), Name: sub.Name})
	}
	// A block capping nothing is omitted, as the CR's empty one always was.
	if pw := perWorkspaceToModel(pol.Spec.Limits.PerWorkspace); pw.CPU+pw.Memory+pw.Home != "" || len(pw.Sidecars) > 0 {
		m.Limits.PerWorkspace = &pw
	}
	m.Limits.Aggregate = aggregateToModel(pol.Spec.Limits.Aggregate)
	m.Limits.Defaults = sizeToMap(pol.Spec.Limits.Defaults)
	if c := pol.Spec.Clipboard; c != nil {
		m.Clipboard = &model.ClipboardPolicyModel{
			CopyFromWorkspace: c.CopyFromWorkspace,
			PasteToWorkspace:  c.PasteToWorkspace,
			MaxCopyBytes:      c.MaxCopyBytes,
			MaxPasteBytes:     c.MaxPasteBytes,
		}
	}
	if ft := pol.Spec.FileTransfer; ft != nil {
		m.FileTransfer = &model.FileTransferPolicyModel{Upload: ft.Upload, Download: ft.Download, MaxUploadBytes: ft.MaxUploadBytes}
	}
	if a := pol.Spec.Audio; a != nil {
		m.Audio = &model.AudioPolicyModel{Playback: a.Playback, Microphone: a.Microphone}
	}
	m.Watermark = pol.Spec.Watermark
	m.Lifecycle = lifecycleToModel(pol.Spec.Lifecycle)
	if ov := pol.Spec.Overrides; ov != nil {
		m.Overrides = &model.PolicyOverridesModel{AllowedFields: []string{}}
		for _, f := range ov.AllowedFields {
			m.Overrides.AllowedFields = append(m.Overrides.AllowedFields, string(f))
		}
	}
	m.RemoteWorkspaces = pol.Spec.RemoteWorkspaces
	return m
}

// aggregateToModel: nil without an aggregate block, a non-nil (possibly
// empty) map with one.
func aggregateToModel(agg *waasv1alpha2.AggregateCaps) map[string]string {
	if agg == nil {
		return nil
	}
	out := map[string]string{}
	if agg.CPU != nil {
		out["cpu"] = agg.CPU.String()
	}
	if agg.Memory != nil {
		out["memory"] = agg.Memory.String()
	}
	if agg.Storage != nil {
		out["storage"] = agg.Storage.String()
	}
	return out
}

// lifecycleToModel keeps the same nil/empty rule as aggregateToModel.
func lifecycleToModel(lc *waasv1alpha2.PolicyLifecycle) map[string]string {
	if lc == nil {
		return nil
	}
	out := map[string]string{}
	if lc.IdleSuspendAfter != nil {
		out["idleSuspendAfter"] = lc.IdleSuspendAfter.Duration.String()
	}
	if lc.IdleDisconnectAfter != nil {
		out["idleDisconnectAfter"] = lc.IdleDisconnectAfter.Duration.String()
	}
	if lc.MaxLifetime != nil {
		out["maxLifetime"] = lc.MaxLifetime.Duration.String()
	}
	return out
}

// perWorkspaceToModel is the one CR → REST mapping of limits.perWorkspace
// (the policy view, and the quota view's flat desktop caps); zero for nil.
func perWorkspaceToModel(pw *waasv1alpha2.PerWorkspaceCaps) model.PerWorkspaceModel {
	if pw == nil {
		return model.PerWorkspaceModel{}
	}
	return model.PerWorkspaceModel{
		CPU: qtyString(pw.CPU), Memory: qtyString(pw.Memory), Home: qtyString(pw.Home),
		Sidecars: sizeToMap(pw.Sidecars),
	}
}

func sizeToMap(cs *waasv1alpha2.ComputeSize) map[string]string {
	if cs == nil {
		return nil
	}
	out := map[string]string{}
	if cs.CPU != nil {
		out["cpu"] = cs.CPU.String()
	}
	if cs.Memory != nil {
		out["memory"] = cs.Memory.String()
	}
	return out
}

func computeSizes(defaults, minM, maxM map[string]string) (*waasv1alpha2.ImageResources, error) {
	d, err := parseSize(defaults, "defaults")
	if err != nil {
		return nil, err
	}
	mn, err := parseSize(minM, "min")
	if err != nil {
		return nil, err
	}
	mx, err := parseSize(maxM, "max")
	if err != nil {
		return nil, err
	}
	if d == nil && mn == nil && mx == nil {
		return nil, nil
	}
	return &waasv1alpha2.ImageResources{Default: d, Min: mn, Max: mx}, nil
}

func parseSize(m map[string]string, field string) (*waasv1alpha2.ComputeSize, error) {
	if len(m) == 0 {
		return nil, nil
	}
	cs := &waasv1alpha2.ComputeSize{}
	for k, v := range m {
		q, err := parseQty(v)
		if err != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("%s.%s: invalid quantity %q", field, k, v))
		}
		switch strings.ToLower(k) {
		case "cpu":
			cs.CPU = q
		case "memory":
			cs.Memory = q
		default:
			return nil, apierror.BadRequest(fmt.Sprintf("%s: unknown key %q (cpu/memory)", field, k))
		}
	}
	return cs, nil
}

func catalogRegistryAPITypeNames() []string {
	names := make([]string, len(waasv1alpha2.CatalogRegistryAPITypes))
	for i, t := range waasv1alpha2.CatalogRegistryAPITypes {
		names[i] = string(t)
	}
	return names
}
