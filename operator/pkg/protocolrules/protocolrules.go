// Package protocolrules is the one validation of a WorkspaceTemplate's
// protocol rules (ADR 0005 § 3, "One validation, two callers"). The
// admission webhook and the api-server's template service both call it,
// so kubectl/GitOps and the portal get the same refusal, in the same
// order, with the same words. It is pure: no client, no I/O.
//
// Admission order. The caller denies on the FIRST rule a template breaks,
// so the order is part of the contract:
//  0. no protocol declared;
//  1. per protocol entry, in declaration order: duplicate name, params,
//     userParams, the OS rule (kasmvnc not on windows, rdp only on
//     windows), then exposeAudioPort only on vnc, then config only on a
//     protocol that reads a config file, then options (declared keys,
//     "true"/"false" values; in key order), then agent (only on a
//     protocol with a waas-agent; files, then resources);
//  2. the PulseAudio port collision, then "at most one default";
//  3. exclusivity;
//  4. the keys and the env a protocol's operator driver owns (kasmvnc:
//     its entry's config parsed, its policy-managed keys, its refused
//     keys, then the managed env and the refused env; selkies: the managed env, then a PASSWORD env
//     whenever the template brings its own credentials);
//  5. the image profile: the user's form, the uid then gid bounds, then
//     the protocols it applies to (uid/gid: kasmvnc; user: a protocol
//     with a default user).
//
// The callers then run their own checks (schedule, placement, workload,
// homeVolume).
package protocolrules

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/selkiescfg"
	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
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
	"rdp": ": in-cluster RDP is served by KubeVirt Windows VMs, linux templates use vnc, kasmvnc or selkies",
}

// The env each protocol's operator driver owns (its ManagedEnv), and why,
// for the refusal. The kasmvnc text is pinned by the webhook golden.
var managedEnv = []struct {
	protocol string
	names    []string
	why      string
}{
	{string(waasv1alpha2.ProtocolKasmVNC), kasmcfg.ManagedEnv, "the kasmweb side services are forced off, PULSE_SERVER points at the waas-agent"},
	{string(waasv1alpha2.ProtocolSelkies), selkiescfg.ManagedEnv, "the clipboard, file transfer, audio, printing and sharing settings and the sidebar sections they show follow the WorkspacePolicy, basic auth follows PASSWORD, and a subfolder, another basic auth password, secure mode or HTTPS would break the gateway connection"},
}

// ValidateTemplate returns the first protocol rule the template breaks,
// nil when it breaks none. The order is part of the contract (the
// admission order, package doc): a template breaking several rules
// always reports the same one.
func ValidateTemplate(spec *waasv1alpha2.WorkspaceTemplateSpec) *Violation {
	// The CRD schema requires the list too; this is the same refusal for
	// the api-server's 400, with the name the REST input uses.
	if len(spec.Protocols) == 0 {
		return violation("protocols: a template must declare at least one protocol")
	}
	// Anything but windows is a linux pod.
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
		if v := validateAgent(entry); v != nil {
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
	// An exclusive protocol (kasmvnc, selkies) bypasses guacd, and its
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
	// The operator derives the clipboard DLP directives (size limits
	// included) and the watermark text from the WorkspacePolicy, forces the
	// exclusive session, and stamps them over the config at
	// reconcile (the kasmvnc driver's RenderConfig). Directives an admin writes
	// here for those exact keys would be silently overwritten, the same
	// "silently ignored field" trap, so refuse them and point at the
	// policy. Some keys WaaS does not stamp are refused too
	// (kasmcfg.RefusedKeys); the rest (allow_mimetypes…)
	// is left to the admin and untouched.
	if kasm := spec.ProtocolNamed(string(waasv1alpha2.ProtocolKasmVNC)); kasm != nil && kasm.Config != "" {
		if bad, err := kasmcfg.PolicyManagedKeys(kasm.Config); err != nil {
			return violation("protocols[kasmvnc].config is %v", err)
		} else if len(bad) > 0 {
			return violation("protocols[kasmvnc].config must not set %s: WaaS owns these keys (clipboard and watermark follow the WorkspacePolicy, the exclusive session and the override settings are forced), not the template",
				strings.Join(bad, ", "))
		}
		// Already parsed above, so no error left to report.
		if bad, _ := kasmcfg.RefusedKeys(kasm.Config); len(bad) > 0 {
			return violation("protocols[kasmvnc].config must not set %s", strings.Join(bad, ", "))
		}
	}
	// Same trap for the env the operator stamps on a protocol's containers
	// (its driver's ManagedEnv).
	for _, owned := range managedEnv {
		if !seen[owned.protocol] {
			continue
		}
		var bad []string
		for _, e := range spec.Env {
			if slices.Contains(owned.names, e.Name) {
				bad = append(bad, e.Name)
			}
		}
		if len(bad) > 0 {
			return violation("env must not set %s: operator-owned on %s containers (%s)", strings.Join(bad, ", "), owned.protocol, owned.why)
		}
	}
	if seen[string(waasv1alpha2.ProtocolKasmVNC)] {
		if bad := kasmcfg.RefusedEnv(spec.Env); len(bad) > 0 {
			return violation("env must not set %s: %s", strings.Join(bad, ", "), kasmcfg.RefusedEnvReason)
		}
	}
	// The linuxserver.io images serve the desktop with no authentication
	// at all unless PASSWORD is set, and nothing copies an entry's
	// credentials Secret into the pod: a template that brings its own
	// credentials (so that the operator generates none) must set it.
	if entry := spec.ProtocolNamed(string(waasv1alpha2.ProtocolSelkies)); entry != nil {
		i := slices.IndexFunc(spec.Env, func(e corev1.EnvVar) bool { return e.Name == selkiescfg.EnvPassword })
		if (entry.CredentialsSecretRef != "" || i >= 0) && (i < 0 || spec.Env[i].Value == "" && spec.Env[i].ValueFrom == nil) {
			return violation("protocols[selkies]: a template bringing its own credentials (credentialsSecretRef or a %s env) must set a non-empty %[1]s env: without it the image serves the desktop with no authentication", selkiescfg.EnvPassword)
		}
	}
	return validateImageProfile(spec)
}

// maxProfileID bounds a profile uid/gid: positive (0 would be a root
// sidecar), within the kernel's 32-bit signed id range.
const maxProfileID = 2147483647

// validateImageProfile refuses a profile field nothing would read, as
// for config and options: uid/gid only reach the waas-agent, the
// user only replaces a protocol's non-empty default user.
func validateImageProfile(spec *waasv1alpha2.WorkspaceTemplateSpec) *Violation {
	p := spec.ImageProfile
	if p == nil {
		return nil
	}
	if p.User != "" && !basicUsername(p.User) {
		return violation("imageProfile.user: must be 1 to 64 printable characters without whitespace or ':' (it is sent as an HTTP Basic username), got %q", p.User)
	}
	for _, id := range []struct {
		name  string
		value *int64
	}{{"uid", p.UID}, {"gid", p.GID}} {
		if id.value != nil && (*id.value < 1 || *id.value > maxProfileID) {
			return violation("imageProfile.%s: must be within 1..%d, got %d", id.name, maxProfileID, *id.value)
		}
	}
	if p.UID != nil || p.GID != nil {
		var readers []string
		served := false
		for _, info := range protocol.All() {
			if info.ReadsProfileIdentity {
				readers = append(readers, info.Name)
				served = served || spec.ProtocolNamed(info.Name) != nil
			}
		}
		if !served {
			names := strings.Join(readers, "/")
			return violation("imageProfile.uid/gid: only the waas-agent of the %s protocol reads them, and this template serves no %s", names, names)
		}
	}
	if p.User != "" && !slices.ContainsFunc(spec.Protocols, func(e waasv1alpha2.WorkspaceProtocol) bool {
		info, _ := protocol.Lookup(e.Name)
		return info.DefaultUser != ""
	}) {
		return violation("imageProfile.user: no protocol of this template has a default user to replace")
	}
	return nil
}

// basicUsername: the user-id of an HTTP Basic pair may not hold a colon
// (RFC 7617); whitespace and control characters are refused too.
func basicUsername(s string) bool {
	if !utf8.ValidString(s) || utf8.RuneCountInString(s) > 64 {
		return false
	}
	for _, r := range s {
		if r == ':' || unicode.IsSpace(r) || !unicode.IsGraphic(r) {
			return false
		}
	}
	return true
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

// validateAgent checks an entry's agent block against the waas-agent its
// protocol declares (shared/protocol Info.AgentFeatures), then the values
// the pod would carry: a refusal here beats a pod Kubernetes rejects.
func validateAgent(entry *waasv1alpha2.WorkspaceProtocol) *Violation {
	agent := entry.Agent
	if agent == nil {
		return nil
	}
	info, _ := protocol.Lookup(entry.Name)
	if len(info.AgentFeatures) == 0 {
		return violation("protocols[%s].agent: the %s protocol has no waas-agent", entry.Name, entry.Name)
	}
	if agent.Files != nil {
		if !info.HasAgent(protocol.AgentFiles) {
			return violation("protocols[%s].agent.files: the waas-agent serves no file transfer on the %s protocol", entry.Name, entry.Name)
		}
		if size := agent.Files.MaxUploadSize; size != nil {
			// Bounds first: 500m would round up to a one-byte cap.
			if size.Cmp(minUploadSize) < 0 || size.Cmp(uploadSizeBound) >= 0 {
				return violation("protocols[%s].agent.files.maxUploadSize: must be at least 1Ki and below 8Ei, got %s", entry.Name, size)
			}
			// Value() rounds up: 2048500m would silently become 2049 bytes.
			if size.Cmp(*resource.NewQuantity(size.Value(), resource.BinarySI)) != 0 {
				return violation("protocols[%s].agent.files.maxUploadSize: must be a whole number of bytes, got %s", entry.Name, size)
			}
		}
	}
	if agent.Resources == nil {
		return nil
	}
	if len(agent.Resources.Claims) > 0 {
		return violation("protocols[%s].agent.resources.claims: the waas-agent takes no resource claims", entry.Name)
	}
	// Any other name would be merged into the container as is, and
	// Kubernetes would refuse the workload.
	for _, list := range []struct {
		field string
		names corev1.ResourceList
	}{{"requests", agent.Resources.Requests}, {"limits", agent.Resources.Limits}} {
		for _, name := range slices.Sorted(maps.Keys(list.names)) {
			if name != corev1.ResourceCPU && name != corev1.ResourceMemory {
				return violation("protocols[%s].agent.resources.%s.%s: the waas-agent takes only cpu and memory", entry.Name, list.field, name)
			}
		}
	}
	merged := agent.EffectiveResources()
	// A namespace ResourceQuota refuses a container without a cpu or
	// memory limit; the defaults always provide one, so only a zero or
	// negative value can take it away.
	for _, name := range []corev1.ResourceName{corev1.ResourceCPU, corev1.ResourceMemory} {
		if limit := merged.Limits[name]; limit.Sign() <= 0 {
			return violation("protocols[%s].agent.resources.limits.%s: must be positive, got %s", entry.Name, name, &limit)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(merged.Requests)) {
		request := merged.Requests[name]
		if request.Sign() < 0 {
			return violation("protocols[%s].agent.resources.requests.%s: must not be negative, got %s", entry.Name, name, &request)
		}
	}
	if msg := waasv1alpha2.RequestOverLimit(merged); msg != "" {
		return violation("protocols[%s].agent.resources: %s (the template's values are merged over the defaults: requests %s / %s, limits %s / %s)",
			entry.Name, msg, waasagent.CPURequest, waasagent.MemoryRequest, waasagent.CPULimit, waasagent.MemoryLimit)
	}
	return nil
}

// An upload cap is a byte count the agent reads as an int64: under 1Ki it
// is a typo (500m is half a byte), and a quantity from 8Ei up is one
// Kubernetes already capped at 2^63-1: not what the author wrote.
var (
	minUploadSize   = resource.MustParse("1Ki")
	uploadSizeBound = resource.MustParse("8Ei")
)
