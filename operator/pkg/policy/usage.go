package policy

import (
	"context"
	"fmt"
	"maps"
	"slices"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// Inventory is what usage is computed from: the workspaces, their
// templates and the owner-labeled home volumes. It is THE shared
// implementation for the webhook, the reconciler re-check and the portal
// quota views. Each used to list and combine these on its own, and they
// had diverged: a volume attached through spec.homeVolumeName weighed its
// real size in the webhook only, and the template's size everywhere else.
type Inventory struct {
	workspaces []waasv1alpha2.Workspace
	templates  map[string]*waasv1alpha2.WorkspaceTemplate
	volumes    []corev1.PersistentVolumeClaim
	volumeAt   map[types.NamespacedName]*corev1.PersistentVolumeClaim
}

// NewInventory indexes already listed objects.
func NewInventory(workspaces []waasv1alpha2.Workspace, templates []waasv1alpha2.WorkspaceTemplate, volumes []corev1.PersistentVolumeClaim) *Inventory {
	inv := &Inventory{
		workspaces: workspaces,
		templates:  make(map[string]*waasv1alpha2.WorkspaceTemplate, len(templates)),
		volumes:    volumes,
		volumeAt:   make(map[types.NamespacedName]*corev1.PersistentVolumeClaim, len(volumes)),
	}
	for i := range templates {
		inv.templates[templates[i].Name] = &templates[i]
	}
	for i := range volumes {
		inv.volumeAt[client.ObjectKeyFromObject(&volumes[i])] = &volumes[i]
	}
	return inv
}

// ListInventory reads, in three LISTs, what the usage of one owner is
// computed from, or of every owner when owner is "". Workspaces and
// templates come from namespace; volumes are listed cluster-wide, since
// they live wherever their workspace was placed.
func ListInventory(ctx context.Context, c client.Reader, namespace, owner string) (*Inventory, error) {
	workspaces := &waasv1alpha2.WorkspaceList{}
	if err := c.List(ctx, workspaces, client.InNamespace(namespace)); err != nil {
		return nil, fmt.Errorf("listing workspaces: %w", err)
	}
	templates := &waasv1alpha2.WorkspaceTemplateList{}
	if err := c.List(ctx, templates, client.InNamespace(namespace)); err != nil {
		return nil, fmt.Errorf("listing templates: %w", err)
	}
	volumes, err := ListHomeVolumes(ctx, c, owner)
	if err != nil {
		return nil, err
	}
	return NewInventory(workspaces.Items, templates.Items, volumes), nil
}

// ListHomeVolumes is the volume LIST of ListInventory, for a caller that
// already holds the workspaces and templates.
func ListHomeVolumes(ctx context.Context, c client.Reader, owner string) ([]corev1.PersistentVolumeClaim, error) {
	var owned client.ListOption = client.HasLabels{waasv1alpha2.LabelOwner}
	if owner != "" {
		owned = client.MatchingLabels{waasv1alpha2.LabelOwner: owner}
	}
	volumes := &corev1.PersistentVolumeClaimList{}
	if err := c.List(ctx, volumes, owned); err != nil {
		return nil, fmt.Errorf("listing home volumes: %w", err)
	}
	return volumes.Items, nil
}

// Owners lists, sorted, the users owning at least one workspace.
func (inv *Inventory) Owners() []string {
	set := map[string]struct{}{}
	for i := range inv.workspaces {
		set[inv.workspaces[i].Spec.Owner] = struct{}{}
	}
	return slices.Sorted(maps.Keys(set))
}

// attached returns the volume ws takes as its home, as the reconciler
// does (ensureHomePVC, docs/adr/0005): the one spec.homeVolumeName names,
// or the existing "<workloadName>-home", which is taken over when it is
// retained or already labeled for ws. Never a claim of another owner. Nil
// when its template keeps no persistent home (nothing is attached, a
// retained volume it names keeps counting as retained) or when there is no
// such claim. tpl is nil for a vanished template: the workspace still
// holds its home.
func (inv *Inventory) attached(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) *corev1.PersistentVolumeClaim {
	if tpl != nil && !tpl.Spec.HomeEnabled() {
		return nil
	}
	pvc := inv.volumeAt[types.NamespacedName{Namespace: ws.EffectiveTargetNamespace(), Name: ws.EffectiveHomeVolumeName()}]
	if pvc == nil || pvc.Labels[waasv1alpha2.LabelOwner] != ws.Spec.Owner {
		return nil
	}
	if ws.Spec.HomeVolumeName == "" && pvc.Labels[waasv1alpha2.LabelRetained] != "true" &&
		waasv1alpha2.WorkspaceKeyOf(pvc) != client.ObjectKeyFromObject(ws) {
		return nil
	}
	return pvc
}

// OversizedHomes returns the home size templateName declares and, by
// workspace name, the attached volumes requesting more: the operator only
// ever grows a claim, so these keep their size. Terminating workspaces and
// volumes are left out.
func (inv *Inventory) OversizedHomes(templateName string) (resource.Quantity, map[string]resource.Quantity) {
	tpl := inv.templates[templateName]
	if tpl == nil {
		return resource.Quantity{}, nil
	}
	declared := tpl.Spec.HomeClaimSpec().Resources.Requests[corev1.ResourceStorage]
	over := map[string]resource.Quantity{}
	for i := range inv.workspaces {
		ws := &inv.workspaces[i]
		if ws.Spec.TemplateRef != templateName || !ws.DeletionTimestamp.IsZero() {
			continue
		}
		if pvc := inv.attached(ws, tpl); pvc != nil && pvc.DeletionTimestamp.IsZero() {
			if size := pvc.Spec.Resources.Requests[corev1.ResourceStorage]; size.Cmp(declared) > 0 {
				over[ws.Name] = size
			}
		}
	}
	return declared, over
}

// weighAttached gives load the real size of the volume ws attached. One
// named by spec.homeVolumeName was sized by the template it was created
// under and is never resized: it weighs exactly that. The derived one is
// expanded to the template's size, so it weighs the larger of the two.
func (inv *Inventory) weighAttached(load *Load, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) *corev1.PersistentVolumeClaim {
	pvc := inv.attached(ws, tpl)
	if pvc != nil {
		if size, ok := pvc.Spec.Resources.Requests[corev1.ResourceStorage]; ok && (ws.Spec.HomeVolumeName != "" || size.Cmp(load.Storage) > 0) {
			load.Storage = size
		}
	}
	return pvc
}

// LoadOf is the package-level LoadOf with an attached volume at its real
// size.
func (inv *Inventory) LoadOf(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, img *waasv1alpha2.WorkspaceImage) (Load, bool) {
	load, known := LoadOf(ws, tpl, img)
	inv.weighAttached(&load, ws, tpl)
	return load, known
}

// OwnerLoads computes the quota-relevant footprint of one owner: the live
// workspaces, then the retained volumes, which weigh on the aggregate
// storage cap and never on the workspace count (keeping a volume is
// keeping its quota share). under, nil for a view, is the workspace under
// evaluation with the template it is judged against: it counts through
// its own load, not here. A workspace whose template is gone still holds
// its home volume, so it weighs DefaultHomeSize of storage and zero
// compute. A retained volume that a workspace attaches weighs on that
// workspace only: the operator has not relabeled it yet. The home a
// terminating workspace keeps is retained before the operator labels it.
func (inv *Inventory) OwnerLoads(owner string, under *waasv1alpha2.Workspace, underTpl *waasv1alpha2.WorkspaceTemplate, catalog []waasv1alpha2.WorkspaceImage) []Load {
	var loads []Load
	taken := map[*corev1.PersistentVolumeClaim]bool{}
	if under != nil {
		taken[inv.attached(under, underTpl)] = true
	}
	kept := map[*corev1.PersistentVolumeClaim]bool{}
	for i := range inv.workspaces {
		ws := &inv.workspaces[i]
		if (under != nil && ws.Name == under.Name) || ws.Spec.Owner != owner {
			continue
		}
		if !ws.DeletionTimestamp.IsZero() {
			if ws.Annotations[waasv1alpha2.AnnotationDeleteHome] != "true" {
				// nil template: the finalizer retains a claim the
				// workspace owns whatever the template says.
				kept[inv.attached(ws, nil)] = true
			}
			continue
		}
		tpl := inv.templates[ws.Spec.TemplateRef]
		load := Load{Storage: resource.MustParse(waasv1alpha2.DefaultHomeSize), Paused: !ws.HoldsCompute()}
		if tpl != nil {
			load, _ = LoadOf(ws, tpl, FindImage(catalog, tpl.Spec.Image))
		}
		taken[inv.weighAttached(&load, ws, tpl)] = true
		loads = append(loads, load)
	}
	for i := range inv.volumes {
		pvc := &inv.volumes[i]
		if (pvc.Labels[waasv1alpha2.LabelRetained] != "true" && !kept[pvc]) || pvc.Labels[waasv1alpha2.LabelOwner] != owner ||
			!pvc.DeletionTimestamp.IsZero() || taken[pvc] {
			continue
		}
		loads = append(loads, RetainedLoad(pvc.Spec.Resources.Requests[corev1.ResourceStorage]))
	}
	return loads
}
