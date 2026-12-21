package protocol

import (
	"encoding/json"
	"testing"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
)

func envJSON(t *testing.T, env []corev1.EnvVar) string {
	t.Helper()
	raw, err := json.Marshal(env)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// An override replaces the FIRST base entry of its name in place, a new
// name is appended, and the base list is never modified: the env order is
// hashed into the pod template.
func TestMergeEnv(t *testing.T) {
	base := []corev1.EnvVar{{Name: "A", Value: "1"}, {Name: "B", Value: "1"}, {Name: "A", Value: "dup"}}
	got := mergeEnv(base, []corev1.EnvVar{{Name: "A", Value: "2"}, {Name: "C", Value: "2"}})
	if want := `[{"name":"A","value":"2"},{"name":"B","value":"1"},{"name":"A","value":"dup"},{"name":"C","value":"2"}]`; envJSON(t, got) != want {
		t.Fatalf("mergeEnv = %s, want %s", envJSON(t, got), want)
	}
	if base[0].Value != "1" {
		t.Fatal("mergeEnv modified its base")
	}
	// No override: the base itself, nil included (nil and empty marshal
	// alike, but only as long as nobody appends to the result in place).
	if got := mergeEnv(nil, nil); got != nil {
		t.Fatalf("mergeEnv(nil, nil) = %v, want nil", got)
	}
}

func legacyValueFromOverride() (*waasv1alpha1.Workspace, *waasv1alpha1.WorkspaceTemplate) {
	tpl := &waasv1alpha1.WorkspaceTemplate{Spec: waasv1alpha1.WorkspaceTemplateSpec{
		Env: []corev1.EnvVar{{Name: "BASE", Value: "tpl"}},
	}}
	ws := &waasv1alpha1.Workspace{Spec: waasv1alpha1.WorkspaceSpec{Overrides: &waasv1alpha1.WorkspaceOverrides{Env: []corev1.EnvVar{
		{Name: "BASE", ValueFrom: &corev1.EnvVarSource{FieldRef: &corev1.ObjectFieldSelector{FieldPath: "metadata.namespace"}}},
		{Name: "PW", ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{Key: "k"}}},
		{Name: "LIT", Value: "ws"},
	}}}}
	return ws, tpl
}

// What the pod renders: a valueFrom override is dropped whole, so it
// cannot mask the template's entry.
func TestMergedEnvDropsOverrideValueFrom(t *testing.T) {
	got := MergedEnv(legacyValueFromOverride())
	if want := `[{"name":"BASE","value":"tpl"},{"name":"LIT","value":"ws"}]`; envJSON(t, got) != want {
		t.Fatalf("MergedEnv = %s, want %s", envJSON(t, got), want)
	}
	if got := MergedEnv(&waasv1alpha1.Workspace{}, &waasv1alpha1.WorkspaceTemplate{}); got != nil {
		t.Fatalf("no env at all must stay nil, got %v", got)
	}
}

// The known bug, pinned: the credential predicates still see the
// valueFrom override the pod never gets.
func TestUnsanitizedEnvKeepsOverrideValueFrom(t *testing.T) {
	got := UnsanitizedEnv(legacyValueFromOverride())
	if FindEnv(got, "PW") == nil || FindEnv(got, "BASE").ValueFrom == nil {
		t.Fatalf("UnsanitizedEnv must keep the valueFrom overrides, got %s", envJSON(t, got))
	}
}

func TestFindEnv(t *testing.T) {
	env := []corev1.EnvVar{{Name: "A", Value: "first"}, {Name: "A", Value: "second"}}
	if got := FindEnv(env, "A"); got != &env[0] {
		t.Fatalf("FindEnv must return the first entry of the name, got %+v", got)
	}
	if FindEnv(env, "B") != nil {
		t.Fatal("FindEnv must return nil for an absent name")
	}
}
