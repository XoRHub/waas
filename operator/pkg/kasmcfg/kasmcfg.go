// Package kasmcfg applies the settings catalogue (operator/pkg/params) to
// kasmvnc: which kasmvnc.yaml keys and container env a template may not
// set. The controller (which stamps them), the admission webhook and the
// api-server (which both reject an admin from setting them) read the same
// catalogue lines, so they can never drift apart.
package kasmcfg

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	corev1 "k8s.io/api/core/v1"
	"sigs.k8s.io/yaml"

	"github.com/xorhub/waas/operator/pkg/params"
)

// ConfigKey is the key of the kasmvnc.yaml file in the per-workspace
// ConfigMap: written by the operator, read back by the api-server.
const ConfigKey = "kasmvnc.yaml"

const protocol = "kasmvnc"

// ManagedKeyPaths are the kasmvnc.yaml keys WaaS owns (the catalogue's
// managed settings). An admin who sets any of these in a template would
// be silently overwritten (or crash the session, for the watermark
// image), so both the webhook and the api-server refuse them, and the
// template editor shows them locked.
var ManagedKeyPaths [][]string

// ManagedEnv is every env name the controller stamps on kasmvnc
// containers: a template value would be silently overwritten, so the
// webhook and the api-server refuse them.
var ManagedEnv []string

func init() {
	for _, s := range params.SettingsFor(protocol, params.TargetConfig) {
		if s.IsManaged() {
			ManagedKeyPaths = append(ManagedKeyPaths, s.Path())
		}
	}
	for _, s := range params.SettingsFor(protocol, params.TargetEnv) {
		if s.IsManaged() {
			ManagedEnv = append(ManagedEnv, s.Name)
		}
	}
}

// refused: a template may not set it although WaaS stamps nothing there.
func refused(s params.Setting) bool { return s.Status == params.StatusForbidden && !s.Managed }

// why words one refused key or env for a refusal message: its name and
// the reason of its catalogue line. Every refusal is built from it, so a
// line's Reason is the only text to write.
func why(name, reason string) string { return fmt.Sprintf("%s (%s)", name, reason) }

// vncserver puts values between single quotes on a shell command line
// without escaping them, after expanding ${NAME} from its environment.
const whyShell = "single quotes and ${ are refused: they inject into the vncserver command line"

// unsafePaths returns the dotted paths of v holding, as a map key or a
// string value, something whyShell refuses.
func unsafePaths(v any, path string) []string {
	unsafe := func(s string) bool { return strings.Contains(s, "'") || strings.Contains(s, "${") }
	var found []string
	switch v := v.(type) {
	case string:
		if unsafe(v) {
			found = []string{path}
		}
	case []any:
		for _, item := range v {
			found = append(found, unsafePaths(item, path)...)
		}
	case map[string]any:
		for _, k := range slices.Sorted(maps.Keys(v)) {
			sub := strings.TrimPrefix(path+"."+k, ".")
			if unsafe(k) {
				found = append(found, sub)
			}
			found = append(found, unsafePaths(v[k], sub)...)
		}
	}
	return slices.Compact(found)
}

// PolicyManagedKeys returns, each with its reason, the managed keys that
// the raw kasmvnc.yaml sets, or an error if it is not valid YAML.
func PolicyManagedKeys(raw string) ([]string, error) {
	root, err := parse(raw)
	return keys(root, params.Setting.IsManaged), err
}

// RefusedKeys returns, each with its reason, the refused keys that the raw
// kasmvnc.yaml sets, or an error if it is not valid YAML.
func RefusedKeys(raw string) ([]string, error) {
	root, err := parse(raw)
	if err != nil {
		return nil, err
	}
	found := keys(root, refused)
	for _, path := range unsafePaths(root, "") {
		found = append(found, why(path, whyShell))
	}
	return found, nil
}

// keys returns the catalogue keys of one kind that the config sets to a
// value their line does not allow.
func keys(root map[string]any, kind func(params.Setting) bool) []string {
	var found []string
	for _, s := range params.SettingsFor(protocol, params.TargetConfig) {
		if v, ok := Lookup(root, s.Path()...); ok && kind(s) && !slices.Contains(s.Allowed, v) {
			found = append(found, why(s.Name, s.Reason))
		}
	}
	return found
}

// refusedBy returns the catalogue line that refuses giving e to a kasmvnc
// desktop, nil when none does.
func refusedBy(e corev1.EnvVar) *params.Setting {
	for _, s := range params.SettingsFor(protocol, params.TargetEnv) {
		if match := s.Name == e.Name || s.Prefix && strings.HasPrefix(e.Name, s.Name); !refused(s) || !match {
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

// IsRefusedEnv reports whether a kasmvnc desktop may not be given e.
// Unlike ManagedEnv, the controller stamps none of these.
func IsRefusedEnv(e corev1.EnvVar) bool { return refusedBy(e) != nil }

// RefusedEnv returns, each with its reason, the env that IsRefusedEnv
// refuses.
func RefusedEnv(env []corev1.EnvVar) []string {
	var found []string
	for _, e := range env {
		if s := refusedBy(e); s != nil {
			found = append(found, why(e.Name, s.Reason))
		}
	}
	return found
}

// ManagedEnvIn returns, each with its reason, the env of ManagedEnv that
// env sets.
func ManagedEnvIn(env []corev1.EnvVar) []string {
	var found []string
	for _, e := range env {
		for _, s := range params.SettingsFor(protocol, params.TargetEnv) {
			if s.IsManaged() && s.Name == e.Name {
				found = append(found, why(e.Name, s.Reason))
			}
		}
	}
	return found
}

func parse(raw string) (map[string]any, error) {
	root := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return root, nil
	}
	if err := yaml.Unmarshal([]byte(raw), &root); err != nil {
		return nil, fmt.Errorf("not valid YAML: %w", err)
	}
	return root, nil
}

// Lookup returns the value at the nested key path (any leaf value,
// including false/null).
func Lookup(root map[string]any, keys ...string) (any, bool) {
	var v any = root
	for _, k := range keys {
		m, ok := v.(map[string]any)
		if !ok {
			return nil, false
		}
		if v, ok = m[k]; !ok {
			return nil, false
		}
	}
	return v, true
}

// WatermarkMaxLength and watermarkPattern are the WorkspacePolicy.Watermark
// CRD markers (MaxLength, Pattern), mirrored here for the api-server's
// clean 400 and the controller's defense in depth; TestWatermarkMarkersMatchCRD
// keeps them in lockstep. KasmVNC's vncserver splices ${NAME} from its
// environment into the text, then hands it to Xvnc inside single quotes
// WITHOUT escaping, through a shell: a ' breaks out of the argument, and
// so does a $ (an env value set via the template or override env can
// carry a quote — and ${VNC_PW} would draw the password on screen).
// Control characters are refused too: a watermark is one line.
const WatermarkMaxLength = 200

var watermarkPattern = regexp.MustCompile(`^[^'$\x00-\x1f\x7f]*$`)

// ValidateWatermark reports why an admin watermark template is refused.
func ValidateWatermark(text string) error {
	if utf8.RuneCountInString(text) > WatermarkMaxLength {
		return fmt.Errorf("at most %d characters", WatermarkMaxLength)
	}
	if !watermarkPattern.MatchString(text) {
		return fmt.Errorf("single quotes, $ and control characters are not allowed")
	}
	return nil
}

// unsafeWatermarkRune is everything a username may not contribute to the
// watermark text (see WatermarkText).
var unsafeWatermarkRune = regexp.MustCompile(`[^A-Za-z0-9._@-]`)

// WatermarkText renders a policy watermark template for one workspace:
// {user} becomes the owner's username. The admin's template is held to
// ValidateWatermark (an invalid one — admission bypassed — renders no
// watermark rather than a shell break-out); the username, the one input
// an admin does not type, is reduced to [A-Za-z0-9._@-] (every other rune
// becomes _): no quote can leave the shell argument, no $ or % can become
// an env or strftime expansion. The YAML side needs no care: the value
// is marshalled, never templated.
func WatermarkText(template, username string) string {
	if template == "" || ValidateWatermark(template) != nil {
		return ""
	}
	return strings.ReplaceAll(template, "{user}", unsafeWatermarkRune.ReplaceAllString(username, "_"))
}
