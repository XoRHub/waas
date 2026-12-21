// Package protocolrules is the one validation of a WorkspaceTemplate's
// protocol rules (ADR 0005 § 3, "One validation, two callers"). The
// admission webhook and the api-server's template service both call it,
// so kubectl/GitOps and the portal get the same refusal, in the same
// order, with the same words. It is pure: no client, no I/O.
//
// Admission order. The caller denies on the FIRST rule a template breaks,
// so the order is part of the contract:
//  1. per protocol entry, in declaration order: duplicate name, params,
//     userParams, the OS rule (kasmvnc not on windows, rdp only on
//     windows), then exposeAudioPort only on vnc, then config only on a
//     protocol that reads a config file, then options (declared keys,
//     "true"/"false" values; in key order);
//  2. the PulseAudio port collision, then "at most one default";
//  3. exclusivity;
//  4. the keys and the env a protocol's operator driver owns (kasmvnc:
//     its entry's config parsed and its policy-managed keys, then the
//     managed env).
//
// The callers then run their own checks (schedule, placement, workload,
// homeVolume).
package protocolrules

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/shared/protocol"
)

// Violation is the first rule a template breaks. Message is the
// admin-facing reason; each caller wraps it in its own refusal (admission
// denial, HTTP 400). It is a typed carrier so the user-facing text travels
// unchanged to both the webhook's deny and the API's 400.
type Violation struct {
	Message string
}

func (v *Violation) Error() string { return v.Message }

func violation(format string, args ...any) *Violation {
	return &Violation{Message: fmt.Sprintf(format, args...)}
}

// Why a protocol's OS rule exists, appended to the generic refusal (kept
// verbatim: pinned by the webhook golden).
var osRuleHint = map[string]string{
	"rdp": ": in-cluster RDP is served by KubeVirt Windows VMs, linux templates use vnc or kasmvnc",
}

// ValidateTemplate returns the first protocol rule the template breaks,
// nil when it breaks none. The order is part of the contract (the
// admission order, package doc): a template breaking several rules
// always reports the same one.
func ValidateTemplate(spec *waasv1alpha2.WorkspaceTemplateSpec) *Violation {
	// Anything but windows is a linux pod, as in EffectiveProtocols.
	os := protocol.OSLinux
	if spec.OS == waasv1alpha2.OSWindows {
		os = protocol.OSWindows
	}
	seen := map[string]bool{}
	defaults := 0
	for i := range spec.Protocols {
		entry := &spec.Protocols[i]
		if seen[entry.Name] {
			return violation("protocol %q is declared twice", entry.Name)
		}
		seen[entry.Name] = true
		if entry.Default {
			defaults++
		}
		if v := params.ValidateTemplateParams(entry.Name, entry.Params); v != nil {
			return violation("protocols[%s].params: %v", entry.Name, v)
		}
		if v := params.ValidateUserParamNames(entry.Name, entry.UserParams); v != nil {
			return violation("protocols[%s].userParams: %v", entry.Name, v)
		}
		// The registry's placement rule: kasmvnc is the web endpoint of
		// the Linux kasmweb images, in-cluster RDP only exists for the
		// KubeVirt Windows VMs. A name the CRD enums refuse is not judged.
		if info, ok := protocol.Lookup(entry.Name); ok && info.InCluster() && !slices.Contains(info.InClusterOS, os) {
			if os == protocol.OSWindows {
				return violation("protocol %s is not available on windows templates", entry.Name)
			}
			return violation("protocol %s is only available on windows templates%s", entry.Name, osRuleHint[entry.Name])
		}
		// The PulseAudio sidecar port only exists for guacd's VNC audio
		// path (enable-audio); accepting it elsewhere would silently open
		// a port nothing uses.
		if entry.ExposeAudioPort && entry.Name != string(waasv1alpha2.ProtocolVNC) {
			return violation("protocols[%s].exposeAudioPort: only the vnc protocol can expose the PulseAudio port", entry.Name)
		}
		if v := validateConfigAndOptions(entry); v != nil {
			return v
		}
	}
	if spec.AudioPortExposed() {
		for i := range spec.Protocols {
			if spec.Protocols[i].Port == waasv1alpha2.PulseAudioPort {
				return violation("protocols[%s].port: %d collides with the exposed PulseAudio port", spec.Protocols[i].Name, waasv1alpha2.PulseAudioPort)
			}
		}
	}
	if defaults > 1 {
		return violation("at most one protocol may be marked default")
	}
	// An exclusive protocol (kasmvnc) bypasses guacd, and its
	// generated-password mechanism and the vnc/rdp one share the same
	// pod-copy Secret name (though not the env name: kasmweb's VNC_PW vs
	// the waas-core-images WAAS_DESKTOP_PASSWORD): only one connection
	// stack per template. The loop over the registry's Exclusive flag is
	// generic, but the message text is kept word for word: the webhook
	// golden pins it.
	if len(seen) > 1 {
		for _, info := range protocol.All() {
			if info.Exclusive && seen[info.Name] {
				return violation("protocol %s cannot be combined with vnc/rdp: it bypasses guacd and must be the template's only protocol", info.Name)
			}
		}
	}
	hasKasm := seen[string(waasv1alpha2.ProtocolKasmVNC)]
	// The operator derives the clipboard DLP directives and the watermark
	// text from the WorkspacePolicy and stamps them over the config at
	// reconcile (the kasmvnc driver's RenderConfig). Directives an admin writes
	// here for those exact keys would be silently overwritten, the same
	// "silently ignored field" trap, so refuse them and point at the
	// policy. Other clipboard/watermark sub-keys (size, allow_mimetypes,
	// font_size, angle…) are left to the admin and untouched.
	if kasm := spec.ProtocolNamed(string(waasv1alpha2.ProtocolKasmVNC)); kasm != nil && kasm.Config != "" {
		if bad, err := kasmcfg.PolicyManagedKeys(kasm.Config); err != nil {
			return violation("protocols[kasmvnc].config is %v", err)
		} else if len(bad) > 0 {
			return violation("protocols[kasmvnc].config must not set %s: these keys are derived from the WorkspacePolicy (clipboard, watermark), not the template",
				strings.Join(bad, ", "))
		}
	}
	// Same trap for the env the operator stamps on kasmvnc containers
	// (the kasmvnc driver's ManagedEnv): the kasmweb side-service toggles
	// and PULSE_SERVER.
	if hasKasm {
		if bad := kasmcfg.ManagedEnvNames(spec.Env); len(bad) > 0 {
			return violation("env must not set %s: operator-owned on kasmvnc containers (the kasmweb side services are forced off, PULSE_SERVER points at the kasmvnc-sidecar)",
				strings.Join(bad, ", "))
		}
	}
	return nil
}

// validateConfigAndOptions checks an entry's config and options against
// what its protocol declares (shared/protocol Info): an honest refusal
// beats a silently ignored field. A name the CRD enums refuse is not
// judged.
func validateConfigAndOptions(entry *waasv1alpha2.WorkspaceProtocol) *Violation {
	info, ok := protocol.Lookup(entry.Name)
	if !ok {
		return nil
	}
	if entry.Config != "" && !info.ConfigAllowed {
		hint := ""
		if info.Class == protocol.ClassGuacd {
			hint = fmt.Sprintf("; set its guacd connection parameters in protocols[%s].params", entry.Name)
		}
		return violation("protocols[%s].config: the %s protocol reads no config file%s", entry.Name, entry.Name, hint)
	}
	for _, key := range slices.Sorted(maps.Keys(entry.Options)) {
		if !slices.Contains(info.OptionKeys, key) {
			allowed := "the " + entry.Name + " protocol takes no options"
			if len(info.OptionKeys) > 0 {
				allowed = "allowed: " + strings.Join(info.OptionKeys, ", ")
			}
			return violation("protocols[%s].options: unknown option %q (%s)", entry.Name, key, allowed)
		}
		// Every option is a flag today (Info.OptionKeys).
		if value := entry.Options[key]; value != "true" && value != "false" {
			return violation(`protocols[%s].options.%s: must be "true" or "false", got %q`, entry.Name, key, value)
		}
	}
	return nil
}
