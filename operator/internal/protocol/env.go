package protocol

import (
	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
)

// The desktop container's env, as the workload builder and the drivers
// both read it. Two variants exist on purpose (MergedEnv, UnsanitizedEnv):
// each caller keeps the one it has always used.

// SanitizeOverrideEnv drops any valueFrom-sourced entry from a tenant
// override: only literal values are allowed there (secret injection is a
// template/admin channel — tpl.Spec.Env keeps its valueFrom entries).
// Defense in depth behind the webhook guard: the whole entry is dropped,
// never kept with an empty Value, so it cannot mask the template's var —
// and a legacy CR stored before the guard existed is never rendered.
func SanitizeOverrideEnv(over []corev1.EnvVar) []corev1.EnvVar {
	out := over[:0:0]
	for _, o := range over {
		if o.ValueFrom == nil {
			out = append(out, o)
		}
	}
	return out
}

// MergeEnv lays override entries over the base list; an override with the
// same name replaces the base entry, new names are appended in order.
func MergeEnv(base, over []corev1.EnvVar) []corev1.EnvVar {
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

func overrideEnv(ws *waasv1alpha1.Workspace) []corev1.EnvVar {
	if ws.Spec.Overrides == nil {
		return nil
	}
	return ws.Spec.Overrides.Env
}

// MergedEnv is the template env under the workspace's admitted overrides:
// what the pod renders, before any driver's contribution. It may alias
// the template's own slice, so a caller must not modify it in place.
func MergedEnv(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) []corev1.EnvVar {
	return MergeEnv(tpl.Spec.Env, SanitizeOverrideEnv(overrideEnv(ws)))
}

// UnsanitizedEnv is the template env under the workspace's overrides,
// UNSANITIZED: it deliberately preserves the pre-refactor behaviour
// (byte-identical), which is a KNOWN BUG. A legacy valueFrom override of
// VNC_PW / WAAS_DESKTOP_PASSWORD counts as an explicit password source
// for the drivers' Credentials (so nothing is generated) although
// MergedEnv strips it from the pod: the workspace ends up with no
// password env. Reachable only from CRs stored before the valueFrom guard
// (webhook and api-server now refuse them). Fix, in its own commit: make
// Credentials read MergedEnv, then flip the two "known bug, pinned" cases
// of the controller's credentialCases.
func UnsanitizedEnv(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) []corev1.EnvVar {
	return MergeEnv(tpl.Spec.Env, overrideEnv(ws))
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
