package params

import (
	"fmt"
	"strings"

	corev1 "k8s.io/api/core/v1"
)

// What the env lines of the catalogue refuse and reserve, for any
// protocol. The webhook, the api-server and the controller all read these,
// so they cannot drift apart.

// Refusal words one refused key or env for a refusal message: its name and
// the reason of its catalogue line.
func Refusal(name, reason string) string { return fmt.Sprintf("%s (%s)", name, reason) }

// ManagedEnv is every env name WaaS owns on a protocol's desktops: a
// template value would be silently overwritten, so it is refused.
func ManagedEnv(protocol string) []string {
	var names []string
	for _, s := range SettingsFor(protocol, TargetEnv) {
		if s.IsManaged() {
			names = append(names, s.Name)
		}
	}
	return names
}

// ManagedEnvIn returns, each with its reason, the env of ManagedEnv that
// env sets.
func ManagedEnvIn(protocol string, env []corev1.EnvVar) []string {
	var found []string
	for _, e := range env {
		for _, s := range SettingsFor(protocol, TargetEnv) {
			if s.IsManaged() && s.Name == e.Name {
				found = append(found, Refusal(e.Name, s.Reason))
			}
		}
	}
	return found
}

// refusedBy returns the catalogue line that refuses giving e to a
// protocol's desktop, nil when none does.
func refusedBy(protocol string, e corev1.EnvVar) *Setting {
	for _, s := range SettingsFor(protocol, TargetEnv) {
		if match := s.Name == e.Name || s.Prefix && strings.HasPrefix(e.Name, s.Name); !s.Refused() || !match {
			continue
		}
		// valueFrom and $(VAR) hide the value admission would judge.
		if !s.AllowWord || e.ValueFrom != nil || strings.ContainsAny(e.Value, " \t\r\n") || strings.Contains(e.Value, "$(") {
			return &s
		}
		return nil
	}
	return nil
}

// IsRefusedEnv reports whether a protocol's desktop may not be given e.
// Unlike ManagedEnv, WaaS stamps none of these.
func IsRefusedEnv(protocol string, e corev1.EnvVar) bool { return refusedBy(protocol, e) != nil }

// RefusedEnv returns, each with its reason, the env that IsRefusedEnv
// refuses.
func RefusedEnv(protocol string, env []corev1.EnvVar) []string {
	var found []string
	for _, e := range env {
		if s := refusedBy(protocol, e); s != nil {
			found = append(found, Refusal(e.Name, s.Reason))
		}
	}
	return found
}
