package selkies

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	"go.yaml.in/yaml/v3"
)

// settingsCatalog records the Selkies 2.3.1 setting table and the managed
// profile's allowlist. It is also the frontend's metadata source.
//
//go:embed settings-2.3.1.json
var settingsCatalog []byte

type SettingOption struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Default   *string  `json:"default,omitempty"`
	Initial   *float64 `json:"initial,omitempty"`
	Min       *float64 `json:"min,omitempty"`
	Max       *float64 `json:"max,omitempty"`
	Allowed   []string `json:"allowed,omitempty"`
	Editable  bool     `json:"editable"`
	Essential bool     `json:"essential"`
	Profile   string   `json:"profile,omitempty"`
	Reason    string   `json:"reason,omitempty"`
}

func SettingOptions() []SettingOption {
	var options []SettingOption
	if err := json.Unmarshal(settingsCatalog, &options); err != nil {
		panic(err)
	}
	return options
}

type TemplateConfig struct {
	DisplayMode DisplayMode
	Args        []string
	plasmaOnly  bool
}

var camelSetting = regexp.MustCompile(`[A-Z]`)

func settingName(name string) string {
	return strings.ReplaceAll(camelSetting.ReplaceAllStringFunc(name, func(s string) string { return "_" + strings.ToLower(s) }), "-", "_")
}

// ParseTemplateConfig accepts a flat YAML mapping of upstream setting names.
// Each allowed override becomes one argv element; values never become shell code.
func ParseTemplateConfig(raw string) (TemplateConfig, error) {
	var cfg TemplateConfig
	if strings.TrimSpace(raw) == "" {
		return cfg, nil
	}
	if len(raw) > 32768 {
		return cfg, fmt.Errorf("selkiesConfig exceeds 32 KiB")
	}
	decoder := yaml.NewDecoder(strings.NewReader(raw))
	var document, extra yaml.Node
	if err := decoder.Decode(&document); err == io.EOF {
		return cfg, nil
	} else if err != nil {
		return cfg, fmt.Errorf("selkiesConfig must be valid YAML: %w", err)
	}
	if err := decoder.Decode(&extra); err != io.EOF {
		return cfg, fmt.Errorf("selkiesConfig must contain one YAML document")
	}
	if len(document.Content) != 1 || document.Content[0].Kind != yaml.MappingNode {
		return cfg, fmt.Errorf("selkiesConfig must be a YAML mapping")
	}
	options := map[string]SettingOption{}
	for _, option := range SettingOptions() {
		options[option.Name] = option
	}
	values := map[string]string{}
	root := document.Content[0]
	for i := 0; i < len(root.Content); i += 2 {
		key, value := root.Content[i], root.Content[i+1]
		if key.Kind != yaml.ScalarNode || key.Tag != "!!str" {
			return cfg, fmt.Errorf("selkiesConfig keys must be setting names")
		}
		name := settingName(key.Value)
		option, ok := options[name]
		if !ok {
			return cfg, fmt.Errorf("selkiesConfig: unknown setting %q", key.Value)
		}
		if !option.Editable {
			return cfg, fmt.Errorf("selkiesConfig: %s: %s", name, option.Reason)
		}
		if _, ok := values[name]; ok {
			return cfg, fmt.Errorf("selkiesConfig: duplicate setting %s", name)
		}
		text, err := settingValue(option, value)
		if err != nil {
			return cfg, fmt.Errorf("selkiesConfig: %s: %w", name, err)
		}
		values[name] = text
		if option.Profile != "" {
			cfg.plasmaOnly = true
		}
	}
	cfg.DisplayMode = DisplayMode(values["display_mode"])
	for _, name := range []string{"manual_width", "manual_height"} {
		if _, ok := values[name]; ok && cfg.DisplayMode != DisplayFixed {
			return cfg, fmt.Errorf("selkiesConfig: %s requires display_mode: fixed", name)
		}
	}
	if low, high := values["video_min_qp"], values["video_max_qp"]; low != "" && high != "" && high != "0" {
		minQP, _ := strconv.Atoi(low)
		maxQP, _ := strconv.Atoi(high)
		if minQP > maxQP {
			return cfg, fmt.Errorf("selkiesConfig: video_min_qp exceeds video_max_qp")
		}
	}
	delete(values, "display_mode")
	// Stable order keeps the workload hash independent of YAML key order.
	keys := make([]string, 0, len(values))
	for name := range values {
		keys = append(keys, name)
	}
	slices.Sort(keys)
	for _, name := range keys {
		cfg.Args = append(cfg.Args, "--"+strings.ReplaceAll(name, "_", "-")+"="+values[name])
	}
	return cfg, nil
}

func settingValue(option SettingOption, node *yaml.Node) (string, error) {
	if node.Kind == yaml.SequenceNode && (option.Kind == "enum" || option.Kind == "list") {
		items := []string{}
		for _, item := range node.Content {
			if item.Kind != yaml.ScalarNode || item.Tag == "!!null" {
				return "", fmt.Errorf("expected a list of scalar values")
			}
			items = append(items, item.Value)
		}
		return validateSetting(option, strings.Join(items, ","))
	}
	if node.Kind != yaml.ScalarNode || !slices.Contains([]string{"!!str", "!!bool", "!!int", "!!float"}, node.Tag) {
		return "", fmt.Errorf("expected a scalar value")
	}
	return validateSetting(option, node.Value)
}

func validateSetting(option SettingOption, raw string) (string, error) {
	if strings.IndexFunc(raw, unicode.IsControl) >= 0 || len(raw) > 1024 {
		return "", fmt.Errorf("invalid control character or value length")
	}
	text := strings.TrimSpace(raw)
	switch option.Kind {
	case "bool":
		text = strings.ToLower(text)
		if !slices.Contains([]string{"true", "false", "true|locked", "false|locked"}, text) {
			return "", fmt.Errorf("expected true, false or a |locked boolean")
		}
	case "int", "float":
		if err := checkNumber(option, text, option.Kind == "int"); err != nil {
			return "", err
		}
	case "enum", "list":
		items := strings.Split(text, ",")
		for i, item := range items {
			item = strings.TrimSpace(item)
			match := slices.IndexFunc(option.Allowed, func(v string) bool { return strings.EqualFold(item, v) })
			if match < 0 {
				if option.Kind == "enum" && len(items) == 1 && option.Min != nil && option.Max != nil && checkNumber(option, item, false) == nil {
					items[i] = item
					continue
				}
				return "", fmt.Errorf("expected one of %s", strings.Join(option.Allowed, ", "))
			}
			items[i] = option.Allowed[match]
		}
		if (option.Name == "display_mode" || option.Name == "ui_unfocused_image") && len(items) != 1 {
			return "", fmt.Errorf("expected a single value")
		}
		text = strings.Join(items, ",")
	case "range":
		parts := strings.Split(text, ",")
		if len(parts) > 2 {
			return "", fmt.Errorf("expected initial, min-max, or initial,min-max")
		}
		var initial *int
		var low, high int
		span := false
		for _, part := range parts {
			ends := strings.Split(strings.TrimSpace(part), "-")
			if len(ends) > 2 || (len(ends) == 2 && span) || (len(ends) == 1 && initial != nil) {
				return "", fmt.Errorf("invalid range")
			}
			for _, end := range ends {
				if err := checkNumber(option, end, true); err != nil {
					return "", err
				}
			}
			first, _ := strconv.Atoi(ends[0])
			if len(ends) == 1 {
				initial = &first
				continue
			}
			low = first
			high, _ = strconv.Atoi(ends[1])
			span = true
			if low > high {
				return "", fmt.Errorf("range minimum exceeds maximum")
			}
		}
		if span && initial != nil && (*initial < low || *initial > high) {
			return "", fmt.Errorf("initial value is outside the range")
		}
	case "str":
		if text == "" {
			return "", fmt.Errorf("expected a non-empty value; omit the key to inherit")
		}
	default:
		return "", fmt.Errorf("unsupported setting type")
	}
	return text, nil
}

func checkNumber(option SettingOption, value string, integral bool) error {
	n, err := strconv.ParseFloat(value, 64)
	if integral {
		i, intErr := strconv.ParseInt(value, 10, 32)
		n, err = float64(i), intErr
	}
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return fmt.Errorf("expected a finite number")
	}
	if option.Min != nil && n < *option.Min || option.Max != nil && n > *option.Max {
		return fmt.Errorf("number outside the supported bounds")
	}
	return nil
}

func ValidateConfigSpec(spec *waas.WorkspaceTemplateSpec) error {
	if strings.TrimSpace(spec.SelkiesConfig) == "" {
		return nil
	}
	if !slices.ContainsFunc(spec.Protocols, func(p waas.WorkspaceProtocol) bool { return p.Name == Protocol }) {
		return fmt.Errorf("selkiesConfig requires a selkies protocol entry")
	}
	if len(spec.Protocols) != 1 {
		return fmt.Errorf("selkiesConfig requires the Selkies-only streaming profile")
	}
	_, err := ParseTemplateConfig(spec.SelkiesConfig)
	return err
}

func ValidateTemplateConfig(tpl *waas.WorkspaceTemplate) error {
	if err := ValidateConfigSpec(&tpl.Spec); err != nil {
		return err
	}
	cfg, err := ParseTemplateConfig(tpl.Spec.SelkiesConfig)
	if err != nil {
		return err
	}
	if cfg.plasmaOnly && !PlasmaDesktop(tpl) {
		return fmt.Errorf("selkiesConfig display and manual resolution overrides require Plasma Wayland")
	}
	return nil
}
