package v1alpha2

import (
	"context"
	"slices"
	"strings"
	"testing"

	admissionv1 "k8s.io/api/admission/v1"
	authenticationv1 "k8s.io/api/authentication/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	clientgoscheme "k8s.io/client-go/kubernetes/scheme"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/webhook/admission"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

const (
	nsName    = "default"
	apiSA     = "system:serviceaccount:waas:waas-api-server"
	imageRef  = "registry.xorhub.io/waas/ubuntu-xfce:1.0.0"
	ownerUUID = "uuid-alice"
)

func newValidator(t *testing.T, objs ...client.Object) *WorkspaceValidator {
	t.Helper()
	scheme := runtime.NewScheme()
	if err := clientgoscheme.AddToScheme(scheme); err != nil {
		t.Fatal(err)
	}
	if err := waasv1alpha2.AddToScheme(scheme); err != nil {
		t.Fatal(err)
	}
	c := fake.NewClientBuilder().WithScheme(scheme).WithObjects(objs...).Build()
	return &WorkspaceValidator{
		Client:         c,
		TrustedWriters: []string{apiSA},
		BypassSubjects: []string{"system:masters"},
	}
}

// asCaller builds the admission context carrying the caller identity.
func asCaller(username string, groups ...string) context.Context {
	return admission.NewContextWithRequest(context.Background(), admission.Request{
		AdmissionRequest: admissionv1.AdmissionRequest{
			UserInfo: authenticationv1.UserInfo{Username: username, Groups: groups},
		},
	})
}

func tpl() *waasv1alpha2.WorkspaceTemplate {
	return &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: nsName},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			DisplayName: "XFCE",
			OS:          waasv1alpha2.OSLinux,
			Image:       imageRef,
			Protocols:   []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}},
			Resources: corev1.ResourceRequirements{
				Limits: corev1.ResourceList{
					corev1.ResourceCPU:    resource.MustParse("1"),
					corev1.ResourceMemory: resource.MustParse("2Gi"),
				},
			},
		},
	}
}

func catalogImage(mutators ...func(*waasv1alpha2.WorkspaceImage)) *waasv1alpha2.WorkspaceImage {
	img := &waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: "ubuntu-xfce", Namespace: nsName},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			DisplayName: "XFCE",
			Image:       imageRef,
			Protocols:   []waasv1alpha2.Protocol{waasv1alpha2.ProtocolVNC},
			Enabled:     true,
		},
	}
	for _, m := range mutators {
		m(img)
	}
	return img
}

func defaultPolicy(mutators ...func(*waasv1alpha2.WorkspacePolicy)) *waasv1alpha2.WorkspacePolicy {
	two := int32(2)
	p := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default", Namespace: nsName},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			Priority: 0,
			Limits:   waasv1alpha2.PolicyLimits{MaxWorkspaces: &two},
		},
	}
	for _, m := range mutators {
		m(p)
	}
	return p
}

func workspace(name string, mutators ...func(*waasv1alpha2.Workspace)) *waasv1alpha2.Workspace {
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: nsName,
			Annotations: map[string]string{
				waasv1alpha2.AnnotationUsername: "alice",
				waasv1alpha2.AnnotationGroups:   "nymphe:users",
			},
		},
		Spec: waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: ownerUUID},
	}
	for _, m := range mutators {
		m(ws)
	}
	return ws
}

func TestCreateAllowedViaTrustedWriter(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	if _, err := v.ValidateCreate(asCaller(apiSA), workspace("w1")); err != nil {
		t.Fatalf("expected admit, got %v", err)
	}
}

func TestCreateDeniedWhenQuotaReached(t *testing.T) {
	one := int32(1)
	pol := defaultPolicy(func(p *waasv1alpha2.WorkspacePolicy) {
		p.Spec.Limits.MaxWorkspaces = &one
	})
	existing := workspace("w1")
	v := newValidator(t, tpl(), catalogImage(), pol, existing)

	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w2"))
	if err == nil || !strings.Contains(err.Error(), "QuotaExceeded") || !strings.Contains(err.Error(), "(1/1)") {
		t.Fatalf("expected explicit quota denial, got: %v", err)
	}
}

func TestCreateDeniedImageNotInCatalog(t *testing.T) {
	v := newValidator(t, tpl(), defaultPolicy()) // empty catalog
	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1"))
	if err == nil || !strings.Contains(err.Error(), "ImageNotInCatalog") {
		t.Fatalf("expected catalog denial, got: %v", err)
	}
}

func TestCreateDeniedImageDisabled(t *testing.T) {
	img := catalogImage(func(i *waasv1alpha2.WorkspaceImage) { i.Spec.Enabled = false })
	v := newValidator(t, tpl(), img, defaultPolicy())
	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1"))
	if err == nil || !strings.Contains(err.Error(), "ImageDisabled") {
		t.Fatalf("expected disabled-image denial, got: %v", err)
	}
}

func TestCreateDeniedImageRestrictedToOtherGroup(t *testing.T) {
	img := catalogImage(func(i *waasv1alpha2.WorkspaceImage) {
		i.Spec.AllowedGroups = []string{"nymphe:dev"}
	})
	v := newValidator(t, tpl(), img, defaultPolicy())
	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1")) // alice is in nymphe:users
	if err == nil || !strings.Contains(err.Error(), "ImageNotAllowed") {
		t.Fatalf("expected group denial, got: %v", err)
	}
}

func TestCreateTemplateAllowedGroups(t *testing.T) {
	withGroups := func(g ...string) *waasv1alpha2.WorkspaceTemplate {
		out := tpl()
		out.Spec.AllowedGroups = g
		return out
	}
	// alice is in nymphe:users only.
	cases := []struct {
		name    string
		tpl     *waasv1alpha2.WorkspaceTemplate
		img     *waasv1alpha2.WorkspaceImage
		wantErr bool
	}{
		{"template restricted to other group", withGroups("nymphe:dev"), catalogImage(), true},
		{"template group matches", withGroups("nymphe:dev", "nymphe:users"), catalogImage(), false},
		{"image ok but template denies (AND)", withGroups("nymphe:dev"),
			catalogImage(func(i *waasv1alpha2.WorkspaceImage) { i.Spec.AllowedGroups = []string{"nymphe:users"} }), true},
		{"template ok but image denies (AND)", withGroups("nymphe:users"),
			catalogImage(func(i *waasv1alpha2.WorkspaceImage) { i.Spec.AllowedGroups = []string{"nymphe:dev"} }), true},
	}
	for _, tc := range cases {
		v := newValidator(t, tc.tpl, tc.img, defaultPolicy())
		_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1"))
		if tc.wantErr != (err != nil) || (tc.wantErr && !strings.Contains(err.Error(), "ImageNotAllowed")) {
			t.Errorf("%s: wantErr=%v, got: %v", tc.name, tc.wantErr, err)
		}
	}
}

func TestMultiGroupHighestPriorityPolicyWins(t *testing.T) {
	// alice is in users+dev; dev policy (higher prio) allows 5, default 1.
	one, five := int32(1), int32(5)
	def := defaultPolicy(func(p *waasv1alpha2.WorkspacePolicy) { p.Spec.Limits.MaxWorkspaces = &one })
	dev := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "power-user", Namespace: nsName},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			Priority: 100,
			Subjects: []waasv1alpha2.PolicySubject{{Kind: waasv1alpha2.SubjectGroup, Name: "nymphe:dev"}},
			Limits:   waasv1alpha2.PolicyLimits{MaxWorkspaces: &five},
		},
	}
	existing := workspace("w1")
	v := newValidator(t, tpl(), catalogImage(), def, dev, existing)

	multi := workspace("w2", func(w *waasv1alpha2.Workspace) {
		w.Annotations[waasv1alpha2.AnnotationGroups] = "nymphe:users,nymphe:dev"
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), multi); err != nil {
		t.Fatalf("power-user policy should apply (5 max), got: %v", err)
	}

	// Same user without the dev group: default policy (1 max) denies.
	if _, err := v.ValidateCreate(asCaller(apiSA), workspace("w3")); err == nil {
		t.Fatal("default policy should deny the second workspace")
	}
}

func TestNoMatchingPolicyFailsClosed(t *testing.T) {
	devOnly := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "dev-only", Namespace: nsName},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			Subjects: []waasv1alpha2.PolicySubject{{Kind: waasv1alpha2.SubjectGroup, Name: "nymphe:dev"}},
		},
	}
	v := newValidator(t, tpl(), catalogImage(), devOnly)
	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1"))
	if err == nil || !strings.Contains(err.Error(), "NoPolicyMatches") {
		t.Fatalf("expected fail-closed denial, got: %v", err)
	}
}

func TestDirectKubectlIdentityRules(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())

	// Forged identity annotations from an untrusted caller: denied.
	forged := workspace("w1") // carries annotations, caller is not the api-server
	forged.Spec.Owner = "alice"
	_, err := v.ValidateCreate(asCaller("alice", "system:authenticated"), forged)
	if err == nil || !strings.Contains(err.Error(), "IdentityViolation") {
		t.Fatalf("expected identity denial for forged annotations, got: %v", err)
	}

	// Owner not matching the authenticated user: denied.
	spoofed := workspace("w2", func(w *waasv1alpha2.Workspace) { w.Annotations = nil })
	spoofed.Spec.Owner = "bob"
	_, err = v.ValidateCreate(asCaller("alice", "system:authenticated"), spoofed)
	if err == nil || !strings.Contains(err.Error(), "IdentityViolation") {
		t.Fatalf("expected owner-mismatch denial, got: %v", err)
	}

	// Clean direct create with owner == username: allowed by the
	// subjects-less default policy.
	clean := workspace("w3", func(w *waasv1alpha2.Workspace) {
		w.Annotations = nil
		w.Spec.Owner = "alice"
	})
	if _, err := v.ValidateCreate(asCaller("alice", "system:authenticated"), clean); err != nil {
		t.Fatalf("expected kubectl create to pass under default policy, got: %v", err)
	}
}

func TestOwnerImmutableOnUpdate(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	oldWS := workspace("w1")
	newWS := workspace("w1")
	newWS.Spec.Owner = "uuid-mallory"
	_, err := v.ValidateUpdate(asCaller(apiSA), oldWS, newWS)
	if err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("expected owner immutability denial, got: %v", err)
	}
}

func TestGrandfatheringSkipsUnchangedSpec(t *testing.T) {
	// No catalog, no policy: a spec-identical update (metadata churn)
	// must pass — pre-governance workspaces keep working.
	v := newValidator(t, tpl())
	oldWS := workspace("w1")
	newWS := workspace("w1")
	newWS.Labels = map[string]string{"argocd.argoproj.io/instance": "waas"}
	if _, err := v.ValidateUpdate(asCaller(apiSA), oldWS, newWS); err != nil {
		t.Fatalf("metadata-only update must not trigger policy, got: %v", err)
	}

	// But a spec change on the same pre-governance workspace enforces.
	resized := workspace("w1")
	resized.Spec.Resources = &corev1.ResourceRequirements{
		Limits: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("4")},
	}
	if _, err := v.ValidateUpdate(asCaller(apiSA), oldWS, resized); err == nil {
		t.Fatal("spec change must enforce policy (none matches here → deny)")
	}
}

func TestBypassSubjectsSkipPolicy(t *testing.T) {
	v := newValidator(t, tpl()) // no catalog/policy at all
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) { w.Annotations = nil })
	warns, err := v.ValidateCreate(asCaller("admin", "system:masters"), ws)
	if err != nil {
		t.Fatalf("system:masters should bypass policy, got: %v", err)
	}
	if len(warns) == 0 || !strings.Contains(warns[0], "bypassed") {
		t.Fatalf("bypass must be surfaced as a warning, got: %v", warns)
	}
}

func TestProtocolMismatchDenied(t *testing.T) {
	rdpOnly := catalogImage(func(i *waasv1alpha2.WorkspaceImage) {
		i.Spec.Protocols = []waasv1alpha2.Protocol{waasv1alpha2.ProtocolRDP}
	})
	v := newValidator(t, tpl(), rdpOnly, defaultPolicy())
	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1"))
	if err == nil || !strings.Contains(err.Error(), "ProtocolMismatch") {
		t.Fatalf("expected protocol denial, got: %v", err)
	}
}

// A key denied after the workspace was stored (the denylist is
// configurable) must not block later writes such as finalizer removal.
func TestStoredReservedMetadataStaysUpdatable(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Labels: map[string]string{"istio-injection": "enabled"}}
	})
	if _, err := v.ValidateUpdate(asCaller(apiSA), ws, ws.DeepCopy()); err != nil {
		t.Fatalf("unchanged stored key must pass: %v", err)
	}
	if _, err := v.ValidateUpdate(asCaller(apiSA), workspace("w1"), ws); err == nil {
		t.Fatal("bringing a reserved key must be denied")
	}

	for name, ov := range map[string]waasv1alpha2.WorkspaceOverrides{
		"moved to annotations": {Annotations: map[string]string{"istio-injection": "enabled"}},
		"value changed":        {Labels: map[string]string{"istio-injection": "disabled"}},
		"harmless key added":   {Labels: map[string]string{"istio-injection": "enabled", "team": "red"}},
	} {
		edited := ws.DeepCopy()
		edited.Spec.Overrides = &ov
		if _, err := v.ValidateUpdate(asCaller(apiSA), ws, edited); err == nil {
			t.Errorf("%s: must be denied", name)
		}
	}
}

// TestOverrideEnvValueFromDenied pins the exfiltration guard (audit
// finding #3): a tenant override env entry carrying ANY valueFrom source
// is denied — on create and on update — while literal values keep
// working. validateShape enforces it for every caller (validity, not
// policy), so kubectl goes through the same gate as the portal.
func TestOverrideEnvValueFromDenied(t *testing.T) {
	sources := map[string]*corev1.EnvVarSource{
		"secretKeyRef": {SecretKeyRef: &corev1.SecretKeySelector{
			LocalObjectReference: corev1.LocalObjectReference{Name: "waas-postgres"}, Key: "password"}},
		"configMapKeyRef": {ConfigMapKeyRef: &corev1.ConfigMapKeySelector{
			LocalObjectReference: corev1.LocalObjectReference{Name: "some-config"}, Key: "data"}},
		"fieldRef":         {FieldRef: &corev1.ObjectFieldSelector{FieldPath: "metadata.namespace"}},
		"resourceFieldRef": {ResourceFieldRef: &corev1.ResourceFieldSelector{Resource: "limits.cpu"}},
	}
	for name, src := range sources {
		t.Run(name, func(t *testing.T) {
			v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
			ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
				w.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{
					Env: []corev1.EnvVar{{Name: "STEAL", ValueFrom: src}},
				}
			})
			_, err := v.ValidateCreate(asCaller(apiSA), ws)
			if err == nil || !strings.Contains(err.Error(), "OverrideNotAllowed") ||
				!strings.Contains(err.Error(), "valueFrom") {
				t.Fatalf("create with override env %s must be denied, got: %v", name, err)
			}
			// Update path: a clean workspace acquiring the override later.
			_, err = v.ValidateUpdate(asCaller(apiSA), workspace("w1"), ws)
			if err == nil || !strings.Contains(err.Error(), "OverrideNotAllowed") ||
				!strings.Contains(err.Error(), "valueFrom") {
				t.Fatalf("update with override env %s must be denied, got: %v", name, err)
			}
		})
	}
}

// TestOverrideEnvLiteralStillAllowed is the regression side of the
// valueFrom guard: a literal override env entry passes exactly as before.
func TestOverrideEnvLiteralStillAllowed(t *testing.T) {
	envTpl := tpl()
	envTpl.Spec.Overrides = &waasv1alpha2.TemplateOverrides{
		AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldEnv},
	}
	v := newValidator(t, envTpl, catalogImage(), defaultPolicy())
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{
			Env: []corev1.EnvVar{{Name: "HTTP_PROXY", Value: "http://proxy:3128"}},
		}
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), ws); err != nil {
		t.Fatalf("literal override env must stay allowed, got: %v", err)
	}
	if _, err := v.ValidateUpdate(asCaller(apiSA), workspace("w1"), ws); err != nil {
		t.Fatalf("literal override env must stay allowed on update, got: %v", err)
	}
}

// TestOverrideEnvRefusedOnKasmVNC: VNCOPTIONS and KVNC_* are refused when
// a request brings them, never on a workspace already stored with one.
func TestOverrideEnvRefusedOnKasmVNC(t *testing.T) {
	kasmTpl := tpl()
	kasmTpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901}}
	kasmTpl.Spec.Overrides = &waasv1alpha2.TemplateOverrides{
		AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldEnv},
	}
	kasmImage := catalogImage(func(i *waasv1alpha2.WorkspaceImage) {
		i.Spec.Protocols = []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC}
	})
	v := newValidator(t, kasmTpl, kasmImage, defaultPolicy())
	for _, name := range []string{"VNCOPTIONS", "KVNC_NETWORK_PROTOCOL"} {
		ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
			w.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{Env: []corev1.EnvVar{{Name: name, Value: "x"}}}
		})
		if _, err := v.ValidateCreate(asCaller(apiSA), ws); err == nil || !strings.Contains(err.Error(), "must not set "+name) {
			t.Errorf("create with %s: got %v", name, err)
		}
		if _, err := v.ValidateUpdate(asCaller(apiSA), workspace("w1"), ws); err == nil {
			t.Errorf("update adding %s must be refused", name)
		}
		renamed := ws.DeepCopy()
		renamed.Spec.DisplayName = "renamed"
		if _, err := v.ValidateUpdate(asCaller(apiSA), ws, renamed); err != nil {
			t.Errorf("unrelated update of a workspace already holding %s: %v", name, err)
		}
	}
}

// TestTemplateEnvValueFromStillAllowed pins the admin channel: a
// TEMPLATE env entry sourced from a Secret (a password the admin ships
// out-of-band) is untouched by the override guard — workspaces stamped
// from it admit.
func TestTemplateEnvValueFromStillAllowed(t *testing.T) {
	secretTpl := tpl()
	secretTpl.Spec.Env = []corev1.EnvVar{{
		Name: "WAAS_DESKTOP_PASSWORD",
		ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{
			LocalObjectReference: corev1.LocalObjectReference{Name: "desktop-credentials"},
			Key:                  "password",
		}},
	}}
	v := newValidator(t, secretTpl, catalogImage(), defaultPolicy())
	if _, err := v.ValidateCreate(asCaller(apiSA), workspace("w1")); err != nil {
		t.Fatalf("template env valueFrom must stay allowed, got: %v", err)
	}
}

func TestRoleAnnotationRejectedFromUntrustedCaller(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	for _, role := range []string{"admin", ""} {
		t.Run("role="+role, func(t *testing.T) {
			ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
				w.Annotations = map[string]string{waasv1alpha2.AnnotationRole: role}
				w.Spec.Owner = "alice"
			})
			_, err := v.ValidateCreate(asCaller("alice", "system:authenticated"), ws)
			if err == nil || !strings.Contains(err.Error(), "IdentityViolation") ||
				!strings.Contains(err.Error(), waasv1alpha2.AnnotationRole) {
				t.Fatalf("expected identity denial naming %s, got: %v", waasv1alpha2.AnnotationRole, err)
			}
		})
	}

	// The same annotation from a trusted writer is honoured.
	ws := workspace("w2", func(w *waasv1alpha2.Workspace) {
		w.Annotations[waasv1alpha2.AnnotationRole] = "admin"
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), ws); err != nil {
		t.Fatalf("trusted writer must be admitted, got: %v", err)
	}
}

// Template not found: identity claims must still be checked (the
// admission must not be a way around resolveIdentity).
func TestTemplateMissingStillChecksIdentity(t *testing.T) {
	v := newValidator(t) // no template at all
	user := asCaller("alice", "system:authenticated")
	owned := func(mut func(*waasv1alpha2.Workspace)) *waasv1alpha2.Workspace {
		return workspace("w1", func(w *waasv1alpha2.Workspace) {
			w.Annotations = nil
			w.Spec.Owner = "alice"
			if mut != nil {
				mut(w)
			}
		})
	}

	for name, c := range map[string]struct {
		ws  *waasv1alpha2.Workspace
		key string
	}{
		"foreign owner": {owned(func(w *waasv1alpha2.Workspace) { w.Spec.Owner = "bob" }), "spec.owner"},
		"forged role": {owned(func(w *waasv1alpha2.Workspace) {
			w.Annotations = map[string]string{waasv1alpha2.AnnotationRole: "admin"}
		}), waasv1alpha2.AnnotationRole},
		"forged groups": {owned(func(w *waasv1alpha2.Workspace) {
			w.Annotations = map[string]string{waasv1alpha2.AnnotationGroups: "platform-admins"}
		}), waasv1alpha2.AnnotationGroups},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := v.ValidateCreate(user, c.ws)
			if err == nil || !strings.Contains(err.Error(), "IdentityViolation") || !strings.Contains(err.Error(), c.key) {
				t.Fatalf("expected identity denial naming %s, got: %v", c.key, err)
			}
		})
	}

	// UPDATE: a spec change on an object carrying identity annotations,
	// from a caller that is not trusted, is denied before the template lookup.
	t.Run("update by untrusted caller", func(t *testing.T) {
		old := owned(func(w *waasv1alpha2.Workspace) {
			w.Annotations = map[string]string{waasv1alpha2.AnnotationRole: "admin"}
		})
		upd := old.DeepCopy()
		upd.Spec.DisplayName = "changed"
		_, err := v.ValidateUpdate(user, old, upd)
		if err == nil || !strings.Contains(err.Error(), "IdentityViolation") ||
			!strings.Contains(err.Error(), waasv1alpha2.AnnotationRole) {
			t.Fatalf("expected identity denial naming %s, got: %v", waasv1alpha2.AnnotationRole, err)
		}
	})

	// Allowed paths: still admitted with the "does not exist yet" warning.
	for name, c := range map[string]struct {
		ctx context.Context
		ws  *waasv1alpha2.Workspace
	}{
		"clean untrusted": {user, owned(nil)},
		"trusted writer":  {asCaller(apiSA), workspace("w2")},
		"bypass":          {asCaller("admin", "system:masters"), owned(func(w *waasv1alpha2.Workspace) { w.Spec.Owner = "bob" })},
	} {
		t.Run(name, func(t *testing.T) {
			warns, err := v.ValidateCreate(c.ctx, c.ws)
			if err != nil || len(warns) == 0 || !strings.Contains(warns[0], "does not exist yet") {
				t.Fatalf("expected admit with missing-template warning, got warns=%v err=%v", warns, err)
			}
		})
	}
}

func TestEphemeralTemplateRefusesVolumeAdoption(t *testing.T) {
	ephemeral := tpl()
	ephemeral.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: ptr.To(false)}
	volume := &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{
		Name: "old-home", Namespace: workspace("w1").EffectiveTargetNamespace(),
		Labels: map[string]string{
			waasv1alpha2.LabelManagedBy: waasv1alpha2.ManagerName,
			waasv1alpha2.LabelRetained:  "true",
			waasv1alpha2.LabelOwner:     workspace("w1").Spec.Owner,
		},
	}}
	v := newValidator(t, ephemeral, catalogImage(), defaultPolicy(), volume)

	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1", func(ws *waasv1alpha2.Workspace) {
		ws.Spec.HomeVolumeName = "old-home"
	}))
	if err == nil || !strings.Contains(err.Error(), "no persistent home") {
		t.Fatalf("expected a refusal, got %v", err)
	}
}

func TestTemplateRefChangeToEphemeralWarns(t *testing.T) {
	ephemeral := tpl()
	ephemeral.Name = "scratch"
	ephemeral.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: ptr.To(false)}
	v := newValidator(t, tpl(), ephemeral, catalogImage(), defaultPolicy())
	moved := workspace("w1", func(ws *waasv1alpha2.Workspace) { ws.Spec.TemplateRef = "scratch" })

	// The bypass return warns too.
	for _, ctx := range []context.Context{asCaller(apiSA), asCaller("admin", "system:masters")} {
		warnings, err := v.ValidateUpdate(ctx, workspace("w1"), moved)
		if err != nil || !slices.Contains(warnings, homeDeletionWarning) {
			t.Fatalf("expected the deletion warning, got %v, %v", warnings, err)
		}
	}
}

// TestOverrideProtocolSettings: the right, the template's userParams and
// the catalogue's bounds gate a request that brings settings; a workspace
// stored with one the template no longer admits still updates.
func TestOverrideProtocolSettings(t *testing.T) {
	const fps = "encoding.max_frame_rate"
	kasmTpl := tpl()
	kasmTpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "kasmvnc", Port: 6901, UserParams: []string{fps}}}
	kasmTpl.Spec.Overrides = &waasv1alpha2.TemplateOverrides{
		AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams},
	}
	kasmImage := catalogImage(func(i *waasv1alpha2.WorkspaceImage) {
		i.Spec.Protocols = []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC}
	})
	v := newValidator(t, kasmTpl, kasmImage, defaultPolicy())
	with := func(name, value string) *waasv1alpha2.Workspace {
		return workspace("w1", func(w *waasv1alpha2.Workspace) {
			w.Spec.Overrides = &waasv1alpha2.WorkspaceOverrides{ProtocolSettings: map[string]string{name: value}}
		})
	}
	if _, err := v.ValidateCreate(asCaller(apiSA), with(fps, "30")); err != nil {
		t.Fatalf("delegated setting: %v", err)
	}
	for _, tc := range []struct{ name, value, want string }{
		{fps, "0", "must be >= 1"},
		{fps, "121", "must be <= 120"},
		{"keyboard.raw_keyboard", "true", "not user-configurable"},
		{"network.protocol", "http", "not a registered kasmvnc parameter"},
	} {
		ws := with(tc.name, tc.value)
		if _, err := v.ValidateCreate(asCaller(apiSA), ws); err == nil || !strings.Contains(err.Error(), "[OverrideNotAllowed] overrides.protocolSettings: ") || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("create with %s=%s: got %v", tc.name, tc.value, err)
		}
		if _, err := v.ValidateUpdate(asCaller(apiSA), workspace("w1"), ws); err == nil {
			t.Errorf("update adding %s=%s must be refused", tc.name, tc.value)
		}
		renamed := ws.DeepCopy()
		renamed.Spec.DisplayName = "renamed"
		if _, err := v.ValidateUpdate(asCaller(apiSA), ws, renamed); err != nil {
			t.Errorf("unrelated update of a workspace already holding %s=%s: %v", tc.name, tc.value, err)
		}
		resumed := ws.DeepCopy()
		ws.Spec.Paused = true
		if _, err := v.ValidateUpdate(asCaller(apiSA), ws, resumed); err != nil {
			t.Errorf("resume of a workspace already holding %s=%s: %v", tc.name, tc.value, err)
		}
	}
	// A bypass subject is held to the userParams and the bounds too: the
	// operator would leave the value out.
	if _, err := v.ValidateCreate(asCaller("gitops", "system:masters"), with(fps, "30")); err != nil {
		t.Errorf("bypass subject, delegated setting: %v", err)
	}
	if _, err := v.ValidateCreate(asCaller("gitops", "system:masters"), with("keyboard.raw_keyboard", "true")); err == nil || !strings.Contains(err.Error(), "not user-configurable") {
		t.Errorf("bypass subject, setting not delegated: got %v", err)
	}
	if _, err := v.ValidateCreate(asCaller("gitops", "system:masters"), with(fps, "0")); err == nil {
		t.Error("bypass subject: 0 images per second must be refused")
	}
	// Without the protocolParams right no setting is added or changed, by
	// a bypass subject either; a workspace that holds some still resumes,
	// updates, and may drop them.
	kasmTpl.Spec.Overrides = nil
	v = newValidator(t, kasmTpl, kasmImage, defaultPolicy())
	const refusal = `does not allow overriding "protocolParams"`
	holding := with(fps, "30")
	if _, err := v.ValidateCreate(asCaller(apiSA), holding); err == nil || !strings.Contains(err.Error(), refusal) {
		t.Errorf("without the right: got %v", err)
	}
	if _, err := v.ValidateCreate(asCaller("gitops", "system:masters"), holding); err == nil || !strings.Contains(err.Error(), refusal) {
		t.Errorf("bypass subject without the right: got %v", err)
	}
	if _, err := v.ValidateUpdate(asCaller(apiSA), holding, with(fps, "15")); err == nil || !strings.Contains(err.Error(), refusal) {
		t.Errorf("changing a setting without the right: got %v", err)
	}
	paused := holding.DeepCopy()
	paused.Spec.Paused = true
	if _, err := v.ValidateUpdate(asCaller(apiSA), paused, holding); err != nil {
		t.Errorf("resume with settings whose right was withdrawn: %v", err)
	}
	renamed := holding.DeepCopy()
	renamed.Spec.DisplayName = "renamed"
	if _, err := v.ValidateUpdate(asCaller(apiSA), holding, renamed); err != nil {
		t.Errorf("unrelated update with settings whose right was withdrawn: %v", err)
	}
	if _, err := v.ValidateUpdate(asCaller(apiSA), holding, workspace("w1")); err != nil {
		t.Errorf("dropping the settings without the right: %v", err)
	}
}
