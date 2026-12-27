// Package policy is the single implementation of workspace governance:
// which policy applies to an identity, which catalog images it may use,
// and whether a workspace fits its quotas. The admission webhook, the
// reconciler's re-check and the api-server's catalog/quota endpoints all
// call this package, so IHM, kubectl and reconcile can never disagree.
package policy

import (
	"fmt"
	"maps"
	"slices"
	"sort"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/types"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/params"
)

// Identity is the resolved, trusted identity of a workspace owner.
type Identity struct {
	// Owner is the opaque platform UUID stored in spec.owner.
	Owner string
	// Username is the human identity (OIDC preferred_username/sub).
	Username string
	// Groups are IdP (OIDC) group names.
	Groups []string
}

// IdentityOf rebuilds the owner identity persisted on a Workspace: the
// spec.owner UUID plus the webhook-guarded identity annotations. For
// workspaces created via direct kubectl the annotations are absent (the
// admission webhook worked from the live request userInfo instead), so
// groups may be empty here — reconcile-time re-checks are then evaluated
// against the ungrouped identity, which is the stricter reading.
func IdentityOf(ws *waasv1alpha2.Workspace) Identity {
	id := Identity{Owner: ws.Spec.Owner, Username: ws.Annotations[waasv1alpha2.AnnotationUsername]}
	if raw := ws.Annotations[waasv1alpha2.AnnotationGroups]; raw != "" {
		for _, g := range strings.Split(raw, ",") {
			if g = strings.TrimSpace(g); g != "" {
				id.Groups = append(id.Groups, g)
			}
		}
	}
	if id.Username == "" {
		id.Username = ws.Spec.Owner
	}
	return id
}

// Reason codes classify denials for status conditions and audit logs.
type Reason string

const (
	ReasonNoPolicy          Reason = "NoPolicyMatches"
	ReasonImageNotInCatalog Reason = "ImageNotInCatalog"
	// ReasonImageTagPolicy: the reference violates the matched catalog
	// entry's pinning discipline (tagPolicy digest/tag/any).
	ReasonImageTagPolicy     Reason = "ImageTagPolicy"
	ReasonImageDisabled      Reason = "ImageDisabled"
	ReasonImageNotAllowed    Reason = "ImageNotAllowed"
	ReasonProtocolMismatch   Reason = "ProtocolMismatch"
	ReasonResourcesInvalid   Reason = "ResourcesOutOfBounds"
	ReasonQuotaExceeded      Reason = "QuotaExceeded"
	ReasonIdentityViolation  Reason = "IdentityViolation"
	ReasonOverrideNotAllowed Reason = "OverrideNotAllowed"
	// ReasonPlacementDenied covers target-namespace/workload-name rules:
	// immutability, ownership, and name collisions.
	ReasonPlacementDenied Reason = "PlacementDenied"
	ReasonVolumeDenied    Reason = "VolumeDenied"
	ReasonInternalError   Reason = "PolicyCheckFailed"
)

// Denial is a policy rejection with an operator-friendly reason code and
// a human message that names the rule and the numbers behind it.
type Denial struct {
	Reason  Reason
	Message string
}

func (d *Denial) Error() string { return d.Message }

func denyf(reason Reason, format string, args ...any) *Denial {
	return &Denial{Reason: reason, Message: fmt.Sprintf(format, args...)}
}

// Resolve picks the policy that governs the identity.
//
// Rule (validated design decision): highest spec.priority among matching
// policies wins and applies AS A WHOLE — no field merging. Ties break on
// the lexicographically smallest name and produce a warning, since two
// same-priority matches are a configuration smell. A policy with no
// subjects matches everyone. No match at all is a Denial: the platform
// fails closed and the fix is to ship a subjects-less "default" policy.
func Resolve(policies []waasv1alpha2.WorkspacePolicy, id Identity) (*waasv1alpha2.WorkspacePolicy, []string, *Denial) {
	var matching []waasv1alpha2.WorkspacePolicy
	for _, p := range policies {
		if subjectsMatch(p.Spec.Subjects, id) {
			matching = append(matching, p)
		}
	}
	if len(matching) == 0 {
		return nil, nil, denyf(ReasonNoPolicy,
			"no WorkspacePolicy matches user %q (groups: %s); an admin must assign one or provide a subjects-less default policy",
			nonEmpty(id.Username, id.Owner), strings.Join(id.Groups, ", "))
	}

	sort.Slice(matching, func(i, j int) bool {
		if matching[i].Spec.Priority != matching[j].Spec.Priority {
			return matching[i].Spec.Priority > matching[j].Spec.Priority
		}
		return matching[i].Name < matching[j].Name
	})

	var warnings []string
	if len(matching) > 1 && matching[0].Spec.Priority == matching[1].Spec.Priority {
		warnings = append(warnings, fmt.Sprintf(
			"policies %q and %q both match with priority %d; %q was chosen by name — give them distinct priorities",
			matching[0].Name, matching[1].Name, matching[0].Spec.Priority, matching[0].Name))
	}
	return &matching[0], warnings, nil
}

func subjectsMatch(subjects []waasv1alpha2.PolicySubject, id Identity) bool {
	return MatchedVia(subjects, id) != ""
}

// MatchedVia explains how a policy's subjects match the identity: the
// matching subject as "Kind:name", "*" for a subjects-less (catch-all)
// policy, or "" when it does not match. Powers the effective-policy debug
// endpoint, so resolution and explanation can never disagree.
func MatchedVia(subjects []waasv1alpha2.PolicySubject, id Identity) string {
	if len(subjects) == 0 {
		return "*" // fallback policy: every authenticated user
	}
	for _, s := range subjects {
		switch s.Kind {
		case waasv1alpha2.SubjectUser:
			// Match either identity facet: the platform UUID (spec.owner)
			// or the human username, so admins can write whichever they
			// see in their tooling.
			if s.Name == id.Owner || (id.Username != "" && s.Name == id.Username) {
				return string(s.Kind) + ":" + s.Name
			}
		case waasv1alpha2.SubjectGroup:
			if slices.Contains(id.Groups, s.Name) {
				return string(s.Kind) + ":" + s.Name
			}
		}
	}
	return ""
}

// ClipboardOf returns the clipboard rights a policy grants: absent policy
// or absent fields mean allowed; a nil policy (no match, fail-closed
// context) means denied.
func ClipboardOf(pol *waasv1alpha2.WorkspacePolicy) (copyFromWorkspace, pasteToWorkspace bool) {
	if pol == nil {
		return false, false
	}
	c := pol.Spec.Clipboard
	if c == nil {
		return true, true
	}
	return c.CopyFromWorkspace == nil || *c.CopyFromWorkspace,
		c.PasteToWorkspace == nil || *c.PasteToWorkspace
}

// ClipboardLimitsOf returns the size caps a policy puts on one clipboard
// transfer, per direction, in bytes; 0 (nil policy, absent block or field)
// means no limit.
func ClipboardLimitsOf(pol *waasv1alpha2.WorkspacePolicy) (maxCopyBytes, maxPasteBytes int64) {
	if pol == nil || pol.Spec.Clipboard == nil {
		return 0, 0
	}
	if c := pol.Spec.Clipboard; c.MaxCopyBytes != nil {
		maxCopyBytes = *c.MaxCopyBytes
	}
	if c := pol.Spec.Clipboard; c.MaxPasteBytes != nil {
		maxPasteBytes = *c.MaxPasteBytes
	}
	return maxCopyBytes, maxPasteBytes
}

// FileTransferOf returns the file-transfer rights a policy grants. Unlike
// the clipboard this is opt-in: a nil policy, an absent block or absent
// fields all mean denied.
func FileTransferOf(pol *waasv1alpha2.WorkspacePolicy) (upload, download bool) {
	if pol == nil || pol.Spec.FileTransfer == nil {
		return false, false
	}
	return pol.Spec.FileTransfer.Upload, pol.Spec.FileTransfer.Download
}

// MaxUploadBytesOf returns the size cap a policy puts on one upload
// request, in bytes; 0 (nil policy, absent block or field) means no
// policy limit.
func MaxUploadBytesOf(pol *waasv1alpha2.WorkspacePolicy) int64 {
	if pol == nil || pol.Spec.FileTransfer == nil || pol.Spec.FileTransfer.MaxUploadBytes == nil {
		return 0
	}
	return *pol.Spec.FileTransfer.MaxUploadBytes
}

// IdleDisconnectOf returns how long a session may stay without input
// before the portal ends it; 0 (nil policy, absent block or field) means
// never.
func IdleDisconnectOf(pol *waasv1alpha2.WorkspacePolicy) time.Duration {
	if pol == nil || pol.Spec.Lifecycle == nil || pol.Spec.Lifecycle.IdleDisconnectAfter == nil {
		return 0
	}
	return pol.Spec.Lifecycle.IdleDisconnectAfter.Duration
}

// AudioOf returns the audio rights a policy grants: opt-in like file
// transfer — a nil policy, an absent block or absent fields all mean
// denied.
func AudioOf(pol *waasv1alpha2.WorkspacePolicy) (playback, microphone bool) {
	if pol == nil || pol.Spec.Audio == nil {
		return false, false
	}
	return pol.Spec.Audio.Playback, pol.Spec.Audio.Microphone
}

// WatermarkOf returns the watermark template a policy sets; empty (nil
// policy, absent field) means no watermark.
func WatermarkOf(pol *waasv1alpha2.WorkspacePolicy) string {
	if pol == nil {
		return ""
	}
	return pol.Spec.Watermark
}

// groupsDenial enforces an allowedGroups list (image or template): empty =
// no restriction, otherwise ONE matching IdP group suffices (OR).
func groupsDenial(kind, name string, allowed []string, id Identity) *Denial {
	if len(allowed) == 0 {
		return nil
	}
	for _, g := range allowed {
		if slices.Contains(id.Groups, g) {
			return nil
		}
	}
	return denyf(ReasonImageNotAllowed,
		"%s %q is restricted to groups [%s]; user %q is in [%s]",
		kind, name, strings.Join(allowed, ", "),
		nonEmpty(id.Username, id.Owner), strings.Join(id.Groups, ", "))
}

// TemplateAllowed gates a template by its allowedGroups. It is ANDed with
// ImageAllowed by the callers: the image stays the ceiling.
func TemplateAllowed(tpl *waasv1alpha2.WorkspaceTemplate, id Identity) *Denial {
	return groupsDenial("template", tpl.Name, tpl.Spec.AllowedGroups, id)
}

// ImageAllowed says whether one catalog entry is usable by the identity
// under the given policy, with the denial explaining which gate failed.
func ImageAllowed(img *waasv1alpha2.WorkspaceImage, pol *waasv1alpha2.WorkspacePolicy, id Identity) *Denial {
	if !img.Spec.Enabled {
		return denyf(ReasonImageDisabled, "image %q is disabled by the administrator", img.Name)
	}
	if d := groupsDenial("image", img.Name, img.Spec.AllowedGroups, id); d != nil {
		return d
	}
	if len(pol.Spec.Images) > 0 && !slices.Contains(pol.Spec.Images, img.Name) {
		return denyf(ReasonImageNotAllowed,
			"policy %q allows images [%s]; image %q is not among them",
			pol.Name, strings.Join(pol.Spec.Images, ", "), img.Name)
	}
	return nil
}

// AllowedImages filters the catalog down to what the identity may deploy
// — the exact list the portal must display.
func AllowedImages(catalog []waasv1alpha2.WorkspaceImage, pol *waasv1alpha2.WorkspacePolicy, id Identity) []waasv1alpha2.WorkspaceImage {
	var out []waasv1alpha2.WorkspaceImage
	for i := range catalog {
		if ImageAllowed(&catalog[i], pol, id) == nil {
			out = append(out, catalog[i])
		}
	}
	return out
}

// FindImage locates the catalog entry approving an image ref, as used by
// a WorkspaceTemplate. An exact entry matches verbatim (approving
// "repo:1.0.0" does not approve "repo:1.0.1" or a digest form) and
// always beats a registry entry; among registry entries the longest
// prefix wins. Registry matching is path-boundary safe:
// "docker.io/kasmweb" matches docker.io/kasmweb/terminal:… but never
// docker.io/kasmweb-evil/*. The tag discipline of the matched entry is
// enforced separately by CheckTagDiscipline.
func FindImage(catalog []waasv1alpha2.WorkspaceImage, ref string) *waasv1alpha2.WorkspaceImage {
	for i := range catalog {
		if catalog[i].Spec.Image != "" && catalog[i].Spec.Image == ref {
			return &catalog[i]
		}
	}
	var best *waasv1alpha2.WorkspaceImage
	for i := range catalog {
		prefix := strings.TrimSuffix(catalog[i].Spec.Registry, "/")
		if prefix == "" || !strings.HasPrefix(ref, prefix+"/") {
			continue
		}
		if best == nil || len(prefix) > len(strings.TrimSuffix(best.Spec.Registry, "/")) {
			best = &catalog[i]
		}
	}
	return best
}

// CheckTagDiscipline enforces the matched entry's tagPolicy on the
// template's reference. Unset defaults differ by entry kind: an EXACT
// entry is a verbatim approval — the admin wrote that precise string,
// :latest included — so it defaults to "any"; a REGISTRY entry approves
// a whole namespace and defaults to "tag" (moving references need the
// explicit tagPolicy: any opt-in — an unpinned image silently changing
// under running templates is exactly what the catalog exists to
// prevent).
func CheckTagDiscipline(img *waasv1alpha2.WorkspaceImage, ref string) *Denial {
	pol := img.Spec.TagPolicy
	if pol == "" {
		if img.Spec.Image != "" {
			pol = waasv1alpha2.TagPolicyAny
		} else {
			pol = waasv1alpha2.TagPolicyTag
		}
	}
	hasDigest := strings.Contains(ref, "@sha256:")
	switch pol {
	case waasv1alpha2.TagPolicyAny:
		return nil
	case waasv1alpha2.TagPolicyDigest:
		if !hasDigest {
			return denyf(ReasonImageTagPolicy,
				"catalog entry %q requires digest-pinned images (@sha256:…); %q has none",
				img.Name, ref)
		}
		return nil
	default: // TagPolicyTag
		if hasDigest {
			return nil
		}
		tag := imageTag(ref)
		if tag == "" || tag == "latest" {
			return denyf(ReasonImageTagPolicy,
				"catalog entry %q requires a fixed tag; %q is a moving reference (set tagPolicy: any to allow it)",
				img.Name, ref)
		}
		return nil
	}
}

// imageTag extracts the tag of a reference, "" when tag-less. The last
// colon only counts when it comes after the last path separator (a
// registry port, e.g. host:5000/repo, is not a tag).
func imageTag(ref string) string {
	if at := strings.Index(ref, "@"); at >= 0 {
		ref = ref[:at]
	}
	slash := strings.LastIndex(ref, "/")
	colon := strings.LastIndex(ref, ":")
	if colon > slash {
		return ref[colon+1:]
	}
	return ""
}

// Load is the quota-relevant footprint of one existing workspace.
type Load struct {
	CPU     resource.Quantity
	Memory  resource.Quantity
	Storage resource.Quantity
	// SidecarCPU/SidecarMemory: the part of CPU/Memory that is not the
	// desktop container — the waas-agent and the template's
	// workload.sidecars/initContainers (zero without any). Per-workspace
	// bounds (image min/max, perWorkspace) size the desktop container —
	// what the portal slider sets — so CheckLimits subtracts it there;
	// aggregates keep the pod total.
	SidecarCPU    resource.Quantity
	SidecarMemory resource.Quantity
	// DeclaredSidecarCPU/Memory: SidecarFootprint.Declared, the weight of
	// the template's own sidecars and init containers that
	// limits.perWorkspace.sidecars bounds. Unlike SidecarCPU/SidecarMemory
	// it leaves out a waas-agent the template does not size and does not
	// depend on the desktop's size.
	DeclaredSidecarCPU    resource.Quantity
	DeclaredSidecarMemory resource.Quantity
	// UnboundedContainer names a template sidecar or init container
	// lacking a cpu or memory limit ("" when all are bounded): its weight
	// is unknown, so CheckLimits denies it under an aggregate or a
	// sidecars compute cap.
	UnboundedContainer string
	Paused             bool
	// Detached marks a retained volume (a home PVC surviving its deleted
	// workspace): storage-only weight — it counts in the aggregate storage
	// cap but never toward the workspace count nor compute.
	Detached bool
}

// TemplatesByName indexes a template list for OwnerLoads lookups (one
// LIST + map lookups instead of one GET per workspace — the N+1 the
// portal's quota poll used to run every 15s).
func TemplatesByName(items []waasv1alpha2.WorkspaceTemplate) map[string]*waasv1alpha2.WorkspaceTemplate {
	out := make(map[string]*waasv1alpha2.WorkspaceTemplate, len(items))
	for i := range items {
		out[items[i].Name] = &items[i]
	}
	return out
}

// OwnerLoads computes the quota-relevant footprint of one owner's live
// workspaces (excludeName skipped — a workspace under admission counts
// through its own load, not as its own sibling). It is THE shared
// implementation for the webhook, the reconciler re-check and the
// portal quota view: the three used to carry hand-copied loops whose
// vanished-template fallbacks had silently diverged (the portal counted
// 0 storage where the enforcement counted DefaultHomeSize — the view
// undercut what admission applied). One fallback now: a workspace whose
// template is gone still holds its home volume, so it weighs
// DefaultHomeSize of storage and zero compute.
func OwnerLoads(workspaces []waasv1alpha2.Workspace, owner, excludeName string,
	templates map[string]*waasv1alpha2.WorkspaceTemplate, catalog []waasv1alpha2.WorkspaceImage) []Load {
	var loads []Load
	for i := range workspaces {
		ws := &workspaces[i]
		if ws.Name == excludeName || ws.Spec.Owner != owner || !ws.DeletionTimestamp.IsZero() {
			continue
		}
		tpl := templates[ws.Spec.TemplateRef]
		if tpl == nil {
			loads = append(loads, Load{Storage: resource.MustParse(waasv1alpha2.DefaultHomeSize), Paused: ws.Spec.Paused})
			continue
		}
		load, _ := LoadOf(ws, tpl, FindImage(catalog, tpl.Spec.Image))
		loads = append(loads, load)
	}
	return loads
}

// RetainedLoad is the footprint of one retained volume.
func RetainedLoad(size resource.Quantity) Load {
	return Load{Storage: size, Paused: true, Detached: true}
}

// RetainedVolumeLoads converts an owner's retained volumes (PVCs listed
// cluster-wide with LabelRetained + LabelOwner — they live wherever
// their workspace was placed) into storage-only loads. exclude skips the
// volume the workspace under evaluation is ADOPTING (spec.homeVolumeName):
// its weight is the workspace's own load, counting it here would double.
func RetainedVolumeLoads(pvcs []corev1.PersistentVolumeClaim, exclude types.NamespacedName) []Load {
	var out []Load
	for i := range pvcs {
		pvc := &pvcs[i]
		if !pvc.DeletionTimestamp.IsZero() {
			continue
		}
		if pvc.Namespace == exclude.Namespace && pvc.Name == exclude.Name {
			continue
		}
		out = append(out, RetainedLoad(pvc.Spec.Resources.Requests[corev1.ResourceStorage]))
	}
	return out
}

// TemplateHasKasmVNC reports whether any of the template's protocols is
// the web-native KasmVNC endpoint. It says nothing of the waas-agent,
// which a template can turn off: the quota math reads the spec's
// AgentEntry (SidecarFootprintOf).
func TemplateHasKasmVNC(tpl *waasv1alpha2.WorkspaceTemplate) bool {
	return tpl.Spec.HasKasmVNC()
}

// LoadOf computes the footprint the cluster will actually grant a
// workspace: limits if set, else requests, else the image default. The
// bool reports whether compute could be determined at all — callers
// enforcing compute caps must treat "false" as a denial, otherwise a
// size-less workspace would evade every aggregate.
func LoadOf(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, img *waasv1alpha2.WorkspaceImage) (Load, bool) {
	load := Load{Paused: ws.Spec.Paused}

	rr := tpl.Spec.Resources
	if ws.Spec.Resources != nil {
		rr = *ws.Spec.Resources
	}
	cpu, cpuOK := pick(rr, corev1.ResourceCPU)
	mem, memOK := pick(rr, corev1.ResourceMemory)
	if !cpuOK || !memOK {
		if img != nil && img.Spec.Resources != nil && img.Spec.Resources.Default != nil {
			if !cpuOK && img.Spec.Resources.Default.CPU != nil {
				cpu, cpuOK = *img.Spec.Resources.Default.CPU, true
			}
			if !memOK && img.Spec.Resources.Default.Memory != nil {
				mem, memOK = *img.Spec.Resources.Default.Memory, true
			}
		}
	}
	load.CPU, load.Memory = cpu, mem

	// Add what runs beside the desktop, or the aggregate caps and the
	// portal's "used" numbers undercount what the cluster actually grants
	// (a ResourceQuota sums every container of every pod).
	footprint := SidecarFootprintOf(tpl)
	if cpuOK && memOK {
		load.addSidecars(footprint)
	}
	// Known without the desktop's size: the sidecars bound holds either way.
	load.DeclaredSidecarCPU, load.DeclaredSidecarMemory = footprint.Declared()
	if unbounded := tpl.Spec.Workload.UnboundedContainers(); len(unbounded) > 0 {
		load.UnboundedContainer = unbounded[0]
	}

	if tpl.Spec.HomeEnabled() {
		load.Storage = tpl.Spec.HomeClaimSpec().Resources.Requests[corev1.ResourceStorage]
	}
	return load, cpuOK && memOK
}

// SidecarFootprint is what a template's pod carries beside its desktop
// container, split the way Kubernetes (and so a ResourceQuota) sizes a
// pod: the containers running together are summed, and an init container
// that runs to completion only counts when it alone exceeds that sum.
// The single computation behind the pod total (Load), the
// limits.perWorkspace.sidecars bound and the api-server's per-template
// sidecarOverhead.
// shortcut: a run-to-completion init container declared after a
// restartable one is not added to it as Kubernetes does; upgrade if
// templates start mixing the two.
type SidecarFootprint struct {
	// Platform is the waas-agent the operator injects (zero without
	// one): it runs along like Steady, but no template declares it.
	PlatformCPU, PlatformMemory resource.Quantity
	// PlatformDeclared: the template sizes the agent itself
	// (agent.resources), which makes it the author's to answer for under
	// limits.perWorkspace.sidecars.
	PlatformDeclared bool
	// Steady sums the limits of the template's sidecars and restartable
	// init containers.
	SteadyCPU, SteadyMemory resource.Quantity
	// PeakInit is the largest limit among the template's init containers
	// running to completion (they run one at a time: never their sum).
	PeakInitCPU, PeakInitMemory resource.Quantity
}

// SidecarFootprintOf reads a template's footprint. The waas-agent is
// counted on every template that leaves it enabled: the kasmvnc driver's
// agentEnabled also checks the operator's image and the desktop's
// resolved VNC_PW, neither knowable here nor to the api-server, so the
// rare template that ends up without it only makes the quota math a
// little more conservative, never wrong in the unsafe direction.
func SidecarFootprintOf(tpl *waasv1alpha2.WorkspaceTemplate) SidecarFootprint {
	var f SidecarFootprint
	if entry := tpl.Spec.AgentEntry(); entry != nil {
		limits := entry.Agent.EffectiveResources().Limits
		f.PlatformCPU, f.PlatformMemory = limits[corev1.ResourceCPU], limits[corev1.ResourceMemory]
		f.PlatformDeclared = entry.Agent.SetsResources()
	}
	wl := tpl.Spec.Workload
	if wl == nil {
		return f
	}
	for i, c := range append(slices.Clone(wl.Sidecars), wl.InitContainers...) {
		cpu, mem := c.Resources.Limits[corev1.ResourceCPU], c.Resources.Limits[corev1.ResourceMemory]
		if i < len(wl.Sidecars) || waasv1alpha2.RestartableInit(&c) {
			f.SteadyCPU.Add(cpu)
			f.SteadyMemory.Add(mem)
			continue
		}
		f.PeakInitCPU, f.PeakInitMemory = larger(f.PeakInitCPU, cpu), larger(f.PeakInitMemory, mem)
	}
	return f
}

// Declared is what the template's own containers weigh, the value
// limits.perWorkspace.sidecars bounds: max(Steady, PeakInit) per
// resource. The platform's waas-agent is not the template author's to
// size, so it stays out, unless the template sizes it (PlatformDeclared):
// it then runs along with Steady.
func (f SidecarFootprint) Declared() (cpu, memory resource.Quantity) {
	cpu, memory = f.SteadyCPU.DeepCopy(), f.SteadyMemory.DeepCopy()
	if f.PlatformDeclared {
		cpu.Add(f.PlatformCPU)
		memory.Add(f.PlatformMemory)
	}
	return larger(cpu, f.PeakInitCPU), larger(memory, f.PeakInitMemory)
}

// Overhead is what runs next to the desktop for the workspace's whole
// life, waas-agent included: what a pod weighs beyond its desktop
// container unless a run-to-completion init container outweighs them all.
func (f SidecarFootprint) Overhead() (cpu, memory resource.Quantity) {
	cpu, memory = f.PlatformCPU.DeepCopy(), f.PlatformMemory.DeepCopy()
	cpu.Add(f.SteadyCPU)
	memory.Add(f.SteadyMemory)
	return cpu, memory
}

func larger(a, b resource.Quantity) resource.Quantity {
	if b.Cmp(a) > 0 {
		return b
	}
	return a
}

// addSidecars grows a desktop-only load to the pod total: the desktop
// plus the footprint's Overhead, or its largest run-to-completion init
// container when that alone is larger.
func (l *Load) addSidecars(f SidecarFootprint) {
	cpu, mem := f.Overhead()
	l.SidecarCPU, l.SidecarMemory = extra(l.CPU, cpu, f.PeakInitCPU), extra(l.Memory, mem, f.PeakInitMemory)
	l.CPU.Add(l.SidecarCPU)
	l.Memory.Add(l.SidecarMemory)
}

// extra is what the pod weighs beyond its desktop container:
// max(desktop+sidecars, largest init) - desktop.
func extra(desktop, sidecars, largestInit resource.Quantity) resource.Quantity {
	largestInit = largestInit.DeepCopy()
	largestInit.Sub(desktop)
	return larger(sidecars, largestInit)
}

func pick(rr corev1.ResourceRequirements, name corev1.ResourceName) (resource.Quantity, bool) {
	if q, ok := rr.Limits[name]; ok {
		return q, true
	}
	if q, ok := rr.Requests[name]; ok {
		return q, true
	}
	return resource.Quantity{}, false
}

// CheckLimits validates one workspace's footprint against the image
// bounds and the policy caps, given the loads of the user's OTHER
// workspaces. Every message carries the numbers that matter, because it
// ends up verbatim in kubectl output, CR conditions and the portal.
func CheckLimits(load Load, computeKnown bool, img *waasv1alpha2.WorkspaceImage, pol *waasv1alpha2.WorkspacePolicy, others []Load) *Denial {
	lim := pol.Spec.Limits

	// Retained volumes weigh on storage only: they are not workspaces.
	workspaceCount := 0
	for _, o := range others {
		if !o.Detached {
			workspaceCount++
		}
	}
	if lim.MaxWorkspaces != nil && int32(workspaceCount)+1 > *lim.MaxWorkspaces {
		return denyf(ReasonQuotaExceeded,
			"policy %q: workspace quota reached (%d/%d)", pol.Name, workspaceCount, *lim.MaxWorkspaces)
	}

	// Running quota only guards transitions INTO compute: a paused
	// workspace (create-paused or pausing) never consumes a slot.
	if lim.MaxRunningWorkspaces != nil && !load.Paused {
		running := 0
		for _, o := range others {
			if !o.Detached && !o.Paused {
				running++
			}
		}
		if int32(running)+1 > *lim.MaxRunningWorkspaces {
			return denyf(ReasonQuotaExceeded,
				"policy %q: running workspace quota reached (%d/%d); pause a workspace to free a slot",
				pol.Name, running, *lim.MaxRunningWorkspaces)
		}
	}

	capsCompute := (lim.PerWorkspace != nil && (lim.PerWorkspace.CPU != nil || lim.PerWorkspace.Memory != nil)) ||
		(lim.Aggregate != nil && (lim.Aggregate.CPU != nil || lim.Aggregate.Memory != nil)) ||
		(img.Spec.Resources != nil && img.Spec.Resources.Max != nil)
	if capsCompute && !computeKnown {
		return denyf(ReasonResourcesInvalid,
			"policy %q caps compute but the workspace declares no cpu/memory (set template or workspace resources, or a default on image %q)",
			pol.Name, img.Name)
	}

	// The namespace ResourceQuota rendered from the aggregate refuses a pod
	// with a container lacking limits, and a sidecars cap cannot hold a
	// container of unknown weight; deny here with the reason instead.
	// Like the aggregate itself, only on a transition into compute: a
	// paused workspace has no pod.
	if load.UnboundedContainer != "" && !load.Paused {
		capped := ""
		if agg := lim.Aggregate; agg != nil && (agg.CPU != nil || agg.Memory != nil) {
			capped = "aggregate"
		} else if sc := sidecarsCap(lim); sc != nil && (sc.CPU != nil || sc.Memory != nil) {
			capped = "sidecars"
		}
		if capped != "" {
			return denyf(ReasonResourcesInvalid,
				"policy %q caps %s compute but the template's container %q does not set both cpu and memory limits (workload.sidecars and workload.initContainers need resources.limits.cpu and .memory)",
				pol.Name, capped, load.UnboundedContainer)
		}
	}

	// Per-workspace: effective cap = min(image.max, policy.perWorkspace);
	// image.min guards against undersizing. Both bound the desktop
	// container alone (the sidecar is not the user's to size).
	deskCPU, deskMem := load.CPU.DeepCopy(), load.Memory.DeepCopy()
	deskCPU.Sub(load.SidecarCPU)
	deskMem.Sub(load.SidecarMemory)
	if img.Spec.Resources != nil {
		if m := img.Spec.Resources.Min; m != nil {
			if m.CPU != nil && deskCPU.Cmp(*m.CPU) < 0 {
				return denyf(ReasonResourcesInvalid, "image %q requires at least cpu=%s (got %s)", img.Name, m.CPU, &deskCPU)
			}
			if m.Memory != nil && deskMem.Cmp(*m.Memory) < 0 {
				return denyf(ReasonResourcesInvalid, "image %q requires at least memory=%s (got %s)", img.Name, m.Memory, &deskMem)
			}
		}
		if m := img.Spec.Resources.Max; m != nil {
			if m.CPU != nil && deskCPU.Cmp(*m.CPU) > 0 {
				return denyf(ReasonResourcesInvalid, "image %q caps cpu at %s (got %s)", img.Name, m.CPU, &deskCPU)
			}
			if m.Memory != nil && deskMem.Cmp(*m.Memory) > 0 {
				return denyf(ReasonResourcesInvalid, "image %q caps memory at %s (got %s)", img.Name, m.Memory, &deskMem)
			}
		}
	}
	if pw := lim.PerWorkspace; pw != nil {
		if pw.CPU != nil && deskCPU.Cmp(*pw.CPU) > 0 {
			return denyf(ReasonResourcesInvalid, "policy %q caps cpu at %s per workspace (got %s)", pol.Name, pw.CPU, &deskCPU)
		}
		if pw.Memory != nil && deskMem.Cmp(*pw.Memory) > 0 {
			return denyf(ReasonResourcesInvalid, "policy %q caps memory at %s per workspace (got %s)", pol.Name, pw.Memory, &deskMem)
		}
		if pw.Home != nil && load.Storage.Cmp(*pw.Home) > 0 {
			return denyf(ReasonResourcesInvalid, "policy %q caps home volume at %s (got %s)", pol.Name, pw.Home, &load.Storage)
		}
	}
	// The template's own sidecars and init containers, whatever the
	// desktop's size. Like the limits requirement above, only on a
	// transition into compute.
	if sc := sidecarsCap(lim); sc != nil && !load.Paused {
		if sc.CPU != nil && load.DeclaredSidecarCPU.Cmp(*sc.CPU) > 0 {
			return denyf(ReasonResourcesInvalid, "policy %q caps sidecars cpu at %s per workspace (got %s)", pol.Name, sc.CPU, &load.DeclaredSidecarCPU)
		}
		if sc.Memory != nil && load.DeclaredSidecarMemory.Cmp(*sc.Memory) > 0 {
			return denyf(ReasonResourcesInvalid, "policy %q caps sidecars memory at %s per workspace (got %s)", pol.Name, sc.Memory, &load.DeclaredSidecarMemory)
		}
	}

	// Aggregates: paused workspaces free their compute but keep storage.
	if agg := lim.Aggregate; agg != nil {
		var cpu, mem, sto resource.Quantity
		for _, o := range others {
			if !o.Paused {
				cpu.Add(o.CPU)
				mem.Add(o.Memory)
			}
			sto.Add(o.Storage)
		}
		if !load.Paused {
			cpu.Add(load.CPU)
			mem.Add(load.Memory)
		}
		sto.Add(load.Storage)

		if agg.CPU != nil && cpu.Cmp(*agg.CPU) > 0 {
			return denyf(ReasonQuotaExceeded, "policy %q: total cpu %s would exceed the %s cap", pol.Name, &cpu, agg.CPU)
		}
		if agg.Memory != nil && mem.Cmp(*agg.Memory) > 0 {
			return denyf(ReasonQuotaExceeded, "policy %q: total memory %s would exceed the %s cap", pol.Name, &mem, agg.Memory)
		}
		if agg.Storage != nil && sto.Cmp(*agg.Storage) > 0 {
			return denyf(ReasonQuotaExceeded,
				"policy %q: total home storage %s (retained volumes included) would exceed the %s cap", pol.Name, &sto, agg.Storage)
		}
	}
	return nil
}

// sidecarsCap is limits.perWorkspace.sidecars, nil when absent (no cap).
func sidecarsCap(lim waasv1alpha2.PolicyLimits) *waasv1alpha2.ComputeSize {
	if lim.PerWorkspace == nil {
		return nil
	}
	return lim.PerWorkspace.Sidecars
}

// CheckProtocol ensures every protocol the template declares is one the
// catalog entry actually serves.
func CheckProtocol(tpl *waasv1alpha2.WorkspaceTemplate, img *waasv1alpha2.WorkspaceImage) *Denial {
	for _, p := range tpl.Spec.Protocols {
		if !slices.Contains(img.Spec.Protocols, waasv1alpha2.Protocol(p.Name)) {
			return denyf(ReasonProtocolMismatch,
				"template %q uses protocol %q but image %q only serves %v", tpl.Name, p.Name, img.Name, img.Spec.Protocols)
		}
	}
	return nil
}

// PlacementValues builds the pattern placeholder values for one
// workspace: the SINGLE place mapping tokens onto their sources (trusted
// identity, workspace displayName, template name and OS).
func PlacementValues(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, id Identity) naming.PatternValues {
	return naming.PatternValues{
		User:         id.Username,
		UserID:       id.Owner,
		Workspace:    ws.Spec.DisplayName,
		TemplateName: tpl.Name,
		OS:           string(tpl.Spec.OS),
	}
}

// ResolvedDefaultNamespace applies the full precedence chain (template
// pattern > operator-wide pattern > built-in) for one workspace.
func ResolvedDefaultNamespace(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, id Identity, globalPattern string) (string, error) {
	pattern := naming.EffectivePattern(tpl.Spec.PlacementNamespacePattern(), globalPattern)
	return naming.ResolveNamespace(pattern, PlacementValues(ws, tpl, id))
}

// CheckOverrides verifies that the creator is entitled to every override
// the workspace carries (overrideRight). globalPattern is the
// operator-wide namespace pattern (env), needed to tell a
// platform-resolved default from a user placement override.
func CheckOverrides(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pol *waasv1alpha2.WorkspacePolicy, id Identity, globalPattern string) *Denial {
	if isAdmin(ws) {
		return nil
	}
	checkField := func(field waasv1alpha2.OverridableField) *Denial {
		return overrideRight(ws, tpl, pol, id, field)
	}

	// A target namespace deviating from the RESOLVED DEFAULT (template
	// pattern > global pattern > built-in) counts as a "placement"
	// override. Rights only: the webhook enforces separately that any
	// value, allowed or not, belongs to the owner.
	if ws.Spec.TargetNamespace != "" {
		def, _ := ResolvedDefaultNamespace(ws, tpl, id, globalPattern)
		if ws.Spec.TargetNamespace != def {
			if d := checkField(waasv1alpha2.FieldPlacement); d != nil {
				return d
			}
		}
	}
	// Custom sizing: spec.resources PRESENT is the override, whatever its
	// values — even a copy of the template's sizing consumes the right
	// (predictable, and immune to the template changing afterwards). The
	// policy LIMITS keep bounding the values separately.
	if ws.Spec.Resources != nil {
		if d := checkField(waasv1alpha2.FieldResources); d != nil {
			return d
		}
	}

	ov := ws.Spec.Overrides
	if ov == nil {
		return nil
	}
	// What the overrides block uses derives from the claims registry
	// (overrides.go) by reflection — enforcement cannot drift from it.
	for field := range overridesUsage(ov) {
		// Stored protocolSettings whose right was withdrawn are left out
		// of the render, never a reason to refuse a resume; the request
		// that brings them is CheckProtocolSettings's.
		if field == waasv1alpha2.FieldProtocolParams {
			continue
		}
		if d := checkField(field); d != nil {
			return d
		}
	}
	if ov.Protocol != "" && tpl.Spec.ProtocolNamed(ov.Protocol) == nil {
		return denyf(ReasonProtocolMismatch,
			"protocol %q is not declared by template %q", ov.Protocol, tpl.Name)
	}
	return nil
}

// isAdmin: the workspace was created by a platform admin (role
// annotation, only trusted writers can set it).
func isAdmin(ws *waasv1alpha2.Workspace) bool {
	return ws.Annotations[waasv1alpha2.AnnotationRole] == "admin"
}

func ownsTemplate(tpl *waasv1alpha2.WorkspaceTemplate, id Identity) bool {
	return tpl.Spec.Overrides != nil && tpl.Spec.Overrides.Owner != "" && tpl.Spec.Overrides.Owner == id.Username
}

// overridesTemplate: a platform admin and the template's owner may
// override any field of the template, whatever it opens to its users.
func overridesTemplate(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, id Identity) bool {
	return isAdmin(ws) || ownsTemplate(tpl, id)
}

// overrideRight is why the workspace's creator may not use one override
// right, nil when they may. Platform admins may override anything. The
// template owner bypasses the template's allow-list but stays subject to
// the policy's. Everyone else needs the field in BOTH lists: the
// template's allowedFields AND the policy's overrides.allowedFields (a
// nil policy block = no policy restriction; pol itself may be nil in
// policy-less clusters).
func overrideRight(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pol *waasv1alpha2.WorkspacePolicy, id Identity, field waasv1alpha2.OverridableField) *Denial {
	if isAdmin(ws) {
		return nil
	}
	if !overridesTemplate(ws, tpl, id) && !tpl.Spec.FieldOverridable(field) {
		return denyf(ReasonOverrideNotAllowed,
			"template %q does not allow overriding %q (allowed: %v)", tpl.Name, field, allowedFields(tpl))
	}
	if pol != nil && pol.Spec.Overrides != nil && !slices.Contains(pol.Spec.Overrides.AllowedFields, field) {
		return denyf(ReasonOverrideNotAllowed,
			"policy %q does not allow overriding %q (policy allows: %v)", pol.Name, field, pol.Spec.Overrides.AllowedFields)
	}
	return nil
}

// ConnectParamsRight is why the connecting user may not tune connection
// parameters (the protocolParams right), nil when they may. The admin
// bypass is the caller's: a connect goes by the user's current role, never
// the one frozen on the workspace.
func ConnectParamsRight(tpl *waasv1alpha2.WorkspaceTemplate, pol *waasv1alpha2.WorkspacePolicy, id Identity) *Denial {
	return overrideRight(&waasv1alpha2.Workspace{}, tpl, pol, id, waasv1alpha2.FieldProtocolParams)
}

// settingsEntry is the template's protocol entry that a workspace's
// overrides.protocolSettings set: the first one with user settings.
func settingsEntry(tpl *waasv1alpha2.WorkspaceTemplate) *waasv1alpha2.WorkspaceProtocol {
	for i := range tpl.Spec.Protocols {
		if len(params.DelegableSettings(tpl.Spec.Protocols[i].Name)) > 0 {
			return &tpl.Spec.Protocols[i]
		}
	}
	return nil
}

// settableNames lists the names one protocol entry admits in the
// workspace's overrides.protocolSettings: the entry's userParams, or every
// delegable setting for a platform admin and the template's owner.
func settableNames(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, entry *waasv1alpha2.WorkspaceProtocol, id Identity) []string {
	if !overridesTemplate(ws, tpl, id) {
		return params.ResolveUserParamNames(entry.Name, entry.UserParams)
	}
	var names []string
	for _, p := range params.DelegableSettings(entry.Name) {
		names = append(names, p.Name)
	}
	return names
}

// SettableProtocolSettings lists the overrides.protocolSettings names the
// identity and role ws carries may set today: none without the
// protocolParams right. What the portal offers, from the rule that judges
// the request. The api-server passes a copy under the owner's current
// identity, without the role, once the owner lost the admin role.
func SettableProtocolSettings(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pol *waasv1alpha2.WorkspacePolicy) []string {
	entry := settingsEntry(tpl)
	id := IdentityOf(ws)
	if entry == nil || overrideRight(ws, tpl, pol, id, waasv1alpha2.FieldProtocolParams) != nil {
		return nil
	}
	return settableNames(ws, tpl, entry, id)
}

// splitSettings splits the workspace's overrides.protocolSettings for one
// protocol entry of its template: the values the entry admits, and the
// violations of the others (in name order, then the quality rule). The
// catalogue (names, kinds, bounds) holds for everyone; a platform admin
// and the template's owner skip the entry's userParams (settableNames). A
// bypass subject does not: the render cannot tell who wrote a value.
func splitSettings(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, entry *waasv1alpha2.WorkspaceProtocol, id Identity, catalogueOnly bool) (map[string]string, []*params.Violation) {
	allowList := settableNames(ws, tpl, entry, id)
	admitted := map[string]string{}
	var refused []*params.Violation
	for _, name := range slices.Sorted(maps.Keys(ws.Spec.Overrides.ProtocolSettings)) {
		value := ws.Spec.Overrides.ProtocolSettings[name]
		if v := params.ValidateUserSettings(entry.Name, map[string]string{name: value}, allowList, catalogueOnly); v != nil {
			refused = append(refused, v)
			continue
		}
		admitted[name] = value
	}
	if entry.Name == string(waasv1alpha2.ProtocolKasmVNC) {
		if v := kasmcfg.QualityViolation(entry.Config, admitted); v != nil {
			delete(admitted, v.Name)
			refused = append(refused, v)
		}
	}
	return admitted, refused
}

// CheckProtocolSettings judges the overrides.protocolSettings a request
// brings: the protocolParams right (overrideRight), then every value
// against the template (splitSettings). catalogueOnly keeps the names
// and the values only, whoever asks: the api-server's early refusal.
func CheckProtocolSettings(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pol *waasv1alpha2.WorkspacePolicy, id Identity, catalogueOnly bool) *Denial {
	if ws.Spec.Overrides == nil || len(ws.Spec.Overrides.ProtocolSettings) == 0 {
		return nil
	}
	entry := settingsEntry(tpl)
	if entry == nil {
		return denyf(ReasonOverrideNotAllowed,
			"overrides.protocolSettings: template %q serves no protocol with user settings", tpl.Name)
	}
	if !catalogueOnly {
		if d := overrideRight(ws, tpl, pol, id, waasv1alpha2.FieldProtocolParams); d != nil {
			return d
		}
	}
	if _, refused := splitSettings(ws, tpl, entry, id, catalogueOnly); len(refused) > 0 {
		return denyf(ReasonOverrideNotAllowed, "overrides.protocolSettings: %v", refused[0])
	}
	return nil
}

// AdmittedProtocolSettings returns the overrides.protocolSettings values
// to render: what CheckProtocolSettings would accept today from the
// workspace's creator. A value admitted when it was written and no longer
// (the right, the template's userParams or its config changed since) is
// left out, not an error.
func AdmittedProtocolSettings(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pol *waasv1alpha2.WorkspacePolicy) map[string]string {
	entry := settingsEntry(tpl)
	id := IdentityOf(ws)
	if ws.Spec.Overrides == nil || len(ws.Spec.Overrides.ProtocolSettings) == 0 || entry == nil || overrideRight(ws, tpl, pol, id, waasv1alpha2.FieldProtocolParams) != nil {
		return nil
	}
	admitted, _ := splitSettings(ws, tpl, entry, id, false)
	return admitted
}

// RemoteWorkspacesAllowed reports whether the resolved policy opts its
// users into the Remote Workspaces feature. Nil policy = denied.
func RemoteWorkspacesAllowed(pol *waasv1alpha2.WorkspacePolicy) bool {
	return pol != nil && pol.Spec.RemoteWorkspaces
}

func allowedFields(tpl *waasv1alpha2.WorkspaceTemplate) []waasv1alpha2.OverridableField {
	if tpl.Spec.Overrides == nil {
		return nil
	}
	return tpl.Spec.Overrides.AllowedFields
}

func nonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}
