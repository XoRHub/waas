package policy

import (
	"cmp"
	"fmt"
	"os"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

const podSecurityLabelPrefix = "pod-security.kubernetes.io/"

// EffectivePodSecurity applies the precedence chain per mode: the
// template's level when set, else the platform default (env), else the
// built-in (baseline enforced, restricted warned, no audit). Enforce and
// Warn are therefore never empty; "privileged" is how a template or the
// platform opts out of one.
func EffectivePodSecurity(tpl *waasv1alpha2.WorkspaceTemplate, platform waasv1alpha2.PodSecuritySpec) waasv1alpha2.PodSecuritySpec {
	var t waasv1alpha2.PodSecuritySpec
	if p := tpl.Spec.Placement; p != nil && p.PodSecurity != nil {
		t = *p.PodSecurity
	}
	return waasv1alpha2.PodSecuritySpec{
		Enforce: cmp.Or(t.Enforce, platform.Enforce, waasv1alpha2.PodSecurityBaseline),
		Warn:    cmp.Or(t.Warn, platform.Warn, waasv1alpha2.PodSecurityRestricted),
		Audit:   cmp.Or(t.Audit, platform.Audit),
	}
}

// PodSecurityLabels renders levels as namespace labels; an empty level
// yields no label.
func PodSecurityLabels(levels waasv1alpha2.PodSecuritySpec) map[string]string {
	labels := map[string]string{}
	for mode, level := range map[string]waasv1alpha2.PodSecurityLevel{
		"enforce": levels.Enforce, "warn": levels.Warn, "audit": levels.Audit,
	} {
		if level != "" {
			labels[podSecurityLabelPrefix+mode] = string(level)
		}
	}
	return labels
}

// PodSecurityFromEnv reads the platform defaults
// (WAAS_POD_SECURITY_ENFORCE/WARN/AUDIT; empty = built-in). An unknown
// level is an error: silently ignoring it would run a different admission
// posture than the one GitOps declares.
func PodSecurityFromEnv() (waasv1alpha2.PodSecuritySpec, error) {
	var spec waasv1alpha2.PodSecuritySpec
	for key, dst := range map[string]*waasv1alpha2.PodSecurityLevel{
		"WAAS_POD_SECURITY_ENFORCE": &spec.Enforce,
		"WAAS_POD_SECURITY_WARN":    &spec.Warn,
		"WAAS_POD_SECURITY_AUDIT":   &spec.Audit,
	} {
		level := waasv1alpha2.PodSecurityLevel(os.Getenv(key))
		switch level {
		case "", waasv1alpha2.PodSecurityPrivileged, waasv1alpha2.PodSecurityBaseline, waasv1alpha2.PodSecurityRestricted:
			*dst = level
		default:
			return waasv1alpha2.PodSecuritySpec{}, fmt.Errorf("invalid %s %q (want privileged, baseline or restricted)", key, level)
		}
	}
	return spec, nil
}
