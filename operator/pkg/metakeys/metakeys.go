// Package metakeys is the server-side denylist for user-supplied labels
// and annotations (template placement/workload metadata and workspace
// overrides). A label key can change platform behavior — operator
// selectors, sidecar injection, Pod Security admission, GitOps ownership —
// so the deny decision must live server-side (webhook + reconciler
// re-check), never in the UI.
package metakeys

import (
	"fmt"
	"os"
	"slices"
	"strings"
)

// EnvDenylist holds the configurable part of the denylist, comma
// separated. The operator and the api-server must get the same value.
const EnvDenylist = "WAAS_METADATA_DENYLIST"

// floor is always denied: these domains protect Pod Security, managed-by,
// ownership and cleanup labels; subdomains included (waas.xorhub.io).
var floor = []string{"kubernetes.io", "k8s.io", "xorhub.io"}

// defaultDenylist applies when EnvDenylist is unset: GitOps ownership,
// mutating injectors (service meshes, Vault agent) and admission opt-outs.
// The chart's default value mirrors it.
var defaultDenylist = []string{
	"argoproj.io",
	"istio.io",
	"istio-injection",
	"linkerd.io",
	"vault.hashicorp.com",
	"cilium.io",
	"openshift.io",
	"gatekeeper.sh",
}

var denied = load(os.LookupEnv(EnvDenylist))

// load builds the effective denylist. Set but empty means the floor only.
func load(value string, set bool) []string {
	out := slices.Clone(floor)
	if !set {
		return append(out, defaultDenylist...)
	}
	for _, entry := range strings.Split(value, ",") {
		// "*.istio.io", ".istio.io" and "istio.io/" all mean the domain.
		entry = strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(entry), "*."), ".")
		entry = strings.TrimSuffix(entry, "/")
		// Domains are case-insensitive, bare label names are not.
		if strings.Contains(entry, ".") && !strings.Contains(entry, "/") {
			entry = strings.ToLower(entry)
		}
		if entry != "" {
			out = append(out, entry)
		}
	}
	return out
}

// Denylist returns the effective entries, for startup logs.
func Denylist() []string { return slices.Clone(denied) }

// CheckKey returns an error when key is reserved. An entry denies a
// prefixed key whose domain equals it or is a subdomain of it, and a key
// (bare or full) equal to it.
func CheckKey(key string) error {
	if key == "" {
		return fmt.Errorf("empty metadata key")
	}
	domain, _, prefixed := strings.Cut(key, "/")
	for _, entry := range denied {
		if key == entry || domain == entry || prefixed && strings.HasSuffix(domain, "."+entry) {
			return fmt.Errorf("metadata key %q is reserved (%q is on the platform's denylist)", key, entry)
		}
	}
	return nil
}

// Check validates every key of a user-supplied label/annotation map.
func Check(meta map[string]string) error {
	for key := range meta {
		if err := CheckKey(key); err != nil {
			return err
		}
	}
	return nil
}

// MergeAllowed lays user metadata under platform metadata: platform keys
// always win, whatever the denylist missed.
func MergeAllowed(user, platform map[string]string) map[string]string {
	if len(user) == 0 && len(platform) == 0 {
		return nil
	}
	out := make(map[string]string, len(user)+len(platform))
	for k, v := range user {
		if CheckKey(k) == nil {
			out[k] = v
		}
	}
	for k, v := range platform {
		out[k] = v
	}
	return out
}
