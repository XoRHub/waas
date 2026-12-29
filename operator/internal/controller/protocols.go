package controller

import (
	"context"
	"fmt"
	"maps"
	"slices"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/internal/protocol/drivers"
	"github.com/xorhub/waas/operator/pkg/policy"
)

// The controller's side of the protocol driver contract
// (operator/internal/protocol): it does the I/O and assembles the
// objects, the drivers say what their protocol adds. Nothing here or in
// the builders names a protocol.

// enabledDrivers are the drivers of the protocols the template serves, in
// registry order: the order of every contribution and of the credential
// priority.
func (r *WorkspaceReconciler) enabledDrivers(tpl *waasv1alpha2.WorkspaceTemplate) []protocol.Driver {
	var enabled []protocol.Driver
	for _, d := range drivers.New(r.Agent).All() {
		if d.Enabled(tpl) {
			enabled = append(enabled, d)
		}
	}
	return enabled
}

// workspaceProtocols is what the drivers need and ask for one workspace,
// resolved ONCE per reconcile so that the ConfigMap, the pod template and
// the Service are built from the same decision: the config a pod's hash
// annotation fingerprints is the one its ConfigMap holds.
type workspaceProtocols struct {
	drivers []protocol.Driver
	// policy is the owner's; zero (fail-closed) when no driver needs it.
	policy protocol.PolicyDecision
	// configs[i] is drivers[i]'s rendered config, nil when it has none or
	// when it failed to render (configErr).
	configs   []map[string]string
	configErr error
	// credential is the workspace's one generated password, if any.
	credential protocol.Credential
	// ignoredSettings names the overrides.protocolSettings left out of
	// the render (policy.Settings).
	ignoredSettings []string
	// catalogImage is the template's catalog entry (architectures, pull
	// secret), nil when it has none. Set by Reconcile from its one read
	// of the catalog.
	catalogImage *waasv1alpha2.WorkspaceImage
}

func (r *WorkspaceReconciler) resolveProtocols(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) workspaceProtocols {
	p := workspaceProtocols{drivers: r.enabledDrivers(tpl)}
	p.credential = generatedCredential(p.drivers, ws, tpl)
	// One WorkspacePolicy list, only for the templates that pay for it.
	if slices.ContainsFunc(p.drivers, protocol.Driver.NeedsPolicy) {
		p.policy = r.ownerPolicy(ctx, ws, tpl)
	}
	if ws.Spec.Overrides != nil {
		for _, name := range slices.Sorted(maps.Keys(ws.Spec.Overrides.ProtocolSettings)) {
			if _, admitted := p.policy.Settings[name]; !admitted {
				p.ignoredSettings = append(p.ignoredSettings, name)
			}
		}
	}
	p.configs = make([]map[string]string, len(p.drivers))
	for i, d := range p.drivers {
		config, err := d.RenderConfig(tpl, p.policy)
		if err != nil && p.configErr == nil {
			p.configErr = fmt.Errorf("building %s config %s: %w", d.Name(), computeName(ws), err)
		}
		p.configs[i] = config
	}
	return p
}

// ownerPolicy resolves what the workspace OWNER's policy allows.
// Container-level enforcement can only follow ONE policy per workload, so
// it is the owner's (personal namespaces make owner == user in practice;
// a shared workspace enforces the owner's policy for everyone).
// Resolution failure fails closed: the zero decision.
func (r *WorkspaceReconciler) ownerPolicy(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) protocol.PolicyDecision {
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := r.List(ctx, policies, client.InNamespace(ws.Namespace)); err != nil {
		return protocol.PolicyDecision{}
	}
	id := policy.IdentityOf(ws)
	pol, _, denial := policy.Resolve(policies.Items, id)
	if denial != nil {
		return protocol.PolicyDecision{}
	}
	d := protocol.PolicyDecision{Watermark: policy.WatermarkOf(pol), Username: id.Username}
	d.ClipboardCopy, d.ClipboardPaste = policy.ClipboardOf(pol)
	d.MaxCopyBytes, d.MaxPasteBytes = policy.ClipboardLimitsOf(pol)
	d.Upload, d.Download = policy.FileTransferOf(pol)
	d.AudioPlayback, d.Microphone = policy.AudioOf(pol)
	d.Settings = policy.AdmittedProtocolSettings(ws, tpl, pol)
	return d
}

// ensureProtocolConfig keeps the per-workspace ConfigMap converged on the
// drivers' rendered config files, and removes it when the template's
// protocols have none. The ConfigMap shares the workload's name: the
// teardown finalizer's name-based sweep and the janitor's content check
// cover it with zero extra code.
func (r *WorkspaceReconciler) ensureProtocolConfig(ctx context.Context, ws *waasv1alpha2.Workspace, p workspaceProtocols) error {
	if p.configErr != nil {
		return p.configErr
	}
	data := map[string]string{}
	for _, config := range p.configs {
		maps.Copy(data, config)
	}

	key := computeKey(ws)
	existing := &corev1.ConfigMap{}
	err := r.Get(ctx, key, existing)
	if len(data) == 0 {
		// No config file to mount: drop any stale ConfigMap (the template
		// served another protocol before). Somebody else's is none of ours.
		if err == nil && ownedBy(existing, ws) {
			if derr := r.Delete(ctx, existing); derr != nil && !apierrors.IsNotFound(derr) {
				return fmt.Errorf("deleting protocol config %s: %w", key.Name, derr)
			}
		}
		return nil
	}

	stale := false
	for name, content := range data {
		stale = stale || existing.Data[name] != content
	}
	switch {
	case apierrors.IsNotFound(err):
		cm := &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      key.Name,
				Namespace: key.Namespace,
				Labels:    workspaceLabels(ws),
			},
			Data: data,
		}
		if err := r.setOwnerIfLocal(ws, cm); err != nil {
			return fmt.Errorf("setting owner on protocol config: %w", err)
		}
		if err := r.Create(ctx, cm); err != nil && !apierrors.IsAlreadyExists(err) {
			return fmt.Errorf("creating protocol config %s: %w", key.Name, err)
		}
	case err != nil:
		return fmt.Errorf("fetching protocol config %s: %w", key.Name, err)
	case !ownedBy(existing, ws):
		return r.requireOwned(existing, ws)
	case stale:
		existing.Data = data
		if err := r.Update(ctx, existing); err != nil {
			return fmt.Errorf("syncing protocol config %s: %w", key.Name, err)
		}
	}
	return nil
}
