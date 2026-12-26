package kasmvnc

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"

	"sigs.k8s.io/yaml"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
)

// User-level KasmVNC configuration (the config of the template's kasmvnc
// protocol entry, spec.protocols[kasmvnc].config) plus policy-derived
// enforcement.
//
// What WaaS writes into ~/.vnc/kasmvnc.yaml is TWO layers merged:
//   1. the admin's opaque config (convenience config), then
//   2. the keys derived from the owner's WorkspacePolicy (the security
//      authority) — the clipboard DLP, its size limits and the watermark
//      text — stamped last so denying clipboard in the policy actually
//      disables copy/paste in the container instead of only greying out
//      a button (docs/kasmvnc-internals.md § Configuration).
// Everything else the admin wrote is preserved.
//
// WaaS does NOT add a base/defaults layer of its own. KasmVNC already
// deep-merges this user file over the image's shipped defaults
// (/usr/share/kasmvnc/kasmvnc_defaults.yaml < /etc/kasmvnc/kasmvnc.yaml <
// ~/.vnc/kasmvnc.yaml), verified live: a partial user file inherits every
// unspecified key (resolution, encoding, ssl…) from the image defaults.
// Re-baking those defaults into a WaaS constant would freeze them against
// future image versions, so the effective "base" is the image's own file,
// not ours. Reference:
// https://kasmweb.com/kasmvnc/docs/latest/configuration.html
//
// The controller materializes the result as the workspace's ConfigMap in
// the pod's namespace (mounted with subPath at <home>/.vnc/kasmvnc.yaml;
// the .vnc directory itself is an operator-managed emptyDir so it is
// writable for KasmVNC's runtime artifacts — self.pem lives there —
// whatever uid the image runs as; see Contribute). subPath mounts never
// refresh in place, so the content hash is stamped on the pod template
// (ConfigHashAnnotation) — a policy or template change rolls the workload.

const (
	ConfigVolume         = "kasmvnc-config"
	VncDirVolume         = "kasmvnc-dir"
	ConfigHashAnnotation = "waas.xorhub.io/kasmvnc-config-hash"
)

// ConfigHash is the value of ConfigHashAnnotation for a kasmvnc.yaml.
func ConfigHash(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])[:16]
}

// RenderConfig merges the policy decision into the admin's opaque
// kasmvnc.yaml, preserving every other directive. The policy is
// authoritative, so the runtime override settings are forced —
// KasmVNC's DLP directives are ignored otherwise and the client could
// re-enable clipboard at connect time. The session is always exclusive
// (no sharing for now), and the two session keys that break it are
// removed: a template stored before they were refused may still carry
// them. A clipboard size key is written when the policy sets a limit
// and removed otherwise, so that no limit in the policy is no limit in
// the desktop, whatever a stored template says. The watermark key is
// written only when there is text: KasmVNC 1.5.1 needs nothing else for
// a text watermark (font, size, tint, angle have Xvnc defaults; verified
// live on kasmweb/terminal:1.19.0). The stamped paths come from
// kasmcfg (single source shared with the webhook/api-server rejection).
// The zero decision is the fail-closed outcome: clipboard off, no
// watermark (there is no safe text to invent). The only error is an
// admin config that is not valid YAML.
func (driver) RenderConfig(tpl *waasv1alpha2.WorkspaceTemplate, p protocol.PolicyDecision) (map[string]string, error) {
	root := map[string]any{}
	rawConfig := ""
	if entry := tpl.Spec.ProtocolNamed(string(waasv1alpha2.ProtocolKasmVNC)); entry != nil {
		rawConfig = entry.Config
	}
	if strings.TrimSpace(rawConfig) != "" {
		if err := yaml.Unmarshal([]byte(rawConfig), &root); err != nil {
			return nil, fmt.Errorf("parsing kasmvnc config: %w", err)
		}
		if root == nil {
			root = map[string]any{}
		}
	}
	setNested(root, p.ClipboardCopy, kasmcfg.KeyClipboardCopy...)
	setNested(root, p.ClipboardPaste, kasmcfg.KeyClipboardPaste...)
	for _, size := range []struct {
		limit int64
		path  []string
	}{{p.MaxCopyBytes, kasmcfg.KeyClipboardCopySize}, {p.MaxPasteBytes, kasmcfg.KeyClipboardPasteSize}} {
		if size.limit > 0 {
			setNested(root, size.limit, size.path...)
		} else {
			deleteNested(root, size.path...)
		}
	}
	setNested(root, kasmcfg.SessionExclusive, kasmcfg.KeySessionType...)
	setNested(root, true, kasmcfg.KeySessionDisconnectsExisting...)
	deleteNested(root, kasmcfg.KeySessionPrompt...)
	setNested(root, false, kasmcfg.KeyClientOverride...)
	setNested(root, true, kasmcfg.KeyStandardOverride...)
	setNested(root, kasmcfg.OverrideList, kasmcfg.KeyOverrideList...)
	if kasmcfg.HasKey(root, kasmcfg.KeyEnvOverride...) {
		setNested(root, false, kasmcfg.KeyEnvOverride...)
	}
	if watermark := kasmcfg.WatermarkText(p.Watermark, p.Username); watermark != "" {
		setNested(root, watermark, kasmcfg.KeyWatermarkText...)
	}

	// An unquoted off is read as false, which vncserver rejects (exit 1).
	for _, path := range offEnumKeys {
		if v, _ := kasmcfg.Lookup(root, path...); v == false {
			setNested(root, "off", path...)
		}
	}

	out, err := yaml.Marshal(root)
	if err != nil {
		return nil, fmt.Errorf("serializing kasmvnc config: %w", err)
	}
	return map[string]string{kasmcfg.ConfigKey: string(out)}, nil
}

// The keys whose KasmVNC value list includes "off".
var offEnumKeys = [][]string{
	{"data_loss_prevention", "logging", "level"},
	{"encoding", "video_encoding_mode", "logging", "level"},
	{"encoding", "compare_framebuffer"},
}

// setNested assigns value at the nested map path, creating intermediate
// maps as needed. A key whose existing value is not a map is overwritten
// with a fresh map so a scalar in the admin's config can't shadow the
// enforced sub-tree.
func setNested(root map[string]any, value any, keys ...string) {
	m := root
	for _, k := range keys[:len(keys)-1] {
		next, ok := m[k].(map[string]any)
		if !ok {
			next = map[string]any{}
			m[k] = next
		}
		m = next
	}
	m[keys[len(keys)-1]] = value
}

// deleteNested removes the key at the nested map path, if present.
func deleteNested(root map[string]any, keys ...string) {
	if parent, ok := kasmcfg.Lookup(root, keys[:len(keys)-1]...); ok {
		if m, ok := parent.(map[string]any); ok {
			delete(m, keys[len(keys)-1])
		}
	}
}
