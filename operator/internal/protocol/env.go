package protocol

import (
	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/params"
)

// The desktop container's env, as the workload builder and the drivers
// both read it (MergedEnv): a driver decides on the env the pod gets.

// sanitizeOverrideEnv drops any valueFrom-sourced entry from a tenant
// override: only literal values are allowed there (secret injection is a
// template/admin channel — tpl.Spec.Env keeps its valueFrom entries).
// Defense in depth behind the webhook guard: the whole entry is dropped,
// never kept with an empty Value, so it cannot mask the template's var —
// and a legacy CR stored before the guard existed is never rendered.
func sanitizeOverrideEnv(over []corev1.EnvVar) []corev1.EnvVar {
	out := over[:0:0]
	for _, o := range over {
		if o.ValueFrom == nil {
			out = append(out, o)
		}
	}
	return out
}

// mergeEnv lays override entries over the base list; an override with the
// same name replaces the base entry, new names are appended in order.
func mergeEnv(base, over []corev1.EnvVar) []corev1.EnvVar {
	if len(over) == 0 {
		return base
	}
	out := append([]corev1.EnvVar{}, base...)
	for _, o := range over {
		replaced := false
		for i := range out {
			if out[i].Name == o.Name {
				out[i] = o
				replaced = true
				break
			}
		}
		if !replaced {
			out = append(out, o)
		}
	}
	return out
}

func overrideEnv(ws *waasv1alpha2.Workspace) []corev1.EnvVar {
	if ws.Spec.Overrides == nil {
		return nil
	}
	return ws.Spec.Overrides.Env
}

// MergedEnv is the template env under the workspace's admitted overrides:
// what the pod renders, before any driver's contribution. It may alias
// the template's own slice, so a caller must not modify it in place.
func MergedEnv(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) []corev1.EnvVar {
	return mergeEnv(tpl.Spec.Env, sanitizeOverrideEnv(overrideEnv(ws)))
}

// FindEnv returns the first entry of that name, or nil.
func FindEnv(env []corev1.EnvVar, name string) *corev1.EnvVar {
	for i := range env {
		if env[i].Name == name {
			return &env[i]
		}
	}
	return nil
}

// CatalogueEnv is the env the settings catalogue has WaaS write on a
// protocol's desktops, in table order: the forced values, and the policy
// ones converted by policyValues. A forbidden line has nothing to write,
// even when Managed; a value that is not a string is skipped (the drivers'
// tests catch it before it ships).
func CatalogueEnv(name string, p PolicyDecision, policyValues map[string]func(PolicyDecision) any) []corev1.EnvVar {
	var out []corev1.EnvVar
	for _, s := range params.SettingsFor(name, params.TargetEnv) {
		var value any
		switch s.Status {
		case params.StatusForced:
			value = s.Value
		case params.StatusPolicy:
			value = policyValues[s.Name](p)
		}
		if text, ok := value.(string); ok {
			out = append(out, corev1.EnvVar{Name: s.Name, Value: text})
		}
	}
	return out
}
