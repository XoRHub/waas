package guac

import (
	"bufio"
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/xorhub/waas/shared/auth"
)

// ConnectionParams describes the desktop guacd should connect to, plus the
// client display characteristics forwarded from the browser.
type ConnectionParams struct {
	Protocol string // "vnc", "rdp" or "ssh"
	Hostname string
	Port     int32
	Username string
	Password string

	// Extra are additional guacd connection parameters resolved by the
	// API server (template params merged with vetted user overrides).
	// They win over the built-in defaults but never over the
	// platform-managed hostname/port/audio-servername, nor over a denial
	// of Audio or of Clipboard, nor over the sftp parameters.
	Extra map[string]string

	// Audio is the connecting user's grant: a denied direction is switched
	// off whatever Extra says, a granted one forces nothing. The zero value
	// denies both.
	Audio auth.AudioGrant

	// Clipboard is the connecting user's grant: guacd is told of a denied
	// direction too, behind the stream filter that enforces it. The zero
	// value denies both.
	Clipboard auth.ClipboardGrant

	// Files is the connecting user's grant on guacd's own SFTP, the zero
	// value unless the session's endpoint opted in to it: SFTP is on only
	// with a granted direction, and each denied one is switched off.
	Files auth.FileTransferGrant

	// SFTPLogin is the SSH side of that SFTP on a protocol whose own login
	// is not SSH's (vnc); nil on ssh, and wherever Files grants nothing.
	SFTPLogin *SFTPLogin

	Width  int
	Height int
	DPI    int
	// ClientLayout is the keyboard layout auto-detected from the browser
	// locale (a client display characteristic, like DPI). Used as the RDP
	// server-layout default when neither the template nor the user set one.
	ClientLayout string
}

// SFTPLogin is the SSH server and credentials of a vnc session's SFTP, as
// the api-server resolved them from the endpoint and its Secret. The host
// is not in it: it is always the session's own.
type SFTPLogin struct {
	Port       int32  `json:"port,omitempty"`
	HostKey    string `json:"hostKey,omitempty"`
	Username   string `json:"username"`
	Password   string `json:"password,omitempty"`
	PrivateKey string `json:"privateKey,omitempty"`
	Passphrase string `json:"passphrase,omitempty"`
}

// Handshake drives the client side of the guacd handshake:
// select → args → size/audio/video/image → connect → ready.
// It returns the guacd connection ID and the buffered reader to keep using
// for the guacd→client direction (it may hold bytes past the handshake).
func Handshake(rw io.ReadWriter, params ConnectionParams) (string, *bufio.Reader, error) {
	r := bufio.NewReader(rw)

	if err := send(rw, Instruction{Opcode: "select", Args: []string{params.Protocol}}); err != nil {
		return "", nil, err
	}

	args, err := ReadInstruction(r)
	if err != nil {
		return "", nil, fmt.Errorf("reading args from guacd: %w", err)
	}
	if args.Opcode != "args" {
		return "", nil, fmt.Errorf("expected args instruction, got %q", args.Opcode)
	}

	width, height, dpi := params.Width, params.Height, params.DPI
	if width <= 0 {
		width = 1920
	}
	if height <= 0 {
		height = 1080
	}
	if dpi <= 0 {
		dpi = 96
	}
	for _, inst := range []Instruction{
		{Opcode: "size", Args: []string{strconv.Itoa(width), strconv.Itoa(height), strconv.Itoa(dpi)}},
		{Opcode: "audio", Args: []string{"audio/L16"}},
		{Opcode: "video", Args: []string{}},
		{Opcode: "image", Args: []string{"image/png", "image/jpeg", "image/webp"}},
	} {
		if err := send(rw, inst); err != nil {
			return "", nil, err
		}
	}

	// The connect values must line up with the parameter names guacd
	// announced. Since protocol 1.1.0 the first announced name is the
	// version, which we mirror back.
	values := make([]string, len(args.Args))
	for i, name := range args.Args {
		values[i] = paramValue(name, params)
	}
	if err := send(rw, Instruction{Opcode: "connect", Args: values}); err != nil {
		return "", nil, err
	}

	ready, err := ReadInstruction(r)
	if err != nil {
		return "", nil, fmt.Errorf("reading ready from guacd: %w", err)
	}
	if ready.Opcode == "error" {
		return "", nil, fmt.Errorf("guacd refused the connection: %s", strings.Join(ready.Args, " "))
	}
	if ready.Opcode != "ready" || len(ready.Args) == 0 {
		return "", nil, fmt.Errorf("expected ready instruction, got %q", ready.Opcode)
	}
	return ready.Args[0], r, nil
}

func paramValue(name string, params ConnectionParams) string {
	switch {
	case strings.HasPrefix(name, "VERSION_"):
		return name
	// hostname/port are platform-managed: guacd must always dial the
	// workspace service, whatever extra params say.
	case name == "hostname":
		return params.Hostname
	case name == "port":
		return strconv.Itoa(int(params.Port))
	// Same for the PulseAudio server of a vnc session: it is the session's
	// own host (the waas images run one on tcp:4713), never an extra
	// param. guacd's own default is its LOCAL PulseAudio — never what a
	// session wants here. Only read when enable-audio is on.
	case name == "audio-servername":
		if params.Protocol == "vnc" {
			return params.Hostname
		}
		return ""
	// The policy's audio denials, each on a parameter only one protocol
	// announces: enable-audio is vnc's, the other two are rdp's.
	case name == "enable-audio" && !params.Audio.Playback:
		return "false"
	case name == "disable-audio" && !params.Audio.Playback:
		return "true"
	case name == "enable-audio-input" && !params.Audio.Microphone:
		return "false"
	// Defence in depth: the stream filter is what enforces the clipboard
	// grant, live toggles included; a denied direction never reopens.
	case name == "disable-copy" && !params.Clipboard.Copy:
		return "true"
	case name == "disable-paste" && !params.Clipboard.Paste:
		return "true"
	// guacd's SFTP is the platform's alone, whatever Extra says: on within
	// the Files grant, with the session's host and credentials (guacd
	// opens a second SSH connection for it).
	case name == "enable-sftp":
		return strconv.FormatBool(params.Files.Upload || params.Files.Download)
	case name == "sftp-disable-upload":
		return strconv.FormatBool(!params.Files.Upload)
	case name == "sftp-disable-download":
		return strconv.FormatBool(!params.Files.Download)
	// The rest of the family is the stored SSH login, towards the
	// session's own host, where the protocol needs one (vnc: guacd must
	// never try the screen's password on the SSH server); everything else
	// (another host, a root directory) keeps guacd's defaults.
	case strings.HasPrefix(name, "sftp-"):
		login := params.SFTPLogin
		if login == nil {
			return ""
		}
		switch name {
		case "sftp-hostname":
			return params.Hostname
		case "sftp-port":
			if login.Port > 0 {
				return strconv.Itoa(int(login.Port))
			}
		case "sftp-host-key":
			return login.HostKey
		case "sftp-username":
			return login.Username
		case "sftp-password":
			return login.Password
		case "sftp-private-key":
			return login.PrivateKey
		case "sftp-passphrase":
			return login.Passphrase
		}
		return ""
	}
	if v, ok := params.Extra[name]; ok {
		return v
	}
	switch {
	case name == "username":
		return params.Username
	case name == "password":
		return params.Password
	case name == "ignore-cert" && params.Protocol == "rdp":
		return "true"
	case name == "server-layout" && params.Protocol == "rdp":
		// Client-detected keyboard layout as the auto default (only when
		// the template/user did not set server-layout via Extra above).
		return params.ClientLayout
	default:
		return ""
	}
}

func send(w io.Writer, inst Instruction) error {
	if _, err := io.WriteString(w, inst.Encode()); err != nil {
		return fmt.Errorf("sending %s to guacd: %w", inst.Opcode, err)
	}
	return nil
}
