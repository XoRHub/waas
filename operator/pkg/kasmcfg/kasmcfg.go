// Package kasmcfg applies the settings catalogue (operator/pkg/params) to
// kasmvnc.yaml: which keys a template may not set (the env lines are
// judged by params itself). The controller (which stamps them), the
// admission webhook and the api-server (which both reject an admin from
// setting them) read the same catalogue lines, so they can never drift
// apart.
package kasmcfg

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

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

func init() {
	for _, s := range params.SettingsFor(protocol, params.TargetConfig) {
		if s.IsManaged() {
			ManagedKeyPaths = append(ManagedKeyPaths, s.Path())
		}
	}
}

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
// kasmvnc.yaml sets, then the delegable ones it sets out of their bounds
// or to no value, or an error if it is not valid YAML.
func RefusedKeys(raw string) ([]string, error) {
	root, err := parse(raw)
	if err != nil {
		return nil, err
	}
	found := keys(root, params.Setting.Refused)
	for _, s := range params.SettingsFor(protocol, params.TargetConfig) {
		p := params.LookupSetting(protocol, s.Name)
		v, ok := Lookup(root, s.Path()...)
		if p == nil || !ok {
			continue
		}
		text := valueText(v)
		bad := params.ValidateValue(p, text)
		switch n, err := strconv.Atoi(text); {
		case v == nil:
			bad = &params.Violation{Name: p.Name, Message: "must have a value"}
		// vncserver rejects what Atoi tolerates in a quoted value ("+30").
		case bad == nil && p.Kind == params.KindInt && err == nil && strconv.Itoa(n) != text:
			bad = &params.Violation{Name: p.Name, Message: fmt.Sprintf("must be a plain integer, got %q", text)}
		}
		if bad != nil {
			found = append(found, params.Refusal(p.Name, bad.Message))
		}
	}
	for _, path := range unsafePaths(root, "") {
		found = append(found, params.Refusal(path, whyShell))
	}
	return found, nil
}

// valueText is a config value as the settings catalogue judges it. A YAML
// number arrives as a float64; a quoted value is judged as written.
func valueText(v any) string {
	if f, isNumber := v.(float64); isNumber {
		return strconv.FormatFloat(f, 'f', -1, 64)
	}
	return fmt.Sprint(v)
}

// KasmVNC uses the range min_quality..max_quality only when the max is
// above the min, and holds the quality at the min otherwise: a min above
// the max is a quality above the max. The kasmweb images start with 7
// and 8.
const (
	MinQuality = "encoding.rect_encoding_mode.min_quality"
	MaxQuality = "encoding.rect_encoding_mode.max_quality"
)

// Quality returns the min_quality and max_quality in force for a parsed
// template config under a user's settings: the user's value, else the
// config's, else the image's.
func Quality(root map[string]any, user map[string]string) (lowest, highest int) {
	read := func(name string, fallback int) int {
		text, set := user[name]
		if v, ok := Lookup(root, params.Setting{Name: name}.Path()...); ok && !set {
			text = valueText(v)
		}
		if n, err := strconv.Atoi(text); err == nil {
			return n
		}
		return fallback
	}
	return read(MinQuality, 7), read(MaxQuality, 8)
}

// QualityViolation refuses a user's min_quality above the max_quality in
// force (theirs when they set one, else the template's, else the
// image's): a user never raises the quality over the template's ceiling.
func QualityViolation(rawConfig string, user map[string]string) *params.Violation {
	if _, set := user[MinQuality]; !set {
		return nil
	}
	root, _ := parse(rawConfig)
	if lowest, highest := Quality(root, user); lowest > highest {
		return &params.Violation{Name: MinQuality, Message: fmt.Sprintf("must be <= %d, the max_quality in force, got %d", highest, lowest)}
	}
	return nil
}

// keys returns the catalogue keys of one kind that the config sets to a
// value their line does not allow.
func keys(root map[string]any, kind func(params.Setting) bool) []string {
	var found []string
	for _, s := range params.SettingsFor(protocol, params.TargetConfig) {
		if v, ok := Lookup(root, s.Path()...); ok && kind(s) && !slices.Contains(s.Allowed, v) {
			found = append(found, params.Refusal(s.Name, s.Reason))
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
