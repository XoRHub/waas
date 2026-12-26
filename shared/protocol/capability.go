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
	// ClipboardLimit is the policy's size cap on one clipboard transfer:
	// an obligation like the watermark, not a grant.
	ClipboardLimit CapabilityName = "clipboardLimit"
	// UploadLimit is the policy's size cap on one upload request: an
	// obligation too.
	UploadLimit CapabilityName = "uploadLimit"
)

// The catalogue order is part of the contract: every protocol lists its
// capabilities in it.
var catalogue = []CapabilityName{Clipboard, FileTransfer, Audio, KeyRemap, Resize, Watermark, Printing, ClipboardLimit, UploadLimit}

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
	// HandlerWaaS: a WaaS component (wwt filter, portal, waas-agent).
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
	// occupant, who owns the processes that read it
	// (docs/kasmvnc-internals.md § Threat model).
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
// when unavailable. Enforcement is the single source of truth for whether
// a denial is applied: State supported together with Enforcement none
// means "ungoverned on this protocol, a denial is not applied". The
// per-session capabilities (lot 2b) surface such a denial explicitly and
// never as supported.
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
// watermark and wwt's filter does not measure a clipboard stream, so a
// policy watermark or clipboard size limit is not applied (unenforced
// obligations).
var (
	guacdClipboard      = enforced(Clipboard, HandlerWaaS, EnforcedByGateway)
	guacdFileTransfer   = unavailable(FileTransfer, EnforcedByParam, "guacd file transfer (enable-sftp on vnc, rdp and ssh; enable-drive on rdp only) is platform-blocked: no guacd route reads the fileTransfer grant yet")
	guacdKeyRemap       = supported(KeyRemap, HandlerWaaS, EnforcementNotApplicable)
	guacdWatermark      = unavailable(Watermark, EnforcementNone, "guacd draws no watermark: a policy watermark is not applied to this protocol")
	guacdClipboardLimit = unavailable(ClipboardLimit, EnforcementNone, "the gateway does not measure a clipboard transfer: a policy clipboard size limit is not applied to this protocol")
	// Nothing to cap while guacd file transfer stays platform-blocked;
	// "none" so that wiring it cannot pass for capped.
	guacdUploadLimit = unavailable(UploadLimit, EnforcementNone, "no guacd route reads the fileTransfer grant: a policy upload size limit is not applied to this protocol")
)

var vncCapabilities = []Capability{
	guacdClipboard,
	guacdFileTransfer,
	// enable-audio (template, or a delegated user param) reaches guacd
	// whatever the connecting user's audio.playback grant: neither the
	// api-server nor wwt reads that grant on the guacd path, and the
	// portal's guac client plays every audio stream. On a REMOTE workspace
	// the owner can also set enable-audio at every connect and at
	// registration (remote_workspace_service.go: the registry gate admits
	// it; the same mergeParams and token as workspace_service.go:571).
	// guacd's vnc has no microphone.
	supported(Audio, HandlerNative, EnforcementNone),
	guacdKeyRemap,
	// The portal's pod-exec waas-resize; in-cluster workspaces only (a
	// remote vnc machine is never resized).
	supported(Resize, HandlerWaaS, EnforcementNotApplicable),
	guacdWatermark,
	unavailable(Printing, EnforcementNotApplicable, "guacd's vnc protocol has no printing"),
	guacdClipboardLimit,
	guacdUploadLimit,
}

// The rdp column is not exercised by CI nor verified in a live session;
// the cells follow the code paths.
var rdpCapabilities = []Capability{
	guacdClipboard,
	guacdFileTransfer,
	// guacd redirects rdp audio unless disable-audio is set, whatever the
	// audio.playback grant. enable-audio-input is not policy-gated either;
	// the portal never opens a microphone stream, but wwt relays every
	// non-clipboard instruction, so a custom client could. On a REMOTE
	// workspace the owner can set disable-audio=false and
	// enable-audio-input=true at every connect and at registration
	// (remote_workspace_service.go ~l.220, ~l.443-448; same mergeParams and
	// token as workspace_service.go:571).
	supported(Audio, HandlerNative, EnforcementNone),
	guacdKeyRemap,
	unavailable(Resize, EnforcementNotApplicable, "the portal does not resize an rdp session: there is no pod to run waas-resize in, and the portal never sends guacd a size instruction (it never calls sendSize); guacd's resize-method is unverified"),
	guacdWatermark,
	unavailable(Printing, EnforcedByParam, "guacd's enable-printing is not in the parameter registry, which refuses unknown names"),
	guacdClipboardLimit,
	guacdUploadLimit,
}

var sshCapabilities = []Capability{
	guacdClipboard,
	guacdFileTransfer,
	unavailable(Audio, EnforcementNotApplicable, "guacd's ssh protocol carries no audio"),
	guacdKeyRemap,
	unavailable(Resize, EnforcementNotApplicable, "the terminal size is sent once, at the handshake; guacd can resize an ssh session on a size instruction, but the portal never sends one (it never calls sendSize)"),
	guacdWatermark,
	unavailable(Printing, EnforcementNotApplicable, "guacd's ssh protocol has no printing"),
	guacdClipboardLimit,
	guacdUploadLimit,
}

var kasmvncCapabilities = []Capability{
	// Xvnc's DLP in kasmvnc.yaml, from the OWNER's policy. The connecting
	// user's grant only gates the session menu's manual exchange, so on a
	// workspace shared with a stricter guest the client's own seamless
	// clipboard follows the owner's policy.
	enforced(Clipboard, HandlerNative, EnforcedByConfig),
	// The waas-agent routes, gated by wwt on the connecting user's
	// grant; KasmVNC's own download routes stay blocked outright.
	enforced(FileTransfer, HandlerWaaS, EnforcedByGateway),
	// The sidecar's PulseAudio, its /audio and /mic routes gated by wwt.
	enforced(Audio, HandlerWaaS, EnforcedByGateway),
	unavailable(KeyRemap, EnforcementNotApplicable, "the portal's key remap runs in the guacd client only; the KasmVNC viewer has no remap hook yet (an admin can set keyboard.remap_keys in the template's kasmvnc YAML meanwhile)"),
	// The client's resize=remote.
	supported(Resize, HandlerNative, EnforcementNotApplicable),
	// Rendered by Xvnc from kasmvnc.yaml (owner's policy).
	enforced(Watermark, HandlerNative, EnforcedByConfig),
	// KASM_SVC_PRINTER, on when the owner's policy allows download.
	enforced(Printing, HandlerNative, EnforcedByConfig),
	// Xvnc's DLP size keys in kasmvnc.yaml (owner's policy).
	enforced(ClipboardLimit, HandlerNative, EnforcedByConfig),
	// wwt caps the upload route's body on the connecting user's grant.
	enforced(UploadLimit, HandlerWaaS, EnforcedByGateway),
}

// Selkies handles every capability in its own server and client; WaaS only
// stamps the workspace OWNER's policy on the desktop's env at reconcile
// (the operator's selkies driver). Soft like every config enforcement: the
// session's occupant has sudo in the linuxserver images.
var selkiesCapabilities = []Capability{
	// SELKIES_ENABLE_CLIPBOARD.
	enforced(Clipboard, HandlerNative, EnforcedByConfig),
	// SELKIES_FILE_TRANSFERS.
	enforced(FileTransfer, HandlerNative, EnforcedByConfig),
	// SELKIES_AUDIO_ENABLED, SELKIES_MICROPHONE_ENABLED.
	enforced(Audio, HandlerNative, EnforcedByConfig),
	unavailable(KeyRemap, EnforcementNotApplicable, "the portal's key remap runs in the guacd client only; the Selkies client has no remap hook"),
	// The client resizes the remote display to its window.
	supported(Resize, HandlerNative, EnforcementNotApplicable),
	unavailable(Watermark, EnforcementNone, "WaaS does not drive the Selkies watermark (an image file, not a text): a policy watermark is not applied to this protocol"),
	// SELKIES_PRINTING_ENABLED, on when the owner's policy allows download.
	enforced(Printing, HandlerNative, EnforcedByConfig),
	unavailable(ClipboardLimit, EnforcementNone, "WaaS does not drive a Selkies clipboard size cap: a policy clipboard size limit is not applied to this protocol"),
	unavailable(UploadLimit, EnforcementNone, "WaaS does not drive a Selkies upload size cap: a policy upload size limit is not applied to this protocol"),
}
