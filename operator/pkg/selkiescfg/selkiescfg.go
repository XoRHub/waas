// Package selkiescfg names the container env WaaS owns on selkies
// desktops (the linuxserver.io Selkies images), so the operator driver
// (which stamps it) and the template validation (which refuses it) cannot
// drift apart.
package selkiescfg

// EnvPassword is the images' HTTP Basic password variable; unset, the
// web endpoint has no authentication at all. Not operator-owned: like
// kasmvnc's VNC_PW, a template may bring its own.
const EnvPassword = "PASSWORD"

// The settings the operator derives from the workspace OWNER's
// WorkspacePolicy. Soft enforcement: the session's occupant has sudo in
// these images and can restart Selkies with another environment.
const (
	// EnvClipboard takes "true" (both directions), "in" (browser to
	// session), "out" (session to browser) or "false". A server policy,
	// not a client setting: it takes no "|locked" and no client can
	// widen it.
	EnvClipboard = "SELKIES_ENABLE_CLIPBOARD"
	// EnvFileTransfers takes the allowed directions, comma separated
	// ("upload", "download"), or "none". The server refuses the others.
	EnvFileTransfers = "SELKIES_FILE_TRANSFERS"
	EnvAudio         = "SELKIES_AUDIO_ENABLED"
	EnvMicrophone    = "SELKIES_MICROPHONE_ENABLED"
	// EnvPrinting hands the session's print jobs to the browser as PDFs:
	// session to browser file egress, so it follows the download right.
	EnvPrinting = "SELKIES_PRINTING_ENABLED"
	// EnvSharing is Selkies' own session sharing (the page's URL plus
	// #shared or #playerN, no credential of its own). Always off: a WaaS
	// session is shared through the portal, under a policy.
	EnvSharing = "SELKIES_ENABLE_SHARING"
	// The sidebar sections of the Selkies client, hidden with the right
	// they serve (sharing: always).
	EnvShowClipboard = "SELKIES_UI_SIDEBAR_SHOW_CLIPBOARD"
	EnvShowFiles     = "SELKIES_UI_SIDEBAR_SHOW_FILES"
	EnvShowAudio     = "SELKIES_UI_SIDEBAR_SHOW_AUDIO_SETTINGS"
	EnvShowSharing   = "SELKIES_UI_SIDEBAR_SHOW_SHARING"
)

// PolicyEnv is what the driver stamps, in its order (part of the pod hash).
var PolicyEnv = []string{
	EnvClipboard, EnvFileTransfers, EnvAudio, EnvMicrophone, EnvPrinting,
	EnvSharing, EnvShowClipboard, EnvShowFiles, EnvShowAudio, EnvShowSharing,
}

// ManagedEnv is every env name a selkies template may not set: PolicyEnv,
// which the operator would overwrite, and names never stamped but
// refused:
//   - SELKIES_CLIPBOARD_ENABLED, the legacy name of EnvClipboard;
//   - SELKIES_ENABLE_BASIC_AUTH: the images turn basic auth on with
//     PASSWORD, and off would open the desktop;
//   - the subfolder variables: wwt serves the client under
//     /p/selkies/<session>/ and strips that prefix, so the server must
//     stay at the root (the client reads its prefix from its own URL);
//   - three connection breakers, not privilege escalations (measured with
//     the generated PASSWORD set): SELKIES_BASIC_AUTH_PASSWORD, which
//     Selkies reads before PASSWORD, so the server answers 401 to the
//     generated password; SELKIES_MASTER_TOKEN, whose secure mode makes
//     the WebSocket handshake ignore Basic and need a session token wwt
//     never has; SELKIES_ENABLE_HTTPS, which makes port 3000 serve HTTPS
//     while wwt speaks plain HTTP.
var ManagedEnv = append(append([]string{}, PolicyEnv...),
	"SELKIES_CLIPBOARD_ENABLED", "SELKIES_ENABLE_BASIC_AUTH", "SUBFOLDER", "SELKIES_SUBFOLDER",
	"SELKIES_BASIC_AUTH_PASSWORD", "SELKIES_MASTER_TOKEN", "SELKIES_ENABLE_HTTPS")
