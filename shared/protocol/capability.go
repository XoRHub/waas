package protocol

// Capabilities: the platform-defined features a protocol may offer and,
// for each, who applies the policy decision on it (ADR 0005 § 4). This
// is the static matrix; the connecting user's grants are applied per
// session by the components (api-server, wwt, operator). Every cell
// below was checked in code on main; the file:line evidence is in the
// ADR's capability matrix and its "Unenforced decisions" list.

// CapabilityName names a centralizable capability (ADR 0005 § 4.3, Q10).
// Gamepad and multi-screen are protocol-specific and not modeled.
type CapabilityName string

const (
	Clipboard    CapabilityName = "clipboard"
	FileTransfer CapabilityName = "fileTransfer"
	Audio        CapabilityName = "audio"
	KeyRemap     CapabilityName = "keyRemap"
	Resize       CapabilityName = "resize"
	Watermark    CapabilityName = "watermark"
	Printing     CapabilityName = "printing"
)

// The catalogue order is part of the contract: every protocol lists its
// capabilities in it.
var catalogue = []CapabilityName{Clipboard, FileTransfer, Audio, KeyRemap, Resize, Watermark, Printing}

// CapabilityNames returns the catalogue, in order.
func CapabilityNames() []CapabilityName { return append([]CapabilityName(nil), catalogue...) }

// State is what the admin and the user are shown.
type State string

const (
	// StateSupported: available, and no policy decision is applied to it
	// (an ungoverned capability, or a gap: Enforcement says which).
	StateSupported State = "supported"
	// StateEnforcedByPolicy: available, and the policy decision on it is
	// applied (Enforcement gateway or config).
	StateEnforcedByPolicy State = "enforced-by-policy"
	// StateUnavailable: the protocol does not offer it; Reason says why.
	StateUnavailable State = "unavailable"
)

// Handler is who implements an available capability.
type Handler string

const (
	// HandlerNative: the protocol's own server or client.
	HandlerNative Handler = "native"
	// HandlerWaaS: a WaaS component (wwt filter, portal, kasmvnc-sidecar).
	HandlerWaaS Handler = "waas"
)

// Enforcement is how the policy decision on a capability reaches the
// session — for a permission, how a denial is applied; for the watermark
// obligation, how it is imposed.
type Enforcement string

const (
	// EnforcedByGateway: wwt applies the CONNECTING user's grant from the
	// connection token.
	EnforcedByGateway Enforcement = "gateway"
	// EnforcedByConfig: the operator bakes the workspace OWNER's decision
	// into the workload at reconcile time. Soft against the session's own
	// occupant, who owns the processes that read it (docs/kasmvnc.md).
	EnforcedByConfig Enforcement = "config"
	// EnforcedByParam: the guacd parameter registry refuses, for everyone,
	// the connection parameter that would enable the capability.
	EnforcedByParam Enforcement = "param"
	// EnforcementNone: a policy decision exists and nothing applies it on
	// this protocol. Such a denial must be surfaced, never presented as
	// protected (ADR 0005 § 4.2).
	EnforcementNone Enforcement = "none"
	// EnforcementNotApplicable: nothing to apply — the capability carries
	// no policy decision (key remap, resize), or the protocol lacks the
	// feature, so a denial holds by construction.
	EnforcementNotApplicable Enforcement = "not-applicable"
)

// Capability is one protocol's cell for one capability. Handler is
// today's (default) handler, empty when unavailable; Reason is set only
// when unavailable.
type Capability struct {
	Name        CapabilityName
	State       State
	Handler     Handler
	Reason      string
	Enforcement Enforcement
}

func enforced(n CapabilityName, h Handler, e Enforcement) Capability {
	return Capability{Name: n, State: StateEnforcedByPolicy, Handler: h, Enforcement: e}
}

func supported(n CapabilityName, h Handler, e Enforcement) Capability {
	return Capability{Name: n, State: StateSupported, Handler: h, Enforcement: e}
}

func unavailable(n CapabilityName, e Enforcement, reason string) Capability {
	return Capability{Name: n, State: StateUnavailable, Reason: reason, Enforcement: e}
}

// Shared by every guacd protocol: wwt's clipboard filter runs on every
// guacd tunnel, the parameter registry bans file transfer for everyone,
// the portal remaps keys before sendKeyEvent, and guacd draws no
// watermark, so a policy watermark is not applied (an unenforced
// obligation).
var (
	guacdClipboard    = enforced(Clipboard, HandlerWaaS, EnforcedByGateway)
	guacdFileTransfer = unavailable(FileTransfer, EnforcedByParam, "guacd file transfer (enable-sftp, enable-drive) is platform-blocked: no guacd route reads the fileTransfer grant yet")
	guacdKeyRemap     = supported(KeyRemap, HandlerWaaS, EnforcementNotApplicable)
	guacdWatermark    = unavailable(Watermark, EnforcementNone, "guacd draws no watermark: a policy watermark is not applied to this protocol")
)

var vncCapabilities = []Capability{
	guacdClipboard,
	guacdFileTransfer,
	// enable-audio (template, or a delegated user param) reaches guacd
	// whatever the connecting user's audio.playback grant: neither the
	// api-server nor wwt reads that grant on the guacd path, and the
	// portal's guac client plays every audio stream. guacd's vnc has no
	// microphone.
	supported(Audio, HandlerNative, EnforcementNone),
	guacdKeyRemap,
	// The portal's pod-exec waas-resize; in-cluster workspaces only (a
	// remote vnc machine is never resized).
	supported(Resize, HandlerWaaS, EnforcementNotApplicable),
	guacdWatermark,
	unavailable(Printing, EnforcementNotApplicable, "guacd's vnc protocol has no printing"),
}

// The rdp column is not exercised by CI nor verified in a live session;
// the cells follow the code paths.
var rdpCapabilities = []Capability{
	guacdClipboard,
	guacdFileTransfer,
	// guacd redirects rdp audio unless disable-audio is set, whatever the
	// audio.playback grant. enable-audio-input is not policy-gated either;
	// the portal never opens a microphone stream, but wwt relays every
	// non-clipboard instruction, so a custom client could.
	supported(Audio, HandlerNative, EnforcementNone),
	guacdKeyRemap,
	unavailable(Resize, EnforcementNotApplicable, "the portal never resizes an rdp session: there is no pod to run waas-resize in, and guacd's resize-method is unverified"),
	guacdWatermark,
	unavailable(Printing, EnforcedByParam, "guacd's enable-printing is not in the parameter registry, which refuses unknown names"),
}

var sshCapabilities = []Capability{
	guacdClipboard,
	guacdFileTransfer,
	unavailable(Audio, EnforcementNotApplicable, "guacd's ssh protocol carries no audio"),
	guacdKeyRemap,
	unavailable(Resize, EnforcementNotApplicable, "the terminal size is sent once, at the handshake; the portal never resizes an ssh session"),
	guacdWatermark,
	unavailable(Printing, EnforcementNotApplicable, "guacd's ssh protocol has no printing"),
}

var kasmvncCapabilities = []Capability{
	// Xvnc's DLP in kasmvnc.yaml, from the OWNER's policy. The connecting
	// user's grant only gates the session menu's manual exchange, so on a
	// workspace shared with a stricter guest the client's own seamless
	// clipboard follows the owner's policy.
	enforced(Clipboard, HandlerNative, EnforcedByConfig),
	// The kasmvnc-sidecar routes, gated by wwt on the connecting user's
	// grant; KasmVNC's own download routes stay blocked outright.
	enforced(FileTransfer, HandlerWaaS, EnforcedByGateway),
	// The sidecar's PulseAudio, its /audio and /mic routes gated by wwt.
	enforced(Audio, HandlerWaaS, EnforcedByGateway),
	unavailable(KeyRemap, EnforcementNotApplicable, "the key remap runs in the guacd client only; the KasmVNC viewer has no remap hook yet"),
	// The client's resize=remote.
	supported(Resize, HandlerNative, EnforcementNotApplicable),
	// Rendered by Xvnc from kasmvnc.yaml (owner's policy).
	enforced(Watermark, HandlerNative, EnforcedByConfig),
	// KASM_SVC_PRINTER, on when the owner's policy allows download.
	enforced(Printing, HandlerNative, EnforcedByConfig),
}
