package envtest

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// These tests apply the COMMITTED CRD manifests (config/crd/bases) to a
// real apiserver and probe the schema constraints nothing else
// evaluates: CEL rules, enums, required fields, defaults. They are a
// behavioral drift check on the generated YAML — if `make manifests`
// ever stops emitting a rule, a test here goes red, not production.

func newNS(t *testing.T, name string) string {
	t.Helper()
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{GenerateName: name + "-"}}
	if err := adminCli.Create(context.Background(), ns); err != nil {
		t.Fatalf("creating namespace: %v", err)
	}
	// No cleanup: envtest cannot finish namespace deletion (no
	// controller-manager) and the whole control plane dies with the run.
	return ns.Name
}

func TestWorkspaceImageCELOneOf(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-cel")
	ctx := context.Background()

	base := func(name string) *waasv1alpha2.WorkspaceImage {
		return &waasv1alpha2.WorkspaceImage{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
			Spec: waasv1alpha2.WorkspaceImageSpec{
				DisplayName: "Test",
				Protocols:   []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC},
			},
		}
	}

	both := base("both")
	both.Spec.Image = "docker.io/kasmweb/chrome:1.16.0"
	both.Spec.Registry = "docker.io/kasmweb"
	if err := adminCli.Create(ctx, both); err == nil || !strings.Contains(err.Error(), "exactly one of image or registry") {
		t.Fatalf("image+registry must be rejected by the CEL rule, got %v", err)
	}

	neither := base("neither")
	if err := adminCli.Create(ctx, neither); err == nil || !strings.Contains(err.Error(), "exactly one of image or registry") {
		t.Fatalf("neither image nor registry must be rejected by the CEL rule, got %v", err)
	}

	imageOnly := base("image-only")
	imageOnly.Spec.Image = "docker.io/kasmweb/chrome:1.16.0"
	if err := adminCli.Create(ctx, imageOnly); err != nil {
		t.Fatalf("exact-image entry must be admitted: %v", err)
	}
	registryOnly := base("registry-only")
	registryOnly.Spec.Registry = "docker.io/kasmweb"
	if err := adminCli.Create(ctx, registryOnly); err != nil {
		t.Fatalf("registry entry must be admitted: %v", err)
	}
}

func TestWorkspaceImageEnumsAndDefaults(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-enums")
	ctx := context.Background()

	img := &waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: "bad-tagpolicy", Namespace: ns},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			DisplayName: "Test",
			Image:       "docker.io/kasmweb/chrome:1.16.0",
			Protocols:   []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC},
			TagPolicy:   "sometimes",
		},
	}
	if err := adminCli.Create(ctx, img); err == nil || !strings.Contains(err.Error(), "Unsupported value") {
		t.Fatalf("invalid tagPolicy must fail the enum, got %v", err)
	}

	img.Name, img.Spec.TagPolicy = "bad-protocol", ""
	img.Spec.Protocols = []waasv1alpha2.Protocol{"telnet"}
	if err := adminCli.Create(ctx, img); err == nil || !strings.Contains(err.Error(), "Unsupported value") {
		t.Fatalf("invalid protocol must fail the enum, got %v", err)
	}

	img.Name = "no-protocols"
	img.Spec.Protocols = nil
	if err := adminCli.Create(ctx, img); err == nil {
		t.Fatal("protocols is required (MinItems=1); creation must fail")
	}

	img.Name = "bad-arch"
	img.Spec.Protocols = []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC}
	img.Spec.Architectures = []string{"mips"}
	if err := adminCli.Create(ctx, img); err == nil || !strings.Contains(err.Error(), "Unsupported value") {
		t.Fatalf("invalid architecture must fail the items enum, got %v", err)
	}

	// enabled defaults to true — observable only when the field is
	// OMITTED on the wire, which the typed client never does for a
	// plain bool; go through unstructured.
	u := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "waas.xorhub.io/v1alpha2",
		"kind":       "WorkspaceImage",
		"metadata":   map[string]any{"name": "defaulted", "namespace": ns},
		"spec": map[string]any{
			"displayName": "Test",
			"image":       "docker.io/kasmweb/chrome:1.16.0",
			"protocols":   []any{"kasmvnc"},
		},
	}}
	if err := adminCli.Create(ctx, u); err != nil {
		t.Fatalf("creating without enabled: %v", err)
	}
	got := &waasv1alpha2.WorkspaceImage{}
	if err := adminCli.Get(ctx, types.NamespacedName{Namespace: ns, Name: "defaulted"}, got); err != nil {
		t.Fatal(err)
	}
	if !got.Spec.Enabled {
		t.Fatal("enabled must default to true (kill switch is an explicit opt-out)")
	}
}

func TestWorkspaceRequiredFields(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-ws")
	ctx := context.Background()

	// Both identity fields carry MinLength=1: an empty string must be as
	// invalid as an absent field.
	noOwner := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "no-owner", Namespace: ns},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce"},
	}
	if err := adminCli.Create(ctx, noOwner); err == nil {
		t.Fatal("empty owner must be rejected by the schema")
	}
	noTemplate := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "no-template", Namespace: ns},
		Spec:       waasv1alpha2.WorkspaceSpec{Owner: "alice"},
	}
	if err := adminCli.Create(ctx, noTemplate); err == nil {
		t.Fatal("empty templateRef must be rejected by the schema")
	}
}

// spec.protocols is required with at least one entry (no protocol is
// synthesized any more), and spec.port is gone: the apiserver prunes it.
func TestWorkspaceTemplateProtocolsRequired(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-tpl-protocols")
	ctx := context.Background()

	tpl := func(name string, protocols ...any) *unstructured.Unstructured {
		spec := map[string]any{
			"displayName": "Test", "os": "linux",
			"image": "ghcr.io/xorhub/waas/desktop-xfce:1.0.0",
		}
		if protocols != nil {
			spec["protocols"] = protocols
		}
		return &unstructured.Unstructured{Object: map[string]any{
			"apiVersion": waasv1alpha2.GroupVersion.String(), "kind": "WorkspaceTemplate",
			"metadata": map[string]any{"name": name, "namespace": ns},
			"spec":     spec,
		}}
	}
	if err := adminCli.Create(ctx, tpl("absent")); err == nil || !strings.Contains(err.Error(), "spec.protocols: Required value") {
		t.Fatalf("a template without protocols must be refused as a missing required field, got %v", err)
	}
	empty := tpl("empty")
	empty.Object["spec"].(map[string]any)["protocols"] = []any{}
	if err := adminCli.Create(ctx, empty); err == nil || !strings.Contains(err.Error(), "should have at least 1 items") {
		t.Fatalf("an empty protocols list must be refused, got %v", err)
	}

	vnc := map[string]any{"name": "vnc", "port": int64(5901)}
	if err := adminCli.Create(ctx, tpl("one", vnc)); err != nil {
		t.Fatalf("a template declaring one protocol must be admitted: %v", err)
	}

	// spec.port left the schema: an unknown field, pruned on write (and
	// refused under strict field validation, what kubectl apply uses).
	withPort := tpl("with-port", vnc)
	withPort.Object["spec"].(map[string]any)["port"] = int64(5999)
	if err := adminCli.Create(ctx, withPort, client.FieldValidation("Strict")); err == nil || !strings.Contains(err.Error(), `unknown field "spec.port"`) {
		t.Fatalf("spec.port must be an unknown field, got %v", err)
	}
}

func TestWorkspaceTemplateEnums(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-tpl")
	ctx := context.Background()

	tpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "bad-os", Namespace: ns},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			DisplayName: "Test", OS: "beos",
			Image:     "ghcr.io/xorhub/waas/desktop-xfce:1.0.0",
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}},
		},
	}
	if err := adminCli.Create(ctx, tpl); err == nil || !strings.Contains(err.Error(), "Unsupported value") {
		t.Fatalf("invalid os must fail the enum, got %v", err)
	}

	tpl.Name, tpl.Spec.OS = "bad-workload", waasv1alpha2.OSLinux
	tpl.Spec.Workload = &waasv1alpha2.WorkspaceWorkload{Kind: "DaemonSet"}
	if err := adminCli.Create(ctx, tpl); err == nil || !strings.Contains(err.Error(), "Unsupported value") {
		t.Fatalf("invalid workload kind must fail the enum, got %v", err)
	}

	tpl.Name = "bad-override"
	tpl.Spec.Workload = nil
	tpl.Spec.Overrides = &waasv1alpha2.TemplateOverrides{
		AllowedFields: []waasv1alpha2.OverridableField{"everything"},
	}
	if err := adminCli.Create(ctx, tpl); err == nil || !strings.Contains(err.Error(), "Unsupported value") {
		t.Fatalf("invalid overridable field must fail the enum, got %v", err)
	}

	tpl.Name = "bad-psa"
	tpl.Spec.Overrides = nil
	tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{
		PodSecurity: &waasv1alpha2.PodSecuritySpec{Enforce: "strict"},
	}
	if err := adminCli.Create(ctx, tpl); err == nil || !strings.Contains(err.Error(), "Unsupported value") {
		t.Fatalf("invalid pod security level must fail the enum, got %v", err)
	}
	tpl.Name = "good-psa"
	tpl.Spec.Placement.PodSecurity = &waasv1alpha2.PodSecuritySpec{Enforce: waasv1alpha2.PodSecurityRestricted}
	if err := adminCli.Create(ctx, tpl); err != nil {
		t.Fatalf("a partial podSecurity block must be admitted: %v", err)
	}
}

// HomeMountPathPattern is what the api-server refuses with: it must admit
// and refuse exactly what the served schema does.
func TestWorkspaceTemplateHomeMountPathPattern(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-mount-path")
	ctx := context.Background()
	re := regexp.MustCompile(waasv1alpha2.HomeMountPathPattern)

	for i, path := range []string{"/data", "/ab", "//a", "/a b", "/", "/a", "/é", "/data/", "data", "/da\x00ta"} {
		tpl := &waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("path-%d", i), Namespace: ns},
			Spec: waasv1alpha2.WorkspaceTemplateSpec{
				DisplayName: "Test", OS: waasv1alpha2.OSLinux,
				Image:      "ghcr.io/xorhub/waas/desktop-xfce:1.0.0",
				Protocols:  []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}},
				HomeVolume: &waasv1alpha2.WorkspaceHomeVolume{MountPath: path},
			},
		}
		err := adminCli.Create(ctx, tpl)
		if err != nil && !apierrors.IsInvalid(err) {
			t.Fatalf("creating %q: %v", path, err)
		}
		if admitted := err == nil; admitted != re.MatchString(path) {
			t.Errorf("mount path %q: admitted by the schema = %v, pattern disagrees (%v)", path, admitted, err)
		}
	}
}

// TestWorkspacePolicyWatermarkPattern probes the shell-safety markers on
// the watermark: KasmVNC's vncserver expands ${NAME} and single-quotes
// the text unescaped into a shell command, so ', $ and control
// characters must never reach it (see kasmcfg.ValidateWatermark).
func TestWorkspacePolicyWatermarkPattern(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-watermark")
	ctx := context.Background()

	for i, bad := range []string{"it's", "${EVIL}", "a\nb", "a\x01b", strings.Repeat("x", 201)} {
		pol := &waasv1alpha2.WorkspacePolicy{
			ObjectMeta: metav1.ObjectMeta{Name: "bad-" + string(rune('a'+i)), Namespace: ns},
			Spec:       waasv1alpha2.WorkspacePolicySpec{Watermark: bad},
		}
		if err := adminCli.Create(ctx, pol); err == nil {
			t.Fatalf("watermark %q must be rejected by the schema", bad)
		}
	}
	ok := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "ok", Namespace: ns},
		Spec:       waasv1alpha2.WorkspacePolicySpec{Watermark: "{user} %H:%M café"},
	}
	if err := adminCli.Create(ctx, ok); err != nil {
		t.Fatalf("a plain watermark must be admitted: %v", err)
	}
}

// The upload cap is in the served schema, from 1Ki up, past an int32.
func TestWorkspacePolicyUploadLimit(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-upload-limit")
	ctx := context.Background()

	pol := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "under", Namespace: ns},
		Spec:       waasv1alpha2.WorkspacePolicySpec{FileTransfer: &waasv1alpha2.FileTransferPolicy{MaxUploadBytes: ptr.To[int64](1023)}},
	}
	if err := adminCli.Create(ctx, pol); err == nil {
		t.Fatal("maxUploadBytes: 1023 must be rejected by the schema")
	}
	pol.Name = "ok"
	pol.Spec.FileTransfer.MaxUploadBytes = ptr.To[int64](1024)
	if err := adminCli.Create(ctx, pol); err != nil {
		t.Fatalf("maxUploadBytes: 1024 must be admitted: %v", err)
	}
	pol = &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "large", Namespace: ns},
		Spec:       waasv1alpha2.WorkspacePolicySpec{FileTransfer: &waasv1alpha2.FileTransferPolicy{MaxUploadBytes: ptr.To[int64](8 << 30)}},
	}
	if err := adminCli.Create(ctx, pol); err != nil {
		t.Fatalf("an 8Gi upload cap must be admitted: %v", err)
	}
	stored := &waasv1alpha2.WorkspacePolicy{}
	if err := adminCli.Get(ctx, types.NamespacedName{Namespace: ns, Name: "large"}, stored); err != nil {
		t.Fatal(err)
	}
	if ft := stored.Spec.FileTransfer; ft == nil || ptr.Deref(ft.MaxUploadBytes, 0) != 8<<30 {
		t.Fatalf("maxUploadBytes pruned from the stored policy: %+v", ft)
	}
}

// lifecycle.idleDisconnectAfter is in the served schema, from 2m up: the
// portal warns one minute before it disconnects.
func TestWorkspacePolicyIdleDisconnect(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-idle-disconnect")
	ctx := context.Background()

	pol := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "under", Namespace: ns},
		Spec: waasv1alpha2.WorkspacePolicySpec{Lifecycle: &waasv1alpha2.PolicyLifecycle{
			IdleDisconnectAfter: &metav1.Duration{Duration: 119 * time.Second},
		}},
	}
	if err := adminCli.Create(ctx, pol); err == nil {
		t.Fatal("idleDisconnectAfter: 1m59s must be rejected by the schema")
	}
	pol.Name = "ok"
	pol.Spec.Lifecycle.IdleDisconnectAfter = &metav1.Duration{Duration: 2 * time.Minute}
	if err := adminCli.Create(ctx, pol); err != nil {
		t.Fatalf("idleDisconnectAfter: 2m must be admitted: %v", err)
	}
	stored := &waasv1alpha2.WorkspacePolicy{}
	if err := adminCli.Get(ctx, types.NamespacedName{Namespace: ns, Name: "ok"}, stored); err != nil {
		t.Fatal(err)
	}
	if lc := stored.Spec.Lifecycle; lc == nil || lc.IdleDisconnectAfter == nil || lc.IdleDisconnectAfter.Duration != 2*time.Minute {
		t.Fatalf("idleDisconnectAfter pruned from the stored policy: %+v", lc)
	}
}

// The clipboard size limits are in the served schema, from 1 byte ("no
// limit" is the absent field, never 0) to an int32: Xvnc reads the size
// into an int, a larger value wraps to unlimited or negative.
func TestWorkspacePolicyClipboardLimits(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-clip-limits")
	ctx := context.Background()

	pol := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "zero", Namespace: ns},
		Spec:       waasv1alpha2.WorkspacePolicySpec{Clipboard: &waasv1alpha2.ClipboardPolicy{MaxCopyBytes: ptr.To[int64](0)}},
	}
	if err := adminCli.Create(ctx, pol); err == nil {
		t.Fatal("maxCopyBytes: 0 must be rejected by the schema")
	}
	pol.Name = "over"
	pol.Spec.Clipboard = &waasv1alpha2.ClipboardPolicy{MaxPasteBytes: ptr.To[int64](math.MaxInt32 + 1)}
	if err := adminCli.Create(ctx, pol); err == nil {
		t.Fatal("maxPasteBytes over an int32 must be rejected by the schema")
	}
	pol.Name = "ok"
	pol.Spec.Clipboard = &waasv1alpha2.ClipboardPolicy{MaxCopyBytes: ptr.To[int64](1), MaxPasteBytes: ptr.To[int64](math.MaxInt32)}
	if err := adminCli.Create(ctx, pol); err != nil {
		t.Fatalf("clipboard limits must be admitted: %v", err)
	}
	stored := &waasv1alpha2.WorkspacePolicy{}
	if err := adminCli.Get(ctx, types.NamespacedName{Namespace: ns, Name: "ok"}, stored); err != nil {
		t.Fatal(err)
	}
	if c := stored.Spec.Clipboard; c == nil || ptr.Deref(c.MaxPasteBytes, 0) != math.MaxInt32 {
		t.Fatalf("maxPasteBytes pruned from the stored policy: %+v", c)
	}
}

// limits.perWorkspace.sidecars is in the served schema (a field missing
// from the CRD would be pruned silently), each side optional.
func TestWorkspacePolicySidecarsCap(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-pol-sidecars")
	ctx := context.Background()

	cpu := resource.MustParse("500m")
	pol := &waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "sidecars", Namespace: ns},
		Spec: waasv1alpha2.WorkspacePolicySpec{Limits: waasv1alpha2.PolicyLimits{
			PerWorkspace: &waasv1alpha2.PerWorkspaceCaps{Sidecars: &waasv1alpha2.ComputeSize{CPU: &cpu}},
		}},
	}
	if err := adminCli.Create(ctx, pol); err != nil {
		t.Fatalf("a cpu-only sidecars cap must be admitted: %v", err)
	}
	stored := &waasv1alpha2.WorkspacePolicy{}
	if err := adminCli.Get(ctx, types.NamespacedName{Namespace: ns, Name: "sidecars"}, stored); err != nil {
		t.Fatal(err)
	}
	pw := stored.Spec.Limits.PerWorkspace
	if pw == nil || pw.Sidecars == nil || pw.Sidecars.CPU == nil || pw.Sidecars.CPU.String() != "500m" || pw.Sidecars.Memory != nil {
		t.Fatalf("the sidecars cap must be stored as written, got %+v", pw)
	}
}

// The workload containers are corev1.Container in the schema: stored as
// written, and a nameless one is refused before any webhook.
func TestWorkspaceTemplateWorkloadContainers(t *testing.T) {
	requireEnv(t)
	ns := newNS(t, "crd-tpl-containers")
	ctx := context.Background()

	tpl := &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "sidecars", Namespace: ns},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			DisplayName: "Test", OS: waasv1alpha2.OSLinux,
			Image:     "ghcr.io/xorhub/waas/desktop-xfce:1.0.0",
			Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "vnc", Port: 5901}},
			Workload: &waasv1alpha2.WorkspaceWorkload{
				Sidecars:       []corev1.Container{{Name: "proxy", Image: "busybox:1", Args: []string{"sleep", "inf"}}},
				InitContainers: []corev1.Container{{Name: "seed", Image: "busybox:1"}},
			},
		},
	}
	if err := adminCli.Create(ctx, tpl); err != nil {
		t.Fatalf("a template with a sidecar and an init container must be admitted: %v", err)
	}
	stored := &waasv1alpha2.WorkspaceTemplate{}
	if err := adminCli.Get(ctx, types.NamespacedName{Namespace: ns, Name: "sidecars"}, stored); err != nil {
		t.Fatal(err)
	}
	if w := stored.Spec.Workload; w == nil || len(w.Sidecars) != 1 || w.Sidecars[0].Args[1] != "inf" ||
		len(w.InitContainers) != 1 || w.InitContainers[0].Name != "seed" {
		t.Fatalf("the containers must be stored as written, got %+v", stored.Spec.Workload)
	}

	tpl = tpl.DeepCopy()
	tpl.ObjectMeta = metav1.ObjectMeta{Name: "nameless", Namespace: ns}
	tpl.Spec.Workload.Sidecars[0].Name = ""
	if err := adminCli.Create(ctx, tpl); err == nil || !strings.Contains(err.Error(), "sidecars[0].name") {
		t.Fatalf("a nameless sidecar must be refused by the schema, got %v", err)
	}
}
