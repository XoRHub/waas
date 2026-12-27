package guac

import (
	"bufio"
	"net"
	"strings"
	"testing"

	"github.com/xorhub/waas/shared/auth"
)

func TestInstructionEncodeDecodeRoundTrip(t *testing.T) {
	inst := Instruction{Opcode: "connect", Args: []string{"VERSION_1_5_0", "host", "", "5901"}}
	encoded := inst.Encode()
	if encoded != "7.connect,13.VERSION_1_5_0,4.host,0.,4.5901;" {
		t.Fatalf("unexpected encoding: %s", encoded)
	}

	decoded, err := ReadInstruction(bufio.NewReader(strings.NewReader(encoded)))
	if err != nil {
		t.Fatalf("ReadInstruction: %v", err)
	}
	if decoded.Opcode != inst.Opcode || len(decoded.Args) != len(inst.Args) {
		t.Fatalf("round trip mismatch: %+v", decoded)
	}
	for i := range inst.Args {
		if decoded.Args[i] != inst.Args[i] {
			t.Fatalf("arg %d mismatch: %q != %q", i, decoded.Args[i], inst.Args[i])
		}
	}
}

func TestInstructionUnicodeLengths(t *testing.T) {
	// Guacamole lengths count code points, not bytes.
	inst := Instruction{Opcode: "name", Args: []string{"pöstgrés"}}
	decoded, err := ReadInstruction(bufio.NewReader(strings.NewReader(inst.Encode())))
	if err != nil {
		t.Fatalf("ReadInstruction: %v", err)
	}
	if decoded.Args[0] != "pöstgrés" {
		t.Fatalf("unicode arg mangled: %q", decoded.Args[0])
	}
}

// fakeGuacd speaks just enough of the server side of the handshake.
func fakeGuacd(t *testing.T, conn net.Conn) {
	t.Helper()
	r := bufio.NewReader(conn)

	sel, err := ReadInstruction(r)
	if err != nil || sel.Opcode != "select" {
		t.Errorf("expected select, got %+v err=%v", sel, err)
		return
	}
	args := Instruction{Opcode: "args", Args: []string{"VERSION_1_5_0", "hostname", "port", "password", "username"}}
	if _, err := conn.Write([]byte(args.Encode())); err != nil {
		t.Errorf("writing args: %v", err)
		return
	}

	var connect *Instruction
	for {
		inst, err := ReadInstruction(r)
		if err != nil {
			t.Errorf("reading handshake instruction: %v", err)
			return
		}
		if inst.Opcode == "connect" {
			connect = inst
			break
		}
	}
	if connect.Args[0] != "VERSION_1_5_0" {
		t.Errorf("expected mirrored version, got %q", connect.Args[0])
	}
	if connect.Args[1] != "ws-marc.waas-workspaces.svc.cluster.local" || connect.Args[2] != "5901" {
		t.Errorf("unexpected hostname/port: %v", connect.Args)
	}
	if connect.Args[3] != "secret" {
		t.Errorf("expected password to be passed through, got %q", connect.Args[3])
	}

	ready := Instruction{Opcode: "ready", Args: []string{"$conn-id-1"}}
	if _, err := conn.Write([]byte(ready.Encode())); err != nil {
		t.Errorf("writing ready: %v", err)
	}
}

func TestHandshake(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()

	go fakeGuacd(t, server)

	id, reader, err := Handshake(client, ConnectionParams{
		Protocol: "vnc",
		Hostname: "ws-marc.waas-workspaces.svc.cluster.local",
		Port:     5901,
		Password: "secret",
	})
	if err != nil {
		t.Fatalf("Handshake: %v", err)
	}
	if id != "$conn-id-1" {
		t.Fatalf("unexpected connection id %q", id)
	}
	if reader == nil {
		t.Fatal("expected a reader for the post-handshake stream")
	}
}

func TestParamValueExtraPrecedence(t *testing.T) {
	params := ConnectionParams{
		Protocol: "vnc",
		Hostname: "ws.svc",
		Port:     5901,
		Password: "server-side",
		Extra: map[string]string{
			"color-depth": "16",
			"password":    "user-supplied",
			"hostname":    "evil.example.com",
			"port":        "22",
		},
	}
	if got := paramValue("color-depth", params); got != "16" {
		t.Fatalf("extra param must be forwarded, got %q", got)
	}
	if got := paramValue("password", params); got != "user-supplied" {
		t.Fatalf("extra must win over built-in credentials, got %q", got)
	}
	if got := paramValue("hostname", params); got != "ws.svc" {
		t.Fatalf("hostname is platform-managed, got %q", got)
	}
	if got := paramValue("port", params); got != "5901" {
		t.Fatalf("port is platform-managed, got %q", got)
	}
	if got := paramValue("unknown", params); got != "" {
		t.Fatalf("unknown params stay empty, got %q", got)
	}
	// VNC audio: the PulseAudio server is the workspace (guacd would
	// otherwise look for a PulseAudio local to ITSELF). Platform-managed
	// like hostname/port: extra params never move it.
	if got := paramValue("audio-servername", params); got != "ws.svc" {
		t.Fatalf("audio-servername must be the workspace host, got %q", got)
	}
	params.Extra["audio-servername"] = "sound.svc"
	if got := paramValue("audio-servername", params); got != "ws.svc" {
		t.Fatalf("audio-servername is platform-managed, got %q", got)
	}
	rdp := ConnectionParams{Protocol: "rdp", Hostname: "ws.svc", Extra: map[string]string{"audio-servername": "sound.svc"}}
	if got := paramValue("audio-servername", rdp); got != "" {
		t.Fatalf("audio-servername is vnc-only, got %q", got)
	}
}

// A denied audio direction is switched off over the template and user
// params; a granted one leaves them alone.
func TestParamValueAudioPolicy(t *testing.T) {
	on := map[string]string{"enable-audio": "true", "disable-audio": "false", "enable-audio-input": "true"}
	off := map[string]string{"enable-audio": "false", "disable-audio": "true", "enable-audio-input": "false"}
	playback := auth.AudioGrant{Playback: true}
	microphone := auth.AudioGrant{Microphone: true}
	for _, tc := range []struct {
		protocol, name string
		grant          auth.AudioGrant
		extra          map[string]string
		want           string
	}{
		{"vnc", "enable-audio", microphone, on, "false"},
		{"vnc", "enable-audio", microphone, nil, "false"},
		{"vnc", "enable-audio", playback, on, "true"},
		{"vnc", "enable-audio", playback, off, "false"},
		{"vnc", "enable-audio", playback, nil, ""},
		{"rdp", "disable-audio", microphone, on, "true"},
		{"rdp", "disable-audio", microphone, nil, "true"},
		{"rdp", "disable-audio", playback, on, "false"},
		{"rdp", "disable-audio", playback, off, "true"},
		{"rdp", "disable-audio", playback, nil, ""},
		{"rdp", "enable-audio-input", playback, on, "false"},
		{"rdp", "enable-audio-input", playback, nil, "false"},
		{"rdp", "enable-audio-input", microphone, on, "true"},
		{"rdp", "enable-audio-input", microphone, off, "false"},
		{"rdp", "enable-audio-input", microphone, nil, ""},
	} {
		params := ConnectionParams{Protocol: tc.protocol, Audio: tc.grant, Extra: tc.extra}
		if got := paramValue(tc.name, params); got != tc.want {
			t.Errorf("%s %s, grant %+v, extra %v: got %q, want %q", tc.protocol, tc.name, tc.grant, tc.extra, got, tc.want)
		}
	}
}

func TestHandshakeGuacdError(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()

	go func() {
		r := bufio.NewReader(server)
		if _, err := ReadInstruction(r); err != nil {
			return
		}
		errInst := Instruction{Opcode: "error", Args: []string{"unsupported protocol", "0x0100"}}
		_, _ = server.Write([]byte(errInst.Encode()))
	}()

	_, _, err := Handshake(client, ConnectionParams{Protocol: "bogus", Hostname: "h", Port: 1})
	if err == nil {
		t.Fatal("expected handshake to fail on guacd error")
	}
}

// A denied clipboard direction is also switched off in guacd, whatever
// Extra says; a granted one follows Extra.
func TestParamValueClipboardPolicy(t *testing.T) {
	open := map[string]string{"disable-copy": "false", "disable-paste": "false"}
	denied := ConnectionParams{Protocol: "ssh", Clipboard: auth.ClipboardGrant{Paste: true}, Extra: open}
	if c, p := paramValue("disable-copy", denied), paramValue("disable-paste", denied); c != "true" || p != "false" {
		t.Errorf("copy denied, paste granted: disable-copy %q, disable-paste %q", c, p)
	}
	granted := ConnectionParams{Protocol: "ssh", Clipboard: auth.ClipboardGrant{Copy: true, Paste: true}}
	if c, p := paramValue("disable-copy", granted), paramValue("disable-paste", granted); c != "" || p != "" {
		t.Errorf("both granted: disable-copy %q, disable-paste %q must stay unset", c, p)
	}
}

// guacd's SFTP is on only within the Files grant, each denied direction
// switched off, whatever the template and user params say; the rest of
// the sftp family never leaves guacd's defaults.
func TestParamValueSFTPPolicy(t *testing.T) {
	permissive := map[string]string{"enable-sftp": "true", "sftp-disable-upload": "false", "sftp-disable-download": "false", "sftp-hostname": "evil", "sftp-root-directory": "/etc"}
	for _, tc := range []struct {
		grant auth.FileTransferGrant
		want  [3]string // enable-sftp, sftp-disable-upload, sftp-disable-download
	}{
		{auth.FileTransferGrant{}, [3]string{"false", "true", "true"}},
		{auth.FileTransferGrant{Upload: true}, [3]string{"true", "false", "true"}},
		{auth.FileTransferGrant{Download: true}, [3]string{"true", "true", "false"}},
		{auth.FileTransferGrant{Upload: true, Download: true}, [3]string{"true", "false", "false"}},
	} {
		for _, extra := range []map[string]string{nil, permissive} {
			params := ConnectionParams{Protocol: "ssh", Files: tc.grant, Extra: extra}
			got := [3]string{paramValue("enable-sftp", params), paramValue("sftp-disable-upload", params), paramValue("sftp-disable-download", params)}
			if got != tc.want {
				t.Errorf("grant %+v, extra %v: got %v, want %v", tc.grant, extra, got, tc.want)
			}
			if host, root := paramValue("sftp-hostname", params), paramValue("sftp-root-directory", params); host != "" || root != "" {
				t.Errorf("grant %+v, extra %v: sftp-hostname %q, sftp-root-directory %q must stay unset", tc.grant, extra, host, root)
			}
		}
	}
}

// A vnc session's SFTP goes to the session's own host with the stored SSH
// login, whatever Extra says; without a login the family stays empty, so
// nothing but the api-server can point guacd's SSH anywhere.
func TestParamValueSFTPLogin(t *testing.T) {
	names := []string{"sftp-hostname", "sftp-port", "sftp-host-key", "sftp-username", "sftp-password", "sftp-private-key", "sftp-passphrase", "sftp-root-directory", "sftp-directory"}
	extra := map[string]string{}
	for _, n := range names {
		extra[n] = "evil"
	}
	params := ConnectionParams{Protocol: "vnc", Hostname: "203.0.113.10", Password: "vnc-secret", Files: auth.FileTransferGrant{Upload: true}, Extra: extra}
	for _, n := range names {
		if got := paramValue(n, params); got != "" {
			t.Errorf("no login: %s = %q, want empty", n, got)
		}
	}
	params.SFTPLogin = &SFTPLogin{Port: 2222, HostKey: "AAAA", Username: "ops", PrivateKey: "KEY", Passphrase: "pp"}
	want := []string{"203.0.113.10", "2222", "AAAA", "ops", "", "KEY", "pp", "", ""}
	for i, n := range names {
		if got := paramValue(n, params); got != want[i] {
			t.Errorf("%s = %q, want %q", n, got, want[i])
		}
	}
	params.SFTPLogin = &SFTPLogin{Username: "ops", Password: "ssh-secret"}
	if port, pw := paramValue("sftp-port", params), paramValue("sftp-password", params); port != "" || pw != "ssh-secret" {
		t.Errorf("default port %q (want guacd's own), sftp-password %q", port, pw)
	}
}
