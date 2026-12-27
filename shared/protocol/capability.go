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
	// IdleDisconnect is the policy's bound on a session without input:
	// an obligation too.
	IdleDisconnect CapabilityName = "idleDisconnect"
)

// The catalogue order is part of the contract: every protocol lists its
// capabilities in it.
var catalogue = []CapabilityName{Clipboard, FileTransfer, Audio, KeyRemap, Resize, Watermark, Printing, ClipboardLimit, UploadLimit, IdleDisconnect}

// CapabilityNames returns the catalogue, in order.
func CapabilityNames() []CapabilityName { return append([]CapabilityName(nil), catalogue...) }

// CapabilityDoc is how a capability is presented outside the portal (the
// website's support matrix, generated from this package).
type CapabilityDoc struct {
	Label       string
	Description string
	// PolicyField is the WorkspacePolicy spec field that decides it; empty
	// when the capability carries no policy decision.
	PolicyField string
}

var capabilityDocs = map[CapabilityName]CapabilityDoc{
	Clipboard:      {"Clipboard", "Copy from and paste to the workspace.", "clipboard"},
	FileTransfer:   {"File transfer", "Upload files to and download files from the workspace.", "fileTransfer"},
	Audio:          {"Audio", "The workspace's sound in the browser; a cell's note says where the browser's microphone is carried too.", "audio"},
	KeyRemap:       {"Key remapping", "The user's own key remapping, applied by the portal.", ""},
	Resize:         {"Dynamic resize", "The desktop follows the size of the browser window.", ""},
	Watermark:      {"Watermark", "A text drawn over the session.", "watermark"},
	Printing:       {"Printing", "Print from the workspace to a PDF the browser downloads.", "fileTransfer.download"},
	ClipboardLimit: {"Clipboard size limit", "A cap on the size of one clipboard transfer.", "clipboard.maxCopyBytes, clipboard.maxPasteBytes"},
	UploadLimit:    {"Upload size limit", "A cap on the size of one upload.", "fileTransfer.maxUploadBytes"},
	IdleDisconnect: {"Idle disconnect", "End a session left without keyboard, pointer or touch input.", "lifecycle.idleDisconnectAfter"},
}

// DocOf returns the presentation of a capability.
func DocOf(n CapabilityName) CapabilityDoc { return capabilityDocs[n] }

// capabilityNotes are the caveats of one protocol's cell that its state
// alone hides, for the same reader as capabilityDocs. Each restates the
// comment on the cell below.
var capabilityNotes = map[string]map[CapabilityName]string{
	"vnc": {
		FileTransfer: agentFilesNote + "; " + vncSFTPFilesNote + "; unavailable elsewhere",
		Audio:        "playback only, no microphone; off unless enable-audio is set and, in-cluster, the template's exposeAudioPort opens the image's PulseAudio port",
		Resize:       "in-cluster workspaces only: a remote vnc machine is never resized",
		UploadLimit:  agentFilesNote + "; " + vncSFTPFilesNote + " (the limit is per file there); unavailable elsewhere",
	},
	"ssh": {
		FileTransfer: sftpFilesNote,
		UploadLimit:  sftpFilesNote + "; counted per file",
	},
	"rdp": {
		Audio: "playback only in the portal, on unless disable-audio is set; the portal opens no microphone stream",
	},
	"kasmvnc": {Audio: "playback and the browser's microphone, each on its own grant (audio.playback, audio.microphone)"},
	"selkies": {Audio: "playback and the browser's microphone, each on its own rule (audio.playback, audio.microphone)"},
}

// Where the waas-agent serves the files of a vnc session.
const agentFilesNote = "in-cluster linux workspaces whose template declares the waas-agent (protocols[].agent)"

// Where guacd's SFTP serves the files of a vnc session.
const vncSFTPFilesNote = "remote workspaces whose vnc endpoint enables Files (SFTP) and stores SSH credentials for it, over guacd's SFTP"

// Where guacd's SFTP serves the files of an ssh session.
const sftpFilesNote = "remote workspaces whose ssh endpoint enables Files (SFTP) only, over the terminal's own SSH credentials"

// NoteOf returns the caveat of a protocol's cell, empty when it has none.
// A supported cell nothing enforces always has one: the policy's decision
// is not applied.
func NoteOf(protocol string, c Capability) string {
	note := capabilityNotes[protocol][c.Name]
	if c.State != StateSupported || c.Enforcement != EnforcementNone {
		return note
	}
	gap := "the WorkspacePolicy's " + DocOf(c.Name).PolicyField + " decision is not applied to this protocol"
	if note == "" {
		return gap
	}
	return gap + "; " + note
}

// State is what the admin and the user are shown.
type State string

const (
	// StateSupported: available, and no policy decision is applied to it
	// (an ungoverned capability, or a gap: Enforcement says which).
	StateSupported State = "supported"
	// StateEnforcedByPolicy: available, and the policy decision on it is
	// applied (Enforcement gateway, config or portal).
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
	// EnforcedByPortal: the portal's own page applies the connecting
	// user's decision. Soft: a client that bypasses the page's script is
	// not bound by it.
	EnforcedByPortal Enforcement = "portal"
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
// guacd tunnel, the parameter registry keeps guacd's own file transfer
// out of every template's and user's hands, the portal remaps keys before sendKeyEvent, and guacd draws
// no watermark and wwt's filter does not measure a clipboard stream, so a
// policy watermark or clipboard size limit is not applied (unenforced
// obligations).
var (
	guacdClipboard = enforced(Clipboard, HandlerWaaS, EnforcedByGateway)
	// vnc: the waas-agent routes, gated by wwt on the connecting user's
	// grant, next to an in-cluster linux desktop whose template declares
	// the agent (Info.AgentOptIn); a session without it gets no grant.
	// On a remote machine, guacd's SFTP as on ssh (guacdSFTPFileTransfer),
	// to the same host with the SSH credentials stored for it
	// (Info.RemoteSFTPLogin). guacd's own enable-sftp stays platform-blocked.
	guacdAgentFileTransfer = enforced(FileTransfer, HandlerWaaS, EnforcedByGateway)
	// rdp has no agent (in-cluster rdp is a windows VM) and no SFTP wiring.
	guacdFileTransfer = unavailable(FileTransfer, EnforcedByParam, "guacd file transfer (enable-sftp, enable-drive) is platform-blocked on rdp: no route of an rdp session reads the fileTransfer grant")
	// ssh (remote machines only): guacd's SFTP with the session's host and
	// credentials (a second SSH connection, which guacd opens for it), on
	// an endpoint that opted in (Info.RemoteSFTP). wwt sets
	// enable-sftp and the sftp-disable-* parameters in the handshake from
	// the CONNECTING user's grant, and its stream filter drops the file
	// instructions of a denied direction.
	guacdSFTPFileTransfer = enforced(FileTransfer, HandlerNative, EnforcedByGateway)
	// wwt switches off, in the handshake, each direction the CONNECTING
	// user's audio grant denies; guacd's vnc has no microphone.
	guacdAudio          = enforced(Audio, HandlerNative, EnforcedByGateway)
	guacdKeyRemap       = supported(KeyRemap, HandlerWaaS, EnforcementNotApplicable)
	guacdWatermark      = unavailable(Watermark, EnforcementNone, "guacd draws no watermark: a policy watermark is not applied to this protocol")
	guacdClipboardLimit = unavailable(ClipboardLimit, EnforcementNone, "the gateway does not measure a clipboard transfer: a policy clipboard size limit is not applied to this protocol")
	// wwt caps the upload route's body on the connecting user's grant,
	// wherever guacdAgentFileTransfer applies; over a remote machine's
	// SFTP, as guacdSFTPUploadLimit.
	guacdAgentUploadLimit = enforced(UploadLimit, HandlerWaaS, EnforcedByGateway)
	// guacd has no cap of its own: wwt's stream filter counts the bytes of
	// each upload stream and ends the one that passes the grant's cap,
	// wherever guacdSFTPFileTransfer applies.
	guacdSFTPUploadLimit = enforced(UploadLimit, HandlerWaaS, EnforcedByGateway)
	// Nothing to cap on rdp while its file transfer stays
	// platform-blocked; "none" so that wiring it cannot pass for capped.
	guacdUploadLimit = unavailable(UploadLimit, EnforcementNone, "no route of an rdp session reads the fileTransfer grant: a policy upload size limit is not applied to this protocol")
)

// Shared by every protocol: the portal's session pane runs the one idle
// timer, whatever the viewer.
var portalIdleDisconnect = enforced(IdleDisconnect, HandlerWaaS, EnforcedByPortal)

var vncCapabilities = []Capability{
	guacdClipboard,
	guacdAgentFileTransfer,
	guacdAudio,
	guacdKeyRemap,
	// The portal's pod-exec waas-resize; in-cluster workspaces only (a
	// remote vnc machine is never resized).
	supported(Resize, HandlerWaaS, EnforcementNotApplicable),
	guacdWatermark,
	unavailable(Printing, EnforcementNotApplicable, "guacd's vnc protocol has no printing"),
	guacdClipboardLimit,
	guacdAgentUploadLimit,
	portalIdleDisconnect,
}

// The rdp column is not exercised by CI nor verified in a live session;
// the cells follow the code paths (Info.Unverified).
var rdpCapabilities = []Capability{
	guacdClipboard,
	guacdFileTransfer,
	guacdAudio,
	guacdKeyRemap,
	unavailable(Resize, EnforcementNotApplicable, "the portal does not resize an rdp session: there is no pod to run waas-resize in, and the portal never sends guacd a size instruction (it never calls sendSize); guacd's resize-method is unverified"),
	guacdWatermark,
	unavailable(Printing, EnforcedByParam, "guacd's enable-printing is not in the parameter registry, which refuses unknown names"),
	guacdClipboardLimit,
	guacdUploadLimit,
	portalIdleDisconnect,
}

var sshCapabilities = []Capability{
	guacdClipboard,
	guacdSFTPFileTransfer,
	unavailable(Audio, EnforcementNotApplicable, "guacd's ssh protocol carries no audio"),
	guacdKeyRemap,
	unavailable(Resize, EnforcementNotApplicable, "the terminal size is sent once, at the handshake; guacd can resize an ssh session on a size instruction, but the portal never sends one (it never calls sendSize)"),
	guacdWatermark,
	unavailable(Printing, EnforcementNotApplicable, "guacd's ssh protocol has no printing"),
	guacdClipboardLimit,
	guacdSFTPUploadLimit,
	portalIdleDisconnect,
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
	portalIdleDisconnect,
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
	portalIdleDisconnect,
}
