package v1alpha2

// Placement enforcement tests: a user can only place workloads in their
// own namespace (identity-derived prefix or ownership label), placement
// and workload naming are frozen after creation, workload names cannot
// collide inside a namespace, and reserved metadata keys are rejected for
// every caller.

import (
	"context"
	"errors"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func placementTemplate() *waasv1alpha2.WorkspaceTemplate {
	t := tpl()
	t.Spec.Placement = &waasv1alpha2.WorkspacePlacement{Namespace: "waas-{user}"}
	t.Spec.Overrides = &waasv1alpha2.TemplateOverrides{
		AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldPlacement, waasv1alpha2.FieldMetadata},
	}
	return t
}

func TestPlacementOwnNamespaceAllowed(t *testing.T) {
	v := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy())
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice" // matches the resolved pattern for alice
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), ws); err != nil {
		t.Fatalf("expected admit, got %v", err)
	}
}

func TestPlacementForeignNamespaceDenied(t *testing.T) {
	v := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy())
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-bob" // someone else's namespace
	})
	_, err := v.ValidateCreate(asCaller(apiSA), ws)
	if err == nil || !strings.Contains(err.Error(), "PlacementDenied") {
		t.Fatalf("expected PlacementDenied, got %v", err)
	}
}

func TestPlacementExistingOwnedNamespaceAllowed(t *testing.T) {
	// A namespace that does not match the current username-derived prefix
	// but carries this owner's ownership label stays reachable (e.g. the
	// username changed upstream at the IdP).
	owned := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:   "waas-legacy-alias",
		Labels: map[string]string{waasv1alpha2.LabelOwner: ownerUUID},
	}}
	v := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy(), owned)
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-legacy-alias"
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), ws); err != nil {
		t.Fatalf("expected admit through ownership label, got %v", err)
	}
}

// Now that "waas-{user}" is the default, a namespace inside another
// user's prefix territory IS that user's personal namespace — quota and
// retained volumes included. The name prefix must not open it.
func TestPlacementPrefixDoesNotOpenAnotherUsersNamespace(t *testing.T) {
	// "waas-alice-lab" is alice's prefix territory AND the personal
	// namespace of the user "alice-lab", already bootstrapped for them.
	foreign := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name:   "waas-alice-lab",
		Labels: map[string]string{waasv1alpha2.LabelOwner: "someone-else-uuid"},
	}}
	v := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy(), foreign)
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice-lab"
	})
	_, err := v.ValidateCreate(asCaller(apiSA), ws)
	if err == nil || !strings.Contains(err.Error(), "PlacementDenied") {
		t.Fatalf("expected PlacementDenied on another user's personal namespace, got %v", err)
	}

	// The same name stays alice's to create while it does not exist.
	free := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy())
	if _, err := free.ValidateCreate(asCaller(apiSA), ws); err != nil {
		t.Fatalf("expected admit on a free name inside the user's prefix, got %v", err)
	}
}

func TestPlacementSystemNamespaceDeniedForEveryone(t *testing.T) {
	v := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy())
	for _, bad := range []string{"kube-system", nsName /* the platform namespace */} {
		ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
			w.Spec.TargetNamespace = bad
		})
		// system:masters is a bypass subject; shape rules still apply.
		if _, err := v.ValidateCreate(asCaller("admin", "system:masters"), ws); err == nil {
			t.Errorf("target namespace %q must be denied even for bypass callers", bad)
		}
	}
}

func TestPlacementRequiresOverrideRight(t *testing.T) {
	// Template WITHOUT the placement pattern nor the override right: the
	// built-in default resolves to "waas-alice", so any OTHER namespace —
	// even inside the user's own prefix — is a deviation → denied.
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice-lab"
	})
	_, err := v.ValidateCreate(asCaller(apiSA), ws)
	if err == nil || !strings.Contains(err.Error(), "OverrideNotAllowed") {
		t.Fatalf("expected OverrideNotAllowed, got %v", err)
	}
}

func TestPlacementAndWorkloadNameImmutable(t *testing.T) {
	v := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy())
	oldWS := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice"
		w.Spec.WorkloadName = "cad"
	})

	moved := oldWS.DeepCopy()
	moved.Spec.TargetNamespace = "waas-alice-2"
	if _, err := v.ValidateUpdate(asCaller(apiSA), oldWS, moved); err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("targetNamespace must be immutable, got %v", err)
	}

	renamed := oldWS.DeepCopy()
	renamed.Spec.WorkloadName = "cad-2"
	if _, err := v.ValidateUpdate(asCaller(apiSA), oldWS, renamed); err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("workloadName must be immutable, got %v", err)
	}
}

func TestWorkloadNameCollisionDenied(t *testing.T) {
	existing := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice"
		w.Spec.WorkloadName = "cad"
	})
	v := newValidator(t, placementTemplate(), catalogImage(),
		defaultPolicy(func(p *waasv1alpha2.WorkspacePolicy) {
			five := int32(5)
			p.Spec.Limits.MaxWorkspaces = &five
		}), existing)

	dup := workspace("w2", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice"
		w.Spec.WorkloadName = "cad"
	})
	_, err := v.ValidateCreate(asCaller(apiSA), dup)
	if err == nil || !strings.Contains(err.Error(), "already used") {
		t.Fatalf("expected workload-name collision denial, got %v", err)
	}

	// Same name in ANOTHER namespace is fine.
	elsewhere := workspace("w3", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice-lab"
		w.Spec.WorkloadName = "cad"
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), elsewhere); err != nil {
		t.Fatalf("same workload name in another namespace must pass, got %v", err)
	}
}

func TestReservedMetadataKeysDenied(t *testing.T) {
	v := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy())
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{
			Labels: map[string]string{waasv1alpha2.LabelWorkspace: "spoof"},
		}
	})
	_, err := v.ValidateCreate(asCaller(apiSA), ws)
	if err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Fatalf("expected reserved-key denial, got %v", err)
	}
}

// The precedence chain's resolved default is the PLATFORM's decision:
// it needs no "placement" override right, even when it is a shared
// namespace (an admin-chosen literal or {os}/{templateName} pattern).
// Deviations stay gated.
func TestPlacementResolvedDefaultNeedsNoOverrideRight(t *testing.T) {
	// No placement on the template, no override right, global pattern set.
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	v.DefaultNamespacePattern = "waas-{os}-pool"

	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-linux-pool" // the resolved default
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), ws); err != nil {
		t.Fatalf("the server-resolved default must be admitted, got %v", err)
	}

	// Built-in fallback (no template pattern, no global pattern): the
	// per-user namespace resolved from the trusted identity.
	v.DefaultNamespacePattern = ""
	builtin := workspace("w2", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice"
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), builtin); err != nil {
		t.Fatalf("the built-in per-user default must be admitted, got %v", err)
	}

	// An admin-chosen SHARED pattern is still the resolved default —
	// admitted for a non-admin with no per-user rule applying to it
	// (branch 1 of checkPlacementOwnership; the shared default is now an
	// explicit opt-in, not the built-in).
	v.DefaultNamespacePattern = "waas-workspaces"
	shared := workspace("w3", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-workspaces"
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), shared); err != nil {
		t.Fatalf("an explicit shared default must be admitted, got %v", err)
	}

	// A DEVIATION from the default still needs the placement right.
	v.DefaultNamespacePattern = ""
	deviant := workspace("w4", func(w *waasv1alpha2.Workspace) {
		w.Spec.TargetNamespace = "waas-alice-lab"
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), deviant); err == nil ||
		!strings.Contains(err.Error(), "OverrideNotAllowed") {
		t.Fatalf("deviating from the default must need the placement right, got %v", err)
	}
}

// The resolved default is a name too: when a pattern makes it land on a
// namespace labeled for another owner, it is refused at creation, with
// the way out for an admin. A stored workspace still resumes and is
// edited.
func TestPlacementResolvedDefaultOwnedByAnotherUserDenied(t *testing.T) {
	ns := func(owner string) *corev1.Namespace {
		n := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "waas-alice-lab"}}
		if owner != "" {
			n.Labels = map[string]string{waasv1alpha2.LabelOwner: owner}
		}
		return n
	}
	for owner, denied := range map[string]bool{"someone-else-uuid": true, ownerUUID: false, "": false} {
		template := tpl()
		template.Spec.Placement = &waasv1alpha2.WorkspacePlacement{Namespace: "waas-{user}-{workspace}"}
		template.Spec.Overrides = &waasv1alpha2.TemplateOverrides{
			AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldMetadata},
		}
		v := newValidator(t, template, catalogImage(), defaultPolicy(), ns(owner))
		ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
			w.Spec.DisplayName = "lab"
			w.Spec.TargetNamespace = "waas-alice-lab"
		})
		_, err := v.ValidateCreate(asCaller(apiSA), ws)
		if denied != (err != nil && strings.Contains(err.Error(), "PlacementDenied") &&
			strings.Contains(err.Error(), waasv1alpha2.LabelOwner+" label to "+ownerUUID)) {
			t.Fatalf("namespace owner %q: denied=%t expected, got %v", owner, denied, err)
		}
		stored := ws.DeepCopy()
		stored.Spec.Paused = true
		resumed := stored.DeepCopy()
		resumed.Spec.Paused = false
		if _, err := v.ValidateUpdate(asCaller(apiSA), stored, resumed); err != nil {
			t.Fatalf("namespace owner %q: a stored workspace must resume, got %v", owner, err)
		}
		edited := stored.DeepCopy()
		edited.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Labels: map[string]string{"team": "a"}}
		if _, err := v.ValidateUpdate(asCaller(apiSA), stored, edited); err != nil {
			t.Fatalf("namespace owner %q: a stored workspace must stay editable, got %v", owner, err)
		}
	}
}

// A namespace that cannot be read is an internal error, not a free name.
func TestPlacementNamespaceReadErrorIsInternal(t *testing.T) {
	v := newValidator(t, placementTemplate(), catalogImage(), defaultPolicy())
	v.Client = interceptor.NewClient(v.Client.(client.WithWatch), interceptor.Funcs{
		Get: func(ctx context.Context, c client.WithWatch, key client.ObjectKey, obj client.Object, opts ...client.GetOption) error {
			if _, ok := obj.(*corev1.Namespace); ok {
				return errors.New("boom")
			}
			return c.Get(ctx, key, obj, opts...)
		},
	})
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) { w.Spec.TargetNamespace = "waas-alice" })
	if _, err := v.ValidateCreate(asCaller(apiSA), ws); err == nil || !strings.Contains(err.Error(), "fetching namespace") {
		t.Fatalf("expected an internal error, got %v", err)
	}
}

// The name and the owner become label values: refused at creation when
// they cannot be one, while a stored workspace stays editable.
func TestCreateRefusesNameOrOwnerUnusableAsLabelValue(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	long := strings.Repeat("a", 64)
	for _, ws := range []*waasv1alpha2.Workspace{
		workspace(long),
		workspace("w1", func(w *waasv1alpha2.Workspace) { w.Spec.Owner = long }),
	} {
		if _, err := v.ValidateCreate(asCaller(apiSA), ws); err == nil || !strings.Contains(err.Error(), "label value") {
			t.Fatalf("expected a label-value denial, got %v", err)
		}
	}
	stored := workspace(long)
	edited := stored.DeepCopy()
	edited.Spec.DisplayName = "renamed"
	if _, err := v.ValidateUpdate(asCaller(apiSA), stored, edited); err != nil {
		t.Fatalf("a stored workspace must stay editable, got %v", err)
	}
}
